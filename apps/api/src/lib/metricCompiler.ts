/**
 * Asks the metric compiler for SQL. The compiler is `metric-compiler/compiler.py`: dbt's
 * MetricFlow, in a child process started on first use and kept for the next request. It answers
 * one request at a time, in order, over JSON lines.
 *
 * It parses files and arguments that come from outside, so it is given no environment and, in the
 * image, its own system user: it cannot read the API's secrets. That also means the API cannot
 * kill it there. It ends by itself when a request takes too long or when its stdin closes, and a
 * compiler that is gone, or late, is replaced on the next request.
 */

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import type { MetricSqlRequest } from "@starfield/contracts";
import { env } from "../env";

/** The dialects the compiler writes, by the connection type that uses them. */
const DIALECTS = ["snowflake", "bigquery", "databricks", "redshift", "postgres", "duckdb"];

/** Importing MetricFlow takes a second on a laptop, and several on a small container. */
const START_MS = 30_000;
/** Longer than the compiler's own limits (15 s with a manifest to parse), so it ends first. */
const ANSWER_MS = 20_000;
/** Requests that may wait for the one being compiled. Compiling takes milliseconds. */
const MAX_WAITING = 50;

export interface CompiledMetric {
  sql: string;
  /** Metric name → the tables its part of the request reads, by their full names. */
  reads: Record<string, string[]>;
  dimensions: string[];
  dates: { start: string | null; end: string | null };
  /** The columns the metrics can be split by, and the table each is in. */
  splits: { name: string; time: boolean; table: string | null }[];
}

/** A request, and the grain of a time dimension it names without one. */
export type CompileRequest = Omit<MetricSqlRequest, "environment"> & {
  dimension_grain?: MetricSqlRequest["grain"];
};

/** The request cannot be compiled; the message says what to change. */
export class CompileRefused extends Error {}
/** The compiler is missing, busy, late or broken: nothing the asker can change. */
export class CompilerUnavailable extends Error {}

type Reply = {
  ok?: CompiledMetric;
  refused?: string;
  need?: "manifest";
  failed?: string;
  ready?: true;
};

class Compiler {
  private child: ChildProcessWithoutNullStreams;
  private waiting: { resolve: (r: Reply) => void; reject: (e: Error) => void } | null = null;
  private early: Reply[] = [];
  gone = false;

  constructor(command: string[]) {
    const [file = "", ...args] = command;
    this.child = spawn(file, args, { env: {}, stdio: "pipe" });
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      let reply: Reply;
      try {
        reply = JSON.parse(line) as Reply;
      } catch {
        return this.stop("it wrote something that is not an answer");
      }
      if (this.waiting) this.waiting.resolve(reply);
      else this.early.push(reply);
      this.waiting = null;
    });
    createInterface({ input: this.child.stderr }).on("line", (line) =>
      console.warn(`[metric-compiler] ${line.slice(0, 300)}`),
    );
    this.child.on("error", (e) => this.stop(e.message));
    this.child.on("exit", (code, signal) => this.stop(`it ended (${signal ?? code})`));
    // Writing to a compiler that just ended fails here; its exit says why.
    this.child.stdin.on("error", () => {});
    // An idle compiler must not keep a process alive that has nothing else to do.
    this.child.unref();
    for (const s of [this.child.stdin, this.child.stdout, this.child.stderr])
      (s as unknown as { unref?: () => void }).unref?.();
  }

  /** The next line it writes, or a failure when it ends or takes longer than `ms`. */
  next(ms: number): Promise<Reply> {
    const held = this.early.shift();
    if (held) return Promise.resolve(held);
    if (this.gone) return Promise.reject(new CompilerUnavailable("it ended"));
    return new Promise((res, rej) => {
      const timer = setTimeout(() => this.stop(`no answer in ${ms / 1000} s`), ms);
      const done =
        <T>(f: (v: T) => void) =>
        (v: T) => {
          clearTimeout(timer);
          f(v);
        };
      this.waiting = { resolve: done(res), reject: done(rej) };
    });
  }

  async ask(message: unknown): Promise<Reply> {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
    return this.next(ANSWER_MS);
  }

  stop(why: string) {
    if (this.gone) return;
    this.gone = true;
    this.child.stdin.destroy();
    this.child.kill("SIGKILL");
    this.waiting?.reject(new CompilerUnavailable(why));
    this.waiting = null;
  }
}

/** Where `uv sync` puts Python; the API runs from its own folder in development and in tests. */
const local = () => {
  const dir = resolve(process.cwd(), "metric-compiler");
  return [resolve(dir, ".venv/bin/python"), "-I", resolve(dir, "compiler.py")];
};

const command = () => {
  if (env.METRIC_COMPILER) return env.METRIC_COMPILER.split(" ").filter(Boolean);
  const found = local();
  return existsSync(found[0] as string) ? found : null;
};

export const metricCompilerInstalled = () => command() !== null;

let current: Promise<Compiler> | undefined;
let last: Promise<unknown> = Promise.resolve();
let waiting = 0;

async function started(): Promise<Compiler> {
  const running = await current?.catch(() => undefined);
  if (running && !running.gone) return running;
  const cmd = command();
  if (!cmd)
    throw new CompilerUnavailable("not installed; run `uv sync` in apps/api/metric-compiler");
  current = (async () => {
    const c = new Compiler(cmd);
    await c.next(START_MS);
    return c;
  })();
  return current;
}

/** Ends the compiler, for tests and a clean shutdown. The next request starts another. */
export async function stopMetricCompiler() {
  (await current?.catch(() => undefined))?.stop("stopped");
  current = undefined;
}

export const dialectOf = (connectionType: string) => {
  const d = connectionType.toLowerCase();
  return DIALECTS.includes(d) ? d : null;
};

/** Sends one message when the ones before it are answered. */
async function ask(message: unknown): Promise<Reply> {
  if (waiting >= MAX_WAITING) throw new CompilerUnavailable(`${waiting} requests are waiting`);
  waiting++;
  const turn = last.then(async () => (await started()).ask(message));
  last = turn.catch(() => {});
  try {
    return await turn;
  } finally {
    waiting--;
  }
}

/**
 * Compiles one request. `key` names a manifest that never changes under that name, so the
 * compiler can keep it parsed; `manifest` reads it, and is called only when the compiler does not
 * hold it. It is read between two turns, so a slow store delays this request and no other.
 */
export async function compileMetric(opts: {
  key: string;
  manifest: () => Promise<string>;
  dialect: string;
  request: CompileRequest;
}): Promise<CompiledMetric> {
  const message = { key: opts.key, dialect: opts.dialect, request: opts.request };
  let reply = await ask(message);
  if (reply.need) reply = await ask({ ...message, manifest: await opts.manifest() });
  if (reply.refused) throw new CompileRefused(reply.refused);
  if (!reply.ok) throw new CompilerUnavailable(reply.failed ?? "no answer");
  return reply.ok;
}

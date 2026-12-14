import { type LogEntry, type LogLine, RunStatusUpdate, StepLogs } from "@starfield/contracts";
import { and, asc, eq, gt } from "drizzle-orm";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { getDb, outsideTenant, schema, withTenant } from "../db";

type Db = ReturnType<typeof getDb>;

/** How often the loop asks Postgres for new lines. Any API task can serve any run. */
const POLL_MS = 1_000;
/**
 * A comment line often enough to keep the ALB (idle timeout 120 s) and CloudFront from closing a
 * quiet stream — a `dbt run` on a large model says nothing for minutes.
 */
const HEARTBEAT_MS = 15_000;
/**
 * A stream never outlives this, so a dropped client that never signalled an abort cannot pin a
 * task's memory for a day. The browser's EventSource reconnects with `Last-Event-ID` and resumes.
 */
const MAX_STREAM_MS = 30 * 60_000;

/**
 * One step's lines after `since`, with consecutive routine lines folded into one collapsed entry
 * — the shape `GET .../logs` returns, so the stream and the poll are the same payload.
 */
export async function readStepLogs(
  db: Db,
  runId: string,
  step: number,
  since: number,
): Promise<{ entries: LogEntry[]; nextSince: number }> {
  const where = [eq(schema.runLogs.runId, runId), eq(schema.runLogs.step, step)];
  if (since > 0) where.push(gt(schema.runLogs.n, since));
  const rows = await db
    .select()
    .from(schema.runLogs)
    .where(and(...where))
    .orderBy(asc(schema.runLogs.n));
  const entries: LogEntry[] = [];
  let group: { collapsed: number; lines: LogLine[] } | null = null;
  let groupId: number | null = null;
  for (const r of rows) {
    const line: LogLine = { n: r.n, t: r.ts, level: r.level, msg: r.msg, hl: r.hl || undefined };
    if (r.collapseGroup !== null) {
      if (group && groupId === r.collapseGroup) {
        group.lines.push(line);
        group.collapsed += 1;
      } else {
        group = { collapsed: 1, lines: [line] };
        groupId = r.collapseGroup;
        entries.push(group);
      }
    } else {
      group = null;
      groupId = null;
      entries.push(line);
    }
  }
  return { entries, nextSince: rows.length ? (rows[rows.length - 1]?.n ?? since) : since };
}

const TERMINAL = new Set(["succeeded", "failed", "warning", "cancelled"]);

interface Tick {
  gone: boolean;
  status: string;
  logs: { entries: LogEntry[]; nextSince: number };
  update: RunStatusUpdate;
}

/** One poll: the run's status, its steps and whatever lines landed since the cursor. */
async function poll(runId: string, step: number, since: number): Promise<Tick> {
  const db = getDb();
  const [run] = await db
    .select({
      status: schema.runs.status,
      result: schema.runs.result,
      progressPct: schema.runs.progressPct,
      progressLabel: schema.runs.progressLabel,
    })
    .from(schema.runs)
    .where(eq(schema.runs.id, runId))
    .limit(1);
  // The run was deleted (or the workspace lost access) while the stream was open.
  if (!run)
    return {
      gone: true,
      status: "failed",
      logs: { entries: [], nextSince: since },
      update: { status: "failed", progress: null, steps: [] },
    };
  const steps = await db
    .select({
      index: schema.runSteps.index,
      state: schema.runSteps.state,
      progress: schema.runSteps.progress,
      sub: schema.runSteps.sub,
    })
    .from(schema.runSteps)
    .where(eq(schema.runSteps.runId, runId))
    .orderBy(asc(schema.runSteps.index));
  const moving = run.status === "running" || run.status === "queued";
  return {
    gone: false,
    status: run.status,
    logs: await readStepLogs(db, runId, step, since),
    update: RunStatusUpdate.parse({
      status: run.status,
      progress:
        moving && run.progressPct !== null
          ? { pct: run.progressPct, label: run.progressLabel ?? run.result }
          : null,
      steps,
    }),
  };
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

/**
 * Server-sent events for one step's log. Replaces the console's 700 ms poll of
 * `GET .../logs`: `log` carries each batch of new lines, `step` the step states, `done` the
 * terminal status, and a comment every 15 s keeps the connection alive through the ALB and
 * CloudFront. Event ids are the step's line number, so `Last-Event-ID` resumes without a gap.
 *
 * The body is written after the request's tenant transaction has committed, so every poll opens
 * its own `withTenant` from outside the (dead) scope — which also means any API task can serve
 * any run, and nothing is held in process memory.
 */
export function streamRunLogs(
  c: Context,
  opts: { workspaceId: string; runId: string; publicRunId: string; step: number; after: number },
) {
  const { workspaceId, runId, publicRunId, step } = opts;
  c.header("Cache-Control", "no-cache, no-transform");
  // Belt and braces for any proxy in front of the ALB that would otherwise buffer the body.
  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (stream) => {
    const signal = c.req.raw.signal;
    let since = opts.after;
    let lastSteps = "";
    let lastBeat = Date.now();
    const deadline = Date.now() + MAX_STREAM_MS;

    while (!signal.aborted && Date.now() < deadline) {
      let tick: Tick;
      try {
        tick = await outsideTenant(() => withTenant(workspaceId, () => poll(runId, step, since)));
      } catch (e) {
        // A transient database error must not kill a stream the client can still use; the next
        // poll usually succeeds, and a persistent one ends at the deadline or the client's abort.
        console.error("log stream poll failed", e);
        await sleep(POLL_MS, signal);
        continue;
      }
      if (signal.aborted) break;

      if (tick.logs.entries.length) {
        const from = since;
        since = tick.logs.nextSince;
        await stream.writeSSE({
          event: "log",
          id: String(since),
          data: JSON.stringify(
            StepLogs.parse({
              runId: publicRunId,
              step,
              from,
              nextSince: since,
              entries: tick.logs.entries,
              streaming: tick.update.steps.find((s) => s.index === step)?.state === "run",
            }),
          ),
        });
        lastBeat = Date.now();
      }

      const steps = JSON.stringify(tick.update);
      if (steps !== lastSteps) {
        lastSteps = steps;
        await stream.writeSSE({ event: "step", data: steps });
        lastBeat = Date.now();
      }

      if (tick.gone || TERMINAL.has(tick.status)) {
        await stream.writeSSE({ event: "done", data: JSON.stringify({ status: tick.status }) });
        return;
      }

      if (Date.now() - lastBeat >= HEARTBEAT_MS) {
        await stream.write(": keepalive\n\n");
        lastBeat = Date.now();
      }
      await sleep(POLL_MS, signal);
    }
  });
}

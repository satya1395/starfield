import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The client against a stand-in compiler, to see what it does when the real one misbehaves. */
const DIR = mkdtempSync(join(tmpdir(), "starfield-compiler-"));
afterAll(() => rmSync(DIR, { recursive: true, force: true }));
const FAKE = join(DIR, "fake.cjs");
writeFileSync(
  FAKE,
  `const say = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
say({ ready: true });
const seen = new Set();
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { key, request, manifest } = JSON.parse(line);
  const what = request.metrics[0];
  if (manifest) seen.add(key);
  if (!seen.has(key)) return say({ need: "manifest" });
  if (what === "crash") process.exit(3);
  if (what === "noise") return process.stdout.write("not json\\n");
  if (what === "refuse") return say({ refused: "Use another name." });
  if (what === "fail") return say({ failed: "KeyError: x" });
  if (what === "env") return say({ ok: { sql: JSON.stringify(process.env) } });
  say({ ok: { sql: what } });
});`,
);

type Client = typeof import("./metricCompiler");
let client: Client;
const request = (metric: string) =>
  ({ metrics: [metric], dimensions: [], filters: [], order: [] }) as never;
const manifest = vi.fn(async () => "{}");
const ask = (metric: string, key = "a") =>
  client.compileMetric({ key, manifest, dialect: "duckdb", request: request(metric) });

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("METRIC_COMPILER", `${process.execPath} ${FAKE}`);
  vi.stubEnv("A_SECRET", "hunter2");
  manifest.mockClear();
  client = await import("./metricCompiler");
});
afterEach(async () => {
  await client.stopMetricCompiler();
  vi.unstubAllEnvs();
});

describe("the metric compiler's client", () => {
  it("sends a manifest once, and answers in the order it was asked", async () => {
    const answers = await Promise.all(["one", "two", "three"].map((m) => ask(m)));
    expect(answers.map((a) => a.sql)).toEqual(["one", "two", "three"]);
    const sent = manifest.mock.calls.length;
    await ask("four");
    expect(manifest.mock.calls.length).toBe(sent);
    await ask("five", "b");
    expect(manifest.mock.calls.length).toBe(sent + 1);
  });

  it("gives the compiler none of the API's environment", async () => {
    expect((await ask("env")).sql).not.toMatch(/hunter2|DATABASE_URL|SESSION_SECRET/);
  });

  it("tells a refusal from a failure, and replaces a compiler that ended or wrote nonsense", async () => {
    await expect(ask("refuse")).rejects.toThrow(client.CompileRefused);
    await expect(ask("fail")).rejects.toThrow(client.CompilerUnavailable);
    for (const broken of ["crash", "noise"]) {
      // The request behind the one that broke it gets a new compiler, not the broken one's error.
      const [bad, next] = await Promise.allSettled([ask(broken), ask("after")]);
      expect(bad.status === "rejected" && bad.reason).toBeInstanceOf(client.CompilerUnavailable);
      expect(next.status === "fulfilled" && next.value.sql).toBe("after");
    }
  });

  it("refuses more than it will queue, and says when it is not installed", async () => {
    const all = await Promise.allSettled(Array.from({ length: 60 }, () => ask("x")));
    expect(all.filter((r) => r.status === "fulfilled")).toHaveLength(50);
    vi.resetModules();
    vi.stubEnv("METRIC_COMPILER", "/nowhere/python compiler.py");
    const missing = await import("./metricCompiler");
    await expect(
      missing.compileMetric({ key: "a", manifest, dialect: "duckdb", request: request("x") }),
    ).rejects.toThrow(missing.CompilerUnavailable);
  });
});

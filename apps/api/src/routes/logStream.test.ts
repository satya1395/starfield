import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { getSystemDb, schema } from "../db";

/**
 * Run detail used to poll `GET .../logs` every 700 ms for as long as a step was live.
 * It now opens `GET .../logs/stream` once and the API pushes. What this file holds it to:
 *
 * 1. Lines written *after* the stream was opened reach the client, which is the whole point —
 *    the loop reads Postgres with a cursor, so any API task can serve any run.
 * 2. `Last-Event-ID` resumes: a reconnect gets the lines after that cursor and not one before it.
 * 3. A run reaching a terminal status ends the stream with `done`, so the browser stops
 *    reconnecting and refetches the finished run once.
 *
 * Needs TEST_DATABASE_URL (see apps/api/CLAUDE.md); skips without a reachable database.
 */

const app = createApp();
const cookies: string[] = [];
const user = (path: string, init: RequestInit = {}) =>
  app.request(path, {
    ...init,
    headers: {
      cookie: cookies.join("; "),
      ...(init.headers as Record<string, string> | undefined),
      ...(init.body ? { "content-type": "application/json" } : {}),
    },
  });

async function dbReachable() {
  try {
    await getSystemDb().execute("select 1");
    return true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    return false;
  }
}

interface Event {
  event: string;
  id?: string;
  data: string;
}

/** Reads one SSE frame at a time off the response body; comment lines (heartbeats) are skipped. */
function sse(res: Response) {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const queue: Event[] = [];
  let buffer = "";
  return {
    async next(timeoutMs = 20_000): Promise<Event | null> {
      const deadline = Date.now() + timeoutMs;
      while (!queue.length) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<"timeout">((r) => setTimeout(() => r("timeout"), deadline - Date.now())),
        ]);
        if (chunk === "timeout") throw new Error("timed out waiting for an event");
        if (chunk.done) return null;
        buffer += decoder.decode(chunk.value, { stream: true });
        let end = buffer.indexOf("\n\n");
        while (end !== -1) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          end = buffer.indexOf("\n\n");
          if (frame.startsWith(":")) continue;
          const parsed: Event = { event: "message", data: "" };
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) parsed.event = line.slice(6).trim();
            else if (line.startsWith("data:")) parsed.data += line.slice(5).trim();
            else if (line.startsWith("id:")) parsed.id = line.slice(3).trim();
          }
          queue.push(parsed);
        }
      }
      return queue.shift() ?? null;
    },
    /** Waits for the next event of this kind, ignoring the `step` updates in between. */
    async nextOf(kind: string, timeoutMs = 20_000): Promise<Event> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const event = await this.next(Math.max(1, deadline - Date.now()));
        if (!event) throw new Error(`the stream closed before a "${kind}" event`);
        if (event.event === kind) return event;
      }
    },
    close: () => reader.cancel().catch(() => {}),
  };
}

type Fixture = { workspaceId: string; projectId: string; job: typeof schema.jobs.$inferSelect };
let fx: Fixture | null = null;
const created = new Set<string>();
let nextNumber = 972_000;

/** A run mid-flight: the step the stream tails is `run`, so the loop keeps going. */
async function seedRunningRun() {
  if (!fx) throw new Error("fixture missing");
  const db = getSystemDb();
  nextNumber += 10;
  const [run] = await db
    .insert(schema.runs)
    .values({
      workspaceId: fx.workspaceId,
      projectId: fx.projectId,
      number: nextNumber,
      jobId: fx.job.id,
      jobName: fx.job.name,
      environmentId: fx.job.environmentId,
      status: "running",
      kind: "manual",
      trigger: "Manual · log stream fixture",
      commands: fx.job.commands,
      result: "Running",
      startedAt: new Date(),
      heartbeatAt: new Date(),
      claimedAt: new Date(),
      retries: 0,
    })
    .returning();
  if (!run) throw new Error("could not seed a run");
  created.add(run.id);
  await db.insert(schema.runSteps).values([
    {
      workspaceId: run.workspaceId,
      runId: run.id,
      index: 1,
      name: "Clone repository",
      command: null,
      state: "pass",
      sub: "",
    },
    {
      workspaceId: run.workspaceId,
      runId: run.id,
      index: 2,
      name: "dbt run",
      command: "dbt run",
      state: "run",
      sub: "",
    },
  ]);
  return run;
}

async function writeLines(runId: string, workspaceId: string, from: number, msgs: string[]) {
  await getSystemDb()
    .insert(schema.runLogs)
    .values(
      msgs.map((msg, i) => ({
        workspaceId,
        runId,
        step: 2,
        n: from + i,
        ts: `12:00:0${i % 10}`,
        level: "INFO" as const,
        msg,
      })),
    );
}

const streamUrl = (number: number, after = 0) =>
  `/api/workspaces/acme-data/projects/acme-analytics/runs/run_${number}/logs/stream?step=2&after=${after}`;

beforeAll(async () => {
  if (!(await dbReachable())) return;
  const db = getSystemDb();
  const [ws] = await db
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, "acme-data"))
    .limit(1);
  if (!ws) throw new Error("seed workspace acme-data is missing");
  const [project] = await db
    .select()
    .from(schema.projects)
    .where(and(eq(schema.projects.workspaceId, ws.id), eq(schema.projects.slug, "acme-analytics")))
    .limit(1);
  if (!project) throw new Error("seed project acme-analytics is missing");
  const [job] = await db
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.projectId, project.id), eq(schema.jobs.slug, "job_weekly")))
    .limit(1);
  if (!job) throw new Error("seed job job_weekly is missing");
  fx = { workspaceId: ws.id, projectId: project.id, job };
  const login = await user("/api/auth/dev-login", {
    method: "POST",
    body: JSON.stringify({ email: "uma@acme.com" }),
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  if (cookie && !cookies.includes(cookie)) cookies.push(cookie);
});

afterAll(async () => {
  if (!created.size) return;
  const db = getSystemDb();
  const ids = [...created];
  await db.delete(schema.runLogs).where(inArray(schema.runLogs.runId, ids));
  await db.delete(schema.usageRecords).where(inArray(schema.usageRecords.runId, ids));
  await db.delete(schema.runSteps).where(inArray(schema.runSteps.runId, ids));
  await db.delete(schema.runs).where(inArray(schema.runs.id, ids));
});

describe("the run log stream", () => {
  it("pushes lines written after it opened, then closes with done", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const run = await seedRunningRun();
    await writeLines(run.id, run.workspaceId, 1, ["compiling", "running model orders"]);

    const res = await user(streamUrl(run.number));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("cache-control")).toContain("no-cache");
    const stream = sse(res);

    // What was already there arrives on the first poll.
    const first = await stream.nextOf("log");
    const firstBatch = JSON.parse(first.data) as { entries: { msg: string }[]; nextSince: number };
    expect(firstBatch.entries.map((e) => e.msg)).toEqual(["compiling", "running model orders"]);
    expect(first.id).toBe("2");
    expect(firstBatch.nextSince).toBe(2);

    // And so does what the runner writes while the stream is open — the point of the change.
    await writeLines(run.id, run.workspaceId, 3, ["done with orders"]);
    const second = await stream.nextOf("log");
    const secondBatch = JSON.parse(second.data) as {
      entries: { msg: string }[];
      from: number;
      nextSince: number;
    };
    expect(secondBatch.entries.map((e) => e.msg)).toEqual(["done with orders"]);
    expect(secondBatch.from).toBe(2);
    expect(second.id).toBe("3");

    // The run finishes: one last `done` and the server closes.
    const db = getSystemDb();
    await db
      .update(schema.runSteps)
      .set({ state: "pass" })
      .where(and(eq(schema.runSteps.runId, run.id), eq(schema.runSteps.index, 2)));
    await db
      .update(schema.runs)
      .set({ status: "succeeded", result: "2 models built" })
      .where(eq(schema.runs.id, run.id));

    const done = await stream.nextOf("done");
    expect(JSON.parse(done.data)).toEqual({ status: "succeeded" });
    expect(await stream.next(5_000)).toBeNull();
    await stream.close();
  }, 40_000);

  it("resumes from Last-Event-ID without repeating a line", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const run = await seedRunningRun();
    await writeLines(run.id, run.workspaceId, 1, ["one", "two", "three"]);

    const res = await user(streamUrl(run.number), { headers: { "Last-Event-ID": "2" } });
    const stream = sse(res);
    const event = await stream.nextOf("log");
    const batch = JSON.parse(event.data) as { entries: { msg: string; n: number }[]; from: number };
    expect(batch.from).toBe(2);
    expect(batch.entries.map((e) => e.msg)).toEqual(["three"]);

    await getSystemDb()
      .update(schema.runs)
      .set({ status: "failed", result: "step failed" })
      .where(eq(schema.runs.id, run.id));
    const done = await stream.nextOf("done");
    expect(JSON.parse(done.data)).toEqual({ status: "failed" });
    await stream.close();
  }, 40_000);

  it("reports step state changes while the run moves", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const run = await seedRunningRun();
    const res = await user(streamUrl(run.number));
    const stream = sse(res);

    const first = await stream.nextOf("step");
    const before = JSON.parse(first.data) as { status: string; steps: { state: string }[] };
    expect(before.status).toBe("running");
    expect(before.steps.map((s) => s.state)).toEqual(["pass", "run"]);

    await getSystemDb()
      .update(schema.runSteps)
      .set({ state: "fail", sub: "1 model failed" })
      .where(and(eq(schema.runSteps.runId, run.id), eq(schema.runSteps.index, 2)));
    const next = await stream.nextOf("step");
    const after = JSON.parse(next.data) as { steps: { state: string; sub: string }[] };
    expect(after.steps[1]).toMatchObject({ state: "fail", sub: "1 model failed" });

    await getSystemDb()
      .update(schema.runs)
      .set({ status: "failed" })
      .where(eq(schema.runs.id, run.id));
    await stream.nextOf("done");
    await stream.close();
  }, 40_000);
});

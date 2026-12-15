import { createDb, poolOf, withAdvisoryLock } from "@starfield/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The scheduler's clock moved out of the API process. EventBridge Scheduler fires a
 * Lambda in the VPC once a minute and the Lambda calls this route, so the route is now the only
 * thing standing between "anything that reaches port 8787" and a scheduler tick. What matters:
 * the shared token is required, and the advisory lock still decides who actually works — with
 * two API tasks (prod) both can be called, and the second one must do nothing rather than
 * enqueue the same jobs twice.
 *
 * `env.ts` reads SCHEDULER_TOKEN once at import time, so it is set before `../app` is loaded.
 * The tick itself is replaced with one that takes the real lock and does no scheduler work
 * (`scheduler/lock.test.ts` does the same): this file is about the door, not the room.
 */
const TOKEN = "tick-token-new26-0123456789";

let app: ReturnType<typeof import("../app").createApp>;
let tick: typeof import("../scheduler").tick;
let SCHEDULER_LOCK: string;
let restore = () => {};
let reachable = false;

/** A second pool: it stands in for the other API task holding the lock. */
let other: ReturnType<typeof createDb> | null = null;
const otherSession = () => {
  other ??= createDb(process.env.TEST_DATABASE_URL, { max: 2 });
  return other;
};

/** Counts ticks that got past the lock, without touching jobs, runs or metrics. */
let ranWork = 0;

beforeAll(async () => {
  process.env.SCHEDULER_TOKEN = TOKEN;
  // `env.ts` reads process.env once; an earlier file in this worker may already have loaded it
  // with an empty token (CI failure on f95af57). A fresh registry makes every import below,
  // including the `./internal` module whose tick seam we replace, see this file's environment.
  vi.resetModules();
  const scheduler = await import("../scheduler");
  tick = scheduler.tick;
  SCHEDULER_LOCK = scheduler.SCHEDULER_LOCK;
  const internal = await import("./internal");
  restore = internal.setTickForTests((now) =>
    tick(now, async () => {
      ranWork += 1;
    }),
  );
  app = (await import("../app")).createApp();
  try {
    const { getSystemDb } = await import("../db");
    await getSystemDb().execute("select 1");
    reachable = true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
  }
  // The advisory lock is global to the database, and a laptop's local Postgres is shared with
  // whatever ran last (another vitest process still closing its pools, a `pnpm dev` API). Wait
  // for it to be free before asserting on `ran`, so a leftover holder is a wait, not a failure.
  for (let i = 0; reachable && i < 50; i++) {
    if (await withAdvisoryLock(otherSession(), SCHEDULER_LOCK, async () => {})) break;
    await new Promise((r) => setTimeout(r, 100));
  }
});

afterAll(async () => {
  restore();
  if (other) await poolOf(other).end();
});

const post = (token?: string) =>
  app.request("/api/internal/scheduler/tick", {
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

describe("POST /api/internal/scheduler/tick", () => {
  it("refuses a request without the shared token", async () => {
    const before = ranWork;
    for (const res of [await post(), await post("nope"), await post("")]) {
      expect(res.status).toBe(401);
      expect((await res.json()) as { message?: string }).toEqual({
        message: "Scheduler token rejected",
      });
    }
    // A refused caller never reaches the lock, let alone the work.
    expect(ranWork).toBe(before);
  });

  it("ticks with the token and says so", async (ctx) => {
    if (!reachable) return ctx.skip();
    const before = ranWork;
    const res = await post(TOKEN);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ran: true });
    expect(ranWork).toBe(before + 1);
  });

  it("returns ran=false, and does no work, while another task holds the lock", async (ctx) => {
    if (!reachable) return ctx.skip();
    const before = ranWork;
    let status = 0;
    let body: unknown = null;
    const held = await withAdvisoryLock(otherSession(), SCHEDULER_LOCK, async () => {
      const res = await post(TOKEN);
      status = res.status;
      body = await res.json();
    });

    expect(held).toBe(true);
    expect(status).toBe(200);
    expect(body).toEqual({ ran: false });
    expect(ranWork).toBe(before);

    // The lock is free again afterwards: the next minute's invocation works normally.
    const res = await post(TOKEN);
    expect(await res.json()).toEqual({ ran: true });
    expect(ranWork).toBe(before + 1);
  });
});

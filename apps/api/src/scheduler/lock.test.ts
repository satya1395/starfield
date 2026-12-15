import { createDb, poolOf, withAdvisoryLock } from "@starfield/db";
import { afterAll, describe, expect, it } from "vitest";
import { SCHEDULER_LOCK, tick } from "./index";

/**
 * `tick` used to take the advisory lock with one `db.execute` and release it with
 * another. On a pool those can land on different connections, so the unlock did nothing and the
 * lock stayed held until that connection was closed — every later tick then found the lock taken
 * and quietly did nothing. The lock is now held on one checked-out connection for the whole
 * tick, which is what these cases pin down: a tick that throws still leaves the lock free, and
 * a lock another session holds keeps this one out without running any work.
 */
const now = new Date("2026-09-15T12:00:00Z");

async function dbReachable() {
  try {
    const { getSystemDb } = await import("../db");
    await getSystemDb().execute("select 1");
    return true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    return false;
  }
}

/** A second connection pool: it stands in for another API task competing for the same lock. */
let other: ReturnType<typeof createDb> | null = null;
const otherSession = () => {
  other ??= createDb(process.env.TEST_DATABASE_URL, { max: 2 });
  return other;
};

afterAll(async () => {
  if (other) await poolOf(other).end();
});

describe("scheduler advisory lock", () => {
  it("releases the lock when the tick throws, so the next tick still runs", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();

    const { getSystemDb } = await import("../db");
    // The tick busies the pool's idle connections before it fails. That is what made the old
    // two-`execute` version leak: the unlock then went out on a different connection from the
    // lock, silently did nothing, and left the lock held on the first one.
    const busy: Promise<unknown>[] = [];
    await expect(
      tick(now, async () => {
        for (let i = 0; i < 5; i++)
          busy.push((async () => await getSystemDb().execute("select pg_sleep(0.2)"))());
        await new Promise((r) => setTimeout(r, 20));
        throw new Error("boom in the middle of a tick");
      }),
    ).rejects.toThrow("boom in the middle of a tick");
    await Promise.all(busy);

    // Proof the lock really is free: another session can take it right now.
    let seenFromOutside = false;
    const taken = await withAdvisoryLock(otherSession(), SCHEDULER_LOCK, async () => {
      seenFromOutside = true;
    });
    expect(taken).toBe(true);
    expect(seenFromOutside).toBe(true);

    // And the scheduler itself keeps ticking rather than skipping forever.
    let ran = 0;
    const first = await tick(now, async () => {
      ran += 1;
    });
    const second = await tick(now, async () => {
      ran += 1;
    });
    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(ran).toBe(2);
  });

  it("does no work while another session holds the lock", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();

    let ranInside = false;
    let tickRan: boolean | null = null;
    const held = await withAdvisoryLock(otherSession(), SCHEDULER_LOCK, async () => {
      tickRan = await tick(now, async () => {
        ranInside = true;
      });
    });

    expect(held).toBe(true);
    expect(tickRan).toBe(false);
    expect(ranInside).toBe(false);

    // The other session let go at the end of its block: the scheduler is free again.
    let after = false;
    expect(
      await tick(now, async () => {
        after = true;
      }),
    ).toBe(true);
    expect(after).toBe(true);
  });
});

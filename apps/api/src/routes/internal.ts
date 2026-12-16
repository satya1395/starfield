import { z } from "zod";
import { env } from "../env";
import { unauthorized } from "../lib/http";
import { defineRoute, newRouter } from "../lib/openapi";
import { tick } from "../scheduler";
import { sameToken } from "./runner";

/**
 * Routes nothing outside the VPC may call. They are not part of the product API: CloudFront never
 * forwards `/api/internal/*`, and the ALB listener only answers requests carrying
 * `x-origin-verify`, so the one caller is an in-VPC client over the Cloud Map name
 * (`http://api.starfield-<stage>.local:8787`) — the same path the runner uses.
 *
 * `POST /api/internal/scheduler/tick` is the scheduler's clock: EventBridge Scheduler
 * fires a tiny Lambda once a minute and the Lambda calls this. The tick itself is unchanged and
 * still takes the advisory lock, so two invocations that overlap (a retry, a slow tick, both API
 * tasks being called) are safe: the second one returns `{ ran: false }` and does no work.
 */
let runTick: (now?: Date) => Promise<boolean> = (now) => tick(now);
/**
 * Tests swap in a tick that takes the same advisory lock but does no scheduler work, the way
 * `tick(now, work)` is used in `scheduler/lock.test.ts`: this route is about the token and the
 * lock, not about what a tick does to the database.
 */
export function setTickForTests(fn: (now?: Date) => Promise<boolean>) {
  const previous = runTick;
  runTick = fn;
  return () => {
    runTick = previous;
  };
}

export const internalRoutes = newRouter<object>().openapi(
  defineRoute("post", "/api/internal/scheduler/tick", {
    tags: ["internal"],
    summary: "Advance the scheduler one tick (EventBridge Scheduler's clock)",
    internal: true,
    // Auth here is a bearer token checked by hand (`sameToken` against SCHEDULER_TOKEN), not a
    // guard middleware, and the route reads no query/body — nothing to wire as a schema.
    response: z.object({ ran: z.boolean() }),
  }),
  async (c) => {
    const header = c.req.header("authorization") ?? "";
    const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
    // An unset SCHEDULER_TOKEN closes the route rather than opening it (`sameToken` refuses empty).
    if (!sameToken(presented, env.SCHEDULER_TOKEN)) throw unauthorized("Scheduler token rejected");
    // Deliberately not gated on SCHEDULER: that switch is the in-process timer (and tests set it
    // to false). A task the schedule can reach is a task that may tick.
    const ran = await runTick();
    return c.json({ ran });
  },
);

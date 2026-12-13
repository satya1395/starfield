import { randomUUID } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { env } from "../env";

/**
 * One JSON line per request on stdout, which the ECS task ships to CloudWatch (`/starfield/<stage>/api`).
 * It is what lets "the page spins" be answered from the server side. The line carries what a
 * support question needs and nothing a user would mind: the stage, method, path without its query string (install states and OAuth
 * codes travel there), status, duration, the request id, and the user id when the request had a
 * session. Never a body, a header, a token or a secret.
 *
 * `status`, `ms` and `error` are also read as numbers and strings by the CloudWatch metric filters
 * in `infra/cdk/lib/observability-stack.ts` (5xx, slow, 402, 401, Neon connection errors), with
 * `stage` as their dimension: renaming a field there disarms an alarm here.
 *
 * Health checks and the runner's polling are left out: they would be most of the volume and
 * say nothing.
 */
const QUIET = new Set(["/api/health", "/api/runner/claim"]);
const HEARTBEAT = /^\/api\/runner\/runs\/[^/]+\/heartbeat$/;

/** The message of the error that produced a 4xx/5xx, set by the app's error handler. */
const errorMessages = new WeakMap<Request, string>();
export function noteRequestError(req: Request, message: string): void {
  errorMessages.set(req, message);
}

export interface RequestLogLine {
  t: string;
  /** Which stage wrote the line; the CDK metric filters read it as their `Stage` dimension. */
  stage: string;
  id: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  user?: string;
  error?: string;
}

let sink: (line: RequestLogLine) => void = (line) => console.log(JSON.stringify(line));
export function setRequestLogSinkForTests(fn: typeof sink): void {
  sink = fn;
}

export const requestLog: MiddlewareHandler = async (c, next) => {
  const path = new URL(c.req.url).pathname;
  const quiet = QUIET.has(path) || HEARTBEAT.test(path);
  const id = c.req.header("x-request-id") || randomUUID();
  const started = performance.now();
  await next();
  c.res.headers.set("x-request-id", id);
  if (quiet && c.res.status < 400) return;
  const user = (c.get("user") as { id?: string } | undefined)?.id;
  const error = errorMessages.get(c.req.raw);
  sink({
    t: new Date().toISOString(),
    stage: env.STAGE,
    id,
    method: c.req.method,
    path,
    status: c.res.status,
    ms: Math.round(performance.now() - started),
    ...(user ? { user } : {}),
    ...(error ? { error: error.slice(0, 200) } : {}),
  });
};

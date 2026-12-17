import type { Hook } from "@hono/zod-openapi";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";

/**
 * Route-group registration for the merged OpenAPI document (see app.ts).
 *
 * This does not change runtime behaviour: `defineRoute` only adds *documentation* schemas for
 * path params (always `z.string()`, matching what `c.req.param()` already accepts), and reuses
 * the exact `@starfield/contracts` schema the handler already calls `.parse()` on for query/body/
 * response. A handler keeps parsing its own input; `newRouter`'s `openApiHook` just makes a
 * request that fails the *added* request-schema validation look exactly like the app's existing
 * `ZodError` branch in `app.onError`, so an invalid request gets the same `{ message, issues }`
 * shape whether the library's validator or the handler's own `.parse()` is what rejects it.
 *
 * A route whose handler does its own tolerant parsing (`safeParse`, a `.catch()` fallback, a
 * bespoke error message) must NOT get a `query`/`body` schema here: that would let the library's
 * validator reject the request before the handler's own, different-shaped error runs. Such
 * routes still get `tags`/`summary`/`response` documentation; only the input schema is skipped.
 */
export const openApiHook: Hook<unknown, never, string, unknown> = (result, c) => {
  if (!result.success) {
    return c.json({ message: "Invalid request", issues: result.error.issues }, 400);
  }
};

/** An `OpenAPIHono` router with the app's validation-error shape wired in. */
export function newRouter<Variables extends object>() {
  return new OpenAPIHono<{ Variables: Variables }>({ defaultHook: openApiHook as never });
}

function paramsSchema(path: string) {
  const names = [...path.matchAll(/:([^/]+)/g)].map((m) => m[1] as string);
  if (names.length === 0) return undefined;
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const name of names) shape[name] = z.string();
  return z.object(shape);
}

function toOpenApiPath(path: string) {
  return path.replaceAll(/:([^/]+)/g, "{$1}");
}

export type RouteTag =
  | "workspace"
  | "projects"
  | "jobs"
  | "runs"
  | "quality"
  | "models"
  | "metrics"
  | "agents"
  | "github"
  | "runner"
  | "billing"
  | "auth"
  | "internal"
  /** Support-console routes under `/api/staff/*`; staff token only, never in the public API docs. */
  | "staff"
  | "system";

interface ExtraResponse {
  description: string;
  schema?: z.ZodTypeAny;
}

export interface RouteOptions {
  tags: RouteTag[];
  summary: string;
  /** The route guard(s) already passed as extra handlers to `.get`/`.post`/... */
  // biome-ignore lint/suspicious/noExplicitAny: guard middleware is typed per-route-file; see the file header.
  guard?: MiddlewareHandler<any> | readonly MiddlewareHandler<any>[];
  query?: z.ZodTypeAny;
  body?: z.ZodTypeAny;
  /** The contract the handler's final `X.parse(...)` returns, if any. */
  response?: z.ZodTypeAny;
  responseDescription?: string;
  /** Status code of the success response documented in `response`. Defaults to 200. */
  status?: number;
  /** Runner-protocol and internal (staff/support-console) routes: excluded from the public API docs. */
  internal?: boolean;
  extraResponses?: Record<number, ExtraResponse>;
}

/**
 * Builds the `createRoute()` config for one route already registered elsewhere with
 * `.get(path, ...guard, handler)` (or post/put/patch/delete). Pass the result to `.openapi()`
 * on an `OpenAPIHono` from `newRouter`, with the same handler.
 */
export function defineRoute(
  method: "get" | "post" | "put" | "patch" | "delete",
  path: string,
  opts: RouteOptions,
) {
  const responses: Record<number, unknown> = {
    [opts.status ?? 200]: {
      description: opts.responseDescription ?? "OK",
      content: opts.response
        ? { "application/json": { schema: opts.response } }
        : { "application/json": { schema: z.unknown() } },
    },
  };
  if (opts.extraResponses) {
    for (const [code, r] of Object.entries(opts.extraResponses)) {
      responses[Number(code)] = {
        description: r.description,
        content: r.schema ? { "application/json": { schema: r.schema } } : undefined,
      };
    }
  }
  return createRoute({
    method,
    path: toOpenApiPath(path),
    tags: opts.tags,
    summary: opts.summary,
    ...(opts.internal ? { "x-internal": true } : {}),
    // createRoute()'s strict generic inference is not worth fighting for a route registered
    // elsewhere with its own (already-typed) guard and its own contract `.parse()` calls.
    // biome-ignore lint/suspicious/noExplicitAny: see the file header.
    middleware: opts.guard as any,
    request: {
      params: paramsSchema(path),
      // biome-ignore lint/suspicious/noExplicitAny: see above.
      query: opts.query as any,
      body: opts.body
        ? // biome-ignore lint/suspicious/noExplicitAny: see above.
          { content: { "application/json": { schema: opts.body as any } } }
        : undefined,
    },
    // biome-ignore lint/suspicious/noExplicitAny: see above.
    responses: responses as any,
    // Cast whole: getting `createRoute`'s generic to line up with the loosely-typed `guard`/
    // `query`/`body`/`responses` above (any handler already validates its own input/output with
    // its contract's `.parse()`) is not worth the type gymnastics — see the file header.
    // biome-ignore lint/suspicious/noExplicitAny: see above.
  }) as any;
}

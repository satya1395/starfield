/**
 * Project API tokens: what an agent presents instead of a session cookie.
 *
 * A token is `sfp_` and 32 random bytes in base64url. It is shown once, when it is created; the
 * database keeps its SHA-256 (`api_tokens.hash`, unique) and the first characters for display.
 * A request is authenticated by looking the hash up on the system pool, the way a run token is,
 * then runs inside `withTenant` for the token's workspace, so everything it reads is fenced by
 * row-level security like a browser request. Revoking deletes the row, so it stops at once.
 */

import { createHash, randomBytes } from "node:crypto";
import { type ProjectTokenScope, tokenScopes } from "@starfield/contracts";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { getDb, getSystemDb, schema, withTenant } from "../db";

export const TOKEN_PREFIX = "sfp_";
/** `last_used_at` is written at most this often per token, not on every request. */
const LAST_USED_EVERY_MS = 60_000;

export const hashApiToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** A new token, the hash to store and the prefix to show. The token itself is never stored. */
export function mintApiToken() {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { token, hash: hashApiToken(token), prefix: `${token.slice(0, 10)}…` };
}

type Project = typeof schema.projects.$inferSelect;
type Workspace = typeof schema.workspaces.$inferSelect;
type Token = typeof schema.apiTokens.$inferSelect;
export type TokenVars = { token: Token; project: Project; workspace: Workspace };

/** Why a bearer was refused, as an HTTP status and a sentence that names no token. */
export type Refusal = { status: 401 | 403; message: string };

/**
 * The project token a request carries, checked for `scope`, or why it is refused. Runs on the
 * system pool: the tenant is not known until the token row is read.
 */
export async function tokenFor(
  authorization: string | undefined,
  scope: ProjectTokenScope,
): Promise<{ token: Token; project: Project; workspace: Workspace } | Refusal> {
  const raw = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (!raw.startsWith(TOKEN_PREFIX))
    return { status: 401, message: "A project API token is required" };
  const [row] = await getSystemDb()
    .select({ token: schema.apiTokens, project: schema.projects, workspace: schema.workspaces })
    .from(schema.apiTokens)
    .innerJoin(schema.projects, eq(schema.projects.id, schema.apiTokens.projectId))
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.apiTokens.workspaceId))
    .where(eq(schema.apiTokens.hash, hashApiToken(raw)))
    .limit(1);
  if (!row || (row.token.expiresAt && row.token.expiresAt.getTime() <= Date.now()))
    return { status: 401, message: "This token is not valid; it may have been revoked or expired" };
  if (!tokenScopes(row.token.scope).includes(scope))
    return { status: 403, message: `This token does not have the ${scope} scope` };
  if (row.project.archived) return { status: 403, message: "This project is archived" };
  return row;
}

/**
 * Guards a route with a project token of `scope`: sets `token`, `project` and `workspace`.
 * `refuse` shapes the error response (the MCP route answers with a `WWW-Authenticate` header).
 *
 * It opens no tenant scope for the route, unlike `requireWorkspace`: a scope is a transaction that
 * holds a connection, and `metric_sql` waits for the compiler. The route must read and write inside
 * `withTenant(workspace.id, …)` itself; outside it, queries run as the owner, without RLS.
 */
export const requireApiToken =
  (
    scope: ProjectTokenScope,
    refuse: (c: Context, r: Refusal) => Response,
  ): MiddlewareHandler<{ Variables: TokenVars }> =>
  async (c, next) => {
    const found = await tokenFor(c.req.header("authorization"), scope);
    if ("status" in found) return refuse(c, found);
    c.set("token", found.token);
    c.set("project", found.project);
    c.set("workspace", found.workspace);
    // In its own short transaction, committed before the request's work starts: the row lock it
    // takes must not be held while a slow read runs, or other calls and a revoke would wait on it.
    await withTenant(found.workspace.id, async () => {
      const now = new Date();
      await getDb()
        .update(schema.apiTokens)
        .set({ lastUsedAt: now })
        .where(
          and(
            eq(schema.apiTokens.id, found.token.id),
            eq(schema.apiTokens.workspaceId, found.workspace.id),
            or(
              isNull(schema.apiTokens.lastUsedAt),
              lt(schema.apiTokens.lastUsedAt, new Date(now.getTime() - LAST_USED_EVERY_MS)),
            ),
          ),
        );
    });
    await next();
  };

import { AsyncLocalStorage } from "node:async_hooks";
import { createDb, type Database, schema } from "@starfield/db";
import { sql } from "drizzle-orm";
import { env } from "./env";

/**
 * Two pools, one per database role (docs/SECURITY.md):
 * - the system pool connects as the owner and is used only outside a tenant scope: claim,
 *   session lookup, the scheduler's scan, loading a row to learn which tenant it belongs to;
 * - the app pool connects as `starfield_app`, which row-level security applies to, and is used
 *   for everything inside `withTenant`.
 * Until DB_APP_URL is set (rollout step 2) both are the owner connection and RLS is not yet
 * enforced; the seam and the tests are already in place.
 */
let system: Database | undefined;
let app: Database | undefined;

interface TenantScope {
  workspaceId: string;
  db: Database;
  afterCommit: (() => void)[];
}
const scope = new AsyncLocalStorage<TenantScope>();

/** The current tenant transaction when inside `withTenant`, otherwise the system pool. */
export function getDb(): Database {
  const s = scope.getStore();
  if (s) return s.db;
  system ??= createDb(env.DATABASE_URL);
  return system;
}

function appDb(): Database {
  app ??= env.DB_APP_URL ? createDb(env.DB_APP_URL, { max: 20 }) : getSystemDb();
  return app;
}

/** The owner pool, explicitly. Every use is one of the paths listed in docs/SECURITY.md. */
export function getSystemDb(): Database {
  system ??= createDb(env.DATABASE_URL);
  return system;
}

/**
 * Runs `fn` in one transaction on the app pool with `app.workspace_id` set for its duration,
 * so every query inside it is fenced to that workspace by the database itself. Nested calls
 * for the same workspace reuse the scope; a different workspace is a programming error.
 */
export async function withTenant<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
  const current = scope.getStore();
  if (current) {
    if (current.workspaceId !== workspaceId)
      throw new Error("withTenant: nested scope for a different workspace");
    return fn();
  }
  const hooks: (() => void)[] = [];
  const result = await appDb().transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
    return scope.run({ db: tx, afterCommit: hooks, workspaceId }, fn);
  });
  for (const hook of hooks) hook();
  return result;
}

/**
 * Runs `fn` with no tenant scope, so a `withTenant` inside it opens a *fresh* transaction
 * instead of joining the caller's. Only the log stream needs it: an SSE response body
 * is written after the handler returned, so the request's transaction is already committed and
 * anything the stream still wants to read must open its own, per poll, like the background loops.
 */
export function outsideTenant<T>(fn: () => T): T {
  return scope.exit(fn);
}

/**
 * Defers a side effect until the surrounding tenant transaction has committed (launching a
 * runner, evaluating alerts); outside a scope it runs immediately.
 */
export function afterCommit(fn: () => void): void {
  const s = scope.getStore();
  if (s) s.afterCommit.push(fn);
  else fn();
}

/** The workspace the current scope is fenced to, if any (for assertions and logging). */
export function currentWorkspaceId(): string | null {
  return scope.getStore()?.workspaceId ?? null;
}

export { schema };

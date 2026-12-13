import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import * as schema from "./schema";

/** A pool-backed database or a transaction on one: query code is written against this type. */
export type Database = PgDatabase<NodePgQueryResultHKT, typeof schema>;

export function createDb(connectionString = process.env.DATABASE_URL, opts: { max?: number } = {}) {
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  // Works for local Docker, Neon (append ?sslmode=require) and Aurora alike.
  const remote = !/localhost|127\.0\.0\.1/.test(connectionString);
  const pool = new Pool({
    connectionString,
    max: opts.max ?? 10,
    ssl: remote ? { rejectUnauthorized: true } : undefined,
  });
  return drizzle(pool, { schema });
}

/** One `select 1` on a fresh connection; throws with the driver's message when it cannot connect. */
export async function probeDb(connectionString: string, timeoutMs = 20_000): Promise<void> {
  const remote = !/localhost|127\.0\.0\.1/.test(connectionString);
  const pool = new Pool({
    connectionString,
    max: 1,
    ssl: remote ? { rejectUnauthorized: true } : undefined,
    connectionTimeoutMillis: timeoutMs,
  });
  try {
    await pool.query("select 1");
  } finally {
    await pool.end();
  }
}

/**
 * The pool behind a database made by `createDb`. Only for code that must pin work to one
 * connection (advisory locks); a transaction handle has no pool and throws here.
 */
export function poolOf(db: Database): Pool {
  const pool = (db as unknown as { $client?: unknown }).$client;
  if (!pool || typeof (pool as Pool).connect !== "function")
    throw new Error("poolOf: not a pool-backed database (a transaction handle has no pool)");
  return pool as Pool;
}

/**
 * Runs `fn` while holding `pg_try_advisory_lock(hashtext(key))` on ONE checked-out connection,
 * and releases it on that same connection. A session advisory lock belongs to a connection, so
 * taking and releasing one through a pool (two `execute` calls that may land on different
 * connections) leaks the lock until the pool happens to close that connection — which is how the
 * scheduler used to stop ticking. Returns false when another session holds the lock, in
 * which case `fn` never runs. An error from `fn` releases the lock and then propagates.
 */
export async function withAdvisoryLock(
  db: Database,
  key: string,
  fn: () => Promise<void>,
): Promise<boolean> {
  const client = await poolOf(db).connect();
  let broken: Error | undefined;
  try {
    const got = await client.query<{ ok: boolean }>(
      "select pg_try_advisory_lock(hashtext($1)) as ok",
      [key],
    );
    if (!got.rows[0]?.ok) return false;
    try {
      await fn();
    } finally {
      // An unlock that fails would send a connection still holding the lock back to the pool, so
      // that connection is destroyed instead: closing it drops the lock server-side.
      await client.query("select pg_advisory_unlock(hashtext($1))", [key]).catch((e: unknown) => {
        broken = e instanceof Error ? e : new Error(String(e));
      });
    }
    return true;
  } finally {
    client.release(broken);
  }
}

export { schema };

import { randomBytes } from "node:crypto";
import { createDb } from "@starfield/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { afterCommit, getSystemDb, withTenant } from "./db";

/**
 * Row-level security (docs/SECURITY.md) against TEST_DATABASE_URL. The owner connection creates a
 * second workspace and gives `starfield_app` a login; queries on the app role must then see only
 * the workspace named in `app.workspace_id`, and nothing at all when it is unset.
 */
const url = process.env.DATABASE_URL ?? "";
// Neon's control plane rejects weak passwords, so mint one per run.
const appPassword = `Rls-${randomBytes(12).toString("hex")}-Aa1`;
const appUrl = url.replace(/\/\/[^@]+@/, `//starfield_app:${encodeURIComponent(appPassword)}@`);
let reachable = false;
let a = "";
let b = "";

beforeAll(async () => {
  try {
    const db = getSystemDb();
    await db.execute(sql`select 1`);
    reachable = true;
    await db.execute(sql.raw(`alter role starfield_app login password '${appPassword}'`));
    const rows = await db.execute<{ id: string }>(
      sql`insert into workspaces (slug, name) values ('rls-a', 'RLS A'), ('rls-b', 'RLS B')
          on conflict (slug) do update set name = excluded.name returning id`,
    );
    [a, b] = rows.rows.map((r) => r.id) as [string, string];
    await db.execute(
      sql`insert into audit_events (workspace_id, actor_label, tag, text)
          values (${a}, 'test', 'rls.probe', 'a'), (${b}, 'test', 'rls.probe', 'b')`,
    );
  } catch (e) {
    // A configured test database must work; only an unconfigured one may skip.
    if (process.env.TEST_DATABASE_URL) throw e;
    reachable = false;
  }
});

afterAll(async () => {
  if (!reachable) return;
  await getSystemDb().execute(sql`delete from workspaces where slug in ('rls-a', 'rls-b')`);
});

describe("row-level security", () => {
  it("fences the app role to the workspace in app.workspace_id", async (ctx) => {
    if (!reachable) return ctx.skip();
    const app = createDb(appUrl, { max: 2 });
    const seen = await app.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.workspace_id', ${a}, true)`);
      const events = await tx.execute<{ workspace_id: string }>(
        sql`select workspace_id from audit_events where tag = 'rls.probe'`,
      );
      const ws = await tx.execute<{ slug: string }>(sql`select slug from workspaces`);
      // An update aimed straight at B's row touches nothing.
      const touched = await tx.execute(
        sql`update audit_events set text = 'x' where workspace_id = ${b} and tag = 'rls.probe'`,
      );
      return { events: events.rows, ws: ws.rows, touched: touched.rowCount ?? 0 };
    });
    expect(seen.events.map((e) => e.workspace_id)).toEqual([a]);
    expect(seen.ws.map((w) => w.slug)).toEqual(["rls-a"]);
    expect(seen.touched).toBe(0);
  });

  it("fails closed when no tenant is set", async (ctx) => {
    if (!reachable) return ctx.skip();
    const app = createDb(appUrl, { max: 2 });
    const runs = await app.execute<{ n: number }>(sql`select count(*)::int as n from runs`);
    expect(runs.rows[0]?.n).toBe(0);
    const ws = await app.execute<{ w: number }>(sql`select count(*)::int as w from workspaces`);
    expect(ws.rows[0]?.w).toBe(0);
    // An empty setting is treated like no setting, not as a cast error.
    const empty = await app.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.workspace_id', '', true)`);
      return (await tx.execute<{ n: number }>(sql`select count(*)::int as n from projects`)).rows[0]
        ?.n;
    });
    expect(empty).toBe(0);
  });

  it("withTenant scopes getDb() and defers afterCommit hooks", async (ctx) => {
    if (!reachable) return ctx.skip();
    const order: string[] = [];
    await withTenant(a, async () => {
      afterCommit(() => order.push("hook"));
      order.push("body");
    });
    expect(order).toEqual(["body", "hook"]);
    await expect(withTenant(a, () => withTenant(b, async () => undefined))).rejects.toThrow(
      /different workspace/,
    );
  });
});

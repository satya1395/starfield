import {
  StaffExtendTrial,
  StaffWorkspaceDetail,
  StaffWorkspaceList,
  WorkspaceOverrides,
  WorkspaceOverridesPatch,
} from "@starfield/contracts";
import { eq, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import { getSystemDb, schema } from "../db";
import { env } from "../env";
import { badRequest, notFound, unauthorized } from "../lib/http";
import { defineRoute, newRouter } from "../lib/openapi";
import { overridesOf, planKindOf, planOf, trialEnd } from "../lib/plan";
import { sameToken } from "./runner";

/**
 * Staff routes. The knobs support needs so that raising one workspace's trial
 * limit is a row in `workspaces.overrides` rather than a code change, CI and two deploys.
 *
 * **Authentication is the bearer `STAFF_API_TOKEN` and nothing else.** No session cookie opens
 * these routes: `requireStaff` reads the `authorization` header only, never `c.req.cookie`, and
 * there is no `requireUser` anywhere in this file, so a signed-in user — owner, admin, or
 * ours — gets the same 401 as a stranger. Unset, the token **closes** the surface: every route
 * answers 404, so a stage without the secret does not admit that `/api/staff/*` exists at all.
 *
 * **These routes run on the owner/system pool on purpose.** They are cross-tenant by nature: a
 * support console lists every workspace, and there is no one workspace to fence the request to,
 * so nothing here goes through `withTenant` and RLS does not apply. That is the one deliberate
 * exception to the rule in docs/SECURITY.md §4 — which lists it — and it is why every response is
 * built field by field and parsed against its contract, never a row passed through. Nothing here reads `connections`, `channels`, `sessions`, `invites` or
 * any `*_token_hash` column, and no response carries a secret ARN, a credential, a warehouse
 * identifier or a single row of a workspace's data.
 *
 * Every mutation writes an `audit_events` row for the workspace it touched, with the actor label
 * "starfield staff", so a workspace's own audit trail shows what support did to their workspace.
 */

/** The label every staff-written audit row carries; workspace admins see it in their audit trail. */
export const STAFF_ACTOR = "starfield staff";

type WorkspaceRow = typeof schema.workspaces.$inferSelect;
type StaffEnv = { Variables: Record<string, never> };

/**
 * Bearer `STAFF_API_TOKEN`, compared in constant time with `sameToken` (which refuses an empty
 * secret, so an unset token can never match). An unset token is not "open": it is 404 for the
 * whole surface, checked before anything else.
 */
export const requireStaff: MiddlewareHandler<StaffEnv> = async (c, next) => {
  if (!env.STAFF_API_TOKEN) throw notFound("Not found");
  const header = c.req.header("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!sameToken(presented, env.STAFF_API_TOKEN)) throw unauthorized("Staff token rejected");
  await next();
};

/** Loads the workspace a `:slug` names, on the owner pool; 404 when there is none. */
async function workspaceBySlug(slug: string): Promise<WorkspaceRow> {
  const [ws] = await getSystemDb()
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, slug))
    .limit(1);
  if (!ws) throw notFound(`No workspace with slug ${slug}`);
  return ws;
}

interface Counts {
  [key: string]: unknown;
  minutes_this_month: number;
  projects: number;
  members: number;
  last_run_at: Date | null;
  owner_email: string | null;
  github: string | null;
}

/**
 * The per-workspace numbers the list and the detail both show, in one query per workspace id
 * set. Deliberately narrow: counts, one timestamp, the owner's email and the install state.
 */
async function countsFor(ids: string[]): Promise<Map<string, Counts>> {
  if (ids.length === 0) return new Map();
  const { rows } = await getSystemDb().execute<Counts & { id: string }>(sql`
    select w.id,
      (select coalesce(sum(u.minutes), 0) from usage_records u
        where u.workspace_id = w.id
          and u.created_at >= date_trunc('month', now()))::int as minutes_this_month,
      (select count(*) from projects p where p.workspace_id = w.id and not p.sample)::int as projects,
      (select count(*) from memberships m
        where m.workspace_id = w.id and m.deprovisioned_at is null)::int as members,
      (select max(r.created_at) from runs r where r.workspace_id = w.id) as last_run_at,
      (select us.email from memberships m join users us on us.id = m.user_id
        where m.workspace_id = w.id and m.role = 'owner' and m.deprovisioned_at is null
        order by m.created_at asc limit 1) as owner_email,
      (select case when gi.suspended_at is null then 'live' else 'suspended' end
        from github_installations gi where gi.workspace_id = w.id
        order by gi.created_at asc limit 1) as github
    from workspaces w
    where w.id in (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
  return new Map(rows.map((r) => [r.id, r]));
}

const iso = (d: Date | string | null | undefined) =>
  d === null || d === undefined ? null : new Date(d).toISOString();

/** The list row. `planOf` is not called here: a list of 50 workspaces is not 50 usage queries. */
function summaryOf(ws: WorkspaceRow, counts: Counts | undefined, now: Date) {
  const kind = planKindOf(ws);
  const ends = trialEnd(ws);
  return {
    slug: ws.slug,
    name: ws.name,
    plan: kind,
    trialDaysLeft:
      kind === "trial"
        ? Math.max(0, Math.ceil((ends.getTime() - now.getTime()) / 86_400_000))
        : null,
    minutesThisMonth: counts?.minutes_this_month ?? 0,
    projects: counts?.projects ?? 0,
    lastRunAt: iso(counts?.last_run_at ?? null),
    ownerEmail: counts?.owner_email ?? null,
    github: (counts?.github ?? "none") as "none" | "live" | "suspended",
    hasOverrides: Object.keys(overridesOf(ws)).length > 0,
    runsPaused: overridesOf(ws).runsPaused === true,
  };
}

const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  /** Case-insensitive substring of the slug or the name. */
  q: z.string().trim().max(200).optional(),
});

/**
 * Applies a merge patch to the stored overrides: a key set to `null` is removed, an absent key
 * is left alone, anything else replaces. The result is validated against `WorkspaceOverrides`
 * before it is written, so the column can only ever hold a shape `planOf` understands.
 */
export function mergeOverrides(
  current: WorkspaceOverrides,
  patch: z.infer<typeof WorkspaceOverridesPatch>,
): WorkspaceOverrides {
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  const parsed = WorkspaceOverrides.safeParse(next);
  if (!parsed.success)
    throw badRequest(`Overrides are not valid: ${parsed.error.issues[0]?.message}`);
  return parsed.data;
}

/**
 * Changes one workspace's overrides and writes the line its audit trail gets, or neither. The
 * workspace is locked and read inside the transaction, so two changes at once both survive: a
 * patch that started earlier cannot put back the overrides from before a pause. An empty result
 * is stored as SQL NULL, not `{}`. Owner pool: there is no tenant scope here.
 */
async function changeOverrides(
  slug: string,
  decide: (ws: WorkspaceRow) => {
    patch: z.infer<typeof WorkspaceOverridesPatch>;
    audit: string;
  },
) {
  const saved = await getSystemDb().transaction(async (tx) => {
    const [ws] = await tx
      .select()
      .from(schema.workspaces)
      .where(eq(schema.workspaces.slug, slug))
      .limit(1)
      .for("no key update");
    if (!ws) throw notFound(`No workspace with slug ${slug}`);
    const { patch, audit } = decide(ws);
    const next = mergeOverrides(overridesOf(ws), patch);
    const [row] = await tx
      .update(schema.workspaces)
      .set({ overrides: Object.keys(next).length === 0 ? null : next, updatedAt: new Date() })
      .where(eq(schema.workspaces.id, ws.id))
      .returning();
    await tx.insert(schema.auditEvents).values({
      workspaceId: ws.id,
      actorUserId: null,
      actorLabel: STAFF_ACTOR,
      tag: "SUPPORT",
      text: audit,
      projectSlug: "workspace",
      source: "staff",
    });
    return row as WorkspaceRow;
  });
  return detailOf(saved);
}

/** The detail body: the list row, the raw overrides, and what `planOf` answers right now. */
async function detailOf(ws: WorkspaceRow) {
  const counts = (await countsFor([ws.id])).get(ws.id);
  return StaffWorkspaceDetail.parse({
    ...summaryOf(ws, counts, new Date()),
    createdAt: ws.createdAt.toISOString(),
    trialEndsAt: iso(ws.trialEndsAt),
    overrides: overridesOf(ws),
    effective: await planOf(ws),
    members: counts?.members ?? 0,
  });
}

export const staffRoutes = newRouter<StaffEnv["Variables"]>()
  .openapi(
    defineRoute("get", "/api/staff/workspaces", {
      tags: ["staff"],
      summary: "List workspaces for the support console (staff token only)",
      internal: true,
      guard: requireStaff,
      query: ListQuery,
      response: StaffWorkspaceList,
    }),
    async (c) => {
      const { page, pageSize, q } = ListQuery.parse(c.req.query());
      const db = getSystemDb();
      const like = q ? `%${q.toLowerCase()}%` : null;
      const where = like ? sql`where lower(slug) like ${like} or lower(name) like ${like}` : sql``;
      const { rows: totals } = await db.execute<{ total: number }>(
        sql`select count(*)::int as total from workspaces ${where}`,
      );
      const rows = await db
        .select()
        .from(schema.workspaces)
        .where(
          like
            ? sql`lower(${schema.workspaces.slug}) like ${like} or lower(${schema.workspaces.name}) like ${like}`
            : undefined,
        )
        .orderBy(schema.workspaces.createdAt)
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      const counts = await countsFor(rows.map((r) => r.id));
      const now = new Date();
      return c.json(
        StaffWorkspaceList.parse({
          workspaces: rows.map((ws) => summaryOf(ws, counts.get(ws.id), now)),
          page,
          pageSize,
          total: totals[0]?.total ?? 0,
        }),
      );
    },
  )
  .openapi(
    defineRoute("get", "/api/staff/workspaces/:slug", {
      tags: ["staff"],
      summary: "One workspace with its overrides and the limits in force (staff token only)",
      internal: true,
      guard: requireStaff,
      response: StaffWorkspaceDetail,
    }),
    async (c) => {
      const ws = await workspaceBySlug(c.req.param("slug") ?? "");
      return c.json(await detailOf(ws));
    },
  )
  .openapi(
    defineRoute("patch", "/api/staff/workspaces/:slug/overrides", {
      tags: ["staff"],
      summary: "Merge-patch a workspace's support overrides (staff token only)",
      internal: true,
      guard: requireStaff,
      body: WorkspaceOverridesPatch,
      response: StaffWorkspaceDetail,
    }),
    async (c) => {
      const patch = WorkspaceOverridesPatch.parse(await c.req.json());
      const changed = Object.keys(patch);
      const audit =
        changed.length === 0
          ? "Support reviewed the workspace overrides (no change)"
          : `Support changed workspace overrides: ${changed.join(", ")}`;
      return c.json(await changeOverrides(c.req.param("slug") ?? "", () => ({ patch, audit })));
    },
  )
  .openapi(
    defineRoute("post", "/api/staff/workspaces/:slug/extend-trial", {
      tags: ["staff"],
      summary: "Move a workspace's trial end by N days (staff token only)",
      internal: true,
      guard: requireStaff,
      body: StaffExtendTrial,
      response: StaffWorkspaceDetail,
    }),
    async (c) => {
      const { days } = StaffExtendTrial.parse(await c.req.json());
      const detail = await changeOverrides(c.req.param("slug") ?? "", (ws) => {
        // From the *effective* end, so extending twice adds up and an earlier override is kept.
        const ends = new Date(trialEnd(ws).getTime() + days * 86_400_000).toISOString();
        return {
          patch: { trialEndsAt: ends },
          audit: `Support ${days < 0 ? "shortened" : "extended"} the trial by ${Math.abs(days)} day${
            Math.abs(days) === 1 ? "" : "s"
          }, to ${ends}`,
        };
      });
      return c.json(detail);
    },
  )
  .openapi(
    defineRoute("post", "/api/staff/workspaces/:slug/pause-runs", {
      tags: ["staff"],
      summary: "Stop every run path for a workspace (staff token only)",
      internal: true,
      guard: requireStaff,
      response: StaffWorkspaceDetail,
    }),
    async (c) => {
      const detail = await changeOverrides(c.req.param("slug") ?? "", () => ({
        patch: { runsPaused: true },
        audit: "Support paused runs for this workspace",
      }));
      return c.json(detail);
    },
  )
  .openapi(
    defineRoute("post", "/api/staff/workspaces/:slug/resume-runs", {
      tags: ["staff"],
      summary: "Let a paused workspace run again (staff token only)",
      internal: true,
      guard: requireStaff,
      response: StaffWorkspaceDetail,
    }),
    async (c) => {
      const detail = await changeOverrides(c.req.param("slug") ?? "", () => ({
        // `null` removes the key rather than storing `false`: no override is the plain state.
        patch: { runsPaused: null },
        audit: "Support resumed runs for this workspace",
      }));
      return c.json(detail);
    },
  );

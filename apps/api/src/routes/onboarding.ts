import { randomBytes } from "node:crypto";
import {
  InviteAccepted,
  InviteDetail,
  type InviteState,
  isPublicEmailDomain,
  PendingInvite,
  SlugAvailability,
  TRIAL_LIMITS,
  WorkspaceCreated,
  WorkspaceCreateInput,
} from "@starfield/contracts";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { currentUser } from "../auth/session";
import { getDb, getSystemDb, schema, withTenant } from "../db";
import { env } from "../env";
import { type AppContext, initialsOf, requireUser } from "../lib/context";
import { badRequest, notFound } from "../lib/http";
import { defineRoute, newRouter } from "../lib/openapi";
import { ago, dayLabel } from "../lib/time";

type Vars = AppContext["var"];

/**
 * The front door: creating a workspace and accepting an invitation. Everything here runs
 * *before* a tenant is known — the caller is a signed-in user who is not yet a member of the
 * workspace in question — so these handlers use `getSystemDb()` (the owner pool) for the
 * lookups, exactly as docs/SECURITY.md ("Row-level security", section 4) allows for "session lookup, WorkOS callback,
 * invites". Once a workspace id is in hand, every write goes through `withTenant`, so the
 * database fences the rows we create just as it does for the rest of the API.
 */

/** Slugs the router owns, so a workspace can never shadow a route. */
const RESERVED = new Set(["new", "sign-in", "invite", "api", "w", "slug-available", "workspaces"]);

/** Created with every workspace (migration 0015 backfilled it for older ones). */
export const DEFAULT_TEAM = { slug: "data-team", name: "Data team" } as const;

/** The url-safe secret in an invitation link. 32 bytes of randomness, never derived from data. */
export const newInviteToken = () => randomBytes(24).toString("base64url");

const roleWords: Record<string, string> = {
  owner: "full control, including billing and removing the workspace",
  admin: "manage members, connections and workspace settings",
  member: "work in the projects you are given access to",
  service: "automation only; this identity does not sign in",
};

const projectCount = (n: number) => (n === 0 ? "" : `${n} project${n === 1 ? "" : "s"}`);

/** "expires in 6 days" / "expires today" / "expired". */
function expiryWords(expiresAt: Date, now = new Date()) {
  const ms = expiresAt.getTime() - now.getTime();
  if (ms <= 0) return "expired";
  const days = Math.floor(ms / 86_400_000);
  if (days === 0) return "expires today";
  return `expires in ${days} day${days === 1 ? "" : "s"}`;
}

/** `signedInAs` is empty for a visitor who has not signed in yet: nothing to mismatch against. */
function inviteState(
  invite: typeof schema.invites.$inferSelect,
  signedInAs: string,
  now = new Date(),
): InviteState {
  if (invite.declinedAt) return "declined";
  if (invite.acceptedAt) return "accepted";
  if (invite.expiresAt.getTime() <= now.getTime()) return "expired";
  if (signedInAs && invite.email.toLowerCase() !== signedInAs.toLowerCase()) return "mismatch";
  return "ok";
}

export const onboardingRoutes = newRouter<Vars>()
  /** Invitations waiting for the signed-in address, across every workspace. Pre-tenant. */
  .openapi(
    defineRoute("get", "/api/me/invites", {
      tags: ["workspace"],
      summary: "List pending invitations for the signed-in address",
      guard: requireUser,
      response: z.array(PendingInvite),
    }),
    async (c) => {
      const user = c.get("user");
      const db = getSystemDb();
      const rows = await db
        .select({ i: schema.invites, ws: schema.workspaces, inviter: schema.users })
        .from(schema.invites)
        .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.invites.workspaceId))
        .leftJoin(schema.users, eq(schema.users.id, schema.invites.invitedBy))
        .where(
          and(
            eq(schema.invites.email, user.email),
            isNull(schema.invites.acceptedAt),
            isNull(schema.invites.declinedAt),
            gt(schema.invites.expiresAt, sql`now()`),
          ),
        );
      const now = new Date();
      return c.json(
        z.array(PendingInvite).parse(
          rows
            .filter(({ i }) => i.expiresAt.getTime() > now.getTime())
            .map(({ i, ws, inviter }) => ({
              token: i.token,
              workspaceName: ws.name,
              workspaceInitials: initialsOf(ws.name),
              inviterName: inviter?.name ?? "Someone",
              role: i.role,
              projects: projectCount(i.grants.length),
              expires: expiryWords(i.expiresAt, now),
            })),
        ),
      );
    },
  )

  /**
   * The invitation screen's read model, and the banner the sign-in screen shows. The token is
   * the only credential — the caller need not be signed in yet — so this is the one place that
   * reads an invite row for a workspace the caller may not belong to: owner pool, one row by
   * unique token, and only the fields those two screens render leave the API.
   */
  .openapi(
    defineRoute("get", "/api/invites/:token", {
      tags: ["workspace"],
      summary: "Get an invitation's detail by its token",
      response: InviteDetail,
    }),
    async (c) => {
      const user = await currentUser(c);
      const db = getSystemDb();
      const [row] = await db
        .select({ i: schema.invites, ws: schema.workspaces, inviter: schema.users })
        .from(schema.invites)
        .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.invites.workspaceId))
        .leftJoin(schema.users, eq(schema.users.id, schema.invites.invitedBy))
        .where(eq(schema.invites.token, c.req.param("token") as string))
        .limit(1);
      if (!row) throw notFound("This invitation link is not valid.");
      const { i, ws, inviter } = row;
      const grantIds = i.grants.map((g) => g.projectId);
      const projects = grantIds.length
        ? await db
            .select({ id: schema.projects.id, slug: schema.projects.slug })
            .from(schema.projects)
            .where(inArray(schema.projects.id, grantIds))
        : [];
      const slugOf = new Map(projects.map((p) => [p.id, p.slug]));
      return c.json(
        InviteDetail.parse({
          token: i.token,
          state: inviteState(i, user?.email ?? ""),
          workspace: { name: ws.name, slug: ws.slug },
          inviter: {
            name: inviter?.name ?? "Someone",
            email: inviter?.email ?? "",
            initials: initialsOf(inviter?.name ?? "?"),
          },
          sent: ago(i.createdAt),
          expiresOn: dayLabel(i.expiresAt),
          role: i.role,
          roleDescription: roleWords[i.role] ?? "",
          projects: i.grants
            .map((g) => ({ slug: slugOf.get(g.projectId) ?? "", role: g.role }))
            .filter((p) => p.slug),
          email: i.email,
          signedInAs: user?.email ?? "",
        }),
      );
    },
  )

  /**
   * Accept: membership + the project grants the invitation carries, then the invite is marked
   * accepted so the link stops working. The workspace is known by now, so the writes run inside
   * `withTenant` and row-level security fences them.
   */
  .openapi(
    defineRoute("post", "/api/invites/:token/accept", {
      tags: ["workspace"],
      summary: "Accept an invitation",
      guard: requireUser,
      response: InviteAccepted,
    }),
    async (c) => {
      const user = c.get("user");
      const [invite] = await getSystemDb()
        .select()
        .from(schema.invites)
        .where(eq(schema.invites.token, c.req.param("token") as string))
        .limit(1);
      if (!invite) throw notFound("This invitation link is not valid.");
      const state = inviteState(invite, user.email);
      if (state !== "ok")
        throw badRequest(
          state === "expired"
            ? "This invitation has expired. Ask for a new one."
            : state === "accepted"
              ? "This invitation was already used."
              : `This invitation was sent to ${invite.email}.`,
        );
      const role = invite.role === "owner" || invite.role === "admin" ? invite.role : "member";
      const projectSlug = await withTenant(invite.workspaceId, async () => {
        const db = getDb();
        await db
          .insert(schema.memberships)
          .values({ workspaceId: invite.workspaceId, userId: user.id, role, identity: "sso" })
          .onConflictDoNothing({
            target: [schema.memberships.workspaceId, schema.memberships.userId],
          });
        if (invite.grants.length) {
          await db.insert(schema.projectGrants).values(
            invite.grants.map((g) => ({
              workspaceId: invite.workspaceId,
              projectId: g.projectId,
              userId: user.id,
              role: g.role,
            })),
          );
        }
        await db
          .update(schema.invites)
          .set({ acceptedAt: new Date() })
          .where(eq(schema.invites.id, invite.id));
        const first = invite.grants[0];
        if (!first) return null;
        const [p] = await db
          .select({ slug: schema.projects.slug })
          .from(schema.projects)
          .where(eq(schema.projects.id, first.projectId))
          .limit(1);
        return p?.slug ?? null;
      });
      const [ws] = await getSystemDb()
        .select({ slug: schema.workspaces.slug })
        .from(schema.workspaces)
        .where(eq(schema.workspaces.id, invite.workspaceId))
        .limit(1);
      return c.json(InviteAccepted.parse({ workspaceSlug: ws?.slug ?? "", projectSlug }));
    },
  )

  /**
   * Decline: the invited address turns the invitation down. Same mismatch rule as accept — only
   * the address the invitation was sent to may act on it. The invite is marked declined so the
   * link reads as declined afterwards (never re-read as expired), and the inviter is told
   * through the same notifications table `request-renewal` uses.
   */
  .openapi(
    defineRoute("post", "/api/invites/:token/decline", {
      tags: ["workspace"],
      summary: "Decline an invitation",
      guard: requireUser,
      responseDescription: "Declined",
    }),
    async (c) => {
      const user = c.get("user");
      const [invite] = await getSystemDb()
        .select()
        .from(schema.invites)
        .where(eq(schema.invites.token, c.req.param("token") as string))
        .limit(1);
      if (!invite) throw notFound("This invitation link is not valid.");
      const state = inviteState(invite, user.email);
      if (state !== "ok")
        throw badRequest(
          state === "expired"
            ? "This invitation has expired. Ask for a new one."
            : state === "accepted"
              ? "This invitation was already used."
              : state === "declined"
                ? "This invitation was already declined."
                : `This invitation was sent to ${invite.email}.`,
        );
      await withTenant(invite.workspaceId, async () => {
        const db = getDb();
        await db
          .update(schema.invites)
          .set({ declinedAt: new Date() })
          .where(eq(schema.invites.id, invite.id));
        if (invite.invitedBy) {
          await db.insert(schema.notifications).values({
            workspaceId: invite.workspaceId,
            userId: invite.invitedBy,
            severity: "info",
            text: `${user.email} declined the invitation you sent to ${invite.email}.`,
            rule: "invite.declined",
            channel: "in-app",
          });
        }
      });
      return c.json({ ok: true });
    },
  )

  /** Expired link: tell the person who sent it, through the notification they already read. */
  .openapi(
    defineRoute("post", "/api/invites/:token/request-renewal", {
      tags: ["workspace"],
      summary: "Ask the inviter for a fresh invitation link",
      guard: requireUser,
      responseDescription: "Renewal requested",
    }),
    async (c) => {
      const user = c.get("user");
      const [invite] = await getSystemDb()
        .select()
        .from(schema.invites)
        .where(eq(schema.invites.token, c.req.param("token") as string))
        .limit(1);
      if (!invite) throw notFound("This invitation link is not valid.");
      if (!invite.invitedBy)
        throw badRequest("Nobody is recorded as the sender of this invitation.");
      const invitedBy = invite.invitedBy;
      await withTenant(invite.workspaceId, async () => {
        await getDb()
          .insert(schema.notifications)
          .values({
            workspaceId: invite.workspaceId,
            userId: invitedBy,
            severity: "info",
            text: `${user.email} asked for a new invitation; the one you sent to ${invite.email} expired.`,
            rule: "invite.renewal",
            channel: "in-app",
          });
      });
      return c.json({ ok: true });
    },
  )

  /**
   * Slug check for the create-workspace form. Registered before the tenant routes so
   * `/api/workspaces/slug-available` is not read as a workspace named "slug-available".
   */
  .openapi(
    defineRoute("get", "/api/workspaces/slug-available", {
      tags: ["workspace"],
      summary: "Check whether a workspace slug is available",
      guard: requireUser,
      response: SlugAvailability,
    }),
    async (c) => {
      const slug = (c.req.query("slug") ?? "").trim().toLowerCase();
      const shape = WorkspaceCreateInput.shape.slug.safeParse(slug);
      if (!shape.success)
        return c.json(
          SlugAvailability.parse({
            slug,
            available: false,
            reason:
              slug.length < 3
                ? "At least 3 characters"
                : "Lower-case letters, numbers and dashes only",
          }),
        );
      if (RESERVED.has(slug))
        return c.json(SlugAvailability.parse({ slug, available: false, reason: "Reserved" }));
      const [taken] = await getSystemDb()
        .select({ id: schema.workspaces.id })
        .from(schema.workspaces)
        .where(eq(schema.workspaces.slug, slug))
        .limit(1);
      return c.json(
        SlugAvailability.parse({
          slug,
          available: !taken,
          reason: taken ? "Already taken" : "",
        }),
      );
    },
  )

  /**
   * Create a workspace. The `workspaces` insert is the one write with no tenant to fence it to
   * (the row *is* the tenant), so it uses the owner pool; the owner membership and the settings
   * row that follow run inside `withTenant` on the workspace just created.
   */
  .openapi(
    defineRoute("post", "/api/workspaces", {
      tags: ["workspace"],
      summary: "Create a workspace",
      guard: requireUser,
      body: WorkspaceCreateInput,
      response: WorkspaceCreated,
      status: 201,
    }),
    async (c) => {
      const user = c.get("user");
      const input = WorkspaceCreateInput.parse(await c.req.json());
      if (RESERVED.has(input.slug)) throw badRequest("That URL is reserved. Pick another.");
      const db = getSystemDb();
      const [taken] = await db
        .select({ id: schema.workspaces.id })
        .from(schema.workspaces)
        .where(eq(schema.workspaces.slug, input.slug))
        .limit(1);
      if (taken) throw badRequest("That URL is already taken. Pick another.");
      const domain = user.email.split("@")[1] ?? "";
      if (input.joinPolicy === "domain" && !domain)
        throw badRequest("Your email has no domain to admit teammates from.");
      if (input.joinPolicy === "domain" && isPublicEmailDomain(domain))
        throw badRequest(
          `Anyone at ${domain} would include people outside your team. Choose "Invited people only".`,
        );
      const [ws] = await db
        .insert(schema.workspaces)
        .values({
          slug: input.slug,
          name: input.name,
          timezone: input.timezone,
          joinPolicy: input.joinPolicy,
          joinDomain: input.joinPolicy === "domain" ? domain : null,
          plan: env.NEW_WORKSPACE_PLAN,
          trialEndsAt:
            env.NEW_WORKSPACE_PLAN === "trial"
              ? new Date(Date.now() + TRIAL_LIMITS.days * 86_400_000)
              : null,
        })
        .returning();
      if (!ws) throw badRequest("Could not create the workspace.");
      await withTenant(ws.id, async () => {
        const tdb = getDb();
        await tdb
          .insert(schema.memberships)
          .values({ workspaceId: ws.id, userId: user.id, role: "owner", identity: "sso" });
        // A project needs an owner team; a new workspace gets one so the first project can be made.
        await tdb.insert(schema.teams).values({
          workspaceId: ws.id,
          slug: DEFAULT_TEAM.slug,
          name: DEFAULT_TEAM.name,
          meta: "Created with the workspace",
        });
        await tdb.insert(schema.workspaceSettings).values({
          workspaceId: ws.id,
          sso: {
            provider: "",
            domains: input.joinPolicy === "domain" ? domain : "",
            requireSso: false,
            scim: false,
            jit: input.joinPolicy === "domain",
          },
          security: {
            session: "24h",
            secrets: "Managed (default)",
            allowlist: "",
            approval: false,
            requireCi: false,
            noOverrides: false,
            rotation: false,
          },
          streams: [],
        });
      });
      return c.json(WorkspaceCreated.parse({ slug: ws.slug, name: ws.name }), 201);
    },
  );

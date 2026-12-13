import { isPublicEmailDomain } from "@starfield/contracts";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb, getSystemDb, schema, withTenant } from "../db";
import { devLoginEnabled, env, workosEnabled } from "../env";
import { badRequest, notFound } from "../lib/http";
import { defineRoute, newRouter } from "../lib/openapi";
import { createSession, destroySession } from "./session";

/**
 * Sign-in: WorkOS AuthKit when configured (hosted login, SSO, MFA, magic links), plus a
 * dev-only password-less login for seeded users so local development never needs WorkOS.
 */

/** `next`/`invite` decoded from the callback's `state`, or empty when there is none to read. */
function parseState(state: string | undefined) {
  let next = "";
  let invite = "";
  if (state) {
    try {
      const parsed = z
        .object({ next: z.string().optional(), invite: z.string().optional() })
        .parse(JSON.parse(Buffer.from(state, "base64url").toString("utf8")));
      // App-relative only: "//host" is protocol-relative and would leave the site.
      if (parsed.next?.startsWith("/") && !parsed.next.startsWith("//")) next = parsed.next;
      if (parsed.invite) invite = parsed.invite;
    } catch {}
  }
  return { next, invite };
}

/** Where the callback sends the browser. `next` must be app-relative; `invite` wins. */
function landing(state: string | undefined) {
  const { next, invite } = parseState(state);
  return `${env.WEB_ORIGIN}${invite ? `/invite/${encodeURIComponent(invite)}` : next || "/"}`;
}

/**
 * Fixed, human sentences for the sign-in screen's "denied" notice — never the identity
 * provider's own query text, which could carry anything. `state` still rides along so a retry
 * from sign-in lands back where the visitor started.
 */
const DENIED_MESSAGES: Record<string, string> = {
  access_denied: "Your identity provider declined the request.",
  login_required: "Your identity provider needs you to sign in there first.",
  consent_required: "Your identity provider needs you to approve the connection first.",
};

function deniedRedirect(state: string | undefined, code: string) {
  const { next, invite } = parseState(state);
  const detail = DENIED_MESSAGES[code] ?? "Your identity provider could not complete the sign-in.";
  const params = new URLSearchParams({ reason: "denied", detail });
  if (next) params.set("next", next);
  if (invite) params.set("invite", invite);
  return `${env.WEB_ORIGIN}/sign-in?${params.toString()}`;
}

/**
 * Domain join (docs/SECURITY.md: the WorkOS callback is a pre-tenant path, owner pool). A workspace
 * whose owner chose "anyone at <domain>" admits a signing-in user with that email domain as a
 * member the first time they arrive; the membership insert itself runs inside `withTenant`.
 */
async function joinByDomain(userId: string, email: string) {
  const domain = email.split("@")[1]?.toLowerCase();
  // Free-mail domains never admit by domain, whatever a workspace row says.
  if (!domain || isPublicEmailDomain(domain)) return;
  const rows = await getSystemDb()
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .leftJoin(
      schema.memberships,
      and(
        eq(schema.memberships.workspaceId, schema.workspaces.id),
        eq(schema.memberships.userId, userId),
      ),
    )
    .where(
      and(
        eq(schema.workspaces.joinPolicy, "domain"),
        eq(schema.workspaces.joinDomain, domain),
        isNull(schema.memberships.id),
      ),
    );
  for (const { id } of rows) {
    await withTenant(id, async () => {
      await getDb()
        .insert(schema.memberships)
        .values({ workspaceId: id, userId, role: "member", identity: "sso" })
        .onConflictDoNothing({
          target: [schema.memberships.workspaceId, schema.memberships.userId],
        });
    });
  }
}

const devLoginBody = z.object({ email: z.string().email() });

export const authRoutes = newRouter()
  .openapi(
    defineRoute("get", "/api/auth/providers", {
      tags: ["auth"],
      summary: "Get which sign-in providers are enabled",
    }),
    (c) => c.json({ workos: workosEnabled, devLogin: devLoginEnabled }),
  )

  .openapi(
    defineRoute("post", "/api/auth/dev-login", {
      tags: ["auth"],
      summary: "Sign in as a seeded user (dev-only, password-less)",
      body: devLoginBody,
    }),
    async (c) => {
      if (!devLoginEnabled) throw notFound();
      const body = devLoginBody.parse(await c.req.json());
      const [user] = await getDb()
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, body.email))
        .limit(1);
      if (!user) throw badRequest("No seeded user with that email. Run pnpm db:seed.");
      await joinByDomain(user.id, user.email);
      await createSession(c, user.id);
      return c.json({ ok: true });
    },
  )

  .openapi(
    defineRoute("get", "/api/auth/login", {
      tags: ["auth"],
      summary: "Start WorkOS AuthKit sign-in",
      responseDescription: "Redirects to WorkOS AuthKit's authorize page",
    }),
    (c) => {
      if (!workosEnabled)
        throw badRequest("WorkOS is not configured. Set WORKOS_CLIENT_ID and WORKOS_API_KEY.");
      const url = new URL("https://api.workos.com/user_management/authorize");
      url.searchParams.set("client_id", env.WORKOS_CLIENT_ID);
      url.searchParams.set("redirect_uri", env.WORKOS_REDIRECT_URI);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("provider", "authkit");
      // "Continue with email" pre-fills AuthKit, which then offers the one-time code or the
      // domain's SSO for that address.
      const loginHint = c.req.query("login_hint");
      if (loginHint) url.searchParams.set("login_hint", loginHint);
      // Carry the destination through the round trip: an invitation link beats `next`.
      const next = c.req.query("next");
      const invite = c.req.query("invite");
      if (next || invite)
        url.searchParams.set(
          "state",
          Buffer.from(JSON.stringify({ next, invite }), "utf8").toString("base64url"),
        );
      return c.redirect(url.toString());
    },
  )

  .openapi(
    defineRoute("get", "/api/auth/callback", {
      tags: ["auth"],
      summary: "WorkOS AuthKit's sign-in redirect target",
      responseDescription: "Redirects to the app after sign-in, or to sign-in with an error",
    }),
    async (c) => {
      if (!workosEnabled) throw badRequest("WorkOS is not configured.");
      const state = c.req.query("state");
      // AuthKit redirects here with `error` when the identity provider refused the sign-in
      // (not assigned, consent withheld, and so on) rather than returning a code at all.
      const errorCode = c.req.query("error");
      if (errorCode) return c.redirect(deniedRedirect(state, errorCode));
      const code = c.req.query("code");
      if (!code) return c.redirect(deniedRedirect(state, ""));
      // Every sign-in (SSO, the one-time email code, social) returns through AuthKit as a plain
      // authorization code, so there is one grant to redeem.
      const res = await fetch("https://api.workos.com/user_management/authenticate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_id: env.WORKOS_CLIENT_ID,
          client_secret: env.WORKOS_API_KEY,
          grant_type: "authorization_code",
          code,
        }),
      });
      if (!res.ok) return c.redirect(deniedRedirect(state, ""));
      const data = (await res.json()) as {
        user: {
          id: string;
          email: string;
          email_verified?: boolean;
          first_name?: string | null;
          last_name?: string | null;
        };
      };
      const name =
        [data.user.first_name, data.user.last_name].filter(Boolean).join(" ") || data.user.email;
      const db = getDb();
      const [user] = await db
        .insert(schema.users)
        .values({ workosUserId: data.user.id, email: data.user.email, name })
        .onConflictDoUpdate({
          target: schema.users.email,
          set: { workosUserId: data.user.id, name },
        })
        .returning();
      if (!user) throw badRequest("Could not create user");
      // Only an address WorkOS has verified may claim membership by its domain.
      if (data.user.email_verified) await joinByDomain(user.id, user.email);
      await createSession(c, user.id);
      return c.redirect(landing(state));
    },
  )

  .openapi(
    defineRoute("post", "/api/auth/logout", {
      tags: ["auth"],
      summary: "Sign out",
    }),
    async (c) => {
      await destroySession(c);
      return c.json({ ok: true });
    },
  );

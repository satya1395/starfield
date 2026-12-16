import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * A channel created in the product never had a `secret_arn`, so Slack and PagerDuty
 * channels could not deliver anything — `deliver()` looked the credential up and found nothing.
 * This file covers the fix end to end on TEST_DATABASE_URL: the create route stores the
 * credential through the same helper connections use and keeps it out of the response, and a
 * Slack channel made that way reaches `fetch` with its webhook URL (the only network call in
 * here is stubbed; nothing dials Slack).
 *
 * `env.ts` reads RUNNER_SECRETS_FILE and SECRETS_PREFIX once at import time, so both are set
 * before `../app` (and with it `../env`) is first loaded: the credential lands in a throwaway
 * JSON file, never a developer's own `.runner-secrets.json`.
 */
let createApp: typeof import("../app").createApp;
let getSystemDb: typeof import("../db").getSystemDb;
let schema: typeof import("../db").schema;
let resolveSecret: typeof import("../lib/secrets").resolveSecret;
let setOutboundForTests: typeof import("../lib/outbound").setOutboundForTests;

const WS = "ch57-workspace";
const OWNER = "ch57+owner@acme.com";
const WEBHOOK = "https://hooks.slack.com/services/T000/B000/test-only";
const ROUTING_KEY = "placeholder-routing-key";
const PREFIX = "starfield/test-ch57";

let secretsDir = "";
let reachable = false;

function session(app: ReturnType<typeof createApp>) {
  const jar: string[] = [];
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await app.request(path, {
      ...init,
      headers: {
        cookie: jar.join("; "),
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
    });
    const set = res.headers.get("set-cookie");
    if (set) jar.push(set.split(";")[0] as string);
    return res;
  };
  return {
    call,
    async signIn(email: string) {
      const res = await call("/api/auth/dev-login", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      if (res.status !== 200) throw new Error(`dev-login ${email} failed: ${res.status}`);
    },
  };
}

let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  secretsDir = mkdtempSync(join(tmpdir(), "starfield-ch57-"));
  process.env.RUNNER_SECRETS_FILE = join(secretsDir, "secrets.json");
  process.env.SECRETS_PREFIX = PREFIX;
  // `env.ts` reads process.env once. When an earlier file in the same worker already loaded it,
  // the values above would be ignored, the reference would carry the default prefix and the
  // credential would land in the real dev secrets file (the flake seen in CI on 2026-09-15).
  // A fresh module registry makes every import below see this file's environment.
  vi.resetModules();
  ({ createApp } = await import("../app"));
  ({ getSystemDb, schema } = await import("../db"));
  ({ resolveSecret } = await import("../lib/secrets"));
  ({ setOutboundForTests } = await import("../lib/outbound"));
  try {
    await getSystemDb().execute("select 1");
    reachable = true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    return;
  }
  app = createApp();
  await getSystemDb()
    .insert(schema.users)
    .values({ email: OWNER, name: "Channel Secrets Owner" })
    .onConflictDoNothing();
  const s = session(app);
  await s.signIn(OWNER);
  // The front door gives the owner membership this file's workspace-admin calls need.
  const made = await s.call("/api/workspaces", {
    method: "POST",
    body: JSON.stringify({
      name: "Channel secrets",
      slug: WS,
      timezone: "UTC",
      joinPolicy: "invite",
    }),
  });
  if (made.status !== 201) throw new Error(`could not create ${WS}: ${made.status}`);
  const db = getSystemDb();
  const [ws] = await db
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, WS))
    .limit(1);
  if (!ws) throw new Error("workspace missing after create");
  // A project to hang the channel-test route (and its delivery row) off.
  await db.insert(schema.projects).values({
    workspaceId: ws.id,
    slug: "ch57-project",
    name: "Channel secrets project",
    repoFullName: "acme/ch57",
    ownerTeam: "data",
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setOutboundForTests?.(null);
});

afterAll(async () => {
  if (reachable) {
    const db = getSystemDb();
    await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, WS));
    await db.delete(schema.users).where(eq(schema.users.email, OWNER));
  }
  if (secretsDir) rmSync(secretsDir, { recursive: true, force: true });
});

async function createChannel(kind: string, name: string, target: string, secret?: string) {
  const s = session(app);
  await s.signIn(OWNER);
  const res = await s.call(`/api/workspaces/${WS}/channels`, {
    method: "POST",
    body: JSON.stringify({ kind, name, target, ...(secret ? { secret } : {}) }),
  });
  return { res, body: (await res.json()) as Record<string, unknown>, s };
}

const channelRow = async (slug: string) => {
  const [row] = await getSystemDb()
    .select()
    .from(schema.channels)
    .where(eq(schema.channels.slug, slug))
    .limit(1);
  if (!row) throw new Error(`channel ${slug} missing`);
  return row;
};

describe("POST /api/workspaces/:workspace/channels", () => {
  it("stores a Slack webhook URL as a secret reference and never returns it", async (ctx) => {
    if (!reachable) return ctx.skip();
    const { res, body } = await createChannel("slack", "#ch57-alerts", "#ch57-alerts", WEBHOOK);
    expect(res.status).toBe(201);

    // Nothing in the response carries the credential, by key or by value.
    expect(Object.keys(body)).toEqual(["id", "name", "kind", "target"]);
    expect(JSON.stringify(body)).not.toContain(WEBHOOK);

    const row = await channelRow(body.id as string);
    // The row keeps a reference in the same shape connections use, never the value. It is built
    // from the workspace's ID, not its slug, so a renamed workspace cannot collide with a new one.
    expect(row.secretArn).toMatch(
      new RegExp(`^${PREFIX}/${row.workspaceId}/channel-[0-9a-f-]{36}$`),
    );
    expect(JSON.stringify(row)).not.toContain(WEBHOOK);
    // …and the value is readable only through the secrets helper, under the documented key.
    expect(await resolveSecret(row.secretArn)).toEqual({ webhookUrl: WEBHOOK });
  });

  it("keys the credential by kind and cleans a pasted value", async (ctx) => {
    if (!reachable) return ctx.skip();
    const pd = await createChannel("pagerduty", "ch57 oncall", "", `"${ROUTING_KEY}" `);
    const pdRow = await channelRow(pd.body.id as string);
    // The quotes and trailing space a paste brings are stripped, as for connection secrets.
    expect(await resolveSecret(pdRow.secretArn)).toEqual({ routingKey: ROUTING_KEY });

    // Email needs no credential: the reference is still assigned, but nothing is stored under it.
    const mail = await createChannel("email", "ch57@acme.com", "ch57@acme.com");
    const mailRow = await channelRow(mail.body.id as string);
    expect(mailRow.secretArn).toMatch(new RegExp(`^${PREFIX}/${mailRow.workspaceId}/channel-`));
    expect(await resolveSecret(mailRow.secretArn)).toBeNull();
  });
});

describe("delivery of a channel created through the route", () => {
  it("posts the alert to the stored Slack webhook URL", async (ctx) => {
    if (!reachable) return ctx.skip();
    const { body, s } = await createChannel("slack", "#ch57-delivery", "#ch57-delivery", WEBHOOK);

    // Delivery goes through lib/outbound.ts; resolve Slack's host to a public address and record
    // the request instead of sending it.
    const calls: { url: string; body: unknown }[] = [];
    setOutboundForTests({
      resolve: async () => [{ address: "93.184.215.14", family: 4 }],
      send: async (req) => {
        calls.push({ url: req.url.toString(), body: JSON.parse(req.body) });
        return 200;
      },
    });

    const res = await s.call(
      `/api/workspaces/${WS}/projects/ch57-project/channels/${body.id as string}/test`,
      { method: "POST", body: JSON.stringify({}) },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });

    // The credential stored at create time is what the delivery dialled.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(WEBHOOK);
    expect(JSON.stringify(calls[0]?.body)).toContain("Test alert");
  });
});

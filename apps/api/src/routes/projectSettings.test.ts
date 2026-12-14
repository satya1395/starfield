import {
  EnvironmentsPage,
  HomeSummary,
  ProjectBadges,
  ProjectSettingsGeneralTab,
  ProjectSettingsMembersTab,
  ProjectSettingsPage,
  ProjectSettingsTokensTab,
  RepositoryPage,
} from "@starfield/contracts";
import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { getSystemDb } from "../db";

/**
 * Route-group smoke test for projectSettings.ts, added because the group had no test
 * file. Signs in as a seeded acme-data user (see roleGuards.test.ts) and hits every GET the group
 * serves against the seeded acme-analytics project, plus one 401 without a session.
 */
const app = createApp();
const base = "/api/workspaces/acme-data/projects/acme-analytics";

async function dbReachable() {
  try {
    await getSystemDb().execute("select 1");
    return true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    return false;
  }
}

async function signIn(email: string) {
  const res = await app.request("/api/auth/dev-login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error(`dev login failed for ${email}: ${res.status}`);
  return cookie;
}

const OWNER = "uma@acme.com";
const get = (path: string, cookie?: string) =>
  app.request(path, cookie ? { headers: { cookie } } : undefined);

describe("project settings routes", () => {
  it("401s without a session", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const res = await get(`${base}/environments`);
    expect(res.status).toBe(401);
  });

  it("gets every settings read model as an admin", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const cookie = await signIn(OWNER);

    const environments = await get(`${base}/environments`, cookie);
    expect(environments.status).toBe(200);
    EnvironmentsPage.parse(await environments.json());

    const repository = await get(`${base}/repository`, cookie);
    expect(repository.status).toBe(200);
    RepositoryPage.parse(await repository.json());

    const settings = await get(`${base}/settings`, cookie);
    expect(settings.status).toBe(200);
    ProjectSettingsPage.parse(await settings.json());

    const general = await get(`${base}/settings/general`, cookie);
    expect(general.status).toBe(200);
    ProjectSettingsGeneralTab.parse(await general.json());

    const members = await get(`${base}/settings/members`, cookie);
    expect(members.status).toBe(200);
    ProjectSettingsMembersTab.parse(await members.json());

    const tokens = await get(`${base}/settings/tokens`, cookie);
    expect(tokens.status).toBe(200);
    ProjectSettingsTokensTab.parse(await tokens.json());

    const home = await get(`${base}/home`, cookie);
    expect(home.status).toBe(200);
    HomeSummary.parse(await home.json());

    const badges = await get(`${base}/badges`, cookie);
    expect(badges.status).toBe(200);
    ProjectBadges.parse(await badges.json());
  });
});

import {
  BASE_TOKEN_SCOPE,
  type EnvironmentConfig,
  type EnvironmentInput,
  type EnvironmentsAction,
  type EnvironmentsPage,
  type ProjectBadges,
  type ProjectSettingsAction,
  type ProjectSettingsMembersTab,
  type ProjectSettingsPage,
  type ProjectSettingsTokensTab,
  parseTokenScopes,
  type RepositoryPage,
  type RepositorySettings,
} from "@starfield/contracts";
import { connectAgent, revokeAgent, setAgentRule } from "./agents";
import { connections, members } from "./workspaceFixtures";

// --- Environments -------------------------------------------------------------

const environments: EnvironmentConfig[] = [
  {
    id: "env_prod",
    slug: "prod",
    name: "Production",
    kind: "production",
    connectionId: "snowflake-prod",
    connectionName: "snowflake-prod",
    database: "ACME_PROD",
    schema: "ANALYTICS",
    size: "XS",
    threads: 8,
    role: "TRANSFORMER",
    jobs: 4,
    contributesToLineage: true,
  },
  {
    id: "env_staging",
    slug: "staging",
    name: "Staging",
    kind: "staging",
    connectionId: "snowflake-dev",
    connectionName: "snowflake-dev",
    database: "ACME_DEV",
    schema: "ANALYTICS_STAGING",
    size: "XS",
    threads: 4,
    role: "TRANSFORMER",
    jobs: 0,
    contributesToLineage: true,
  },
  {
    id: "env_ci",
    slug: "ci",
    name: "CI",
    kind: "ci",
    connectionId: "snowflake-dev",
    connectionName: "snowflake-dev",
    database: "ACME_DEV",
    schema: "PR_{number}",
    size: "XS",
    threads: 4,
    role: "TRANSFORMER_CI",
    jobs: 1,
    contributesToLineage: false,
  },
];
const testing = new Set<string>();
let envSeq = 1;

const dbFor = (connectionId: string) =>
  connections.find((c) => c.id === connectionId)?.account.split(" · ")[1] ?? "DB";

export function environmentsPage(): EnvironmentsPage {
  const inUseIds = Array.from(new Set(environments.map((e) => e.connectionId)));
  return {
    environments,
    inUse: inUseIds.map((id) => {
      const c = connections.find((x) => x.id === id);
      const here = environments.filter((e) => e.connectionId === id).length;
      const prodKey = id === "snowflake-prod";
      return {
        connectionId: id,
        name: c?.name ?? id,
        type: c?.type ?? "Snowflake",
        status: "connected" as const,
        lastTest: "Passed 2 h ago · Connected · adapter type: snowflake",
        meta: `${c?.account ?? ""} · role ${c?.role ?? ""} · ${c?.auth.toLowerCase() ?? ""}`,
        usedBy: `${here} environment${here === 1 ? "" : "s"} here · ${c?.usedBy ?? ""}`,
        keyLine: prodKey
          ? "Key expires Sep 7, 2026 · in 3 days"
          : c?.keyExpiry
            ? `Key valid until ${c.keyExpiry}`
            : "No expiry",
        warning: prodKey,
        testing: testing.has(id),
      };
    }),
    workspaceConnections: connections.length,
  };
}

export function saveEnvironment(id: string | null, input: EnvironmentInput): EnvironmentConfig {
  const conn = connections.find((c) => c.id === input.connectionId);
  if (id) {
    const e = environments.find((x) => x.id === id);
    if (e)
      Object.assign(e, {
        ...input,
        connectionName: conn?.name ?? input.connectionId,
        database: dbFor(input.connectionId),
        role: conn?.role ?? e.role,
      });
    if (!e) throw new Error("Environment not found");
    return e;
  }
  const e: EnvironmentConfig = {
    id: `env_${envSeq++}`,
    slug: input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    name: input.name,
    kind: input.kind,
    connectionId: input.connectionId,
    connectionName: conn?.name ?? input.connectionId,
    database: dbFor(input.connectionId),
    schema: input.schema,
    size: input.size,
    threads: input.threads,
    role: conn?.role ?? "TRANSFORMER",
    jobs: 0,
    contributesToLineage: input.contributesToLineage,
  };
  environments.push(e);
  return e;
}

export function environmentsAction(body: EnvironmentsAction) {
  switch (body.action) {
    case "test_all":
      for (const id of new Set(environments.map((e) => e.connectionId))) testing.add(id);
      setTimeout(() => testing.clear(), 1_400);
      break;
    case "test":
      if (body.connectionId) {
        testing.add(body.connectionId);
        setTimeout(() => testing.delete(body.connectionId ?? ""), 1_400);
      }
      break;
    case "delete": {
      const i = environments.findIndex((e) => e.id === body.id);
      if (i >= 0 && environments[i]?.kind !== "production") environments.splice(i, 1);
      break;
    }
    case "set_production":
      for (const e of environments)
        e.kind = e.id === body.id ? "production" : e.kind === "production" ? "custom" : e.kind;
      break;
  }
  return { ok: true };
}

// --- Repository ---------------------------------------------------------------

const repoSettings: RepositorySettings = {
  branch: "main",
  subdirectory: "/",
};
const lastSynced = "2 min ago";

export function repositoryPage(): RepositoryPage {
  return {
    fullName: "acme/analytics",
    url: "https://github.com/acme/analytics",
    lastSynced,
    sha: "a3f9c1e",
    settings: repoSettings,
  };
}

export function saveRepositorySettings(input: RepositorySettings) {
  Object.assign(repoSettings, input);
  return repoSettings;
}

// --- Sidebar badges -------------------------------------------------------------

export function projectBadges(): ProjectBadges {
  return { runFailed: true, testsFailed: 2, staleSources: true, openIssues: 9 };
}

// --- Project settings ---------------------------------------------------------

const general: ProjectSettingsPage["general"] = {
  name: "acme-analytics",
  slug: "acme-analytics",
  description: "Core analytics marts",
  ownerTeamId: "analytics-engineering",
  dbtVersion: "1.9",
  timezone: "UTC",
  logRetention: "90d",
  artifacts: true,
};
const envVars: { key: string; value: string; secret: boolean }[] = [
  { key: "DBT_ENV_SECRET_STRIPE_KEY", value: "sk_live_51H…9Qz", secret: true },
  { key: "DBT_TARGET_DATABASE", value: "ACME_PROD", secret: false },
  { key: "DBT_FX_SOURCE", value: "openexchangerates", secret: false },
  { key: "SNOWFLAKE_QUERY_TAG", value: "dbt-platform", secret: false },
];
const projectMembers: ProjectSettingsMembersTab["members"] = [
  {
    id: "u_uma",
    name: "Uma Torres",
    email: "uma@acme.com",
    initials: "UT",
    role: "admin",
    lastActive: "now",
    auth: "SSO · Okta",
    you: true,
  },
  {
    id: "u_reyes",
    name: "M. Reyes",
    email: "m.reyes@acme.com",
    initials: "MR",
    role: "developer",
    lastActive: "42 min ago",
    auth: "SSO · Okta",
    you: false,
  },
  {
    id: "u_kim",
    name: "J. Kim",
    email: "j.kim@acme.com",
    initials: "JK",
    role: "developer",
    lastActive: "Yesterday",
    auth: "SSO · Okta",
    you: false,
  },
  {
    id: "u_finbi",
    name: "Finance BI",
    email: "bi-finance@acme.com",
    initials: "FB",
    role: "viewer",
    lastActive: "3 days ago",
    auth: "Password + 2FA",
    you: false,
  },
  {
    id: "u_svc",
    name: "Scheduler bot",
    email: "svc-dbt@acme.com",
    initials: "SB",
    role: "service",
    lastActive: "18 min ago",
    auth: "API token",
    you: false,
  },
];
let pending: ProjectSettingsMembersTab["pending"] = [
  { email: "a.nair@acme.com", role: "Developer", when: "Invited 2 days ago" },
];
const notifications = { failures: true, digest: true, mentions: false };
let tokens: ProjectSettingsTokensTab["tokens"] = [
  {
    id: "tok_airflow",
    name: "Airflow trigger",
    prefix: "dbtp_a1f9…",
    scope: "runs:write",
    lastUsed: "18 min ago",
    expires: "Dec 1, 2026",
  },
  {
    id: "tok_metabase",
    name: "Metabase artifacts",
    prefix: "dbtp_77c2…",
    scope: "artifacts:read",
    lastUsed: "1h ago",
    expires: "never",
  },
  {
    id: "tok_ci",
    name: "CI (GitHub Actions)",
    prefix: "dbtp_c0de…",
    scope: "runs:write · jobs:read",
    lastUsed: "1h ago",
    expires: "Mar 1, 2027",
  },
];
let schedulerPaused = false;
let tokSeq = 1;

export function projectSettingsPage(): ProjectSettingsPage {
  return { general, notifications, schedulerPaused, jobsCount: 4 };
}

export function projectSettingsGeneralTab() {
  return {
    general,
    envVars: envVars.map((v) => ({ ...v, value: v.secret ? "" : v.value })),
  };
}

export function projectSettingsMembersTab() {
  return {
    members: projectMembers,
    adminCount: projectMembers.filter((m) => m.role === "admin").length,
    pending,
  };
}

export function projectSettingsTokensTab() {
  return { tokens };
}

export function projectSettingsAction(body: ProjectSettingsAction): {
  ok: boolean;
  token?: string;
  tokenId?: string;
} {
  switch (body.action) {
    case "save_general":
      if (body.general) Object.assign(general, body.general);
      break;
    case "add_member": {
      const m = members.find((x) => x.id === body.memberId);
      if (m && !projectMembers.some((p) => p.id === m.id))
        projectMembers.push({
          id: m.id,
          name: m.name,
          email: m.email,
          initials: m.initials,
          role: (body.role as "viewer" | "developer" | "admin") ?? "developer",
          lastActive: m.lastActive,
          auth:
            m.identity === "okta"
              ? "SSO · Okta"
              : m.identity === "local"
                ? "Password + 2FA"
                : "API token",
          you: false,
        });
      break;
    }
    case "set_role": {
      const p = projectMembers.find((x) => x.id === body.memberId);
      if (p && body.role) p.role = body.role as typeof p.role;
      break;
    }
    case "remove_member": {
      const i = projectMembers.findIndex((x) => x.id === body.memberId);
      if (i >= 0 && !projectMembers[i]?.you) projectMembers.splice(i, 1);
      break;
    }
    case "revoke_invite":
      pending = pending.filter((p) => p.email !== body.email);
      break;
    case "set_notification":
      if (body.key && body.key in notifications)
        notifications[body.key as keyof typeof notifications] = Boolean(body.value);
      break;
    case "create_token": {
      const token = `sfp_${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;
      const tokenId = `tok_${tokSeq++}`;
      const scopes = parseTokenScopes(body.tokenScope ?? "") ?? [BASE_TOKEN_SCOPE];
      const scope = scopes.join(" ");
      connectAgent({
        id: tokenId,
        name: body.tokenName?.trim() || "New agent",
        prefix: `${token.slice(0, 10)}…`,
        client: body.tokenClient ?? null,
        days: body.tokenExpiryDays ?? 90,
        scopes,
      });
      tokens = [
        ...tokens,
        {
          id: tokenId,
          name: body.tokenName?.trim() || "New token",
          prefix: `${token.slice(0, 10)}…`,
          scope,
          lastUsed: "never",
          expires: `in ${body.tokenExpiryDays ?? 90} days`,
        },
      ];
      return { ok: true, token, tokenId };
    }
    case "revoke_token":
      tokens = tokens.filter((t) => t.id !== body.tokenId);
      if (body.tokenId) revokeAgent(body.tokenId);
      break;
    case "set_agent_rule":
      if (body.agentRule) setAgentRule(body.agentRule);
      break;
    case "pause":
      schedulerPaused = true;
      break;
    case "resume":
      schedulerPaused = false;
      break;
    case "delete":
      break;
  }
  return { ok: true };
}

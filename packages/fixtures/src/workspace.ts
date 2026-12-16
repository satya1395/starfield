import type {
  AccessGrant,
  AccessRequest,
  AuditEvent,
  AuditPage,
  BillingPage,
  ChannelInput,
  ChannelsAction,
  ConnectionDetail,
  ConnectionDetails,
  ConnectionInput,
  ConnectionSummary,
  ConnectionsAction,
  ConnectionsPage,
  ConnectionTest,
  ConnectionUpdate,
  DbtProbe,
  GetStarted,
  GithubRepo,
  GovernanceInput,
  MembersAction,
  MembersOverview,
  MembersPeoplePage,
  NewProjectInput,
  ProjectGovernance,
  ServiceAccount,
  WorkspaceChannel,
  WorkspaceGroup,
  WorkspacePlan,
  WorkspaceProject,
  WorkspaceProjectsAction,
  WorkspaceProjectsPage,
  WorkspaceSettingsAction,
  WorkspaceSettingsPage,
} from "@starfield/contracts";
import { projects as switcherProjects } from "./data";
import { channels } from "./jobs";
import { connections, members, teams } from "./workspaceFixtures";

// --- Projects ------------------------------------------------------------------

export const wsProjects: WorkspaceProject[] = [
  {
    id: "p_analytics",
    slug: "acme-analytics",
    name: "acme-analytics",
    description: "Core analytics marts",
    health: "failing",
    lastRun: { when: "18 min ago", job: "daily_build" },
    openIssues: 9,
    freshness: { fresh: 11, total: 12 },
    ownerTeamId: "analytics-engineering",
    jobs: 4,
    models: 142,
    repo: "acme/analytics",
    branch: "main",
    subdirectory: "/",
    version: "workspace default",
    environments: [
      { name: "Production", connectionId: "snowflake-prod" },
      { name: "Staging", connectionId: "snowflake-dev" },
      { name: "CI", connectionId: "snowflake-dev" },
    ],
    paused: false,
    archived: false,
  },
  {
    id: "p_finance",
    slug: "finance-dw",
    name: "finance-dw",
    description: "Revenue, MRR and finance reporting",
    health: "healthy",
    lastRun: { when: "1h ago", job: "finance_daily" },
    openIssues: 1,
    freshness: { fresh: 6, total: 6 },
    ownerTeamId: "finance-bi",
    jobs: 2,
    models: 61,
    repo: "acme/finance-dbt",
    branch: "main",
    subdirectory: "/",
    version: "1.8",
    environments: [
      { name: "Production", connectionId: "snowflake-prod" },
      { name: "CI", connectionId: "snowflake-dev" },
    ],
    paused: false,
    archived: false,
  },
  {
    id: "p_mkt",
    slug: "marketing-attribution",
    name: "marketing-attribution",
    description: "Multi-touch attribution on GA4 and ad platforms",
    health: "warning",
    lastRun: { when: "3h ago", job: "hourly_attribution" },
    openIssues: 2,
    freshness: { fresh: 3, total: 4 },
    ownerTeamId: "growth",
    jobs: 1,
    models: 28,
    repo: "acme/marketing-dbt",
    branch: "main",
    subdirectory: "/dbt/",
    version: "workspace default",
    environments: [
      { name: "Production", connectionId: "bigquery-marketing" },
      { name: "CI", connectionId: "bigquery-marketing" },
    ],
    paused: false,
    archived: false,
  },
  {
    id: "p_ml",
    slug: "ml-features",
    name: "ml-features",
    description: "Feature store refresh for the ML platform",
    health: "running",
    lastRun: { when: "just now", job: "feature_refresh" },
    openIssues: 1,
    freshness: { fresh: 8, total: 8 },
    ownerTeamId: "data-platform",
    jobs: 2,
    models: 47,
    repo: "acme/ml-features",
    branch: "main",
    subdirectory: "/",
    version: "1.9",
    environments: [{ name: "Production", connectionId: "databricks-risk-prod" }],
    paused: false,
    archived: false,
  },
  {
    id: "p_legacy",
    slug: "legacy-reporting",
    name: "legacy-reporting",
    description: "Weekly reporting kept for audit",
    health: "paused",
    lastRun: { when: "12 d ago", job: "weekly" },
    openIssues: 0,
    freshness: { fresh: 2, total: 2 },
    ownerTeamId: "finance-bi-reporting",
    jobs: 1,
    models: 19,
    repo: "acme/legacy-sql",
    branch: "master",
    subdirectory: "/",
    version: "1.8",
    environments: [{ name: "Production", connectionId: "redshift-marketing-prod" }],
    paused: true,
    archived: false,
  },
];

/**
 * Full environment rows per project. The list row carries only name + connection; the database
 * seed and the project's own Environments screen need the schema and thread count too.
 */
export const wsProjectEnvironments: Record<
  string,
  { name: string; connectionId: string; schema: string; threads: number }[]
> = {
  "acme-analytics": [
    { name: "Production", connectionId: "snowflake-prod", schema: "ANALYTICS", threads: 8 },
    { name: "Staging", connectionId: "snowflake-dev", schema: "ANALYTICS_STAGING", threads: 4 },
    { name: "CI", connectionId: "snowflake-dev", schema: "PR_{number}", threads: 4 },
  ],
  "finance-dw": [
    { name: "Production", connectionId: "snowflake-prod", schema: "FINANCE", threads: 8 },
    { name: "CI", connectionId: "snowflake-dev", schema: "PR_{number}", threads: 4 },
  ],
  "marketing-attribution": [
    { name: "Production", connectionId: "bigquery-marketing", schema: "marketing", threads: 8 },
    { name: "CI", connectionId: "bigquery-marketing", schema: "pr_{number}", threads: 4 },
  ],
  "ml-features": [
    { name: "Production", connectionId: "databricks-risk-prod", schema: "features", threads: 8 },
  ],
  "legacy-reporting": [
    {
      name: "Production",
      connectionId: "redshift-marketing-prod",
      schema: "reporting",
      threads: 4,
    },
  ],
};

/** Governance grants for a project; empty for projects nobody has been granted access to. */
export const projectGrantsFor = (slug: string): AccessGrant[] => wsGrants[slug] ?? [];

export function workspaceProjectsPage(): WorkspaceProjectsPage {
  return {
    projects: wsProjects,
    openIssues: wsProjects.reduce((n, p) => n + p.openIssues, 0),
  };
}

/** Grants live off the list row: the drawer loads them from `GET …/governance`. */
const wsGrants: Record<string, AccessGrant[]> = {
  "acme-analytics": [
    {
      kind: "group",
      id: "analytics-engineering",
      name: "analytics-engineering",
      sub: "4 people · okta:grp_07",
      role: "developer",
    },
    {
      kind: "member",
      id: "u_finbi",
      name: "Finance BI",
      sub: "bi-finance@acme.com · workspace member",
      role: "viewer",
    },
  ],
  "finance-dw": [
    {
      kind: "group",
      id: "finance-bi",
      name: "finance-bi",
      sub: "6 people · okta:grp_12",
      role: "viewer",
    },
    {
      kind: "member",
      id: "u_kim",
      name: "J. Kim",
      sub: "j.kim@acme.com · workspace member",
      role: "developer",
    },
  ],
  "marketing-attribution": [
    {
      kind: "member",
      id: "u_reyes",
      name: "M. Reyes",
      sub: "m.reyes@acme.com · workspace member",
      role: "viewer",
    },
  ],
};

export function projectGovernance(slug: string): ProjectGovernance | null {
  const p = wsProjects.find((x) => x.slug === slug);
  if (!p) return null;
  return {
    slug: p.slug,
    name: p.name,
    repo: p.repo,
    ownerTeamId: p.ownerTeamId,
    paused: p.paused,
    archived: p.archived,
    grants: wsGrants[p.slug] ?? [],
    inheritedAdmins: 7,
  };
}

function syncSwitcher(p: WorkspaceProject) {
  const s = switcherProjects["acme-data"]?.find((x) => x.slug === p.slug);
  if (s) {
    s.health = p.archived ? "archived" : p.paused ? "paused" : p.health;
    s.ownerTeam = p.ownerTeamId;
  }
}

export function saveGovernance(slug: string, input: GovernanceInput) {
  const p = wsProjects.find((x) => x.slug === slug || x.id === slug);
  if (!p) return null;
  p.ownerTeamId = input.ownerTeamId;
  p.paused = input.paused;
  p.archived = input.archived;
  wsGrants[p.slug] = input.grants;
  p.health = input.archived
    ? "archived"
    : input.paused
      ? "paused"
      : p.health === "paused" || p.health === "archived"
        ? "healthy"
        : p.health;
  syncSwitcher(p);
  addAudit("ACCESS", `Updated governance for ${p.slug}`, "workspace", "UI");
  return projectGovernance(p.slug);
}

export function workspaceProjectsAction(body: WorkspaceProjectsAction) {
  for (const id of body.ids) {
    const p = wsProjects.find((x) => x.id === id || x.slug === id);
    if (!p) continue;
    if (body.action === "pause") {
      p.paused = true;
      p.health = "paused";
    }
    if (body.action === "resume") {
      p.paused = false;
      p.health = "healthy";
    }
    if (body.action === "delete") {
      wsProjects.splice(wsProjects.indexOf(p), 1);
      const shown = switcherProjects["acme-data"];
      const i = shown?.findIndex((x) => x.slug === p.slug) ?? -1;
      if (i >= 0) shown?.splice(i, 1);
    }
    syncSwitcher(p);
  }
  return { ok: true };
}

// --- Connections ---------------------------------------------------------------

export function connectionsList(): ConnectionSummary[] {
  return connections.map((c) => {
    const t = testStatus.get(c.id);
    return {
      ...c,
      health: t?.status === "queued" || t?.status === "running" ? "testing" : c.health,
      lastTest: t ? { status: t.status, message: t.message, at: t.at } : c.lastTest,
    };
  });
}

/** Server-paged, server-filtered Connections table; mirrors `connections-page` in the API. */
export function connectionsPage(
  query: {
    q: string;
    type: string;
    owner: string;
    expiring: boolean;
    page: number;
    pageSize: number;
  } = { q: "", type: "all", owner: "all", expiring: false, page: 1, pageSize: connections.length },
): ConnectionsPage {
  const all = connectionsList();
  const needle = query.q.trim().toLowerCase();
  const rows = all.filter(
    (c) =>
      (!needle ||
        [c.name, c.account, c.type, c.role].some((v) => v.toLowerCase().includes(needle))) &&
      (query.type === "all" || c.type === query.type) &&
      (query.owner === "all" || c.ownerTeam === query.owner) &&
      (!query.expiring || c.keyWarning),
  );
  const start = (query.page - 1) * query.pageSize;
  const ownerCounts = new Map<string, number>();
  for (const c of all) ownerCounts.set(c.ownerTeam, (ownerCounts.get(c.ownerTeam) ?? 0) + 1);
  return {
    items: rows.slice(start, start + query.pageSize),
    total: rows.length,
    page: query.page,
    pageSize: query.pageSize,
    expiringCount: all.filter((c) => c.keyWarning).length,
    types: [...new Set(all.map((c) => c.type))],
    ownerTeams: [...ownerCounts].map(([id, count]) => ({ id, count })),
  };
}
const summaryOf = (d: ConnectionDetails): Pick<ConnectionSummary, "account" | "role" | "auth"> => {
  switch (d.type) {
    case "DuckDB":
      return { account: `md:${d.database}`, role: "", auth: "Password" };
    case "Postgres":
    case "Redshift":
      return { account: `${d.host} · ${d.database}`, role: "", auth: "Password" };
    case "Snowflake":
      return {
        account: `${d.account} · ${d.database}`,
        role: d.role,
        auth: d.authMethod === "keypair" ? "Key-pair" : "Password",
      };
    case "BigQuery":
      return { account: `${d.project} · ${d.dataset}`, role: "", auth: "Service account" };
    case "Databricks":
      return { account: `${d.host} · ${d.catalog || "hive_metastore"}`, role: "", auth: "OAuth" };
  }
};

const connectionDetails = new Map<string, ConnectionDetails>();
const testStatus = new Map<string, ConnectionTest>();

export function createConnection(input: ConnectionInput): ConnectionDetail {
  const c: ConnectionSummary = {
    id: input.name,
    name: input.name,
    type: input.details.type,
    ...summaryOf(input.details),
    keyExpiry: null,
    keyWarning: false,
    usedBy: "not used yet",
    ownerTeam: input.ownerTeam || "data-platform",
    health: "untested",
    lastTest: null,
  };
  connections.push(c);
  connectionDetails.set(c.id, input.details);
  addAudit("CONNECTION", `Created connection ${c.name}`, "workspace", "UI");
  return connectionDetail(c.id) as ConnectionDetail;
}

/** Plausible details for a fixture connection that was never created through the form. */
function detailsFor(c: ConnectionSummary): ConnectionDetails {
  const known = connectionDetails.get(c.id);
  if (known) return known;
  const host = c.account.split(" · ")[0] ?? "";
  const db = c.account.split(" · ")[1] ?? "analytics";
  switch (c.type) {
    case "DuckDB":
      return { type: "DuckDB", database: db };
    case "Postgres":
      return { type: "Postgres", host, port: 5432, database: db, user: "dbt", ssl: true };
    case "Snowflake":
      return {
        type: "Snowflake",
        account: host,
        user: "DBT_RUNNER",
        role: c.role,
        warehouse: "TRANSFORMING_XS",
        database: db,
        authMethod: c.auth === "Key-pair" ? "keypair" : "password",
      };
    case "BigQuery":
      return { type: "BigQuery", project: host, dataset: db, location: "US" };
    case "Databricks":
      return { type: "Databricks", host, httpPath: "/sql/1.0/warehouses/abc", catalog: "" };
    case "Redshift":
      return { type: "Redshift", host, port: 5439, database: db, user: "dbt" };
  }
}

export function connectionDetail(id: string): ConnectionDetail | null {
  const c = connections.find((x) => x.id === id);
  if (!c) return null;
  return {
    ...c,
    details: detailsFor(c),
    credentials: { configured: true, setAt: "3 days ago", setBy: "Uma Torres" },
    lastTest: testStatus.get(id) ?? {
      id: `t_${id}`,
      status: "ok",
      message: "Connected · adapter type: snowflake",
      at: "2 h ago",
    },
    allowedProjects: null,
    environments:
      id === "snowflake-prod"
        ? [
            {
              project: "acme-analytics",
              projectSlug: "acme-analytics",
              environment: "Production",
              environmentSlug: "prod",
            },
          ]
        : [],
  };
}

export function updateConnection(id: string, input: ConnectionUpdate): ConnectionDetail | null {
  const c = connections.find((x) => x.id === id);
  if (!c) return null;
  if (input.name) c.name = input.name;
  if (input.ownerTeam !== undefined) c.ownerTeam = input.ownerTeam;
  if (input.details) {
    connectionDetails.set(id, input.details);
    Object.assign(c, summaryOf(input.details));
  }
  return connectionDetail(id);
}

export function startConnectionTest(id: string): ConnectionTest {
  const t: ConnectionTest = {
    id: `t_${id}_${Date.now()}`,
    status: "running",
    message: "",
    at: "just now",
  };
  testStatus.set(id, t);
  setTimeout(() => {
    testStatus.set(id, {
      ...t,
      status: "ok",
      message: "Connected · adapter type: postgres · adapter version: 1.9.0",
      at: "just now",
    });
  }, 1_400);
  return t;
}
export const latestConnectionTest = (id: string) => testStatus.get(id) ?? null;

export function connectionsAction(body: ConnectionsAction) {
  for (const id of body.ids) startConnectionTest(id);
  return { ok: true, tested: body.ids.length };
}

// --- Members & access ------------------------------------------------------------

const groups: WorkspaceGroup[] = [
  {
    id: "data-platform-admins",
    name: "data-platform-admins",
    oktaId: "okta:grp_01",
    synced: "4 min ago",
    people: 2,
    mappings: [{ project: "all projects", role: "admin" }],
  },
  {
    id: "analytics-engineering",
    name: "analytics-engineering",
    oktaId: "okta:grp_07",
    synced: "4 min ago",
    people: 4,
    mappings: [
      { project: "acme-analytics", role: "developer" },
      { project: "finance-dw", role: "developer" },
    ],
  },
  {
    id: "finance-bi",
    name: "finance-bi",
    oktaId: "okta:grp_12",
    synced: "4 min ago",
    people: 6,
    mappings: [{ project: "finance-dw", role: "viewer" }],
  },
];
const serviceAccounts: ServiceAccount[] = [
  {
    id: "sa_dbt",
    name: "svc-dbt (scheduler)",
    description: "Runs scheduled jobs",
    owner: "data-platform",
    tokens: 1,
    scopes: "runs:write",
    lastUsed: "18 min ago",
    enabled: true,
  },
  {
    id: "sa_ci",
    name: "ci-bot",
    description: "GitHub Actions slim CI",
    owner: "data-platform",
    tokens: 2,
    scopes: "runs:write · jobs:read",
    lastUsed: "1h ago",
    enabled: true,
  },
  {
    id: "sa_airflow",
    name: "airflow-trigger",
    description: "Triggers daily_build from the orders DAG",
    owner: "analytics-engineering",
    tokens: 1,
    scopes: "runs:write",
    lastUsed: "6h ago",
    enabled: true,
  },
  {
    id: "sa_catalog",
    name: "catalog-sync",
    description: "Backstage reads manifests",
    owner: "data-platform",
    tokens: 1,
    scopes: "artifacts:read",
    lastUsed: "2 days ago",
    enabled: true,
  },
];
let requests: AccessRequest[] = [
  {
    id: "req_1",
    requester: "A. Nair",
    email: "a.nair@acme.com",
    team: "growth",
    project: "acme-analytics",
    role: "developer",
    reason: "Need to edit the cohort models for the Q4 retention work",
    when: "2h ago",
    external: false,
  },
  {
    id: "req_2",
    requester: "K. Lopez",
    email: "k.lopez@acme.com",
    team: "finance-bi",
    project: "finance-dw",
    role: "viewer",
    reason: "Read run history for the month-end close",
    when: "Yesterday",
    external: false,
  },
  {
    id: "req_3",
    requester: "external-audit@kpmg.com",
    email: "external-audit@kpmg.com",
    team: "external",
    project: "finance-dw",
    role: "viewer",
    reason: "SOX evidence: test results and lineage, until Oct 31",
    when: "3 days ago",
    external: true,
  },
  {
    id: "req_4",
    requester: "R. Tanaka",
    email: "r.tanaka@acme.com",
    team: "product-analytics",
    project: "marketing-attribution",
    role: "admin",
    reason: "Taking over ownership from the marketing team",
    when: "4 days ago",
    external: false,
  },
];
const roles = [
  {
    id: "owner",
    name: "Owner",
    custom: false,
    scope: "Workspace" as const,
    permissions: ["*"],
    assigned: 1,
  },
  {
    id: "admin",
    name: "Admin",
    custom: false,
    scope: "Workspace" as const,
    permissions: ["projects:*", "connections:*", "members:*", "channels:*"],
    assigned: 7,
  },
  {
    id: "developer",
    name: "Developer",
    custom: false,
    scope: "Project" as const,
    permissions: ["runs:write", "jobs:write", "tests:write", "logs:read"],
    assigned: 21,
  },
  {
    id: "viewer",
    name: "Viewer",
    custom: false,
    scope: "Project" as const,
    permissions: ["runs:read", "issues:read", "lineage:read"],
    assigned: 34,
  },
];
let pendingInvites = 1;
let scimSync = "4 min ago";

export const membersPeople = () => members.filter((m) => m.role !== "service");
export const membersGroups = () => groups;
export const membersServiceAccounts = () => serviceAccounts;
export const membersRequests = () => requests;
export const membersRoles = () => roles;

export function membersOverview(): MembersOverview {
  return {
    counts: {
      people: membersPeople().length,
      groups: groups.length,
      serviceAccounts: serviceAccounts.length,
      requests: requests.length,
      roles: roles.length,
    },
    pendingInvites,
    scimSync,
  };
}

export function membersPeoplePage(q: string, role: string, status: string): MembersPeoplePage {
  const needle = q.trim().toLowerCase();
  const rows = membersPeople().filter(
    (m) =>
      (!needle ||
        m.name.toLowerCase().includes(needle) ||
        m.email.toLowerCase().includes(needle)) &&
      (role === "all" || !role || m.role === role) &&
      (status === "any" || (status === "deprovisioned" ? m.deprovisioned : !m.deprovisioned)),
  );
  return { members: rows, total: rows.length };
}

export function membersAction(body: MembersAction) {
  const ids = body.ids ?? [];
  switch (body.action) {
    case "set_role":
      for (const m of members)
        if (ids.includes(m.id) && !m.you && body.role) m.role = body.role as typeof m.role;
      break;
    case "deactivate":
      for (const m of members) if (ids.includes(m.id) && !m.you) m.deprovisioned = true;
      break;
    case "reactivate":
      for (const m of members) if (ids.includes(m.id)) m.deprovisioned = false;
      break;
    case "grant":
      for (const m of members)
        if (ids.includes(m.id) && body.project) {
          const g = m.grants.find((x) => x.project === body.project);
          if (g) g.role = (body.role as typeof g.role) ?? g.role;
          else
            m.grants.push({
              project: body.project,
              role: (body.role as "viewer" | "developer" | "admin") ?? "viewer",
            });
          if (m.grants.some((x) => x.role === "developer" || x.role === "admin"))
            m.seat = "developer";
        }
      break;
    case "revoke_grant":
      for (const m of members)
        if (ids.includes(m.id)) m.grants = m.grants.filter((g) => g.project !== body.project);
      break;
    case "approve":
    case "deny": {
      const r = requests.find((x) => x.id === body.requestId);
      if (r && body.action === "approve") {
        const role = (body.role as "viewer" | "developer" | "admin") ?? r.role;
        let m = members.find((x) => x.email === r.email);
        if (!m) {
          m = {
            id: `u_${r.email.split("@")[0]}`,
            name: r.requester,
            email: r.email,
            initials: r.requester.slice(0, 2).toUpperCase(),
            role: "member",
            identity: r.external ? "local" : "okta",
            mfa: !r.external,
            groups: [],
            grants: [],
            seat: "viewer",
            lastActive: "just now",
            deprovisioned: false,
            you: false,
          };
          members.push(m);
        }
        m.grants.push({ project: r.project, role });
        addAudit("ACCESS", `Approved ${r.requester} as ${role} on ${r.project}`, "workspace", "UI");
      }
      requests = requests.filter((x) => x.id !== body.requestId);
      break;
    }
    case "invite":
      pendingInvites += body.emails?.length ?? 0;
      addAudit("ACCESS", `Invited ${(body.emails ?? []).join(", ")}`, "workspace", "UI");
      break;
    case "add_mapping": {
      const g = groups.find((x) => x.id === body.groupId);
      if (g && body.project)
        g.mappings.push({
          project: body.project,
          role: (body.role as "viewer" | "developer" | "admin") ?? "viewer",
        });
      break;
    }
    case "remove_mapping": {
      const g = groups.find((x) => x.id === body.groupId);
      if (g) g.mappings = g.mappings.filter((m) => m.project !== body.project);
      break;
    }
    case "toggle_sa": {
      const sa = serviceAccounts.find((x) => x.id === body.saId);
      if (sa) sa.enabled = !sa.enabled;
      break;
    }
    case "sync":
      scimSync = "just now";
      break;
  }
  return { ok: true };
}

// --- Channels ------------------------------------------------------------------------

const owners = [
  "risk",
  "risk-core",
  "customer-success-core",
  "people-analytics-core",
  "people-analytics",
  "sales-ops",
  "data-platform",
  "supply-chain-core",
  "ops-analytics",
  "finance-bi-core",
  "analytics-engineering-core",
];
export function channelsList(): WorkspaceChannel[] {
  return channels.map((c, i) => ({
    ...c,
    ownerTeam: owners[i % owners.length] ?? "data-platform",
    allowed: i % 4 === 0 ? "allowed: owner team only" : "allowed: all projects",
    rules: [1, 1, 2, 0, 2, 0, 0, 2, 3, 2, 0, 0, 4, 2, 2, 2, 4, 3, 1, 4, 4, 3, 0, 0][i] ?? 0,
  }));
}
export function createChannel(input: ChannelInput) {
  const c = { id: `ch_${Date.now()}`, name: input.name, kind: input.kind, target: input.target };
  channels.push(c);
  return c;
}
export function channelsAction(body: ChannelsAction) {
  if (body.action === "remove") {
    const i = channels.findIndex((c) => c.id === body.id);
    if (i >= 0) channels.splice(i, 1);
  }
  return { ok: true };
}

// --- Billing -----------------------------------------------------------------------------

export function billingPage(): BillingPage {
  return {
    plan: "Team plan",
    seats: { used: membersPeople().filter((m) => !m.deprovisioned).length, total: 10 },
    projects: wsProjects.length,
    runs30d: 24,
    usage: workspacePlan(),
  };
}

/**
 * The default plan of a self-hosted install, as the mock API serves it: no trial and no limits,
 * so the sidebar shows no meter. Trials are an optional setting (`NEW_WORKSPACE_PLAN=trial`).
 */
export function workspacePlan(): WorkspacePlan {
  return {
    plan: "team",
    trial: null,
    computeMinutes: { used: 412, limit: null },
    projects: { used: 3, limit: null },
    repositories: { used: 3, limit: null },
    environments: { used: 7, limit: null },
  };
}

// --- Audit ----------------------------------------------------------------------------------

let auditSeq = 100;
const audit: AuditEvent[] = [
  {
    id: "a1",
    when: "just now",
    actor: "Uma Torres",
    initials: "UT",
    tag: "RUN",
    text: "Started daily_build #4814 with overrides (--select +orders)",
    project: "acme-analytics",
    source: "UI",
    ageDays: 0,
  },
  {
    id: "a2",
    when: "18 min ago",
    actor: "Scheduler bot",
    initials: null,
    tag: "RUN",
    text: "daily_build #4812 failed · 2 tests",
    project: "acme-analytics",
    source: "scheduler",
    ageDays: 0,
  },
  {
    id: "a3",
    when: "42 min ago",
    actor: "M. Reyes",
    initials: "MR",
    tag: "REPO",
    text: "Push to main a3f9c1e fix: orders customer fk",
    project: "acme-analytics",
    source: "github",
    ageDays: 0,
  },
  {
    id: "a4",
    when: "1h ago",
    actor: "J. Kim",
    initials: "JK",
    tag: "JOB",
    text: "Edited job ci: added --defer --state prod-artifacts",
    project: "acme-analytics",
    source: "UI",
    ageDays: 0,
  },
  {
    id: "a5",
    when: "2h ago",
    actor: "P. Osei",
    initials: "PO",
    tag: "ACCESS",
    text: "Changed M. Reyes to Viewer on marketing-attribution",
    project: "workspace",
    source: "UI",
    ageDays: 0,
  },
  {
    id: "a6",
    when: "Yesterday 16:40",
    actor: "Uma Torres",
    initials: "UT",
    tag: "ALERT",
    text: 'Created alert rule "Stripe source stale" → data-eng@acme.com',
    project: "acme-analytics",
    source: "UI",
    ageDays: 1,
  },
  {
    id: "a7",
    when: "Yesterday 11:05",
    actor: "Scheduler bot",
    initials: null,
    tag: "RUN",
    text: "ci #4806 failed · compilation error in fct_revenue",
    project: "acme-analytics",
    source: "github",
    ageDays: 1,
  },
  {
    id: "a8",
    when: "2 days ago",
    actor: "P. Osei",
    initials: "PO",
    tag: "CONNECTION",
    text: "Tested connection snowflake-prod · OK",
    project: "workspace",
    source: "UI",
    ageDays: 2,
  },
  {
    id: "a9",
    when: "2 days ago",
    actor: "Uma Torres",
    initials: "UT",
    tag: "ACCESS",
    text: "Invited a.nair@acme.com",
    project: "workspace",
    source: "UI",
    ageDays: 2,
  },
  {
    id: "a10",
    when: "3 days ago",
    actor: "Terraform provider",
    initials: null,
    tag: "SETTINGS",
    text: "Set default dbt version to 1.9",
    project: "workspace",
    source: "api",
    ageDays: 3,
  },
  {
    id: "a11",
    when: "6 days ago",
    actor: "P. Osei",
    initials: "PO",
    tag: "JOB",
    text: "Paused attribution_nightly",
    project: "marketing-attribution",
    source: "UI",
    ageDays: 6,
  },
  {
    id: "a12",
    when: "Aug 24",
    actor: "Uma Torres",
    initials: "UT",
    tag: "CONNECTION",
    text: "Created connection bigquery-marketing",
    project: "workspace",
    source: "UI",
    ageDays: 11,
  },
];
const streams = [
  {
    id: "splunk",
    name: "Splunk HEC",
    target: "https://splunk.acme.com:8088 · healthy",
    enabled: true,
  },
  { id: "datadog", name: "Datadog Logs", target: "not configured", enabled: false },
  {
    id: "webhook",
    name: "Signed webhook",
    target: "https://audit-intake.acme.com · HMAC",
    enabled: true,
  },
];
export function addAudit(tag: AuditEvent["tag"], text: string, project: string, source: string) {
  audit.unshift({
    id: `a${auditSeq++}`,
    when: "just now",
    actor: "Uma Torres",
    initials: "UT",
    tag,
    text,
    project,
    source,
    ageDays: 0,
  });
}
const auditRangeDays = { "24h": 1, "7d": 7, "30d": 30, "1y": 365 } as const;

/** Server-paged, server-filtered Audit log; mirrors the `/audit` route in the API. */
export function auditPage(
  query: {
    q: string;
    tag: string;
    range: keyof typeof auditRangeDays;
    page: number;
    pageSize: number;
  } = { q: "", tag: "all", range: "1y", page: 1, pageSize: audit.length },
): AuditPage {
  const needle = query.q.trim().toLowerCase();
  const maxAge = auditRangeDays[query.range];
  const rows = audit.filter(
    (e) =>
      e.ageDays <= maxAge &&
      (query.tag === "all" || e.tag === query.tag) &&
      (!needle || [e.actor, e.text, e.project].some((v) => v.toLowerCase().includes(needle))),
  );
  const start = (query.page - 1) * query.pageSize;
  return {
    events: rows.slice(start, start + query.pageSize),
    total: rows.length,
    page: query.page,
    pageSize: query.pageSize,
    streams,
  };
}

// --- Workspace settings ---------------------------------------------------------------

const wsSettings: WorkspaceSettingsPage = {
  general: { name: "Acme Data", slug: "acme-data", region: "us-east-1", dbtVersion: "1.9" },
  sso: {
    provider: "Okta · acme.okta.com",
    domains: "acme.com · acme.io",
    requireSso: true,
    scim: true,
    jit: false,
  },
  security: {
    session: "24h",
    allowlist: "",
  },
  tokens: [
    {
      id: "wt_tf",
      name: "Terraform provider",
      prefix: "dbtw_9a1c…",
      scope: "workspace:admin",
      lastUsed: "3 days ago",
    },
    {
      id: "wt_backstage",
      name: "Backstage catalog sync",
      prefix: "dbtw_44e0…",
      scope: "projects:read",
      lastUsed: "1h ago",
    },
  ],
  projectsCount: wsProjects.length,
};
export const workspaceSettingsPage = () => ({ ...wsSettings, projectsCount: wsProjects.length });
export function workspaceSettingsAction(body: WorkspaceSettingsAction): {
  ok: boolean;
  token?: string;
} {
  switch (body.action) {
    case "save_general":
      if (body.general) Object.assign(wsSettings.general, body.general);
      break;
    case "set_sso":
      if (body.key && typeof body.value === "boolean")
        (wsSettings.sso as unknown as Record<string, unknown>)[body.key] = body.value;
      break;
    case "set_security":
      if (body.key !== undefined)
        (wsSettings.security as unknown as Record<string, unknown>)[body.key] = body.value;
      break;
    case "create_token": {
      const token = `dbtw_${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;
      wsSettings.tokens.push({
        id: `wt_${Date.now()}`,
        name: body.tokenName?.trim() || "New token",
        prefix: `${token.slice(0, 9)}…`,
        scope: body.tokenScope ?? "projects:read",
        lastUsed: "never",
      });
      return { ok: true, token };
    }
    case "revoke_token":
      wsSettings.tokens = wsSettings.tokens.filter((t) => t.id !== body.tokenId);
      break;
    case "toggle_stream": {
      const s = streams.find((x) => x.id === body.key);
      if (s) s.enabled = !s.enabled;
      break;
    }
  }
  return { ok: true };
}

// --- New project ---------------------------------------------------------------------------

const repoWords = [
  "growth",
  "risk",
  "ops",
  "supply",
  "cs",
  "sales",
  "platform",
  "science",
  "emea",
  "apac",
  "latam",
  "billing",
  "catalog",
  "events",
  "experiments",
  "forecasting",
  "identity",
  "inventory",
  "ledger",
  "lifecycle",
  "metrics",
  "orders",
  "pricing",
  "quality",
  "referrals",
  "search",
  "sessions",
  "shipping",
  "support",
  "telemetry",
];
const repoSuffixes = [
  "-dbt",
  "-models",
  "-analytics",
  "-warehouse",
  "-marts",
  "-transforms",
  "-data",
];
/** Local to `createProject`'s mock `models` lookup; not the retired `repo_candidates` shape. */
interface MockRepo {
  fullName: string;
  meta: string;
  branch: string;
  subdirectory: string;
  kind: "ok" | "none" | "inuse";
  models: number;
}
export const repos: MockRepo[] = [
  {
    fullName: "acme/people-analytics",
    meta: "dbt_project.yml at root · 34 models · updated 2h ago",
    branch: "main",
    subdirectory: "/",
    kind: "ok",
    models: 34,
  },
  {
    fullName: "acme/product-events",
    meta: "dbt_project.yml in /dbt · 52 models · updated yesterday",
    branch: "main",
    subdirectory: "/dbt/",
    kind: "ok",
    models: 52,
  },
  {
    fullName: "acme/legacy-sql",
    meta: "no dbt_project.yml found",
    branch: "master",
    subdirectory: "/",
    kind: "none",
    models: 0,
  },
  {
    fullName: "acme/finance-dbt",
    meta: "already used by finance-dw",
    branch: "main",
    subdirectory: "/",
    kind: "inuse",
    models: 61,
  },
  {
    fullName: "acme/marketing-dbt",
    meta: "already used by marketing-attribution",
    branch: "main",
    subdirectory: "/dbt/",
    kind: "inuse",
    models: 28,
  },
];
let ri = 0;
for (const w of repoWords)
  for (const sx of repoSuffixes) {
    ri += 1;
    if (repos.length >= 214) break;
    const none = ri % 9 === 0;
    const models = none ? 0 : 8 + ((ri * 13) % 90);
    repos.push({
      fullName: `acme/${w}${sx}`,
      meta: none
        ? "no dbt_project.yml found"
        : `dbt_project.yml at root · ${models} models · updated ${1 + (ri % 27)} days ago`,
      branch: ri % 5 === 0 ? "develop" : "main",
      subdirectory: "/",
      kind: none ? "none" : "ok",
      models,
    });
  }

export function createProject(input: NewProjectInput): WorkspaceProject {
  const repo = repos.find((r) => r.fullName === input.repo);
  const p: WorkspaceProject = {
    id: `p_${input.name}`,
    slug: input.name,
    name: input.name,
    description: "New project",
    health: input.runNow && input.job ? "healthy" : "paused",
    lastRun: null,
    openIssues: 0,
    freshness: { fresh: 0, total: 0 },
    ownerTeamId: input.ownerTeamId,
    jobs: input.job ? 1 : 0,
    models: repo?.models ?? 0,
    repo: input.repo,
    branch: input.branch,
    subdirectory: input.subdirectory,
    version: "workspace default",
    environments: input.environments.map((e) => ({
      name: e.name,
      connectionId: e.connectionId,
    })),
    paused: !(input.runNow && input.job),
    archived: false,
  };
  wsProjects.push(p);
  if (repo) repo.kind = "inuse";
  switcherProjects["acme-data"]?.push({
    id: p.id,
    slug: p.slug,
    name: p.name,
    health: p.health,
    lastRun: p.lastRun ? { status: "succeeded", when: p.lastRun.when, job: p.lastRun.job } : null,
    openIssues: 0,
    ownerTeam: teams.find((t) => t.id === p.ownerTeamId)?.name ?? p.ownerTeamId,
  });
  addAudit("SETTINGS", `Created project ${p.name} from ${p.repo}`, p.slug, "UI");
  return p;
}

// --- Get started ---------------------------------------------------------------------------

/** Acme's first-run state in the mock API: GitHub and a warehouse done, no sample yet. */
export function getStarted(): GetStarted {
  return {
    canAdmin: true,
    github: {
      installed: true,
      account: "acme",
      repositories: 4,
      dbtRepositories: 0,
      installUrl: "/api/github/install?workspace=acme-data",
      attachUrl: "/api/github/attach?workspace=acme-data",
      manageUrl: "/api/github/manage?workspace=acme-data",
      installation: {
        installationId: 161016369,
        account: "acme",
        accountType: "Organization",
        repositorySelection: "selected",
        repositoryCount: 4,
        suspended: false,
        connected: "2 days ago",
      },
    },
    warehouse: { connections: 2, passing: { name: "motherduck", when: "2 min ago" } },
    project: null,
    sample: null,
    defaultTeam: { id: "data-team", name: "Data team" },
    done: 2,
  };
}

// --- GitHub App: live search and the dbt probe ----------------------------------------------

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

/**
 * What the wizard's live search returns from the "acme" org — no catalog, this is only what
 * MSW hands back for a keystroke. Two of these have a `dbt_project.yml` (see `dbtProbe` below),
 * the rest do not; mixed private/public and one repository GitHub never reported a push for.
 */
export const githubRepos: GithubRepo[] = [
  { fullName: "acme/analytics", defaultBranch: "main", private: true, pushedAt: daysAgo(2) },
  {
    fullName: "acme/finance-models",
    defaultBranch: "main",
    private: true,
    pushedAt: daysAgo(5),
  },
  {
    fullName: "acme/marketing-site",
    defaultBranch: "main",
    private: false,
    pushedAt: daysAgo(30),
  },
  {
    fullName: "acme/data-platform",
    defaultBranch: "develop",
    private: true,
    pushedAt: daysAgo(1),
  },
  {
    fullName: "acme/growth-experiments",
    defaultBranch: "main",
    private: true,
    pushedAt: daysAgo(14),
  },
  { fullName: "acme/public-docs", defaultBranch: "main", private: false, pushedAt: daysAgo(60) },
  { fullName: "acme/legacy-warehouse", defaultBranch: "master", private: true, pushedAt: null },
];

/**
 * `GET …/dbt-project` for one repository, branch and subdirectory. Only `acme/analytics` (root)
 * and `acme/finance-models` (`/dbt/`) have a project; everything else comes back not found,
 * which is what blocks Continue in the wizard.
 */
export function dbtProbe(
  owner: string,
  repo: string,
  branch: string,
  subdirectory: string,
): DbtProbe {
  const fullName = `${owner}/${repo}`;
  if (fullName === "acme/analytics")
    return {
      found: true,
      subdirectory: "/",
      branch,
      name: "acme_analytics",
      profile: "acme_analytics",
      message: "Found dbt_project.yml at the repository root.",
    };
  if (fullName === "acme/finance-models")
    return {
      found: true,
      subdirectory: "/dbt/",
      branch,
      name: "finance_models",
      profile: "finance_models",
      message: "Found dbt_project.yml in /dbt/.",
    };
  return {
    found: false,
    subdirectory,
    branch,
    name: "",
    profile: "",
    message: "No dbt_project.yml found on this branch and subdirectory.",
  };
}

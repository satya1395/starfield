import type {
  ConnectionSummary,
  ConnectionType,
  Team,
  WorkspaceMember,
} from "@starfield/contracts";

// --- Teams (120) ------------------------------------------------------------
const functions = [
  "analytics-engineering",
  "finance-bi",
  "data-platform",
  "marketing-analytics",
  "product-analytics",
  "growth",
  "risk",
  "ops-analytics",
  "people-analytics",
  "supply-chain",
  "customer-success",
  "sales-ops",
];
const suffixes = [
  "",
  "-emea",
  "-apac",
  "-latam",
  "-na",
  "-core",
  "-platform",
  "-insights",
  "-reporting",
  "-science",
];
export const teams: Team[] = functions.flatMap((fn) =>
  suffixes.map((sx) => ({
    id: `${fn}${sx}`,
    name: `${fn}${sx}`,
    meta: `${sx ? sx.slice(1) : "global"} · ${3 + ((fn.length + sx.length) % 9)} members`,
    group: fn,
  })),
);

// --- Connections (42) -------------------------------------------------------
const typeMeta: Record<ConnectionType, { region: string; auth: ConnectionSummary["auth"] }> = {
  Snowflake: { region: "us-east-1", auth: "Key-pair" },
  BigQuery: { region: "us", auth: "Service account" },
  Databricks: { region: "eu-west-1", auth: "OAuth" },
  Redshift: { region: "us-west-2", auth: "Password" },
  Postgres: { region: "eu-central-1", auth: "Password" },
  DuckDB: { region: "local", auth: "Password" },
};
const connTeams = [
  "finance",
  "marketing",
  "product",
  "growth",
  "risk",
  "ops",
  "people",
  "supply",
  "cs",
  "sales",
  "platform",
  "science",
  "emea",
];
const envs = ["prod", "dev", "staging"];
const base: ConnectionSummary[] = [
  {
    id: "snowflake-prod",
    name: "snowflake-prod",
    type: "Snowflake",
    account: "acme-prod.us-east-1 · ACME_PROD",
    role: "TRANSFORMER",
    auth: "Key-pair",
    keyExpiry: "Sep 7, 2026 · in 3 days",
    keyWarning: true,
    usedBy: "2 projects · 2 environments",
    ownerTeam: "data-platform",
    lastTest: null,
    health: "connected",
  },
  {
    id: "snowflake-dev",
    name: "snowflake-dev",
    type: "Snowflake",
    account: "acme-dev.us-east-1 · ACME_DEV",
    role: "TRANSFORMER_DEV",
    auth: "Key-pair",
    keyExpiry: "Feb 2, 2027",
    keyWarning: false,
    usedBy: "2 projects · 3 environments",
    ownerTeam: "data-platform",
    lastTest: null,
    health: "connected",
  },
  {
    id: "bigquery-marketing",
    name: "bigquery-marketing",
    type: "BigQuery",
    account: "acme-marketing-prod · us",
    role: "dbt-runner@acme-marketing.iam",
    auth: "Service account",
    keyExpiry: null,
    keyWarning: false,
    usedBy: "1 project · 2 environments",
    ownerTeam: "marketing-analytics",
    lastTest: null,
    health: "connected",
  },
];
const types = Object.keys(typeMeta) as ConnectionType[];
const generated: ConnectionSummary[] = [];
for (let i = 0; generated.length < 39; i++) {
  const type = types[i % 5] as ConnectionType;
  const team = connTeams[(i * 3) % connTeams.length] as string;
  const env = envs[i % 3] as string;
  const name = `${type.toLowerCase()}-${team}-${env}`;
  if (base.some((b) => b.name === name) || generated.some((g) => g.name === name)) continue;
  const expiring = name === "snowflake-ops-prod" || name === "snowflake-science-staging";
  generated.push({
    id: name,
    name,
    type,
    account: `acme-${team}-${env}.${typeMeta[type].region} · ${team.toUpperCase()}_${env.toUpperCase()}`,
    role: `TRANSFORMER_${team.toUpperCase()}`,
    auth: typeMeta[type].auth,
    keyExpiry:
      type === "Snowflake" ? (expiring ? "Oct 2, 2026 · in 28 days" : "Mar 1, 2027") : null,
    keyWarning: expiring,
    usedBy: `${1 + (i % 3)} project${i % 3 ? "s" : ""} · ${1 + (i % 4)} environments`,
    ownerTeam: teams[(name.length * 7) % teams.length]?.id ?? "data-platform",
    lastTest: null,
    health: "connected",
  });
}
export const connections: ConnectionSummary[] = [...base, ...generated].sort(
  (a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name),
);

// --- Members (64) -----------------------------------------------------------
const initialsOf = (n: string) =>
  n
    .split(/\s+/)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("")
    .slice(0, 2);
const seedMembers: Omit<WorkspaceMember, "initials">[] = [
  {
    id: "u_uma",
    name: "Uma Torres",
    email: "uma@acme.com",
    role: "owner",
    identity: "okta",
    mfa: true,
    groups: ["data-platform-admins"],
    grants: [],
    seat: "developer",
    lastActive: "now",
    deprovisioned: false,
    you: true,
  },
  {
    id: "u_osei",
    name: "P. Osei",
    email: "p.osei@acme.com",
    role: "admin",
    identity: "okta",
    mfa: true,
    groups: ["data-platform-admins"],
    grants: [],
    seat: "developer",
    lastActive: "2h ago",
    deprovisioned: false,
    you: false,
  },
  {
    id: "u_reyes",
    name: "M. Reyes",
    email: "m.reyes@acme.com",
    role: "member",
    identity: "okta",
    mfa: true,
    groups: ["analytics-engineering"],
    grants: [
      { project: "acme-analytics", role: "developer" },
      { project: "marketing-attribution", role: "viewer" },
    ],
    seat: "developer",
    lastActive: "42 min ago",
    deprovisioned: false,
    you: false,
  },
  {
    id: "u_kim",
    name: "J. Kim",
    email: "j.kim@acme.com",
    role: "member",
    identity: "okta",
    mfa: true,
    groups: ["analytics-engineering"],
    grants: [
      { project: "acme-analytics", role: "developer" },
      { project: "acme-finance", role: "developer" },
    ],
    seat: "developer",
    lastActive: "Yesterday",
    deprovisioned: false,
    you: false,
  },
  {
    id: "u_finbi",
    name: "Finance BI",
    email: "bi-finance@acme.com",
    role: "member",
    identity: "local",
    mfa: false,
    groups: ["finance-bi"],
    grants: [
      { project: "acme-analytics", role: "viewer" },
      { project: "acme-finance", role: "viewer" },
    ],
    seat: "viewer",
    lastActive: "3 days ago",
    deprovisioned: false,
    you: false,
  },
  {
    id: "u_svc",
    name: "Scheduler bot",
    email: "svc-dbt@acme.com",
    role: "service",
    identity: "token",
    mfa: false,
    groups: [],
    grants: [
      { project: "acme-analytics", role: "developer" },
      { project: "acme-finance", role: "developer" },
      { project: "marketing-attribution", role: "developer" },
    ],
    seat: "service",
    lastActive: "18 min ago",
    deprovisioned: false,
    you: false,
  },
];
const initialsList = "A B C D E F G H I K L N O R S T V W Y Z".split(" ");
const surnames = [
  "Nair",
  "Okafor",
  "Silva",
  "Chen",
  "Dubois",
  "Haddad",
  "Ivanova",
  "Jensen",
  "Kaur",
  "Lopez",
  "Moreau",
  "Nakamura",
  "Owens",
  "Patel",
  "Quinn",
  "Rossi",
  "Schmidt",
  "Tanaka",
  "Umar",
  "Varga",
  "Walsh",
  "Xu",
  "Yilmaz",
  "Zhang",
  "Adeyemi",
  "Bianchi",
  "Costa",
  "Dlamini",
  "Ekwueme",
];
const actives = ["just now", "1h ago", "Yesterday", "3 days ago", "2 weeks ago"];
const projectsList = ["acme-analytics", "acme-finance", "marketing-attribution"];
const gen: Omit<WorkspaceMember, "initials">[] = [];
for (let i = 0; gen.length < 58; i++) {
  const ini = initialsList[i % initialsList.length] as string;
  const sur = surnames[(i * 7) % surnames.length] as string;
  const name = `${ini}. ${sur}`;
  if (gen.some((g) => g.name === name)) continue;
  const n = gen.length + 1;
  const admin = n % 9 === 0;
  const local = n % 11 === 0;
  const grants = admin
    ? []
    : projectsList
        .filter((_, k) => (n + k) % 3 !== 0)
        .map((project, k) => ({
          project,
          role: (k % 2 ? "viewer" : "developer") as "viewer" | "developer",
        }));
  gen.push({
    id: `u_${sur.toLowerCase()}_${ini.toLowerCase()}`,
    name,
    email: `${ini.toLowerCase()}.${sur.toLowerCase()}@acme.com`,
    role: admin ? "admin" : "member",
    identity: local ? "local" : "okta",
    mfa: !local,
    groups: admin
      ? ["data-platform-admins"]
      : grants.some((g) => g.project === "acme-analytics" && g.role === "developer")
        ? ["analytics-engineering"]
        : grants.some((g) => g.project === "acme-finance")
          ? ["finance-bi"]
          : [],
    grants,
    seat: grants.some((g) => g.role === "developer") || admin ? "developer" : "viewer",
    lastActive: actives[n % actives.length] as string,
    deprovisioned: n % 17 === 0,
    you: false,
  });
}
export const members: WorkspaceMember[] = [...seedMembers, ...gen].map((m) => ({
  ...m,
  initials: initialsOf(m.name),
}));

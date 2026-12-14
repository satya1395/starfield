import type { ConnectionDetails, ConnectionSecrets, ConnectionType } from "@starfield/contracts";
import { ConnectionDetails as DetailsSchema } from "@starfield/contracts";

/** Parses the stored `details` JSON back into the typed union (older rows fall back to a stub). */
export function parseDetails(type: ConnectionType, raw: unknown): ConnectionDetails {
  const parsed = DetailsSchema.safeParse({ type, ...(raw && typeof raw === "object" ? raw : {}) });
  if (parsed.success) return parsed.data;
  switch (type) {
    case "DuckDB":
      return { type, database: "" };
    case "Postgres":
      return { type, host: "", port: 5432, database: "", user: "", ssl: true };
    case "Snowflake":
      return {
        type,
        account: "",
        user: "",
        role: "",
        warehouse: "",
        database: "",
        authMethod: "password",
      };
    case "BigQuery":
      return { type, project: "", dataset: "", location: "US" };
    case "Databricks":
      return { type, host: "", httpPath: "", catalog: "" };
    case "Redshift":
      return { type, host: "", port: 5439, database: "", user: "" };
  }
}

/** List-view columns derived from the details (kept on the row so the list needs no parsing). */
export function summaryColumns(d: ConnectionDetails): {
  account: string;
  role: string;
  authMethod: string;
} {
  switch (d.type) {
    case "DuckDB":
      return { account: `md:${d.database}`, role: "", authMethod: "Password" };
    case "Postgres":
      return { account: `${d.host} · ${d.database}`, role: "", authMethod: "Password" };
    case "Snowflake":
      return {
        account: `${d.account} · ${d.database}`,
        role: d.role,
        authMethod: d.authMethod === "keypair" ? "Key-pair" : "Password",
      };
    case "BigQuery":
      return { account: `${d.project} · ${d.dataset}`, role: "", authMethod: "Service account" };
    case "Databricks":
      return {
        account: `${d.host} · ${d.catalog || "hive_metastore"}`,
        role: "",
        authMethod: "OAuth",
      };
    case "Redshift":
      return { account: `${d.host} · ${d.database}`, role: "", authMethod: "Password" };
  }
}

/** Secret keys that mean anything for a type; other keys are dropped before storage. */
export function pickSecrets(type: ConnectionType, s: ConnectionSecrets): Record<string, string> {
  const keys: Record<ConnectionType, (keyof ConnectionSecrets)[]> = {
    DuckDB: ["motherduckToken"],
    Postgres: ["password"],
    Snowflake: ["password", "privateKey", "privateKeyPassphrase"],
    BigQuery: ["serviceAccountJson"],
    Databricks: ["token"],
    Redshift: ["password"],
  };
  const out: Record<string, string> = {};
  for (const k of keys[type]) {
    const v = s[k];
    if (typeof v !== "string") continue;
    const cleaned = k === "serviceAccountJson" ? v.trim() : unquote(v);
    if (cleaned !== "") out[k] = cleaned;
  }
  return out;
}

/**
 * What a pasted credential loses on the way in: surrounding whitespace and the quotes of the
 * snippet it was copied from. A token pasted with a trailing newline reaches DuckDB as
 * `md:db?motherduck_token=<jwt>\n`; one pasted from `token='…'` keeps the closing apostrophe, and
 * both fail as "Jwt signature is an invalid Base64url encoded". Inner
 * newlines (PEM keys) are kept; JSON keeps its quotes because they are part of the value.
 */
export function unquote(v: string): string {
  let s = v.trim();
  for (;;) {
    const first = s.charAt(0);
    const last = s.charAt(s.length - 1);
    if (s.length >= 2 && QUOTES.has(first) && first === last) s = s.slice(1, -1).trim();
    else if (QUOTES.has(last) && !s.startsWith("-----")) s = s.slice(0, -1).trim();
    else if (QUOTES.has(first) && !s.endsWith("-----")) s = s.slice(1).trim();
    else return s;
  }
}

const QUOTES = new Set(['"', "'", "`", "“", "”", "‘", "’"]);

/**
 * Builds the dbt profile target from the typed details plus the stored secret. Also accepts
 * adapter-native keys in the secret (`motherduck_token`, `password`…) for secrets created by hand.
 */
export function profileFromDetails(
  d: ConnectionDetails,
  secret: Record<string, unknown>,
  target: { schema: string; threads: number },
): Record<string, unknown> {
  const built = buildProfile(d, secret, target);
  // Hand-made secrets may carry adapter-native connection keys; those win over the row's details.
  for (const k of NATIVE_KEYS) {
    if (secret[k] === undefined || secret[k] === "") continue;
    // A bare `md:db` path must not replace the token-bearing one we just built.
    if (k === "path" && d.type === "DuckDB" && built.path !== undefined) continue;
    built[k] = secret[k];
  }
  return built;
}

const NATIVE_KEYS = [
  "host",
  "port",
  "user",
  "dbname",
  "database",
  "account",
  "warehouse",
  "role",
  "path",
  "sslmode",
  "http_path",
  "catalog",
  "project",
  "dataset",
  "location",
  "method",
  "keyfile_json",
];

function buildProfile(
  d: ConnectionDetails,
  secret: Record<string, unknown>,
  target: { schema: string; threads: number },
): Record<string, unknown> {
  const str = (...keys: string[]) => {
    for (const k of keys) {
      const v = secret[k];
      if (typeof v === "string" && v) return v;
    }
    return undefined;
  };
  const base = { schema: target.schema, threads: target.threads };
  switch (d.type) {
    case "DuckDB": {
      // Cleaned again here so a secret stored before pickSecrets cleaned still works.
      const raw = str("motherduckToken", "motherduck_token");
      const token = raw ? unquote(raw) : undefined;
      const rawPath = str("path");
      // Prefer the row's database; a stored path only matters for local files (no `md:`).
      const dbPath = rawPath && !rawPath.startsWith("md:") ? rawPath : `md:${d.database}`;
      const path =
        token && dbPath.startsWith("md:") ? `${dbPath}?motherduck_token=${token}` : dbPath;
      return { type: "duckdb", path, ...base };
    }
    case "Postgres":
      return {
        type: "postgres",
        host: d.host,
        port: d.port,
        user: d.user,
        password: str("password") ?? "",
        dbname: d.database,
        sslmode: d.ssl ? "require" : "prefer",
        ...base,
      };
    case "Snowflake": {
      const auth =
        d.authMethod === "keypair"
          ? {
              private_key: str("privateKey", "private_key") ?? "",
              private_key_passphrase: str("privateKeyPassphrase", "private_key_passphrase"),
            }
          : { password: str("password") ?? "" };
      return {
        type: "snowflake",
        account: d.account,
        user: d.user,
        role: d.role || undefined,
        warehouse: d.warehouse,
        database: d.database,
        ...auth,
        ...base,
      };
    }
    case "BigQuery": {
      const raw = str("serviceAccountJson", "keyfile_json");
      let keyfile: unknown;
      try {
        keyfile = raw ? JSON.parse(raw) : undefined;
      } catch {
        keyfile = undefined;
      }
      return {
        type: "bigquery",
        method: "service-account-json",
        project: d.project,
        dataset: target.schema || d.dataset,
        location: d.location,
        keyfile_json: keyfile,
        ...base,
      };
    }
    case "Databricks":
      return {
        type: "databricks",
        host: d.host,
        http_path: d.httpPath,
        catalog: d.catalog || undefined,
        token: str("token") ?? "",
        ...base,
      };
    case "Redshift":
      return {
        type: "redshift",
        host: d.host,
        port: d.port,
        user: d.user,
        password: str("password") ?? "",
        dbname: d.database,
        ...base,
      };
  }
}

/** Keys that must be filled when a connection is created or its details edited. */
export function missingRequiredDetails(d: ConnectionDetails): string[] {
  const optional = new Set(["type", "role", "catalog", "location", "ssl", "port", "authMethod"]);
  return Object.entries(d)
    .filter(([k, v]) => !optional.has(k) && (v === "" || v === undefined))
    .map(([k]) => k);
}

/**
 * A connection restricted to some projects (`allowedProjectIds`, project slugs) cannot be attached
 * to any other. Null means every project in the workspace may use it.
 */
export function connectionAllowedFor(
  conn: { allowedProjectIds: string[] | null },
  projectSlug: string,
): boolean {
  return conn.allowedProjectIds === null || conn.allowedProjectIds.includes(projectSlug);
}

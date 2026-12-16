import type { ConnectionDetails, ConnectionSecrets, ConnectionType } from "@starfield/contracts";

/** One typed input in the warehouse form. */
export interface FieldSpec<K extends string = string> {
  key: K;
  label: string;
  kind: "text" | "number" | "toggle" | "select" | "password" | "multiline";
  placeholder?: string;
  help?: string;
  mono?: boolean;
  options?: { value: string; label: string }[];
  /** Only shown when this detail key equals the given value (e.g. key-pair fields). */
  when?: { key: string; equals: string };
}

export const typeLabel: Record<ConnectionType, string> = {
  DuckDB: "DuckDB / MotherDuck",
  Postgres: "Postgres",
  Snowflake: "Snowflake",
  BigQuery: "BigQuery",
  Databricks: "Databricks",
  Redshift: "Redshift",
};

/** Non-secret fields per warehouse, in the adapter's own vocabulary. */
export const detailFields: Record<ConnectionType, FieldSpec[]> = {
  DuckDB: [
    {
      key: "database",
      label: "MotherDuck database",
      kind: "text",
      mono: true,
      placeholder: "acme_analytics",
      help: "Created on first connect if it does not exist. dbt writes each environment's schema inside it.",
    },
  ],
  Postgres: [
    { key: "host", label: "Host", kind: "text", mono: true, placeholder: "db.example.com" },
    { key: "port", label: "Port", kind: "number", mono: true, placeholder: "5432" },
    { key: "database", label: "Database", kind: "text", mono: true, placeholder: "analytics" },
    { key: "user", label: "User", kind: "text", mono: true, placeholder: "dbt" },
    {
      key: "ssl",
      label: "Require SSL",
      kind: "toggle",
      help: "Recommended for any hosted Postgres (Neon, RDS, Supabase).",
    },
  ],
  Snowflake: [
    {
      key: "account",
      label: "Account identifier",
      kind: "text",
      mono: true,
      placeholder: "xy12345.us-east-1",
      help: "From Snowflake → Admin → Accounts (without .snowflakecomputing.com).",
    },
    { key: "user", label: "User", kind: "text", mono: true, placeholder: "DBT_RUNNER" },
    { key: "role", label: "Role", kind: "text", mono: true, placeholder: "TRANSFORMER" },
    {
      key: "warehouse",
      label: "Warehouse",
      kind: "text",
      mono: true,
      placeholder: "TRANSFORMING_XS",
    },
    { key: "database", label: "Database", kind: "text", mono: true, placeholder: "ANALYTICS" },
    {
      key: "authMethod",
      label: "Authentication",
      kind: "select",
      options: [
        { value: "password", label: "Password" },
        { value: "keypair", label: "Key pair (recommended)" },
      ],
    },
  ],
  BigQuery: [
    {
      key: "project",
      label: "GCP project",
      kind: "text",
      mono: true,
      placeholder: "acme-analytics-prod",
    },
    {
      key: "dataset",
      label: "Default dataset",
      kind: "text",
      mono: true,
      placeholder: "analytics",
    },
    { key: "location", label: "Location", kind: "text", mono: true, placeholder: "US" },
  ],
  Databricks: [
    {
      key: "host",
      label: "Server hostname",
      kind: "text",
      mono: true,
      placeholder: "adb-123.4.azuredatabricks.net",
    },
    {
      key: "httpPath",
      label: "HTTP path",
      kind: "text",
      mono: true,
      placeholder: "/sql/1.0/warehouses/abcdef",
    },
    {
      key: "catalog",
      label: "Catalog",
      kind: "text",
      mono: true,
      placeholder: "main",
      help: "Leave empty for hive_metastore.",
    },
  ],
  Redshift: [
    {
      key: "host",
      label: "Host",
      kind: "text",
      mono: true,
      placeholder: "cluster.abc.us-east-1.redshift.amazonaws.com",
    },
    { key: "port", label: "Port", kind: "number", mono: true, placeholder: "5439" },
    { key: "database", label: "Database", kind: "text", mono: true, placeholder: "analytics" },
    { key: "user", label: "User", kind: "text", mono: true, placeholder: "dbt" },
  ],
};

/** Secret fields per warehouse. Never shown back; blank keeps the stored value on edit. */
export const secretFields: Record<ConnectionType, FieldSpec<keyof ConnectionSecrets>[]> = {
  DuckDB: [
    {
      key: "motherduckToken",
      label: "MotherDuck token",
      kind: "password",
      help: "MotherDuck → Settings → Access tokens. Leave empty for a local DuckDB file on the runner.",
    },
  ],
  Postgres: [{ key: "password", label: "Password", kind: "password" }],
  Snowflake: [
    {
      key: "password",
      label: "Password",
      kind: "password",
      when: { key: "authMethod", equals: "password" },
    },
    {
      key: "privateKey",
      label: "Private key (PEM)",
      kind: "multiline",
      when: { key: "authMethod", equals: "keypair" },
      placeholder: "-----BEGIN PRIVATE KEY-----",
    },
    {
      key: "privateKeyPassphrase",
      label: "Private key passphrase",
      kind: "password",
      when: { key: "authMethod", equals: "keypair" },
      help: "Only if the key is encrypted.",
    },
  ],
  BigQuery: [
    {
      key: "serviceAccountJson",
      label: "Service account key (JSON)",
      kind: "multiline",
      placeholder: '{ "type": "service_account", … }',
    },
  ],
  Databricks: [{ key: "token", label: "Personal access token", kind: "password" }],
  Redshift: [{ key: "password", label: "Password", kind: "password" }],
};

export function emptyDetails(type: ConnectionType): ConnectionDetails {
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

/** Required detail keys per type (everything except optional role/catalog/location/ssl). */
export function missingDetails(d: ConnectionDetails): string[] {
  const optional = new Set(["role", "catalog", "location", "ssl", "port", "authMethod", "type"]);
  return Object.entries(d)
    .filter(([k, v]) => !optional.has(k) && (v === "" || v === undefined))
    .map(([k]) => k);
}

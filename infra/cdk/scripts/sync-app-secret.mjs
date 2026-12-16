#!/usr/bin/env node
// Pushes the API's runtime settings into Secrets Manager (`starfield/<stage>/app`). Laptop:
// `pnpm secrets:sync -- --stage <stage>` reads `.env.<stage>` then `.env`; CI: the deploy job
// exports GitHub environment secrets, which win over both. Values are never printed.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const stage = args[args.indexOf("--stage") + 1] || "dev";
const region = process.env.AWS_REGION || process.env.CDK_DEFAULT_REGION || "us-west-2";

// A value pasted as KEY='postgresql://…' keeps its quotes in the file; left in, the Postgres
// client misparses the URL (a staging API once resolved a host named "base"). Strip one matching
// pair of surrounding quotes from every value, whether it came from the environment or .env.
const unquote = (v) => (typeof v === "string" ? v.trim().replace(/^(['"])(.*)\1$/s, "$2") : v);
const env = Object.fromEntries(Object.entries(process.env).map(([k, v]) => [k, unquote(v)]));

/**
 * Settings that belong to one stage and must never be borrowed from another: a GitHub App is
 * created per stage (docs/GITHUB-APP.md), so staging with no App of its own gets empty values,
 * not dev's credentials.
 */
const PER_STAGE = [
  "GITHUB_APP_SLUG",
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY_FILE",
  "GITHUB_APP_PRIVATE_KEY_B64",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
];

/**
 * The stage's own database and address. Read from the environment or `.env.<stage>` only, never
 * from dev's `.env`: a staging secret holding dev's DATABASE_URL would let staging read and
 * change dev's database. Missing ones stop the sync.
 */
const STAGE_ONLY = ["DATABASE_URL", "DB_APP_URL", "APP_ORIGIN", "STAFF_API_TOKEN"];

/**
 * Precedence: the process environment, then `.env.<stage>` (staging, prod…), then `.env` (dev's
 * values, which stages deliberately share for WorkOS and the webhook secret). The files are read
 * here rather than `source`d by the operator: a value with an unquoted `&` once made `source`
 * stop halfway through `.env.staging`, and the keys after it silently took dev's values — the
 * staging secret briefly pointed its tenant pool at dev's database.
 */
function readDotenv(file, { skip = [] } = {}) {
  const path = resolve(process.cwd(), file);
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m && env[m[1]] === undefined && !skip.includes(m[1])) env[m[1]] = unquote(m[2]);
  }
}
readDotenv(`.env.${stage}`);
readDotenv(".env", { skip: stage === "dev" ? [] : [...PER_STAGE, ...STAGE_ONLY] });
for (const k of PER_STAGE) env[k] ??= "";

/** Host of a connection string, for the summary line: a host is not a secret, a mismatch is a bug. */
const hostOf = (url) => (url ? url.replace(/^[a-z]+:\/\/[^@]*@/, "").replace(/[/?].*$/, "") : "");
const origin = env.APP_ORIGIN || "";

/**
 * The App's private key as base64. Locally it is a gitignored `secrets/*.pem` named by
 * GITHUB_APP_PRIVATE_KEY_FILE; CI passes GITHUB_APP_PRIVATE_KEY_B64 directly. Either way the
 * value is only ever read and handed to the AWS CLI — never printed.
 */
function appPrivateKeyB64() {
  if (env.GITHUB_APP_PRIVATE_KEY_B64) return env.GITHUB_APP_PRIVATE_KEY_B64;
  const file = env.GITHUB_APP_PRIVATE_KEY_FILE;
  if (!file) return "";
  const path = resolve(process.cwd(), file);
  if (!existsSync(path)) {
    console.error(`GITHUB_APP_PRIVATE_KEY_FILE is set but ${file} does not exist`);
    process.exit(1);
  }
  const pem = readFileSync(path, "utf8");
  if (!pem.includes("PRIVATE KEY")) {
    console.error(
      `${file} is not a PEM private key (GitHub shows a SHA256: fingerprint in its UI; the key is the .pem it downloads)`,
    );
    process.exit(1);
  }
  return Buffer.from(pem, "utf8").toString("base64");
}

const value = {
  DATABASE_URL: env.DATABASE_URL || "",
  // Row-level-security role for tenant requests (docs/SECURITY.md); empty means DATABASE_URL.
  DB_APP_URL: env.DB_APP_URL || "",
  WORKOS_CLIENT_ID: env.WORKOS_CLIENT_ID || "",
  WORKOS_API_KEY: env.WORKOS_API_KEY || "",
  WORKOS_REDIRECT_URI: origin ? `${origin}/api/auth/callback` : "",
  GITHUB_WEBHOOK_SECRET: env.GITHUB_WEBHOOK_SECRET || "",
  GITHUB_APP_SLUG: env.GITHUB_APP_SLUG || "",
  GITHUB_APP_ID: env.GITHUB_APP_ID || "",
  GITHUB_APP_PRIVATE_KEY_B64: appPrivateKeyB64(),
  // The App's OAuth client: the setup callback proves the person may use the
  // installation. Per stage, like the App itself.
  GITHUB_APP_CLIENT_ID: env.GITHUB_APP_CLIENT_ID || "",
  GITHUB_APP_CLIENT_SECRET: env.GITHUB_APP_CLIENT_SECRET || "",
  PUBLIC_ORIGIN: origin,
  WEB_ORIGIN: origin,
  EMAIL_FROM: env.EMAIL_FROM || "",
  // Support console. Empty is a valid value: it closes /api/staff/* on that stage.
  STAFF_API_TOKEN: env.STAFF_API_TOKEN || "",
};
if (!value.DATABASE_URL || !origin) {
  console.error(
    stage === "dev"
      ? "DATABASE_URL and APP_ORIGIN (e.g. https://dev.example.com) are required, in the environment or .env"
      : `DATABASE_URL, DB_APP_URL and APP_ORIGIN are required in the environment or .env.${stage}; dev's .env is not used for them`,
  );
  process.exit(1);
}
// Empty falls back to DATABASE_URL, which bypasses row-level security: for local tests only.
if (stage !== "dev" && !value.DB_APP_URL) {
  console.error(`DB_APP_URL is required in the environment or .env.${stage}`);
  process.exit(1);
}
execFileSync(
  "aws",
  [
    "secretsmanager",
    "put-secret-value",
    "--region",
    region,
    "--secret-id",
    `starfield/${stage}/app`,
    "--secret-string",
    JSON.stringify(value),
  ],
  { stdio: ["ignore", "ignore", "inherit"] },
);
console.log(
  `synced starfield/${stage}/app (${region}): ${Object.entries(value)
    .map(([k, v]) => `${k}=${v ? "set" : "empty"}`)
    .join(", ")}`,
);
const dbHost = hostOf(value.DATABASE_URL);
const appHost = hostOf(value.DB_APP_URL);
console.log(
  `database hosts: DATABASE_URL=${dbHost} DB_APP_URL=${appHost || "(empty → DATABASE_URL)"}`,
);
if (appHost && appHost !== dbHost)
  console.warn(
    "WARNING: DB_APP_URL and DATABASE_URL point at different hosts — check the stage's .env file",
  );

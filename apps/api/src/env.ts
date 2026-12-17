import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

/** Loads ../../.env for local dev (never in production images) and validates what the API needs. */
function loadDotEnv() {
  if (process.env.NODE_ENV === "production") return;
  for (const file of [resolve(process.cwd(), ".env"), resolve(process.cwd(), "../../.env")]) {
    try {
      for (const line of readFileSync(file, "utf8").split("\n")) {
        const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
        if (m?.[1] && process.env[m[1]] === undefined) process.env[m[1]] = m[2] ?? "";
      }
      return;
    } catch {}
  }
}
loadDotEnv();

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** Deploy stage (`dev`, `staging`, `prod`…); the `Stage` dimension of the API's metrics. */
  STAGE: z.string().default("local"),
  /** Full connection string, or leave empty and set DB_HOST/DB_NAME/DB_USER/DB_PASSWORD (RDS stages). */
  DATABASE_URL: z.string().default(""),
  DB_HOST: z.string().default(""),
  DB_PORT: z.coerce.number().default(5432),
  DB_NAME: z.string().default("starfield"),
  DB_USER: z.string().default(""),
  DB_PASSWORD: z.string().default(""),
  /** Connection string for the `starfield_app` role (row-level security applies); empty = use DATABASE_URL. */
  DB_APP_URL: z.string().default(""),
  API_PORT: z.coerce.number().default(8787),
  SESSION_SECRET: z.string().min(32),
  /**
   * Plan a workspace is created on. `team` (default) has no limits: the right choice when a
   * company runs starfield for itself. `trial` starts the 30-day limited plan in `lib/plan.ts`,
   * for an operator who offers starfield to others and wants sign-ups capped.
   */
  NEW_WORKSPACE_PLAN: z.enum(["team", "trial"]).default("team"),
  /** Dev-only password-less login for seeded users. Never enabled in production. */
  AUTH_DEV_LOGIN: z.enum(["true", "false"]).default("true"),
  /** Dev-only in-process run simulator; off by default now that the runner exists. */
  RUN_SIMULATOR: z.enum(["true", "false"]).default("false"),
  /** Bearer token the runner presents on /api/runner/*. Generated per boot in dev when unset. */
  RUNNER_TOKEN: z.string().default(""),
  /** Master switch for the in-process scheduler timer; the tick route is authenticated instead. */
  SCHEDULER: z.enum(["true", "false"]).default("true"),
  /**
   * The in-process 30 s timer that used to be the only thing calling `tick`. On the AWS
   * stages EventBridge Scheduler calls the tick route once a minute instead, so the api stack
   * sets this to `false` and the timer stays off; unset, it follows `STAGE` — on for `local`
   * (a laptop has no EventBridge schedule), off everywhere else. `SCHEDULER=false` wins over it.
   */
  SCHEDULER_IN_PROCESS: z.enum(["true", "false"]).optional(),
  /**
   * Shared secret the EventBridge tick Lambda presents as `Authorization: Bearer` on
   * `/api/internal/scheduler/tick`. Generated per stage by the secrets stack
   * (`starfield/<stage>/scheduler-token`). Empty = the route is closed (401), which is what a
   * laptop wants: it ticks in process.
   */
  SCHEDULER_TOKEN: z.string().default(""),
  /**
   * Bearer token the internal support console presents on `/api/staff/*`. It is the
   * only thing that opens those routes: no user session reaches them. Empty **closes** the
   * surface — every staff route answers 404 — so a stage without the secret does not admit it
   * exists. Generated per stage and kept in the app secret; never in the repository.
   */
  STAFF_API_TOKEN: z.string().default(""),
  /** Local artifact store root; ARTIFACTS_BUCKET switches to S3. */
  ARTIFACTS_DIR: z.string().default(".artifacts"),
  ARTIFACTS_BUCKET: z.string().default(""),
  /**
   * The command that starts the metric compiler (`metric-compiler/compiler.py`), split on spaces.
   * The image sets it; empty = the folder's own `.venv`, which `uv sync` creates.
   */
  METRIC_COMPILER: z.string().default(""),
  /** Dev map of secret ARN → profile/channel secret JSON. Never used in production. */
  RUNNER_SECRETS_FILE: z.string().default(".runner-secrets.json"),
  /** Secrets Manager name prefix for connection/channel secrets created by the app. */
  SECRETS_PREFIX: z.string().default("starfield/dev"),
  GITHUB_WEBHOOK_SECRET: z.string().default(""),
  /** URL name of this stage's GitHub App (`github.com/apps/<slug>`); empty = no App yet. */
  GITHUB_APP_SLUG: z.string().default(""),
  /** Numeric App id, used as the JWT issuer when minting installation tokens. */
  GITHUB_APP_ID: z.string().default(""),
  /**
   * The App's RSA private key, which signs those JWTs. Two ways in, so a laptop never needs the
   * value inline and a Fargate task never needs a file: `…_FILE` is a gitignored path (local dev,
   * `secrets/*.pem`), `…_B64` is the base64 of the same PEM and is what the stage secret carries.
   */
  GITHUB_APP_PRIVATE_KEY_FILE: z.string().default(""),
  GITHUB_APP_PRIVATE_KEY_B64: z.string().default(""),
  /**
   * The App's OAuth client, used for one thing: after an install GitHub returns a
   * one-time `code`; the setup callback trades it for a user token, asks which installations
   * that user can access, and drops the token. With a client id set, the callback refuses a
   * return without a code. Empty = the App has "Request user authorization" off (tests, a
   * fresh stage before its App exists).
   */
  GITHUB_APP_CLIENT_ID: z.string().default(""),
  GITHUB_APP_CLIENT_SECRET: z.string().default(""),
  SMTP_URL: z.string().default(""),
  /** Verified SES sender; when set, email channels send through SESv2 instead of the console. */
  EMAIL_FROM: z.string().default(""),
  /**
   * Host names alert webhooks may reach even though they resolve to internal addresses
   * (comma-separated). Empty by default: alerts go to public hosts only (lib/outbound.ts).
   */
  ALERT_ALLOWED_PRIVATE_HOSTS: z.string().default(""),
  /** poll = a long-lived runner polls claim (dev); ecs = one Fargate task per queued run. */
  RUNNER_LAUNCH: z.enum(["poll", "ecs"]).default("poll"),
  RUNNER_CLUSTER: z.string().default(""),
  /** Task definition family (latest revision is used). */
  RUNNER_TASK_DEF: z.string().default(""),
  /** Comma-separated private subnet ids for runner tasks. */
  RUNNER_SUBNETS: z.string().default(""),
  RUNNER_SG: z.string().default(""),
  /** Stages without a NAT gateway run runner tasks in public subnets and need a public IP. */
  RUNNER_PUBLIC_IP: z.enum(["true", "false"]).default("false"),
  RUNNER_MAX_CONCURRENT: z.coerce.number().int().min(1).default(5),
  PUBLIC_ORIGIN: z.string().default("http://localhost:5173"),
  WORKOS_CLIENT_ID: z.string().default(""),
  WORKOS_API_KEY: z.string().default(""),
  WORKOS_REDIRECT_URI: z.string().default("http://localhost:5173/api/auth/callback"),
  WEB_ORIGIN: z.string().default("http://localhost:5173"),
});

export const env = Env.parse(process.env);
if (!env.DATABASE_URL) {
  if (!env.DB_HOST || !env.DB_USER)
    throw new Error("DATABASE_URL (or DB_HOST/DB_USER/DB_PASSWORD) is required");
  const u = new URL(`postgresql://${env.DB_HOST}:${env.DB_PORT}/${env.DB_NAME}`);
  u.username = env.DB_USER;
  u.password = env.DB_PASSWORD;
  u.searchParams.set("sslmode", "require");
  env.DATABASE_URL = u.toString();
  process.env.DATABASE_URL = env.DATABASE_URL;
}
if (!env.RUNNER_TOKEN) {
  if (env.NODE_ENV === "production") throw new Error("RUNNER_TOKEN is required in production");
  env.RUNNER_TOKEN = `dev-${Math.random().toString(36).slice(2, 12)}`;
  console.log(
    `[env] RUNNER_TOKEN not set; using ${env.RUNNER_TOKEN} for this process (set it in .env to keep it stable)`,
  );
}
export const isProd = env.NODE_ENV === "production";
/**
 * Whether this process runs the scheduler timer itself. Off wherever EventBridge Scheduler calls
 * the tick route (every AWS stage), so a stage never ticks twice; the tick route works either way.
 */
export const schedulerInProcess =
  env.SCHEDULER === "true" &&
  (env.SCHEDULER_IN_PROCESS ?? (env.STAGE === "local" ? "true" : "false")) === "true";
export const devLoginEnabled = !isProd && env.AUTH_DEV_LOGIN === "true";
export const workosEnabled = Boolean(env.WORKOS_CLIENT_ID && env.WORKOS_API_KEY);

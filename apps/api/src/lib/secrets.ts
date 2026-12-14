import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ConnectionType } from "@starfield/contracts";
import { afterCommit } from "../db";
import { env, isProd } from "../env";
import { parseDetails, profileFromDetails } from "./connections";
import { SAMPLE_SECRET } from "./plan";

const cache = new Map<string, { value: Record<string, unknown> | null; at: number }>();
const CACHE_MS = 5 * 60_000;
// biome-ignore lint/suspicious/noExplicitAny: SDK type only exists after the lazy import.
let sm: any = null;

const devFile = () => resolve(process.cwd(), "../..", env.RUNNER_SECRETS_FILE);
const readDevMap = (): Record<string, Record<string, unknown>> => {
  try {
    return JSON.parse(readFileSync(devFile(), "utf8"));
  } catch {
    return {};
  }
};

/**
 * Resolves a secret reference to its value. Postgres only ever stores the reference.
 * - `local://duckdb` → a DuckDB file under ARTIFACTS_DIR (no secret needed).
 * - dev: a JSON map in RUNNER_SECRETS_FILE `{ "<ref>": { ...credentials } }`.
 * - prod: AWS Secrets Manager (ARN or name of a JSON secret; cached for five minutes).
 */
export async function resolveSecret(ref: string): Promise<Record<string, unknown> | null> {
  if (!ref) return null;
  if (ref === "local://duckdb" || ref === SAMPLE_SECRET) return null;
  if (!isProd) return readDevMap()[ref] ?? null;
  const hit = cache.get(ref);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const { GetSecretValueCommand, SecretsManagerClient } = await import(
    "@aws-sdk/client-secrets-manager"
  );
  sm = sm ?? new SecretsManagerClient({});
  const out = await sm.send(new GetSecretValueCommand({ SecretId: ref }));
  const raw: string | undefined = out.SecretString;
  let value: Record<string, unknown> | null = null;
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      value = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      value = { value: raw };
    }
  }
  cache.set(ref, { value, at: Date.now() });
  return value;
}

/** Writes credentials for a reference: Secrets Manager in prod, the dev JSON map locally. */
export async function storeSecret(ref: string, value: Record<string, unknown>): Promise<void> {
  cache.delete(ref);
  if (!isProd) {
    const map = readDevMap();
    map[ref] = value;
    writeFileSync(devFile(), `${JSON.stringify(map, null, 2)}\n`);
    return;
  }
  const {
    CreateSecretCommand,
    PutSecretValueCommand,
    ResourceNotFoundException,
    SecretsManagerClient,
  } = await import("@aws-sdk/client-secrets-manager");
  sm = sm ?? new SecretsManagerClient({});
  const SecretString = JSON.stringify(value);
  try {
    await sm.send(new PutSecretValueCommand({ SecretId: ref, SecretString }));
  } catch (e) {
    if (!(e instanceof ResourceNotFoundException)) throw e;
    await sm.send(
      new CreateSecretCommand({
        Name: ref,
        SecretString,
        Description: "starfield warehouse/channel credentials",
      }),
    );
  }
}

/**
 * A fresh reference for one credential write, built from immutable IDs only: a renamed workspace
 * or a reused connection name can never point two rows at the same secret.
 */
export function newSecretRef(workspaceId: string, kind: "connection" | "channel"): string {
  return `${env.SECRETS_PREFIX}/${workspaceId}/${kind}-${randomUUID()}`;
}

/**
 * Saves credentials so that the database and the secret store cannot disagree. The value goes to
 * a new reference before the transaction commits, and the caller stores that reference on the
 * row. If the request rolls back, the row still points at the old, untouched secret and the new
 * one is an orphan nothing reads; once it commits, the old secret is deleted.
 * Returns the reference to store.
 */
export async function replaceSecret(
  workspaceId: string,
  kind: "connection" | "channel",
  previous: string | null,
  value: Record<string, unknown>,
): Promise<string> {
  const ref = newSecretRef(workspaceId, kind);
  await storeSecret(ref, value);
  if (previous && previous !== ref)
    afterCommit(() => {
      deleteSecret(previous).catch((e) =>
        console.error(`could not delete replaced secret ${previous}:`, (e as Error).message),
      );
    });
  return ref;
}

/** Removes a secret; a missing one is not an error. Secrets Manager keeps it for 7 days. */
export async function deleteSecret(ref: string): Promise<void> {
  cache.delete(ref);
  if (!ref || ref === "local://duckdb" || ref === SAMPLE_SECRET) return;
  if (!isProd) {
    const map = readDevMap();
    if (!(ref in map)) return;
    delete map[ref];
    writeFileSync(devFile(), `${JSON.stringify(map, null, 2)}\n`);
    return;
  }
  const { DeleteSecretCommand, ResourceNotFoundException, SecretsManagerClient } = await import(
    "@aws-sdk/client-secrets-manager"
  );
  sm = sm ?? new SecretsManagerClient({});
  try {
    await sm.send(new DeleteSecretCommand({ SecretId: ref, RecoveryWindowInDays: 7 }));
  } catch (e) {
    if (!(e instanceof ResourceNotFoundException)) throw e;
  }
}

/** Builds the dbt profile target for an environment; secrets are merged in and never logged. */
export async function profileFor(
  connection: { type: string; secretArn: string; details: unknown },
  environment: { schema: string; threads: number },
  projectSlug: string,
): Promise<Record<string, unknown>> {
  // The sample's database file is chosen by the runner inside the run's workdir (RunSpec.sample).
  if (connection.secretArn === SAMPLE_SECRET)
    return { type: "duckdb", schema: environment.schema, threads: environment.threads };
  if (connection.secretArn === "local://duckdb") {
    return {
      type: "duckdb",
      path: resolve(process.cwd(), "../..", env.ARTIFACTS_DIR, "duckdb", `${projectSlug}.duckdb`),
      schema: environment.schema,
      threads: environment.threads,
    };
  }
  const secret = await resolveSecret(connection.secretArn);
  if (!secret) {
    throw new Error(
      `no credentials for connection "${connection.type}" (secret ${connection.secretArn || "unset"})`,
    );
  }
  const details = parseDetails(connection.type as ConnectionType, connection.details);
  return profileFromDetails(details, secret, environment);
}

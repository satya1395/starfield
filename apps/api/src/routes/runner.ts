import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  asDbtLine,
  ConnectionTestFinish,
  type ConnectionTestSpec,
  dbtVersionOf,
  RUNNER_PROTOCOL_SAMPLE,
  RUNNER_PROTOCOLS,
  RunnerClaimRequest,
  RunnerFinish,
  RunnerHeartbeat,
  RunnerLogBatch,
  RunnerResultsBatch,
  RunnerStepUpdate,
  RunSpec,
} from "@starfield/contracts";
import { and, asc, desc, eq, max, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { stream } from "hono/streaming";
import { ZodError } from "zod";
import { getDb, getSystemDb, schema, withTenant } from "../db";
import { env } from "../env";
import { artifactKey, artifactStore, artifactText } from "../lib/artifacts";
import { startCheck } from "../lib/checkRuns";
import { finalizeRun } from "../lib/finalizeRun";
import { cloneToken } from "../lib/github";
import { badRequest, notFound, unauthorized, upgradeRequired } from "../lib/http";
import { ingestManifest, type ParsedManifest, parseManifest } from "../lib/manifest";
import { ingestMetrics, parseMetrics, semanticTables } from "../lib/metricLayer";
import { metric } from "../lib/metrics";
import { defineRoute, newRouter } from "../lib/openapi";
import { waitsForPullRequest } from "../lib/runQueue";
import { profileFor, resolveSecret } from "../lib/secrets";

const bearer = (c: { req: { header: (n: string) => string | undefined } }) => {
  const header = c.req.header("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7) : "";
};

/** Constant-time equality for two shared secrets; an empty secret never matches. */
export const sameToken = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
};

/**
 * A runner was refused (shared token, run token or protocol): counted, because a burst of these
 * right after a deploy means runners and the API no longer agree, and the deploy rolls back.
 */
function runnerRefused<E extends HTTPException>(error: E): E {
  metric("RunnerAuthRejected");
  return error;
}

/** Bearer RUNNER_TOKEN, compared in constant time. Only `claim` accepts it. */
export const requireRunner: MiddlewareHandler = async (c, next) => {
  if (!sameToken(bearer(c), env.RUNNER_TOKEN))
    throw runnerRefused(unauthorized("Runner token rejected"));
  await next();
};

/** A claim error the client did not cause (not a 4xx refusal, not an invalid body). */
const isServerError = (e: unknown) =>
  !(e instanceof ZodError) && !(e instanceof HTTPException && e.status < 500);

/**
 * The runner's protocol version from `X-Runner-Protocol` (a runner that sends none is on
 * protocol 1). Unsupported versions are refused here, at claim, with a message that names what
 * the API serves; a runner never finds out mid-run.
 */
function runnerProtocol(c: { req: { header: (n: string) => string | undefined } }): number {
  const raw = c.req.header("x-runner-protocol");
  const version = raw ? Number.parseInt(raw, 10) : 1;
  if (!(RUNNER_PROTOCOLS as readonly number[]).includes(version))
    throw runnerRefused(
      upgradeRequired(
        `Runner protocol ${Number.isNaN(version) ? raw : version} is not supported; this API serves ${RUNNER_PROTOCOLS.join(", ")}. Update the runner image.`,
      ),
    );
  return version;
}

/** Longest a run may take before its token stops working. */
const RUN_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

/** A fresh per-run token and the hash the database keeps; the token itself is never stored. */
function mintRunToken() {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token), expiresAt: new Date(Date.now() + RUN_TOKEN_TTL_MS) };
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

type RunRow = typeof schema.runs.$inferSelect;
type RunEnv = { Variables: { run: RunRow } };

/**
 * Bearer must be the token minted when *this* run was claimed: a runner can only report on the
 * work it holds, and a leaked shared token cannot touch another tenant's run.
 */
const requireRunToken: MiddlewareHandler<RunEnv> = async (c, next) => {
  // System pool: the tenant is not known until the run row is read.
  const [run] = await getSystemDb()
    .select()
    .from(schema.runs)
    .where(eq(schema.runs.id, c.req.param("id") ?? ""))
    .limit(1);
  if (!run) throw notFound("Run not found");
  if (
    !run.runnerTokenHash ||
    !run.runnerTokenExpiresAt ||
    run.runnerTokenExpiresAt.getTime() < Date.now() ||
    !sameToken(hashToken(bearer(c)), run.runnerTokenHash)
  )
    throw runnerRefused(unauthorized("Run token rejected"));
  // Everything the runner writes about this run is fenced to the run's workspace.
  await withTenant(run.workspaceId, async () => {
    // Check again under a key-share lock held to the end of this request. It does not block
    // heartbeats or other writes about the run, only `finish`, which takes the row's full lock
    // before clearing the token: finish waits for writes already in flight, and a write that
    // arrives after it reads the cleared token here and is refused.
    const [locked] = await getDb()
      .select()
      .from(schema.runs)
      .where(eq(schema.runs.id, run.id))
      .for("key share");
    if (!locked?.runnerTokenHash || !sameToken(hashToken(bearer(c)), locked.runnerTokenHash))
      throw runnerRefused(unauthorized("Run token rejected"));
    c.set("run", locked);
    await next();
  });
};

const historyChar = (status: string) =>
  status === "fail" || status === "error" ? "f" : status === "warn" ? "w" : "g";

/** A job's timeout ("45 min", "2 h", "90m") in seconds, or null when it sets none. */
export function timeoutSeconds(text: string): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)\s*$/i.exec(text);
  if (!m?.[1] || !m[2]) return null;
  const n = Number(m[1]) * (m[2].toLowerCase().startsWith("h") ? 3600 : 60);
  return n > 0 ? Math.round(n) : null;
}

/** An ISO timestamp the runner sent, or null when it is absent or unparseable. */
const parsedDate = (iso: string | null | undefined): Date | null => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Claims the oldest queued connection test for an adapter this runner has, or returns null. */
async function claimConnectionTest(
  runnerId: string,
  adapters: string,
): Promise<ConnectionTestSpec | null> {
  const db = getDb();
  const minted = mintRunToken();
  const claimed = await db.execute<{ id: string; connection_id: string }>(sql`
    update connection_tests set status = 'running', runner_id = ${runnerId}, claimed_at = now(),
      runner_token_hash = ${minted.hash}, runner_token_expires_at = ${minted.expiresAt}
    where id = (
      select t.id from connection_tests t
      join connections c on c.id = t.connection_id
      where t.status = 'queued' and lower(c.type::text) = any(${adapters}::text[])
      order by t.created_at limit 1 for update skip locked)
    returning id, connection_id`);
  const row = claimed.rows[0];
  if (!row) return null;
  const [cn] = await db
    .select()
    .from(schema.connections)
    .where(eq(schema.connections.id, row.connection_id))
    .limit(1);
  if (!cn) return null;
  try {
    const profile = await profileFor(
      cn,
      { schema: "starfield_test", threads: 1 },
      "connection-test",
    );
    return {
      kind: "connection_test",
      testId: row.id,
      runToken: minted.token,
      connectionType: cn.type,
      profile,
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const now = new Date();
    await db
      .update(schema.connectionTests)
      .set({ status: "fail", message, finishedAt: now })
      .where(eq(schema.connectionTests.id, row.id));
    await db
      .update(schema.connections)
      .set({ lastTestAt: now, lastTestStatus: "fail", lastTestMessage: message.slice(0, 500) })
      .where(eq(schema.connections.id, cn.id));
    return null;
  }
}

/** The newest production manifest.json artifact of a project (for `--defer --state`), or null. */
async function productionManifest(projectId: string) {
  const db = getDb();
  const rows = await db
    .select({ runId: schema.artifacts.runId, name: schema.artifacts.name })
    .from(schema.artifacts)
    .innerJoin(schema.runs, eq(schema.runs.id, schema.artifacts.runId))
    .innerJoin(schema.environments, eq(schema.environments.id, schema.runs.environmentId))
    .where(
      and(
        eq(schema.runs.projectId, projectId),
        eq(schema.environments.kind, "production"),
        eq(schema.artifacts.name, "manifest.json"),
        sql`${schema.runs.status} in ('succeeded', 'warning')`,
      ),
    )
    .orderBy(desc(schema.runs.number))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The environment a run belongs to, and what its artifacts may do to `models`. The environment
 * itself says whether its runs feed the project's lineage (`contributes_to_lineage`, false for
 * CI and for an upgrade probe's target): a build of a branch, or on another dbt line, is
 * not the project's shape and is not ingested at all. Only production is authoritative enough to
 * *remove* rows for nodes its manifest no longer has; other environments add and update.
 */
async function runEnvironment(environmentId: string) {
  const [row] = await getDb()
    .select({
      kind: schema.environments.kind,
      contributesToLineage: schema.environments.contributesToLineage,
    })
    .from(schema.environments)
    .where(eq(schema.environments.id, environmentId))
    .limit(1);
  if (!row) return { ingest: false, authoritative: false };
  return {
    ingest: row.contributesToLineage,
    authoritative: row.kind === "production" && row.contributesToLineage,
  };
}

/** Reads one already-stored artifact of this run back as JSON, or null. */
async function storedJson(runId: string, name: string): Promise<unknown> {
  const [row] = await getDb()
    .select({ storageKey: schema.artifacts.storageKey })
    .from(schema.artifacts)
    .where(and(eq(schema.artifacts.runId, runId), eq(schema.artifacts.name, name)))
    .limit(1);
  if (!row) return null;
  const text = await artifactText(row.storageKey);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Turns a just-uploaded `manifest.json` (or the `catalog.json` that follows it) into `models`
 * rows. Parsing is best-effort: a manifest the parser cannot read is logged and ignored, never
 * a failed upload — the run's own results are unaffected by it.
 */
async function ingestGraphArtifact(run: RunRow, name: string, bytes: Buffer) {
  const environment = await runEnvironment(run.environmentId);
  try {
    // A savepoint: a failed insert rolls back only the ingestion, never the artifact record or
    // anything else this request already wrote (an aborted transaction would lose all of it).
    await getDb().transaction(async () => {
      const parsedJson: unknown = JSON.parse(bytes.toString("utf8"));
      const manifest =
        name === "manifest.json" ? parsedJson : await storedJson(run.id, "manifest.json");
      if (!manifest) return;
      const catalog =
        name === "catalog.json" ? parsedJson : await storedJson(run.id, "catalog.json");
      const parsed = parseManifest(manifest, catalog);
      // Which model each test checks, and its SQL, come from the manifest, never from its name.
      if (name === "manifest.json" && environment.ingest)
        await describeTests(run.projectId, parsed.tests);
      if (!environment.ingest || parsed.nodes.length === 0) return;
      const result = await ingestManifest({
        workspaceId: run.workspaceId,
        projectId: run.projectId,
        parsed,
        authoritative: environment.authoritative,
      });
      console.log(
        `[runner] run ${run.number}: ${name} → ${result.upserted} nodes (${result.removed} removed), dbt ${parsed.dbtVersion || "?"}`,
      );
      // Metrics are in the manifest alone; a catalog that follows it changes none of them.
      if (name === "manifest.json") {
        const metrics = await ingestMetrics({
          workspaceId: run.workspaceId,
          projectId: run.projectId,
          metrics: parseMetrics(manifest),
          authoritative: environment.authoritative,
        });
        if (metrics.upserted || metrics.removed)
          console.log(
            `[runner] run ${run.number}: ${metrics.upserted} metrics (${metrics.removed} removed)`,
          );
        // Kept with this run's file. The model rows follow the latest upload, which may be of a
        // run that is still going, while `metric_sql` compiles from a finished one.
        await getDb()
          .update(schema.artifacts)
          .set({ tables: semanticTables(manifest) })
          .where(
            and(
              eq(schema.artifacts.workspaceId, run.workspaceId),
              eq(schema.artifacts.runId, run.id),
              eq(schema.artifacts.name, name),
            ),
          );
      }
    });
  } catch (e) {
    console.error(`[runner] run ${run.number}: ${name} could not be ingested:`, e);
  }
}

/** Graph artifacts above this size are stored but not parsed; parsing holds them in memory. */
const MAX_PARSED_ARTIFACT_BYTES = 200 * 1024 * 1024;

/**
 * Reads a body into memory if it is at most `limit` bytes. A larger body is handed back as a
 * stream that replays what was read and then the rest, so it can still be stored.
 */
export async function bufferUpTo(
  body: ReadableStream<Uint8Array>,
  limit: number,
): Promise<{ bytes: Buffer; rest: null } | { bytes: null; rest: ReadableStream<Uint8Array> }> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { bytes: Buffer.concat(chunks), rest: null };
    chunks.push(value);
    total += value.length;
    if (total > limit) break;
  }
  const rest = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      chunks.length = 0;
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return { bytes: null, rest };
}

/**
 * Copies what the manifest knows about each test onto its row: the model it checks, the file that
 * declares it and the SQL dbt ran for it. dbt compiles only the tests a command selects, so a
 * manifest without a test's SQL leaves the SQL from the last one that had it.
 */
async function describeTests(projectId: string, tests: ParsedManifest["tests"]) {
  if (!tests.length) return;
  await getDb().execute(sql`
    update tests t set model = m.model, file = coalesce(nullif(m.file, ''), t.file),
           compiled_sql = coalesce(nullif(m.sql, ''), t.compiled_sql), updated_at = now()
      from jsonb_to_recordset(${JSON.stringify(tests)}::jsonb)
           as m(name text, model text, file text, sql text)
     where t.project_id = ${projectId} and t.name = m.name`);
}

/**
 * Marks a run failed before any step ran: either it was claimed and its spec would not build, or
 * no runner ever claimed it (the scheduler's bounded launch sweep). `result` overrides the
 * sentence written on the run and the check run when the caller has a better one.
 */
export async function failUnstartableRun(
  runId: string,
  reason: string,
  opts: { result?: string } = {},
) {
  metric("RunCouldNotStart");
  const db = getDb();
  const now = new Date();
  const result = (opts.result ?? `Could not start: ${reason}`).slice(0, 200);
  await db
    .update(schema.runSteps)
    .set({ state: "skip", sub: "Skipped · run could not start" })
    .where(and(eq(schema.runSteps.runId, runId), eq(schema.runSteps.state, "pending")));
  await db
    .update(schema.runs)
    .set({
      status: "failed",
      result,
      finishedAt: now,
      durationMs: 0,
      progressPct: null,
      progressLabel: null,
      updatedAt: now,
    })
    .where(eq(schema.runs.id, runId));
  console.error(`[runner] run ${runId} failed to start: ${reason}`);
  const [failed] = await db.select().from(schema.runs).where(eq(schema.runs.id, runId)).limit(1);
  // `durationMs: null` on purpose: no step ran, so there is no compute to bill for.
  if (failed)
    await finalizeRun(failed, {
      status: "failed",
      summary: result,
      durationMs: null,
      couldNotStart: true,
    });
}

/** Loads everything the runner needs for a claimed run, resolving the warehouse profile. */
export async function buildSpec(id: string): Promise<RunSpec> {
  const db = getDb();
  const [run] = await db.select().from(schema.runs).where(eq(schema.runs.id, id)).limit(1);
  if (!run) throw notFound("Run not found");
  const [project] = await db
    .select()
    .from(schema.projects)
    .where(eq(schema.projects.id, run.projectId))
    .limit(1);
  const [workspace] = project
    ? await db
        .select()
        .from(schema.workspaces)
        .where(eq(schema.workspaces.id, project.workspaceId))
        .limit(1)
    : [];
  const [environment] = await db
    .select()
    .from(schema.environments)
    .where(eq(schema.environments.id, run.environmentId))
    .limit(1);
  const [connection] = environment
    ? await db
        .select()
        .from(schema.connections)
        .where(eq(schema.connections.id, environment.connectionId))
        .limit(1)
    : [];
  const [job] = run.jobId
    ? await db.select().from(schema.jobs).where(eq(schema.jobs.id, run.jobId)).limit(1)
    : [];
  const steps = await db
    .select()
    .from(schema.runSteps)
    .where(eq(schema.runSteps.runId, run.id))
    .orderBy(asc(schema.runSteps.index));
  const vars = project
    ? await db
        .select()
        .from(schema.projectEnvVars)
        .where(eq(schema.projectEnvVars.projectId, project.id))
    : [];
  if (!project || !workspace || !environment || !connection)
    throw badRequest("Run is missing its project, environment or connection");
  if (project.githubDisconnectedAt)
    throw badRequest(
      `${project.repoFullName} was removed from the GitHub installation; reconnect it on GitHub to run this project again`,
    );
  /**
   * A per-run clone token: one repository, read-only, an hour. It travels in the spec and dies
   * with the run — never written to `runs`, an artifact or a log. A failure here throws, so the
   * claim path fails the run with a sentence and `RunCouldNotStart` counts it.
   */
  const repoToken = project.installationId
    ? await cloneToken(project.installationId, project.repoFullName).catch((e: unknown) => {
        throw badRequest(
          `GitHub installation token: ${e instanceof Error ? e.message : String(e)}`,
        );
      })
    : null;
  // Secret variables are stored as secret references and resolved only into this spec, which
  // goes to the one runner that claimed the run and is never stored or logged.
  const envVars: Record<string, string> = {};
  const secretEnvKeys: string[] = [];
  for (const v of vars) {
    if (!v.secret) {
      envVars[v.key] = v.value;
      continue;
    }
    const secret = await resolveSecret(v.value).catch(() => null);
    const value =
      typeof secret?.value === "string"
        ? secret.value
        : Object.values(secret ?? {}).find((x): x is string => typeof x === "string");
    if (value === undefined)
      throw badRequest(`Secret variable ${v.key} has no value in the secret store`);
    envVars[v.key] = value;
    secretEnvKeys.push(v.key);
  }
  // `{number}` in a CI environment's schema is the pull request's number, so every push to the
  // same pull request rebuilds one schema; a run without one falls back to its own. The profile
  // dbt reads is built from the resolved name, not the template.
  const schemaName = environment.schema.replace("{number}", String(run.prNumber ?? run.number));
  // A job's own thread count and timeout win over the environment's default.
  const threads = job?.threads ?? environment.threads;
  const minted = mintRunToken();
  // A job may probe another dbt line than the project's pin; the run records what it built with.
  const line = asDbtLine(job?.dbtVersion ?? project.dbtVersion);
  const spec: RunSpec = {
    runId: run.id,
    runToken: minted.token,
    number: run.number,
    workspace: workspace.slug,
    project: project.slug,
    repo: {
      fullName: project.repoFullName,
      branch: project.repoBranch,
      // Only a full object name can be fetched; a run recorded with a short SHA
      // builds the branch head instead of failing at the clone.
      sha:
        run.gitSha &&
        /^[0-9a-f]{40}$/.test(run.gitSha) &&
        (run.kind === "ci" || run.kind === "merge")
          ? run.gitSha
          : null,
      subdirectory: project.repoSubdirectory,
      token: repoToken,
    },
    environment: {
      slug: environment.slug,
      schema: schemaName,
      threads,
      connectionType: connection.type,
      profile: await profileFor(connection, { schema: schemaName, threads }, project.slug),
    },
    timeoutSeconds: job ? timeoutSeconds(job.timeout) : null,
    steps: steps.map((s) => ({ index: s.index, name: s.name, command: s.command })),
    envVars,
    secretEnvKeys,
    generateDocs: job?.generateDocs ?? false,
    defer: job?.defer ?? false,
    // Served under this run's own token; the API resolves the production artifact server-side.
    deferManifest:
      job?.defer && (await productionManifest(project.id))
        ? `/api/runner/runs/${run.id}/defer-manifest`
        : null,
    sample: project.sample,
    dbt: { line, version: dbtVersionOf(line) },
  };
  await db
    .update(schema.runs)
    .set({
      startedAt: new Date(),
      result: "Starting",
      progressPct: 0,
      progressLabel: "claimed",
      runnerTokenHash: minted.hash,
      runnerTokenExpiresAt: minted.expiresAt,
      dbtVersion: dbtVersionOf(line),
    })
    .where(eq(schema.runs.id, run.id));
  await startCheck(run);
  return RunSpec.parse(spec);
}

/** Records a finished `dbt debug` on the test and its connection; runs inside the tenant scope. */
async function closeConnectionTest(
  id: string,
  body: ReturnType<typeof ConnectionTestFinish.parse>,
  now: Date,
) {
  const db = getDb();
  const [t] = await db
    .update(schema.connectionTests)
    .set({
      status: body.ok ? "ok" : "fail",
      message: body.message.slice(0, 2000),
      finishedAt: now,
      runnerTokenHash: null,
      runnerTokenExpiresAt: null,
    })
    .where(eq(schema.connectionTests.id, id))
    .returning();
  if (!t) throw notFound("Test not found");
  await db
    .update(schema.connections)
    .set({
      lastTestAt: now,
      lastTestStatus: body.ok ? "ok" : "fail",
      lastTestMessage: body.message.slice(0, 500),
      updatedAt: now,
    })
    .where(eq(schema.connections.id, t.connectionId));
  metric("ConnectionTest", 1, { dimensions: { Outcome: body.ok ? "ok" : "fail" } });
}

const router = newRouter<RunEnv["Variables"]>();
// The shared token only buys a claim; everything after is authorised by the run's own token.
router.use("/api/runner/claim", requireRunner);
router.use("/api/runner/runs/:id/*", requireRunToken);

export const runnerRoutes = router
  /** Atomically claims the oldest queued run (SKIP LOCKED) and returns the spec, or 204. */
  .openapi(
    defineRoute("post", "/api/runner/claim", {
      tags: ["runner"],
      internal: true,
      summary: "Claim the next queued run or connection test for this runner",
      // Not wired as `body`/`response`: `runnerProtocol(c)` (a header check) must run before the
      // body is validated to keep its precedence over a bad body, and the success response is one
      // of a connection-test spec, a run spec, or 204 — no single response contract. No `guard`:
      // authorised via the `requireRunner` `.use()` above, not an inline guard.
      responseDescription: "A connection test spec, a run spec, or 204 when there is no work",
    }),
    async (c) => {
      // A claim that fails on our side (database, secrets…) leaves every runner idle: counted for
      // the deploy alarms, then handled by the app's error handler as before.
      try {
        const protocol = runnerProtocol(c);
        const body = RunnerClaimRequest.parse(await c.req.json());
        const db = getDb();
        // Only hand out runs whose warehouse adapter this runner has installed.
        // Postgres array literal: drizzle's sql`` would bind a JS array as a single scalar.
        const adapters = `{${body.adapters
          .map((a) => a.toLowerCase().replace(/[^a-z0-9_-]/g, ""))
          .filter(Boolean)
          .join(",")}}`;
        // Connection tests are short and interactive: hand them out before runs.
        const test = await claimConnectionTest(body.runnerId, adapters);
        if (test) return c.json(test);
        // A run whose spec cannot be built (missing warehouse secret…) is failed on the spot and the
        // next queued run is offered instead, so one broken connection never blocks the queue.
        for (let attempt = 0; attempt < 5; attempt++) {
          const claimed = await db.execute<{ id: string }>(sql`
        update runs set status = 'running', claimed_at = now(), heartbeat_at = now(), runner_id = ${body.runnerId}, runner_protocol = ${protocol}, updated_at = now()
        where id = (
          select r.id from runs r
          join environments e on e.id = r.environment_id
          join connections c on c.id = e.connection_id
          join projects p on p.id = r.project_id
          where r.status = 'queued' and lower(c.type::text) = any(${adapters}::text[])
            and (not p.sample or ${protocol} >= ${RUNNER_PROTOCOL_SAMPLE})
            and not ${waitsForPullRequest("r")}
          order by r.created_at limit 1 for update skip locked)
        returning id`);
          const id = claimed.rows[0]?.id;
          if (!id) break;
          try {
            return c.json(await buildSpec(id));
          } catch (e) {
            await failUnstartableRun(id, e instanceof Error ? e.message : String(e));
          }
        }
        return c.body(null, 204);
      } catch (e) {
        if (isServerError(e)) metric("RunnerClaimFailed");
        throw e;
      }
    },
  )

  .openapi(
    defineRoute("post", "/api/runner/connection-tests/:id/finish", {
      tags: ["runner"],
      internal: true,
      summary: "Record the outcome of a claimed connection test",
      // No `guard`: authorised inline (bearer compared to the test's own runner token), not by
      // one of the router-level `.use()` middlewares.
      body: ConnectionTestFinish,
      responseDescription: "Acknowledged",
    }),
    async (c) => {
      const body = ConnectionTestFinish.parse(await c.req.json());
      const now = new Date();
      // System pool for the lookup (tenant unknown yet); the update runs inside the tenant scope.
      const [pending] = await getSystemDb()
        .select({
          workspaceId: schema.connectionTests.workspaceId,
          hash: schema.connectionTests.runnerTokenHash,
          expiresAt: schema.connectionTests.runnerTokenExpiresAt,
        })
        .from(schema.connectionTests)
        .where(eq(schema.connectionTests.id, c.req.param("id") as string))
        .limit(1);
      if (!pending) throw notFound("Test not found");
      if (
        !pending.hash ||
        !pending.expiresAt ||
        pending.expiresAt.getTime() < now.getTime() ||
        !sameToken(hashToken(bearer(c)), pending.hash)
      )
        throw runnerRefused(unauthorized("Run token rejected"));
      await withTenant(pending.workspaceId, () =>
        closeConnectionTest(c.req.param("id") as string, body, now),
      );
      return c.json({ ok: true });
    },
  )

  /** Production manifest for this run's deferred CI build, resolved server-side within its project. */
  .openapi(
    defineRoute("get", "/api/runner/runs/:id/defer-manifest", {
      tags: ["runner"],
      internal: true,
      summary: "Get the production manifest to defer against for this run's CI build",
      // No `guard`: authorised via the `requireRunToken` `.use()` above.
      responseDescription: "Streamed manifest.json bytes",
    }),
    async (c) => {
      const found = await productionManifest(c.get("run").projectId);
      if (!found) throw notFound("No production manifest yet");
      return streamArtifact(c, found.runId, found.name);
    },
  )

  .openapi(
    defineRoute("post", "/api/runner/runs/:id/heartbeat", {
      tags: ["runner"],
      internal: true,
      summary: "Heartbeat a claimed run and learn whether it should cancel",
      // No `guard`: authorised via the `requireRunToken` `.use()` above.
      response: RunnerHeartbeat,
    }),
    async (c) => {
      const run = c.get("run");
      await getDb()
        .update(schema.runs)
        .set({ heartbeatAt: new Date() })
        .where(eq(schema.runs.id, run.id));
      return c.json(
        RunnerHeartbeat.parse({
          cancelRequested: run.cancelRequested || run.status === "cancelled",
          status: run.status,
        }),
      );
    },
  )

  .openapi(
    defineRoute("patch", "/api/runner/runs/:id/steps/:index", {
      tags: ["runner"],
      internal: true,
      summary: "Update the state of one run step",
      // No `guard`: authorised via the `requireRunToken` `.use()` above.
      body: RunnerStepUpdate,
      responseDescription: "Acknowledged",
    }),
    async (c) => {
      const run = c.get("run");
      const index = Number(c.req.param("index"));
      const body = RunnerStepUpdate.parse(await c.req.json());
      const db = getDb();
      await db
        .update(schema.runSteps)
        .set({
          state: body.state,
          sub:
            body.sub ??
            (body.state === "run"
              ? "Running…"
              : body.state === "pass"
                ? "Done"
                : body.state === "fail"
                  ? "Failed"
                  : "Skipped"),
          errors: body.errors ?? 0,
          warnings: body.warnings ?? 0,
          seconds: Math.round(body.seconds ?? 0),
          progress: body.state === "run" ? 0 : null,
        })
        .where(and(eq(schema.runSteps.runId, run.id), eq(schema.runSteps.index, index)));
      const steps = await db
        .select()
        .from(schema.runSteps)
        .where(eq(schema.runSteps.runId, run.id));
      const total = steps.length || 1;
      const done = steps.filter(
        (s) => s.state === "pass" || s.state === "fail" || s.state === "skip",
      ).length;
      const current = steps.find((s) => s.state === "run");
      await db
        .update(schema.runs)
        .set({
          progressPct: Math.round((done / total) * 100),
          progressLabel: current
            ? `step ${current.index} of ${total} · ${current.name}`
            : `step ${done} of ${total}`,
          result: current ? `step ${current.index} of ${total}` : run.result,
          heartbeatAt: new Date(),
        })
        .where(eq(schema.runs.id, run.id));
      return c.json({ ok: true });
    },
  )

  .openapi(
    defineRoute("post", "/api/runner/runs/:id/logs", {
      tags: ["runner"],
      internal: true,
      summary: "Append a batch of log lines for a run step",
      // No `guard`: authorised via the `requireRunToken` `.use()` above.
      body: RunnerLogBatch,
      responseDescription: "Acknowledged, with the last stored line number",
    }),
    async (c) => {
      const run = c.get("run");
      const body = RunnerLogBatch.parse(await c.req.json());
      if (body.lines.length === 0) return c.json({ ok: true });
      const db = getDb();
      const [agg] = await db
        .select({ n: max(schema.runLogs.n), g: max(schema.runLogs.collapseGroup) })
        .from(schema.runLogs)
        .where(and(eq(schema.runLogs.runId, run.id), eq(schema.runLogs.step, body.step)));
      let n = agg?.n ?? 0;
      let group = agg?.g ?? 0;
      let inGroup = false;
      const rows = body.lines.map((l) => {
        n += 1;
        if (l.routine) {
          if (!inGroup) {
            group += 1;
            inGroup = true;
          }
        } else inGroup = false;
        return {
          workspaceId: run.workspaceId,
          runId: run.id,
          step: body.step,
          n,
          ts: l.ts,
          level: l.level,
          msg: l.msg,
          hl: l.hl ?? false,
          collapseGroup: l.routine ? group : null,
        };
      });
      await db.insert(schema.runLogs).values(rows);
      await db
        .update(schema.runs)
        .set({ heartbeatAt: new Date() })
        .where(eq(schema.runs.id, run.id));
      return c.json({ ok: true, n });
    },
  )

  .openapi(
    defineRoute("post", "/api/runner/runs/:id/results", {
      tags: ["runner"],
      internal: true,
      summary: "Record dbt node results (models, tests, sources) for a run step",
      // No `guard`: authorised via the `requireRunToken` `.use()` above.
      body: RunnerResultsBatch,
      responseDescription: "Acknowledged",
    }),
    async (c) => {
      const run = c.get("run");
      const body = RunnerResultsBatch.parse(await c.req.json());
      // dbt's word for a source it could not read. Stored as an error, like every other failure,
      // so nothing that reads results can take it for a check that passed.
      for (const nd of body.nodes) if (/^runtime[ _]error$/i.test(nd.status)) nd.status = "error";
      const db = getDb();
      if (body.nodes.length)
        await db.insert(schema.runResults).values(
          body.nodes.map((nd) => ({
            workspaceId: run.workspaceId,
            runId: run.id,
            step: body.step,
            uniqueId: nd.uniqueId,
            type: nd.type,
            name: nd.name,
            status: nd.status,
            executionMs: nd.executionMs,
            rows: nd.rows,
            failures: nd.failures,
            // Source nodes only; `rows` is null for them, so the Sources tab reads these instead.
            freshnessMinutes: nd.freshnessMinutes ?? null,
            maxLoadedAt: parsedDate(nd.maxLoadedAt),
            message: nd.message,
          })),
        );
      // Tests and sources are project-level quality state, kept in sync with the latest results of
      // the environments that record lineage. A CI or other non-lineage build keeps its own
      // results above but never changes what the project shows.
      if (!(await runEnvironment(run.environmentId)).ingest) return c.json({ ok: true });
      const testRows = await db
        .select()
        .from(schema.tests)
        .where(eq(schema.tests.projectId, run.projectId));
      for (const nd of body.nodes) {
        // A skipped test did not run (usually its model failed): it neither passes nor clears a
        // failure, so it leaves the test's status and history as they were.
        if (nd.type === "test" && nd.status === "skipped") continue;
        if (nd.type === "test") {
          const status =
            nd.status === "fail" || nd.status === "error"
              ? "fail"
              : nd.status === "warn"
                ? "warn"
                : "pass";
          const existing = testRows.find((t) => t.name === nd.name);
          if (existing)
            await db
              .update(schema.tests)
              .set({
                status,
                rows: nd.failures ?? 0,
                history: `${existing.history.slice(1)}${historyChar(nd.status)}`,
                lastRunAt: new Date(),
                updatedAt: new Date(),
              })
              .where(eq(schema.tests.id, existing.id));
          else {
            await db.insert(schema.tests).values({
              workspaceId: run.workspaceId,
              projectId: run.projectId,
              name: nd.name,
              // Filled in from the manifest, which the runner uploads right after the results.
              model: "",
              type: (["not_null", "unique", "relationships", "accepted_values"].find((t) =>
                nd.name.startsWith(t),
              ) ?? "custom") as string,
              severity: status === "warn" ? "warn" : "error",
              status,
              rows: nd.failures ?? 0,
              // One real result; "." is a run that never happened, drawn as empty.
              history: `.............${historyChar(nd.status)}`,
              lastRunAt: new Date(),
            });
          }
        }
        if (nd.type === "source") {
          const [src] = await db
            .select()
            .from(schema.sources)
            .where(
              and(eq(schema.sources.projectId, run.projectId), eq(schema.sources.name, nd.name)),
            )
            .limit(1);
          const ch = nd.status === "error" ? "f" : nd.status === "warn" ? "w" : "g";
          // `freshnessMinutes` is dbt's age for the source; `rows` stays what its name says.
          const lagMinutes = nd.freshnessMinutes ?? src?.lagMinutes ?? 0;
          // A check that could not read the source says nothing about when it was loaded.
          const loadedAt =
            parsedDate(nd.maxLoadedAt) ??
            (nd.freshnessMinutes == null
              ? (src?.lastLoadedAt ?? null)
              : new Date(Date.now() - lagMinutes * 60_000));
          // dbt's own rules for this source, when it has them: Home judges health by the saved
          // thresholds, so they must be the ones dbt used for this result's status.
          const thresholds = {
            ...(nd.warnAfter ? { warnAfter: nd.warnAfter } : {}),
            ...(nd.errorAfter ? { errorAfter: nd.errorAfter } : {}),
          };
          if (src)
            await db
              .update(schema.sources)
              .set({
                history: `${src.history.slice(1)}${ch}`,
                lagMinutes,
                lastLoadedAt: loadedAt,
                note: nd.message || src.note,
                ...thresholds,
                updatedAt: new Date(),
              })
              .where(eq(schema.sources.id, src.id));
          // The first freshness result for a source creates it; dbt is the source of truth.
          else
            await db
              .insert(schema.sources)
              .values({
                workspaceId: run.workspaceId,
                projectId: run.projectId,
                name: nd.name,
                loader: "",
                lagMinutes,
                lastLoadedAt: loadedAt,
                note: nd.message,
                ...thresholds,
                // One real result; "." is a check that never happened, drawn as empty.
                history: `${".".repeat(23)}${ch}`,
              })
              .onConflictDoNothing();
        }
      }
      return c.json({ ok: true });
    },
  )

  .openapi(
    defineRoute("post", "/api/runner/runs/:id/artifacts/:name", {
      tags: ["runner"],
      internal: true,
      summary: "Upload an artifact file for a run",
      // Not wired as `body`: the body is a raw (possibly large) file stream, buffered only for the
      // graph artifacts (manifest.json/catalog.json) and otherwise piped straight to storage — not
      // a JSON contract to validate. No `guard`: authorised via the `requireRunToken` `.use()` above.
      responseDescription: "Artifact stored",
    }),
    async (c) => {
      const run = c.get("run");
      const name = (c.req.param("name") as string).replace(/[^a-zA-Z0-9._-]/g, "_");
      const key = artifactKey(run.workspaceId, run.id, name);
      const body = c.req.raw.body;
      if (!body) throw badRequest("Empty body");
      // The graph artifacts are read as well as stored, so they are buffered rather than piped,
      // up to a size the API can hold; a larger one is stored like any file and not parsed.
      const graph = name === "manifest.json" || name === "catalog.json";
      const read = graph
        ? await bufferUpTo(body, MAX_PARSED_ARTIFACT_BYTES)
        : { bytes: null, rest: body };
      if (graph && !read.bytes)
        console.warn(`[runner] run ${run.number}: ${name} is too large to parse; stored only`);
      const bytes = read.bytes;
      const size = await artifactStore().put(key, bytes ?? read.rest);
      const db = getDb();
      await db
        .insert(schema.artifacts)
        .values({
          workspaceId: run.workspaceId,
          runId: run.id,
          name,
          size,
          storageKey: key,
          contentType: c.req.header("content-type") ?? "application/octet-stream",
        })
        .onConflictDoUpdate({
          target: [schema.artifacts.runId, schema.artifacts.name],
          // Of the file that was there before, until this one is parsed.
          set: { size, storageKey: key, tables: null },
        });
      await db
        .update(schema.runs)
        .set({ artifactsPrefix: artifactKey(run.workspaceId, run.id, "") })
        .where(eq(schema.runs.id, run.id));
      // Lineage and Model detail are built from the manifest, so it is parsed as it lands rather
      // than on read. A manifest that will not parse fails the upload for nobody: the run goes on.
      if (bytes) await ingestGraphArtifact(run, name, bytes);
      return c.json({ ok: true, size });
    },
  )

  .openapi(
    defineRoute("post", "/api/runner/runs/:id/finish", {
      tags: ["runner"],
      internal: true,
      summary: "Finish a claimed run",
      // No `guard`: authorised via the `requireRunToken` `.use()` above.
      body: RunnerFinish,
      responseDescription: "Acknowledged",
    }),
    async (c) => {
      const run = c.get("run");
      const body = RunnerFinish.parse(await c.req.json());
      const db = getDb();
      // Waits for this run's in-flight writes (they hold key-share locks) before the token dies.
      await db
        .select({ id: schema.runs.id })
        .from(schema.runs)
        .where(eq(schema.runs.id, run.id))
        .for("update");
      const now = new Date();
      const durationMs = run.startedAt ? now.getTime() - run.startedAt.getTime() : null;
      await db
        .update(schema.runs)
        .set({
          status: body.status,
          result: body.summary,
          finishedAt: now,
          durationMs,
          progressPct: null,
          progressLabel: null,
          fixedOnRetry: body.status === "succeeded" && run.retries > 0,
          updatedAt: now,
          // The run's token dies with the run.
          runnerTokenHash: null,
          runnerTokenExpiresAt: null,
        })
        .where(eq(schema.runs.id, run.id));
      if (body.status !== "succeeded" && body.status !== "warning") {
        if (body.status === "cancelled") {
          await db
            .update(schema.runSteps)
            .set({ state: "cancel", sub: "Cancelled" })
            .where(and(eq(schema.runSteps.runId, run.id), eq(schema.runSteps.state, "run")));
        }
        const pending = await db
          .select()
          .from(schema.runSteps)
          .where(and(eq(schema.runSteps.runId, run.id), eq(schema.runSteps.state, "pending")));
        for (const s of pending)
          await db
            .update(schema.runSteps)
            .set({
              state: "skip",
              sub:
                body.status === "cancelled"
                  ? "Skipped · run cancelled"
                  : "Skipped · previous step failed",
            })
            .where(eq(schema.runSteps.id, s.id));
      }
      await finalizeRun(run, { status: body.status, summary: body.summary, durationMs });
      return c.json({ ok: true });
    },
  );

/** Tenant-facing artifact download (mounted from runs routes). */
export async function streamArtifact(c: Parameters<typeof stream>[0], runId: string, name: string) {
  const [row] = await getDb()
    .select()
    .from(schema.artifacts)
    .where(and(eq(schema.artifacts.runId, runId), eq(schema.artifacts.name, name)))
    .limit(1);
  if (!row) throw notFound("Artifact not found");
  const body = await artifactStore().get(row.storageKey);
  if (!body) throw notFound("Artifact file missing");
  c.header("content-type", row.contentType);
  c.header("content-disposition", `attachment; filename="${row.name}"`);
  return stream(c, async (s) => {
    for await (const chunk of body) await s.write(chunk as Uint8Array);
  });
}

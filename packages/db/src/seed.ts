import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fx from "@starfield/fixtures";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createDb } from "./index";
import * as s from "./schema";

/**
 * Seeds a local database with the fixture workspace ("Acme Data"). Idempotent: wipes and
 * recreates everything. Public ids in the API are slugs, so links from the mocks stay valid.
 *   pnpm db:seed
 */

function loadEnv() {
  if (process.env.DATABASE_URL) return;
  try {
    for (const line of readFileSync(resolve(process.cwd(), "../../.env"), "utf8").split("\n")) {
      const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
      if (m?.[1] && !process.env[m[1]]) process.env[m[1]] = m[2] ?? "";
    }
  } catch {}
}

/** Merges entries into the local secret map (RUNNER_SECRETS_FILE, git-ignored). */
function writeDevSecrets(entries: Record<string, unknown>) {
  if (process.env.NODE_ENV === "production" || !Object.keys(entries).length) return;
  const file = resolve(
    process.cwd(),
    "../..",
    process.env.RUNNER_SECRETS_FILE || ".runner-secrets.json",
  );
  let map: Record<string, unknown> = {};
  try {
    map = JSON.parse(readFileSync(file, "utf8"));
  } catch {}
  writeFileSync(file, `${JSON.stringify({ ...map, ...entries }, null, 2)}\n`, { mode: 0o600 });
}

const NOW = new Date();
const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Turns fixture phrases like "18 min ago", "Yesterday 14:22", "Sat 06:00", "Aug 24" into dates. */
export function parseWhen(w: string): Date {
  const t = new Date(NOW);
  const at = (hm?: string) => {
    if (hm) {
      const [h, m] = hm.split(":").map(Number);
      t.setHours(h ?? 0, m ?? 0, 0, 0);
    }
    return t;
  };
  if (/^(just now|now)$/i.test(w)) return t;
  const min = /^(\d+) ?min ago$/.exec(w);
  if (min) return new Date(t.getTime() - Number(min[1]) * 60_000);
  const hours = /^(\d+) ?h ago$/.exec(w);
  if (hours) return new Date(t.getTime() - Number(hours[1]) * 3_600_000);
  const dayCount = /^(\d+) ?(d|days?) ago$/.exec(w);
  if (dayCount) return new Date(t.getTime() - Number(dayCount[1]) * 86_400_000);
  const weeks = /^(\d+) weeks? ago$/.exec(w);
  if (weeks) return new Date(t.getTime() - Number(weeks[1]) * 7 * 86_400_000);
  const today = /^Today (\d\d:\d\d)$/.exec(w);
  if (today) return at(today[1]);
  const yesterday = /^Yesterday(?: (\d\d:\d\d))?$/.exec(w);
  if (yesterday) {
    t.setDate(t.getDate() - 1);
    return at(yesterday[1]);
  }
  const weekday = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)(?: (\d\d:\d\d))?$/.exec(w);
  if (weekday) {
    const target = days.indexOf(weekday[1] ?? "");
    let back = (t.getDay() - target + 7) % 7;
    if (back === 0) back = 7;
    t.setDate(t.getDate() - back);
    return at(weekday[2]);
  }
  const monthDay = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d+)(?:, (\d{4}))?/.exec(w);
  if (monthDay) {
    return new Date(
      Number(monthDay[3] ?? t.getFullYear()),
      months.indexOf(monthDay[1] ?? ""),
      Number(monthDay[2]),
      9,
      0,
      0,
    );
  }
  return new Date(t.getTime() - 7 * 86_400_000);
}

export function parseDuration(d: string | null | undefined): number | null {
  if (!d || d === "—") return null;
  let ms = 0;
  const h = /(\d+)h/.exec(d);
  const m = /(\d+)m/.exec(d);
  const sec = /(\d+)s/.exec(d);
  if (h) ms += Number(h[1]) * 3_600_000;
  if (m) ms += Number(m[1]) * 60_000;
  if (sec) ms += Number(sec[1]) * 1_000;
  return ms || null;
}

const initials = (n: string) =>
  n
    .split(/\s+/)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("")
    .slice(0, 2);

/** Plausible per-type settings for the sample connections (secrets do not exist for them). */
function sampleDetails(
  type: string,
  c: { account: string; role: string },
): Record<string, unknown> {
  const host = c.account.split(" · ")[0] ?? "";
  switch (type) {
    case "Snowflake":
      return {
        account: host,
        user: "DBT_RUNNER",
        role: c.role,
        warehouse: "TRANSFORMING_XS",
        database: c.account.split(" · ")[1] ?? "ANALYTICS",
        authMethod: "keypair",
      };
    case "BigQuery":
      return { project: host, dataset: "analytics", location: "US" };
    case "Databricks":
      return {
        host: `${host}.cloud.databricks.com`,
        httpPath: "/sql/1.0/warehouses/abc",
        catalog: "",
      };
    case "Redshift":
      return {
        host: `${host}.redshift.amazonaws.com`,
        port: 5439,
        database: "analytics",
        user: "dbt",
      };
    case "Postgres":
      return {
        host: `${host}.rds.amazonaws.com`,
        port: 5432,
        database: "analytics",
        user: "dbt",
        ssl: true,
      };
    default:
      return { database: "acme_analytics" };
  }
}

async function main() {
  loadEnv();
  const db = createDb();
  console.log("Resetting tables…");
  await db.execute(sql`truncate table workspaces, users restart identity cascade`);

  // Workspaces + users
  const [ws] = await db
    .insert(s.workspaces)
    .values({ slug: "acme-data", name: "Acme Data", plan: "team" })
    .returning();
  const [labs] = await db
    .insert(s.workspaces)
    .values({ slug: "acme-labs", name: "Acme Labs", plan: "team" })
    .returning();
  if (!ws || !labs) throw new Error("workspace insert failed");
  const userRows = await db
    .insert(s.users)
    .values(fx.members.map((m) => ({ email: m.email, name: m.name })))
    .returning();
  const userByEmail = new Map(userRows.map((u) => [u.email, u.id]));
  const uid = (email: string) => userByEmail.get(email) ?? null;
  await db.insert(s.memberships).values(
    fx.members.map((m) => ({
      workspaceId: ws.id,
      userId: userByEmail.get(m.email) as string,
      role: m.role,
      identity: m.identity,
      mfa: m.mfa,
      groups: m.groups,
      lastActiveAt: parseWhen(m.lastActive),
      deprovisionedAt: m.deprovisioned ? parseWhen("2 weeks ago") : null,
    })),
  );
  await db
    .insert(s.memberships)
    .values({ workspaceId: labs.id, userId: uid("uma@acme.com") as string, role: "member" });

  // Teams, connections, channels
  await db.insert(s.teams).values(
    fx.teams.map((t) => ({
      workspaceId: ws.id,
      slug: t.id,
      name: t.name,
      meta: t.meta,
      groupName: t.group,
    })),
  );
  const connRows = await db
    .insert(s.connections)
    .values(
      fx.connections.map((c) => ({
        workspaceId: ws.id,
        slug: c.id,
        name: c.name,
        type: c.type,
        details: sampleDetails(c.type, c),
        account: c.account,
        role: c.role,
        authMethod: c.auth,
        secretArn: `arn:aws:secretsmanager:us-east-1:000000000000:secret:starfield/${c.id}`,
        keyExpiresAt: c.keyExpiry ? parseWhen(c.keyExpiry) : null,
        ownerTeam: c.ownerTeam,
      })),
    )
    .returning();
  const [duck] = await db
    .insert(s.connections)
    .values({
      workspaceId: ws.id,
      slug: "duckdb-local",
      name: "duckdb-local",
      type: "DuckDB",
      account: "laptop · MAIN",
      region: "local",
      role: "local",
      authMethod: "Password",
      secretArn: "local://duckdb",
      ownerTeam: "data-platform",
      allowed: "all teams",
    })
    .returning();
  if (duck) connRows.push(duck);
  const connBySlug = new Map(connRows.map((c) => [c.slug, c]));
  const channelRows = await db
    .insert(s.channels)
    .values(
      fx.channelsList().map((c) => ({
        workspaceId: ws.id,
        slug: c.id,
        name: c.name,
        kind: c.kind,
        target: c.target,
        ownerTeam: c.ownerTeam,
      })),
    )
    .returning();

  // Projects + environments
  const envCfg = fx.environmentsPage().environments;
  const projectRows = await db
    .insert(s.projects)
    .values(
      fx.wsProjects.map((p) => ({
        workspaceId: ws.id,
        slug: p.slug,
        name: p.name,
        description: p.description,
        repoFullName: p.repo,
        repoBranch: p.branch,
        repoSubdirectory: p.subdirectory,
        ownerTeam: p.ownerTeamId,
        dbtVersion: p.version === "workspace default" ? "1.9" : p.version,
        modelsCount: p.models,
        paused: p.paused,
        archived: p.archived,
        lastSyncedAt: new Date(NOW.getTime() - 2 * 60_000),
      })),
    )
    .returning();
  const projectBySlug = new Map(projectRows.map((p) => [p.slug, p]));
  const envRows: (typeof s.environments.$inferSelect)[] = [];
  for (const p of fx.wsProjects) {
    const project = projectBySlug.get(p.slug);
    if (!project) continue;
    const values = (fx.wsProjectEnvironments[p.slug] ?? []).map((e) => {
      // The demo project runs for real: its environments use the local DuckDB connection so a
      // fresh stage works out of the box (repoint them at a real warehouse from Environments).
      const demo = p.slug === "acme-analytics" ? connBySlug.get("duckdb-local") : undefined;
      const conn =
        demo ??
        connBySlug.get(e.connectionId) ??
        connRows.find((c) => c.slug.startsWith(e.connectionId.split("-")[0] ?? "")) ??
        connBySlug.get("snowflake-dev");
      const cfg = p.slug === "acme-analytics" ? envCfg.find((c) => c.name === e.name) : undefined;
      const kind =
        e.name === "Production"
          ? "production"
          : e.name === "Staging"
            ? "staging"
            : e.name === "CI"
              ? "ci"
              : "custom";
      return {
        workspaceId: ws.id,
        projectId: project.id,
        slug: kind === "custom" ? e.name.toLowerCase() : kind === "production" ? "prod" : kind,
        name: e.name,
        kind: kind as "production" | "staging" | "ci" | "custom",
        connectionId: conn?.id as string,
        database: demo ? "" : (cfg?.database ?? conn?.account.split(" · ")[1] ?? ""),
        schema: demo ? e.schema.toLowerCase() : e.schema,
        size: cfg?.size ?? "XS",
        threads: e.threads,
        role: cfg?.role ?? conn?.role ?? "",
      };
    });
    envRows.push(...(await db.insert(s.environments).values(values).returning()));
  }
  const analytics = projectBySlug.get("acme-analytics");
  if (!analytics) throw new Error("acme-analytics missing");
  const localConn = connBySlug.get("duckdb-local");
  if (localConn) {
    const [localEnv] = await db
      .insert(s.environments)
      .values({
        workspaceId: ws.id,
        projectId: analytics.id,
        slug: "local",
        name: "Local",
        kind: "custom",
        connectionId: localConn.id,
        database: "MAIN",
        schema: "main",
        size: "XS",
        threads: 4,
        role: "local",
      })
      .returning();
    if (localEnv) envRows.push(localEnv);
  }
  const envOf = (projectId: string, slug: string) =>
    envRows.find((e) => e.projectId === projectId && e.slug === slug);

  // Jobs (acme-analytics)
  const jobRows = await db
    .insert(s.jobs)
    .values(
      fx.jobs.map((j) => ({
        workspaceId: ws.id,
        projectId: analytics.id,
        environmentId: (envOf(analytics.id, j.environmentSlug) ?? envOf(analytics.id, "prod"))
          ?.id as string,
        slug: j.id,
        name: j.name,
        description: j.description,
        commands: j.commands,
        trigger: j.trigger,
        cron: j.cron,
        // Sample jobs point at sample warehouses; they start paused so a live stage does not run them.
        enabled: false,
        threads: j.threads,
        timeout: j.timeout,
        generateDocs: j.generateDocs,
        defer: j.defer,
        notifyChannelIds: j.notifyChannelIds,
        nextRunLabel: j.next,
      })),
    )
    .returning();
  const localEnvRow = envRows.find((e) => e.projectId === analytics.id && e.slug === "local");
  if (localEnvRow) {
    const [localJob] = await db
      .insert(s.jobs)
      .values({
        workspaceId: ws.id,
        projectId: analytics.id,
        environmentId: localEnvRow.id,
        slug: "job_local_build",
        name: "local_build",
        description: "Builds the example project on DuckDB (laptop)",
        commands: ["dbt build"],
        trigger: "daily",
        cron: "0 6 * * *",
        enabled: true,
        threads: 4,
        timeout: "20 min",
        generateDocs: true,
        notifyChannelIds: ["ch_slack_data"],
        nextRunLabel: "Tomorrow 06:00",
      })
      .returning();
    if (localJob) jobRows.push(localJob);
  }
  const jobByName = new Map(jobRows.map((j) => [j.name, j]));

  // Runs + steps + logs (acme-analytics)
  const prodEnv = envOf(analytics.id, "prod");
  if (!prodEnv) throw new Error("prod env missing");
  for (const r of fx.runs) {
    const started = parseWhen(r.when);
    const durationMs = parseDuration(r.duration);
    const job =
      jobByName.get(r.job) ?? (r.kind === "ci" ? jobByName.get("ci · pull requests") : undefined);
    const env = envOf(analytics.id, r.environmentSlug) ?? prodEnv;
    const actor = r.triggeredBy.initials
      ? fx.members.find(
          (m) => initials(m.name) === r.triggeredBy.initials || m.name === r.triggeredBy.name,
        )
      : undefined;
    const [run] = await db
      .insert(s.runs)
      .values({
        workspaceId: ws.id,
        projectId: analytics.id,
        number: r.number,
        jobId: job?.id ?? null,
        jobName: r.job,
        environmentId: env.id,
        status: r.status,
        kind: r.kind,
        trigger: r.trigger,
        triggeredByUserId: actor ? uid(actor.email) : null,
        triggeredByLabel: r.triggeredBy.name,
        commands: job?.commands ?? ["dbt build"],
        overridden: r.overridden,
        gitSha: fx.commitOf(r.id),
        gitMessage: "fix: orders customer fk",
        result: r.result,
        progressPct: r.progress?.pct ?? null,
        progressLabel: r.progress?.label ?? null,
        durationMs,
        startedAt: started,
        finishedAt: r.status === "running" ? null : new Date(started.getTime() + (durationMs ?? 0)),
      })
      .returning();
    if (!run) continue;
    const detail = fx.runDetail(r.id, {
      id: env.id,
      slug: env.slug,
      name: env.name,
      kind: env.kind,
      connection: "",
      schema: env.schema,
      lastRunAt: null,
      threads: env.threads,
    });
    if (!detail) continue;
    await db.insert(s.runSteps).values(
      fx.seedSteps(r.id).map((st) => ({
        workspaceId: ws.id,
        runId: run.id,
        index: st.index,
        name: st.name,
        command: st.command,
        // A run seeded as "running" must let the simulator finish its later steps.
        state: r.status === "running" && st.state === "skip" ? "pending" : st.state,
        seconds: st.seconds,
        sub: st.sub,
        progress: st.progress,
        errors: st.errors,
        warnings: st.warnings,
      })),
    );
    const logRows: (typeof s.runLogs.$inferInsert)[] = [];
    for (const st of detail.steps) {
      let group = 0;
      for (const entry of fx.stepLogs(r.id, st.index).entries) {
        if ("collapsed" in entry) {
          group += 1;
          for (const l of entry.lines)
            logRows.push({
              workspaceId: ws.id,
              runId: run.id,
              step: st.index,
              n: l.n,
              ts: l.t,
              level: l.level,
              msg: l.msg,
              hl: l.hl ?? false,
              collapseGroup: group,
            });
        } else
          logRows.push({
            workspaceId: ws.id,
            runId: run.id,
            step: st.index,
            n: entry.n,
            ts: entry.t,
            level: entry.level,
            msg: entry.msg,
            hl: entry.hl ?? false,
            collapseGroup: null,
          });
      }
    }
    for (let i = 0; i < logRows.length; i += 500)
      await db.insert(s.runLogs).values(logRows.slice(i, i + 500));
  }

  // Project grants (workspace governance) for every project
  for (const p of fx.wsProjects) {
    const project = projectBySlug.get(p.slug);
    const grants = fx.projectGrantsFor(p.slug);
    if (!project || grants.length === 0) continue;
    await db.insert(s.projectGrants).values(
      grants.map((g) => ({
        workspaceId: ws.id,
        projectId: project.id,
        userId:
          g.kind === "member" ? uid(fx.members.find((m) => m.id === g.id)?.email ?? "") : null,
        groupName: g.kind === "group" ? g.id : null,
        role: g.role,
      })),
    );
  }
  // Generated members carry grants too
  for (const m of fx.members) {
    if (m.grants.length === 0 || m.role === "owner" || m.role === "admin") continue;
    for (const g of m.grants) {
      const project = projectBySlug.get(g.project);
      const userId = uid(m.email);
      if (!project || !userId) continue;
      await db
        .insert(s.projectGrants)
        .values({ workspaceId: ws.id, projectId: project.id, userId, role: g.role })
        .onConflictDoNothing();
    }
  }

  // Quality: tests + models (acme-analytics)
  const tp = fx.testsPage("prod");
  await db.insert(s.tests).values(
    fx.seededTests.map((t) => ({
      workspaceId: ws.id,
      projectId: analytics.id,
      name: t.name,
      model: t.model,
      type: t.type,
      severity: t.severity,
      status: t.status,
      rows: t.rows,
      history: t.history,
      muted: t.muted,
      description: t.description,
      file: t.file,
      owner: t.owner,
      config: t.config,
      compiledSql: fx.compiledSql(t.name, t.model).sql,
      lastRunAt: parseWhen(t.lastRun),
    })),
  );
  const modelRows = [
    ...fx.searchIndex.models.map((m) => ({
      name: m.name,
      path: m.path,
      materialization: "table",
      folder: m.path.split("/").slice(1, -1).join("/"),
      downstream: 3,
      hasTests: true,
      suggestedTests: [] as string[],
    })),
    ...tp.uncovered.map((u) => ({
      name: u.model,
      path: `models/${u.folder}/${u.model}.sql`,
      materialization: u.materialization,
      folder: u.folder,
      downstream: u.downstream,
      hasTests: false,
      suggestedTests: u.suggested,
    })),
  ];
  await db
    .insert(s.models)
    .values(modelRows.map((m) => ({ workspaceId: ws.id, projectId: analytics.id, ...m })));

  // Sources
  await db.insert(s.sources).values(
    fx.seededSources.map((src) => ({
      workspaceId: ws.id,
      projectId: analytics.id,
      name: src.name,
      loader: src.loader,
      schedule: src.schedule,
      lagMinutes: src.lagMinutes,
      warnAfter: src.warnAfter,
      errorAfter: src.errorAfter,
      lastLoadedAt: new Date(NOW.getTime() - src.lagMinutes * 60_000),
      rows: src.rows,
      usedBy: src.usedBy,
      file: src.file,
      loadedAtField: src.loadedAtField,
      columns: src.columns,
      downstream: src.downstream,
      note: src.note,
      history: src.history,
    })),
  );

  // Metric layer: graph ids on the models it reads, its sources, the metrics, and the production
  // build results that give each metric its health (fx.metricSeed tells the story).
  const seededNames = new Set(modelRows.map((m) => m.name));
  for (const n of fx.metricSeed.graph) {
    if (seededNames.has(n.name))
      await db
        .update(s.models)
        .set({ uniqueId: n.uniqueId, upstream: n.upstream, materialization: n.materialization })
        .where(and(eq(s.models.projectId, analytics.id), eq(s.models.name, n.name)));
    else
      await db.insert(s.models).values({
        workspaceId: ws.id,
        projectId: analytics.id,
        name: n.name,
        uniqueId: n.uniqueId,
        path: n.path,
        materialization: n.materialization,
        folder: n.path.split("/").slice(1, -1).join("/"),
        upstream: n.upstream,
        hasTests: false,
      });
  }
  await db
    .insert(s.metrics)
    .values(
      fx.metricSeed.metrics.map((m) => ({ workspaceId: ws.id, projectId: analytics.id, ...m })),
    );
  const buildRuns = await db
    .select({ id: s.runs.id, number: s.runs.number, startedAt: s.runs.startedAt })
    .from(s.runs)
    .where(
      and(
        eq(s.runs.projectId, analytics.id),
        eq(s.runs.environmentId, prodEnv.id),
        inArray(s.runs.number, fx.metricSeed.builds),
      ),
    );
  for (const run of buildRuns) {
    const started = run.startedAt ?? NOW;
    await db.insert(s.runResults).values(
      fx.metricSeed.results(run.number).map((r, i) => ({
        workspaceId: ws.id,
        runId: run.id,
        step: 1,
        executionMs: r.type === "model" ? 4_000 : 600,
        ...r,
        // Results land through the build, not at seed time: "true up to" reads these.
        createdAt: new Date(started.getTime() + (i + 1) * 20_000),
      })),
    );
  }

  // Issues
  await db.insert(s.issues).values(
    fx.seededIssues.map((i) => ({
      workspaceId: ws.id,
      projectId: analytics.id,
      key: i.id,
      title: i.title,
      kind: i.kind,
      severity: i.severity,
      status: i.status,
      count: i.count,
      trend: i.trend,
      firstSeenAt: parseWhen(i.firstSeen),
      lastSeenAt: parseWhen(i.lastSeen),
      jobs: i.jobs,
      models: i.models,
      regressed: i.regressed,
      example: i.example,
      full: i.full,
      hint: i.hint,
      occurrences: i.occurrences.map((o) => ({
        runNumber: Number(o.run.replace("#", "")),
        job: o.job,
        at: parseWhen(o.when).toISOString(),
      })),
      more: i.more,
    })),
  );

  // Alert rules + recent deliveries
  const ap = fx.alertsPage();
  await db.insert(s.alertRules).values(
    ap.rules.map((r) => ({
      workspaceId: ws.id,
      projectId: analytics.id,
      slug: r.id,
      name: r.name,
      event: r.event,
      severity: r.severity,
      jobs: r.jobs,
      selector: r.selector,
      channelIds: r.channelIds,
      throttle: r.throttle,
      threshold: r.threshold,
      enabled: r.enabled,
      lastFiredAt: r.lastFired === "never" ? null : parseWhen(r.lastFired),
    })),
  );
  await db.insert(s.alertDeliveries).values(
    fx.seededDeliveries.map((d) => ({
      workspaceId: ws.id,
      projectId: analytics.id,
      severity: d.severity,
      ok: d.ok,
      text: d.text,
      rule: d.rule,
      channel: d.channel,
      createdAt: parseWhen(d.when),
    })),
  );

  // Repository cache. The Repository screen no longer shows commits/pulls/deliveries/access
  // (seeded, never-updated JSON is not worth a screen), but the
  // columns stay on `repositories` for a future GitHub App integration, seeded with sample data.
  const rp = fx.repositoryPage();
  await db.insert(s.repositories).values({
    workspaceId: ws.id,
    projectId: analytics.id,
    installation:
      "GitHub App installed on the workspace · this project uses acme/analytics · read + checks + pull requests",
    sha: rp.sha,
    packages: ["dbt_utils", "dbt_expectations", "codegen"],
    webhook: "active · last delivery 42 min ago",
    branches: [
      { name: "main", note: "production" },
      { name: "develop", note: "12 ahead" },
      { name: "release/2026-09", note: "3 ahead" },
      { name: "feature/orders-fk", note: "PR #312" },
    ],
    deliveries: [
      {
        event: "push",
        description: "main · a3f9c1e fix: orders customer fk",
        code: 200,
        at: new Date(Date.now() - 42 * 60_000).toISOString(),
      },
      {
        event: "pull_request",
        description: "#312 synchronize · triggered ci #4810",
        code: 200,
        at: new Date(Date.now() - 60 * 60_000).toISOString(),
      },
    ],
    commits: [
      {
        sha: "a3f9c1e",
        message: "fix: orders customer fk",
        author: "M. Reyes",
        initials: "MR",
        when: "42 min ago",
        run: "#4812",
        status: "failed",
      },
    ],
    pulls: [
      {
        number: 312,
        title: "Orders: enforce customer fk in staging",
        author: "M. Reyes",
        models: 9,
        ci: "passed",
      },
    ],
    deployKey: "SHA256:9tP2…Lq4 · read-only",
    permissions: "contents:read · checks:write · pull_requests:write",
    installedBy: "uma@acme.com · Aug 12",
  });

  // Project settings: env vars, tokens, invites
  const psGeneral = fx.projectSettingsGeneralTab();
  const psMembers = fx.projectSettingsMembersTab();
  const psTokens = fx.projectSettingsTokensTab();
  // A secret variable stores a secret reference, like a connection; its value lives in the secret
  // store. Locally that is the RUNNER_SECRETS_FILE map, so the seed puts a placeholder there.
  const devSecrets: Record<string, { value: string }> = {};
  await db.insert(s.projectEnvVars).values(
    psGeneral.envVars.map((v) => {
      if (!v.secret)
        return { workspaceId: ws.id, projectId: analytics.id, key: v.key, value: v.value };
      const ref = `starfield/local/${ws.id}/env-${v.key.toLowerCase()}`;
      devSecrets[ref] = { value: "seed-placeholder-not-a-secret" };
      return { workspaceId: ws.id, projectId: analytics.id, key: v.key, value: ref, secret: true };
    }),
  );
  writeDevSecrets(devSecrets);
  await db.insert(s.apiTokens).values([
    ...psTokens.tokens.map((t) => ({
      workspaceId: ws.id,
      projectId: analytics.id,
      name: t.name,
      prefix: t.prefix,
      scope: t.scope,
      lastUsedAt: t.lastUsed === "never" ? null : parseWhen(t.lastUsed),
      expiresAt: t.expires === "never" ? null : parseWhen(t.expires),
    })),
    ...fx.workspaceSettingsPage().tokens.map((t) => ({
      workspaceId: ws.id,
      projectId: null,
      name: t.name,
      prefix: t.prefix,
      scope: t.scope,
      lastUsedAt: parseWhen(t.lastUsed),
      expiresAt: null,
    })),
  ]);
  // Agents: tokens with metrics:read (and some with models:read or runs:read), with the questions they asked (fixtures/agents.ts). Seeded tokens
  // have no hash, so they cannot authenticate; create one in the console to try the MCP server.
  const umaId = uid("uma@acme.com");
  const agentTokens = await db
    .insert(s.apiTokens)
    .values(
      fx.AGENT_SAMPLES.map((a) => ({
        workspaceId: ws.id,
        projectId: analytics.id,
        name: a.name,
        prefix: a.prefix,
        scope: a.scopes.join(" "),
        client: a.client,
        createdByUserId: umaId ?? null,
        createdAt: new Date(NOW.getTime() - a.createdDaysAgo * 86_400_000),
        expiresAt: new Date(NOW.getTime() + a.expiresInDays * 86_400_000),
      })),
    )
    .returning({ id: s.apiTokens.id, name: s.apiTokens.name });
  const agentEnvNames = { prod: "Production", staging: "Staging" } as const;
  await db.insert(s.agentQuestions).values(
    fx.AGENT_QUESTION_SAMPLES.map((q) => {
      const sample = fx.AGENT_SAMPLES.find((a) => a.key === q.agent);
      const token = agentTokens.find((t) => t.name === sample?.name);
      const at = new Date(NOW.getTime() - q.minutesAgo * 60_000);
      return {
        workspaceId: ws.id,
        projectId: analytics.id,
        tokenId: token?.id ?? null,
        agentName: sample?.name ?? q.agent,
        tool: q.tool,
        metric: q.metric,
        subject: q.subject,
        environmentSlug: q.env,
        environmentName: agentEnvNames[q.env],
        outcome: q.outcome,
        warned: q.warned,
        held: q.held,
        detail: q.detail,
        createdAt: at,
      };
    }),
  );
  for (const t of agentTokens) {
    const sample = fx.AGENT_SAMPLES.find((a) => a.name === t.name);
    const last = fx.AGENT_QUESTION_SAMPLES.find((q) => q.agent === sample?.key);
    if (last)
      await db
        .update(s.apiTokens)
        .set({ lastUsedAt: new Date(NOW.getTime() - last.minutesAgo * 60_000) })
        .where(eq(s.apiTokens.id, t.id));
  }
  // Invitations. Real tokens are random (apps/api/src/routes/onboarding.ts) and so are these,
  // except the front-door demo below, whose link has to be typeable.
  const [sam, invitee] = await db
    .insert(s.users)
    .values([
      { email: "sam@acme.com", name: "Sam Lee" },
      { email: "dev.invitee@acme.com", name: "Dev Invitee" },
    ])
    .returning();
  if (!sam || !invitee) throw new Error("front-door user insert failed");
  await db
    .insert(s.memberships)
    .values({ workspaceId: ws.id, userId: sam.id, role: "admin", identity: "okta" });
  await db.insert(s.invites).values([
    ...psMembers.pending.map((i) => ({
      workspaceId: ws.id,
      projectId: analytics.id,
      email: i.email,
      role: i.role.toLowerCase(),
      token: randomUUID(),
      invitedBy: sam.id,
      createdAt: parseWhen("2 days ago"),
    })),
    // Dev-login as dev.invitee@acme.com to see /invite/dev-invite-acme-data, and the same
    // invitation waiting at the top of /workspaces/new.
    {
      workspaceId: ws.id,
      projectId: analytics.id,
      email: invitee.email,
      role: "member",
      token: "dev-invite-acme-data",
      invitedBy: sam.id,
      grants: [{ projectId: analytics.id, role: "developer" as const }],
      createdAt: parseWhen("2 days ago"),
      expiresAt: new Date(NOW.getTime() + 5 * 86_400_000),
    },
  ]);

  // Workspace governance
  await db.insert(s.groups).values(
    fx.membersGroups().map((g) => ({
      workspaceId: ws.id,
      name: g.name,
      oktaId: g.oktaId,
      people: g.people,
      mappings: g.mappings,
      syncedAt: parseWhen(g.synced),
    })),
  );
  await db.insert(s.serviceAccounts).values(
    fx.membersServiceAccounts().map((a) => ({
      workspaceId: ws.id,
      slug: a.id,
      name: a.name,
      description: a.description,
      owner: a.owner,
      tokens: a.tokens,
      scopes: a.scopes,
      enabled: a.enabled,
      lastUsedAt: parseWhen(a.lastUsed),
    })),
  );
  await db.insert(s.accessRequests).values(
    fx.membersRequests().map((r) => ({
      workspaceId: ws.id,
      requester: r.requester,
      email: r.email,
      team: r.team,
      projectSlug: r.project === "acme-finance" ? "finance-dw" : r.project,
      role: r.role,
      reason: r.reason,
      external: r.external,
      createdAt: parseWhen(r.when),
    })),
  );
  const wsx = fx.workspaceSettingsPage();
  await db.insert(s.workspaceSettings).values({
    workspaceId: ws.id,
    sso: {
      provider: wsx.sso.provider,
      domains: wsx.sso.domains,
      requireSso: wsx.sso.requireSso,
      scim: wsx.sso.scim,
      jit: wsx.sso.jit,
    },
    // The Workspace settings screen only shows/edits session + allowlist;
    // the other columns stay for schema
    // compatibility until they are wired to real enforcement.
    security: {
      ...wsx.security,
      secrets: "Managed (default)",
      approval: true,
      requireCi: true,
      noOverrides: false,
      rotation: true,
    },
    streams: fx.auditPage().streams,
  });

  // Notifications + audit
  await db.insert(s.notifications).values(
    fx.notifications.map((n) => ({
      workspaceId: ws.id,
      userId: uid("uma@acme.com"),
      severity: n.severity,
      text: n.text,
      rule: n.rule,
      channel: n.channel,
      to: n.to,
      readAt: n.read ? parseWhen(n.when) : null,
      createdAt: parseWhen(n.when),
    })),
  );
  await db.insert(s.auditEvents).values(
    fx.auditPage().events.map((e) => ({
      workspaceId: ws.id,
      actorUserId: e.initials
        ? uid(fx.members.find((m) => initials(m.name) === e.initials)?.email ?? "")
        : null,
      actorLabel: e.actor,
      tag: e.tag,
      text: e.text,
      projectSlug: e.project,
      source: e.source,
      createdAt: parseWhen(e.when),
    })),
  );

  console.log(
    `Seeded: ${userRows.length} users, ${connRows.length} connections, ${channelRows.length} channels, ${projectRows.length} projects, ${envRows.length} environments, ${jobRows.length} jobs, ${fx.runs.length} runs.`,
  );
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

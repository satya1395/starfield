import type { MetricHealthState } from "@starfield/contracts";
import { and, eq, gt, inArray, or } from "drizzle-orm";
import { afterCommit, getDb, getSystemDb, schema, withTenant } from "../db";
import { env } from "../env";
import { metricHealthAcross } from "../lib/metricState";
import { type AlertMessage, deliver } from "./deliver";

type Severity = "error" | "warning" | "info";
type Rule = typeof schema.alertRules.$inferSelect;
type Run = typeof schema.runs.$inferSelect;
type Result = typeof schema.runResults.$inferSelect;

/** One thing that happened in a finished run and may match alert rules. */
type Event = {
  event: string;
  severity: Severity;
  /** Node name the rule selector is matched against (`orders`, `source:stripe.payments`). */
  subject: string;
  /** Issue signature; `null` for events that are not tracked as issues (run_duration, metrics). */
  issueKey: string | null;
  /** Stable delivery key (PagerDuty's `dedup_key`) for an event that is not an issue. */
  key?: string;
  /** Where the message links to, and what the link says; the run when unset. */
  url?: string;
  linkText?: string;
  title: string;
  body: string;
  /** Whether the underlying issue is new or regressed (drives "once per issue"). */
  fresh: boolean;
  /** The underlying issue is muted: the occurrence is recorded, but no rule sends for it. */
  muted?: boolean;
};

const thresholdMs = (t: string) => {
  const m = /^(\d+)\s*(m|h|s)?$/.exec(t.trim());
  if (!m) return 10 * 60_000;
  const n = Number(m[1]);
  return m[2] === "h" ? n * 3_600_000 : m[2] === "s" ? n * 1000 : n * 60_000;
};

const throttleWindowMs = (t: string) =>
  t === "once per 6h" ? 6 * 3_600_000 : t === "once per day" ? 86_400_000 : 0;

/** `source:stripe.*` style selectors: `*` matches anything, empty selector matches all. */
function selectorMatches(selector: string, subject: string) {
  const s = selector.trim();
  if (!s) return true;
  const re = new RegExp(`^${s.split("*").map(escapeRe).join(".*")}`, "i");
  return re.test(subject);
}
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const testKind = (r: Result) =>
  r.status === "fail" || r.status === "error" || r.status === "runtime_error"
    ? "fail"
    : r.status === "warn"
      ? "warn"
      : r.status === "skipped"
        ? "skip"
        : "pass";

/**
 * Evaluations scheduled but not yet finished, so tests can wait for them to land before tearing
 * down the fixtures they read: a deleted workspace mid-evaluation is a legitimate race
 * in production too, but in tests it should be awaited, not raced against.
 */
const pending = new Set<Promise<void>>();

/**
 * Runs the evaluation after the current request has been answered. Deliveries talk to Slack,
 * PagerDuty and arbitrary webhooks with an 8 s timeout each; the runner must not wait on them to
 * have its finish (or results) request acknowledged.
 */
export function scheduleAlertEvaluation(runId: string): void {
  // After the caller's transaction commits, so the evaluation sees the finished run.
  afterCommit(() => {
    const done = new Promise<void>((resolve) => {
      setImmediate(() => {
        void evaluateAlerts(runId)
          .catch((e: unknown) => console.error("[alerts]", e))
          .finally(resolve);
      });
    });
    pending.add(done);
    void done.finally(() => pending.delete(done));
  });
}

/**
 * Waits for every alert evaluation scheduled so far (including ones a still-pending evaluation
 * itself schedules) to finish. For tests: await this before deleting a workspace, project or run
 * a scheduled evaluation might still read.
 */
export async function drainAlertEvaluations(): Promise<void> {
  while (pending.size) await Promise.all(pending);
}

/** True for a Postgres foreign-key violation: the tenant an evaluation was reading disappeared
 *  mid-flight (its workspace, project or run row was deleted). A legitimate race — a project
 *  deleted while its last run finishes is a real production state — not a bug to log. Drizzle
 *  wraps the driver's error as `.cause`, so the Postgres error code can be on `e` or `e.cause`. */
function isTenantGone(e: unknown): boolean {
  const code = (x: unknown): unknown =>
    typeof x === "object" && x !== null && "code" in x ? (x as { code?: unknown }).code : undefined;
  return code(e) === "23503" || code((e as { cause?: unknown } | null)?.cause) === "23503";
}

/**
 * Turns a finished run into issue updates and events, matches enabled rules, throttles, delivers
 * to channels and records deliveries + in-app notifications. Called once per finished run.
 */
export async function evaluateAlerts(runId: string): Promise<void> {
  // System pool to learn the tenant; everything else fenced to it.
  const [run] = await getSystemDb()
    .select()
    .from(schema.runs)
    .where(eq(schema.runs.id, runId))
    .limit(1);
  if (!run || run.status === "running" || run.status === "queued") return;
  try {
    await withTenant(run.workspaceId, () => evaluateFinishedRun(run));
  } catch (e) {
    // The workspace (or a row under it) was deleted after the row above was read but before
    // this evaluation finished writing — nothing left to alert on.
    if (isTenantGone(e)) return;
    throw e;
  }
}

async function evaluateFinishedRun(run: typeof schema.runs.$inferSelect): Promise<void> {
  const db = getDb();
  // Issues and alerts describe the project, so only builds that record its lineage raise or
  // resolve them. A CI or preview build of a branch reports through its own run and the pull
  // request's check, never by opening, closing or alerting on the project's issues.
  const [environment] = await db
    .select({
      id: schema.environments.id,
      slug: schema.environments.slug,
      name: schema.environments.name,
      contributesToLineage: schema.environments.contributesToLineage,
    })
    .from(schema.environments)
    .where(eq(schema.environments.id, run.environmentId))
    .limit(1);
  if (!environment?.contributesToLineage) return;
  const [project, results, rules, job] = await Promise.all([
    db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.id, run.projectId))
      .limit(1)
      .then((r) => r[0]),
    db.select().from(schema.runResults).where(eq(schema.runResults.runId, run.id)),
    db
      .select()
      .from(schema.alertRules)
      .where(
        and(eq(schema.alertRules.projectId, run.projectId), eq(schema.alertRules.enabled, true)),
      ),
    run.jobId
      ? db
          .select()
          .from(schema.jobs)
          .where(eq(schema.jobs.id, run.jobId))
          .limit(1)
          .then((r) => r[0] ?? null)
      : Promise.resolve(null),
  ]);
  if (!project) return;
  const [workspace] = await db
    .select({ slug: schema.workspaces.slug })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, run.workspaceId))
    .limit(1);
  const jobSlug = job?.slug ?? "";
  const projectUrl = `${env.PUBLIC_ORIGIN}/w/${workspace?.slug ?? ""}/p/${project.slug}`;
  const runUrl = `${projectUrl}/runs/run_${run.number}`;

  const events = await collectEvents(run, results, job?.name ?? run.jobName);
  // Metric health is not an issue, so it is worked out only when a rule asks for it.
  if (rules.some((r) => r.event === "metric_health"))
    events.push(...(await metricEvents(run, results, environment, projectUrl)));
  if (events.length === 0 || rules.length === 0) return;

  const channelSlugs = [...new Set(rules.flatMap((r) => r.channelIds))];
  const channels = channelSlugs.length
    ? await db
        .select()
        .from(schema.channels)
        .where(
          and(
            eq(schema.channels.workspaceId, run.workspaceId),
            inArray(schema.channels.slug, channelSlugs),
          ),
        )
    : [];
  const channelBySlug = new Map(channels.map((c) => [c.slug, c]));
  const recipients = await recipientsFor(run.workspaceId, run.projectId);

  const now = new Date();
  let notified = false;
  for (const rule of rules) {
    const matching = events.filter((e) => !e.muted && ruleMatches(rule, e, run, jobSlug));
    if (matching.length === 0) continue;
    const window = throttleWindowMs(rule.throttle);
    if (window && rule.lastFiredAt && now.getTime() - rule.lastFiredAt.getTime() < window) continue;
    const fire =
      rule.throttle === "once per issue" ? matching.filter((e) => e.fresh) : matching.slice(0, 1);
    if (fire.length === 0) continue;
    const ev = fire[0];
    if (!ev) continue;
    const extra = matching.length > 1 ? ` (+${matching.length - 1} more)` : "";
    const msg: AlertMessage = {
      severity: ev.severity,
      title: ev.title + extra,
      body: ev.body,
      url: ev.url ?? runUrl,
      linkText: ev.linkText,
      project: project.name,
      rule: rule.name,
      key: `${project.slug}:${rule.slug}:${ev.issueKey ?? ev.key ?? run.id}`,
    };
    // One slow webhook must not hold up the others: every channel is attempted in parallel and
    // each outcome is recorded, successful or not. `deliver()` never throws.
    const outcomes = await Promise.allSettled(
      rule.channelIds.map(async (slug) => {
        const channel = channelBySlug.get(slug);
        const outcome = channel
          ? await deliver(channel, msg)
          : { ok: false, detail: `channel ${slug} not found` };
        return { slug, channel, outcome };
      }),
    );
    for (const settled of outcomes) {
      if (settled.status !== "fulfilled") continue;
      const { slug, channel, outcome } = settled.value;
      const channelLabel = channel?.name ?? slug;
      console.info(
        `[alerts] ${rule.name} → ${channelLabel}: ${outcome.ok ? "sent" : "failed"} (${outcome.detail})`,
      );
      await db.insert(schema.alertDeliveries).values({
        workspaceId: run.workspaceId,
        projectId: run.projectId,
        severity: msg.severity,
        ok: outcome.ok,
        runId: run.id,
        text: outcome.ok ? msg.title : `${msg.title} — delivery failed: ${outcome.detail}`,
        rule: rule.name,
        channel: channelLabel,
      });
      if (recipients.length) {
        // `to` packs "<projectSlug>:<route>" so any shell can route to the right project
        // without a schema migration; split it back apart when reading notifications.
        const to = `${project.slug}:runs/run_${run.number}`;
        await db.insert(schema.notifications).values(
          recipients.map((userId) => ({
            workspaceId: run.workspaceId,
            userId,
            severity: msg.severity,
            text: msg.title,
            rule: rule.name,
            channel: channel?.kind ?? "",
            to,
          })),
        );
      }
      notified = true;
    }
    await db
      .update(schema.alertRules)
      .set({ lastFiredAt: now, updatedAt: now })
      .where(eq(schema.alertRules.id, rule.id));
  }
  if (notified)
    await db.update(schema.runs).set({ notified: true }).where(eq(schema.runs.id, run.id));
}

function ruleMatches(rule: Rule, e: Event, run: Run, jobSlug: string) {
  if (rule.event !== e.event) return false;
  if (rule.severity !== "any" && rule.severity !== e.severity) return false;
  if (rule.jobs.length && !rule.jobs.includes(jobSlug) && !rule.jobs.includes(run.jobName)) {
    return false;
  }
  if (!selectorMatches(rule.selector, e.subject)) return false;
  if (e.event === "run_duration") {
    return (run.durationMs ?? 0) > thresholdMs(rule.threshold);
  }
  return true;
}

const HEALTH_LABEL: Record<MetricHealthState, string> = {
  healthy: "Healthy",
  test_warning: "Test warning",
  failed_test: "Failed test",
  old_data: "Old data",
  broken: "Broken",
};

/**
 * One `metric_health` event for each metric the run left unhealthy, among the metrics it read or
 * tested: a run that did not touch a metric says nothing new about it. Fresh when the run made it
 * worse, so "once per issue" sends on the change and not on every run that repeats it. Test
 * warning is a warning; Failed test, Old data and Broken are errors.
 */
async function metricEvents(
  run: Run,
  results: Result[],
  environment: { id: string; slug: string; name: string },
  projectUrl: string,
): Promise<Event[]> {
  const changes = await metricHealthAcross(
    { workspaceId: run.workspaceId, projectId: run.projectId },
    environment,
    run.number,
    new Set(results.map((r) => r.name)),
  );
  return changes
    .filter((c) => c.touched && c.after.state !== "healthy")
    .map((c) => {
      const now = HEALTH_LABEL[c.after.state];
      const upTo = c.after.trueUpTo ? `True up to run #${c.after.trueUpTo.number}.` : "";
      const search = new URLSearchParams({ env: environment.slug, metric: c.name });
      return {
        event: "metric_health",
        severity: c.after.state === "test_warning" ? "warning" : "error",
        subject: c.name,
        issueKey: null,
        key: `metric:${environment.slug}:${c.name}`,
        title: c.worse
          ? `${c.name} went from ${HEALTH_LABEL[c.before.state]} to ${now}`
          : `${c.name} is still ${now}`,
        body: [c.after.reason, upTo, `${run.jobName} #${run.number} · ${environment.name}`]
          .filter(Boolean)
          .join(" "),
        url: `${projectUrl}/metrics?${search}`,
        linkText: "Open metric",
        fresh: c.worse,
      } satisfies Event;
    });
}

/** Users who get the in-app notification: direct project grants plus workspace owners/admins. */
async function recipientsFor(workspaceId: string, projectId: string) {
  const db = getDb();
  const [grants, admins] = await Promise.all([
    db
      .select({ userId: schema.projectGrants.userId })
      .from(schema.projectGrants)
      .where(eq(schema.projectGrants.projectId, projectId)),
    db
      .select({ userId: schema.memberships.userId })
      .from(schema.memberships)
      .where(
        and(
          eq(schema.memberships.workspaceId, workspaceId),
          or(eq(schema.memberships.role, "owner"), eq(schema.memberships.role, "admin")),
        ),
      ),
  ]);
  return [
    ...new Set([...grants, ...admins].map((g) => g.userId).filter((u): u is string => u !== null)),
  ];
}

/**
 * Upserts issues for this run and returns the events. Failing tests, stale sources and a failed
 * run each map to one issue keyed by a stable signature; passing again resolves the issue so a
 * later failure counts as a regression.
 */
async function collectEvents(run: Run, results: Result[], jobName: string): Promise<Event[]> {
  const db = getDb();
  const events: Event[] = [];
  const at = run.finishedAt ?? new Date();
  // The model a generic test belongs to is not in run_results; the `tests` table already holds it.
  const testNames = results.filter((r) => r.type === "test").map((r) => r.name);
  const modelByTest = new Map(
    testNames.length
      ? (
          await db
            .select({ name: schema.tests.name, model: schema.tests.model })
            .from(schema.tests)
            .where(
              and(eq(schema.tests.projectId, run.projectId), inArray(schema.tests.name, testNames)),
            )
        ).map((t) => [t.name, t.model] as const)
      : [],
  );
  // Sources whose alerts the user snoozed; they still update state, they just do not alert.
  const snoozed = new Set(
    (
      await db
        .select({ name: schema.sources.name })
        .from(schema.sources)
        .where(
          and(eq(schema.sources.projectId, run.projectId), gt(schema.sources.snoozedUntil, at)),
        )
    ).map((s) => s.name),
  );
  const occurrence = { runNumber: run.number, job: run.jobName, at: at.toISOString() };
  // Issues record the job *name* — the same vocabulary the screens and the seeds use.
  const jobLabel = jobName;

  /** Issues still inside their mute: occurrences are recorded, but no rule sends for them. */
  const mutedKeys = new Set<string>();
  const upsert = async (input: {
    key: string;
    title: string;
    kind: string;
    severity: "error" | "warning";
    models: string[];
    example: string;
    hint: string;
  }): Promise<{ fresh: boolean; regressed: boolean }> => {
    // Locked, so two runs reporting the same failure at once count it twice instead of racing.
    const lockExisting = () =>
      db
        .select()
        .from(schema.issues)
        .where(and(eq(schema.issues.projectId, run.projectId), eq(schema.issues.key, input.key)))
        .limit(1)
        .for("update");
    let [existing] = await lockExisting();
    if (!existing) {
      const inserted = await db
        .insert(schema.issues)
        .values({
          workspaceId: run.workspaceId,
          projectId: run.projectId,
          key: input.key,
          title: input.title,
          kind: input.kind,
          severity: input.severity,
          status: "open",
          count: 1,
          trend: "00000000000001",
          firstSeenAt: at,
          lastSeenAt: at,
          jobs: [jobLabel],
          models: input.models,
          example: input.example,
          full: input.example,
          hint: input.hint,
          occurrences: [occurrence],
        })
        .onConflictDoNothing()
        .returning({ id: schema.issues.id });
      if (inserted.length) return { fresh: true, regressed: false };
      // Another run created it a moment ago: count this occurrence on that issue instead.
      [existing] = await lockExisting();
      if (!existing) return { fresh: false, regressed: false };
    }
    const regressed = existing.status === "resolved";
    const trend = `${existing.trend.slice(1)}1`.slice(-14);
    // A mute is a 7-day silence, not a permanent one: once `mutedUntil` passes the issue reopens.
    const stillMuted =
      existing.status === "muted" &&
      existing.mutedUntil !== null &&
      existing.mutedUntil.getTime() > at.getTime();
    if (stillMuted) mutedKeys.add(input.key);
    await db
      .update(schema.issues)
      .set({
        status: stillMuted ? "muted" : "open",
        mutedUntil: stillMuted ? existing.mutedUntil : null,
        count: existing.count + 1,
        trend,
        lastSeenAt: at,
        severity: input.severity,
        jobs: [...new Set([...existing.jobs, jobLabel])],
        models: [...new Set([...existing.models, ...input.models])],
        example: input.example,
        regressed,
        resolvedAt: null,
        occurrences: [occurrence, ...existing.occurrences].slice(0, 10),
        more: Math.max(0, existing.count + 1 - 10),
        updatedAt: at,
      })
      .where(eq(schema.issues.id, existing.id));
    return { fresh: regressed && !stillMuted, regressed: regressed && !stillMuted };
  };

  const resolveIfOpen = async (key: string) => {
    await db
      .update(schema.issues)
      .set({ status: "resolved", resolvedAt: at, regressed: false, updatedAt: at })
      .where(
        and(
          eq(schema.issues.projectId, run.projectId),
          eq(schema.issues.key, key),
          eq(schema.issues.status, "open"),
        ),
      );
  };

  const issueEvents = (
    fresh: boolean,
    regressed: boolean,
    base: Omit<Event, "fresh" | "event">,
  ) => {
    if (fresh && !regressed) events.push({ ...base, event: "issue_new", fresh: true });
    if (regressed) events.push({ ...base, event: "issue_regressed", fresh: true });
  };

  // Tests
  for (const r of results.filter((r) => r.type === "test")) {
    const kind = testKind(r);
    const key = `test:${r.name}`;
    // A skipped test did not run (usually its model failed): it has not recovered, so an open
    // issue stays open, and it is not a new failure either.
    if (kind === "skip") continue;
    if (kind === "pass") {
      await resolveIfOpen(key);
      continue;
    }
    const model = modelByTest.get(r.name) ?? "";
    const severity = kind === "fail" ? "error" : "warning";
    const example = r.message || `Got ${r.failures ?? 0} results, configured to ${kind} if != 0`;
    const { fresh, regressed } = await upsert({
      key,
      title: r.name,
      kind: "Test failure",
      severity,
      models: model ? [model] : [],
      example,
      hint: "Inspect the failing rows from the run's Tests tab.",
    });
    const base = {
      severity: severity as Severity,
      subject: r.name,
      issueKey: key,
      title: `${kind === "fail" ? "Test failed" : "Test warned"}: ${r.name}`,
      body: `${example} · ${run.jobName} #${run.number}`,
    };
    events.push({ ...base, event: "test_failed", fresh: fresh || regressed });
    issueEvents(fresh, regressed, base);
  }

  // Sources
  for (const r of results.filter((r) => r.type === "source")) {
    const key = `source:${r.name}`;
    const subject = `source:${r.name}`;
    if (r.status !== "warn" && r.status !== "error") {
      await resolveIfOpen(key);
      continue;
    }
    const severity: "error" | "warning" = r.status === "error" ? "error" : "warning";
    const example = r.message || `Source ${r.name} is stale`;
    const { fresh, regressed } = await upsert({
      key,
      title: `${r.name} stale`,
      kind: "Freshness",
      severity,
      models: [],
      example,
      hint: "Check the upstream loader and the source's loaded_at field.",
    });
    const base = {
      severity: severity as Severity,
      subject,
      issueKey: key,
      title: `Source stale: ${r.name}`,
      body: `${example} · ${run.jobName} #${run.number}`,
    };
    // Snoozing a source silences its alerts; the issue and its history are still recorded.
    if (snoozed.has(r.name)) continue;
    events.push({ ...base, event: "source_stale", fresh: fresh || regressed });
    issueEvents(fresh, regressed, base);
  }

  // Run outcome
  const runKey = `run:${jobLabel}`;
  if (run.status === "failed") {
    const failedNodes = results.filter(
      (r) =>
        r.type !== "test" &&
        r.type !== "source" &&
        (r.status === "error" || r.status === "runtime_error"),
    );
    const example = failedNodes[0]?.message || run.result;
    const { fresh, regressed } = await upsert({
      key: runKey,
      title: `${run.jobName} failed`,
      kind: failedNodes.length ? "Compilation" : "Warehouse",
      severity: "error",
      models: failedNodes.map((n) => n.name),
      example,
      hint: "Open the run's logs for the failing step.",
    });
    const base = {
      severity: "error" as Severity,
      subject: failedNodes[0]?.name ?? run.jobName,
      issueKey: runKey,
      title: `${run.jobName} #${run.number} failed`,
      body: example,
    };
    events.push({ ...base, event: "run_failed", fresh: fresh || regressed });
    issueEvents(fresh, regressed, base);
  } else if (run.status === "succeeded" || run.status === "warning") {
    await resolveIfOpen(runKey);
  }

  if (run.status !== "cancelled" && run.durationMs !== null) {
    events.push({
      event: "run_duration",
      severity: "warning",
      subject: run.jobName,
      issueKey: null,
      title: `${run.jobName} #${run.number} ran for ${Math.round(run.durationMs / 60_000)} min`,
      body: run.result,
      fresh: true,
    });
  }
  for (const e of events) if (e.issueKey && mutedKeys.has(e.issueKey)) e.muted = true;
  return events;
}

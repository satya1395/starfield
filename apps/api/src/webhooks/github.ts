import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { getDb, getSystemDb, schema, withTenant } from "../db";
import { env } from "../env";
import { openCheck } from "../lib/checkRuns";
import {
  countRepositories,
  forgetInstallationTokens,
  getInstallation,
  installationToken,
} from "../lib/github";
import { badRequest, unauthorized } from "../lib/http";
import { metric } from "../lib/metrics";
import { defineRoute, newRouter } from "../lib/openapi";
import { createRun } from "../routes/runs";

interface PullRequestEvent {
  action: string;
  number: number;
  pull_request: {
    title: string;
    /** `repo` is null once the fork it came from is deleted. */
    head: { ref: string; sha: string; repo: { full_name: string } | null };
    base: { ref: string };
    user?: { login?: string };
  };
  repository: { full_name: string };
  /** Present on every delivery from a GitHub App; names the workspace via our installation row. */
  installation?: { id: number };
}

function verify(raw: string, signature: string | undefined) {
  if (!env.GITHUB_WEBHOOK_SECRET) throw badRequest("GITHUB_WEBHOOK_SECRET is not configured");
  const expected = `sha256=${createHmac("sha256", env.GITHUB_WEBHOOK_SECRET).update(raw).digest("hex")}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(signature ?? "");
  if (a.length !== b.length || !timingSafeEqual(a, b))
    throw unauthorized("Webhook signature rejected");
}

/** `push`: one delivery per push; `ref` names the branch, `after` its new head. */
interface PushEvent {
  ref: string;
  after: string;
  deleted?: boolean;
  head_commit?: { message?: string } | null;
  pusher?: { name?: string };
  repository: { full_name: string };
  installation?: { id: number };
}

interface InstallationEvent {
  action: string;
  installation: {
    id: number;
    repository_selection?: string;
    account?: { login?: string; type?: string } | null;
  };
  repositories_added?: { full_name: string }[];
  repositories_removed?: { full_name: string }[];
}

/** How many repositories the installation covers now, or null when GitHub could not be asked. */
async function repositoryCount(installationId: number): Promise<number | null> {
  try {
    return await countRepositories(await installationToken(installationId));
  } catch {
    return null;
  }
}

/**
 * The installation row this delivery is about. A webhook carries no session, so the workspace is
 * learned from the installation id on the owner pool (docs/SECURITY.md §4) and every write that
 * follows runs inside `withTenant` for that workspace.
 */
async function installationRow(installationId: number) {
  const [row] = await getSystemDb()
    .select()
    .from(schema.githubInstallations)
    .where(eq(schema.githubInstallations.installationId, installationId))
    .limit(1);
  return row ?? null;
}

/**
 * `installation`: the org's own changes to our access. Nothing here can attach an installation to
 * a workspace — only the signed-state setup callback can — so an unknown id is ignored.
 */
async function handleInstallation(payload: InstallationEvent) {
  const id = payload.installation.id;
  const row = await installationRow(id);
  if (!row) return { ok: true, ignored: "installation" };
  forgetInstallationTokens(id);
  await withTenant(row.workspaceId, async () => {
    const db = getDb();
    if (payload.action === "deleted") {
      await db
        .update(schema.projects)
        .set({ installationId: null, githubDisconnectedAt: new Date() })
        .where(eq(schema.projects.installationId, id));
      await db
        .delete(schema.githubInstallations)
        .where(eq(schema.githubInstallations.installationId, id));
      return;
    }
    const patch: Partial<typeof schema.githubInstallations.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (payload.action === "suspend") patch.suspendedAt = new Date();
    if (payload.action === "unsuspend") patch.suspendedAt = null;
    if (payload.action === "created" || payload.action === "new_permissions_accepted") {
      const info = await getInstallation(id).catch(() => null);
      if (info) {
        patch.accountLogin = info.accountLogin;
        patch.accountType = info.accountType;
        patch.repositorySelection = info.repositorySelection;
        patch.suspendedAt = info.suspendedAt;
        patch.repositoryCount = (await repositoryCount(id)) ?? row.repositoryCount;
      }
    }
    await db
      .update(schema.githubInstallations)
      .set(patch)
      .where(eq(schema.githubInstallations.installationId, id));
  });
  return { ok: true, installation: id };
}

/**
 * `installation_repositories` does exactly one thing: a repository that a project depends on and
 * that left the installation marks that project disconnected, so its next run fails with a
 * sentence instead of a clone error. Repositories attached to nothing are not tracked.
 */
async function handleInstallationRepositories(payload: InstallationEvent) {
  const id = payload.installation.id;
  const row = await installationRow(id);
  if (!row) return { ok: true, ignored: "installation" };
  const removed = (payload.repositories_removed ?? []).map((r) => r.full_name);
  const added = (payload.repositories_added ?? []).map((r) => r.full_name);
  await withTenant(row.workspaceId, async () => {
    const db = getDb();
    if (removed.length)
      await db
        .update(schema.projects)
        .set({ githubDisconnectedAt: new Date() })
        .where(
          and(
            eq(schema.projects.installationId, id),
            inArray(schema.projects.repoFullName, removed),
          ),
        );
    if (added.length)
      await db
        .update(schema.projects)
        .set({ githubDisconnectedAt: null })
        .where(
          and(eq(schema.projects.installationId, id), inArray(schema.projects.repoFullName, added)),
        );
    const count = await repositoryCount(id);
    if (count !== null)
      await db
        .update(schema.githubInstallations)
        .set({ repositoryCount: count, updatedAt: new Date() })
        .where(eq(schema.githubInstallations.installationId, id));
  });
  return { ok: true, removed: removed.length, added: added.length };
}

/**
 * GitHub App webhook: pull requests enqueue CI runs for jobs with the `pr` trigger, a push to a
 * project's production branch enqueues runs for jobs with the `merge` trigger, and the
 * installation events keep the connection row and the projects that depend on it honest.
 */
/**
 * One delivery, in and out. Wrapped by the route so every delivery lands on exactly one
 * `WebhookDelivery` line: `ok` when something was built, `ignored` for an event or
 * action we do not act on, `rejected` for a signature or payload GitHub should never have sent,
 * and `error` — the one the alarm counts — for anything that threw on our side.
 */
const handleDelivery = async (c: Context) => {
  const raw = await c.req.text();
  verify(raw, c.req.header("x-hub-signature-256"));
  const event = c.req.header("x-github-event") ?? "";
  if (event === "ping") return c.json({ ok: true });
  if (event === "installation")
    return c.json(await handleInstallation(JSON.parse(raw) as InstallationEvent));
  if (event === "installation_repositories")
    return c.json(await handleInstallationRepositories(JSON.parse(raw) as InstallationEvent));
  if (event !== "pull_request" && event !== "push") return c.json({ ok: true, ignored: event });
  const payload = JSON.parse(raw) as PullRequestEvent | PushEvent;
  // The delivery names an installation; only its workspace's projects may build this commit
  // (docs/SECURITY.md §4: the tenant is learned on the owner pool, every write runs inside it).
  const installationId = payload.installation?.id;
  const row = installationId ? await installationRow(installationId) : null;
  if (!row) return c.json({ ok: true, ignored: "installation" });
  if (event === "push") {
    const push = payload as PushEvent;
    // Only a branch head that moved forward: no tags, no deleted branches.
    if (!push.ref.startsWith("refs/heads/") || push.deleted || !/^[0-9a-f]{40}$/.test(push.after))
      return c.json({ ok: true, ignored: "ref" });
    const { created, checks } = await withTenant(row.workspaceId, () =>
      buildMerge(push, row.workspaceId),
    );
    await openChecks(row.workspaceId, checks);
    return c.json({ ok: true, runs: created }, 202);
  }
  const pr = payload as PullRequestEvent;
  if (!["opened", "synchronize", "reopened"].includes(pr.action))
    return c.json({ ok: true, ignored: pr.action });
  // A run executes the commit's own code with the CI environment's warehouse login, and anyone can
  // open a pull request from a fork of a public repository. GitHub serves a fork's commits through
  // the parent too, so the runner would find them. Only commits already in the repository are built.
  if (pr.pull_request.head.repo?.full_name !== pr.repository.full_name)
    return c.json({ ok: true, ignored: "fork" });
  const { created, checks } = await withTenant(row.workspaceId, () =>
    buildPullRequest(pr, row.workspaceId),
  );
  await openChecks(row.workspaceId, checks);
  return c.json({ ok: true, runs: created }, 202);
};

export const webhookRoutes = newRouter<object>().openapi(
  defineRoute("post", "/api/webhooks/github", {
    tags: ["github"],
    internal: true,
    summary: "Receive a GitHub App webhook delivery",
    // Not wired as `request.body`: the handler verifies the HMAC signature against the raw text
    // body before anything parses it as JSON, so a schema-triggered `.json()` here would read the
    // body ahead of that check. No guard: webhooks authenticate via signature, not a session.
    responseDescription: "Delivery acknowledged (ok/ignored/rejected/error, see docs/SECURITY.md)",
  }),
  async (c) => {
    try {
      const res = await handleDelivery(c);
      // 202 is the only status the handler uses for "this delivery started something".
      metric("WebhookDelivery", 1, {
        dimensions: { Outcome: res.status === 202 ? "ok" : "ignored" },
      });
      return res;
    } catch (e) {
      const rejected = e instanceof HTTPException && e.status < 500;
      metric("WebhookDelivery", 1, {
        dimensions: { Outcome: rejected ? "rejected" : "error" },
      });
      throw e;
    }
  },
);

/** A check to open on `sha` for a run this delivery queued. */
interface Check {
  run: Awaited<ReturnType<typeof createRun>>;
  sha: string;
}

/**
 * Opens the checks once the runs are committed, each in a transaction of its own: a delivery that
 * fails halfway rolls its runs back, and a check already on GitHub would point at nothing.
 */
async function openChecks(workspaceId: string, checks: Check[]) {
  for (const { run, sha } of checks) await withTenant(workspaceId, () => openCheck(run, sha));
}

/** The projects of this workspace that build `repo` from `branch`. */
async function projectsOn(workspaceId: string, repo: string, branch: string) {
  return getDb()
    .select()
    .from(schema.projects)
    .where(
      and(
        eq(schema.projects.workspaceId, workspaceId),
        eq(schema.projects.repoFullName, repo),
        eq(schema.projects.repoBranch, branch),
      ),
    );
}

/** The enabled jobs of a project on one trigger. */
async function jobsOn(projectId: string, trigger: "pr" | "merge") {
  return getDb()
    .select()
    .from(schema.jobs)
    .where(
      and(
        eq(schema.jobs.projectId, projectId),
        eq(schema.jobs.trigger, trigger),
        eq(schema.jobs.enabled, true),
      ),
    );
}

/** Prepends one line to `repositories.deliveries` (kept to 20); nothing reads this column yet —
 * no route or screen surfaces it today. */
async function recordDelivery(projectId: string, event: string, description: string, code: number) {
  const db = getDb();
  const [repo] = await db
    .select()
    .from(schema.repositories)
    .where(eq(schema.repositories.projectId, projectId))
    .limit(1);
  if (!repo) return;
  await db
    .update(schema.repositories)
    .set({
      deliveries: [
        { event, description, code, at: new Date().toISOString() },
        ...repo.deliveries,
      ].slice(0, 20),
    })
    .where(eq(schema.repositories.id, repo.id));
}

/**
 * A push to a project's production branch (a merge, or a direct push) queues a run per `merge`
 * job at exactly that commit, with a check on it. The job's own environment decides
 * where it builds; the API only lets a merge job target an environment of the workspace's own.
 */
async function buildMerge(payload: PushEvent, workspaceId: string) {
  const branch = payload.ref.slice("refs/heads/".length);
  const projects = await projectsOn(workspaceId, payload.repository.full_name, branch);
  const created: number[] = [];
  const checks: Check[] = [];
  const short = payload.after.slice(0, 7);
  for (const project of projects) {
    const jobs = await jobsOn(project.id, "merge");
    if (!jobs.length) continue;
    let skipped = "";
    for (const job of jobs) {
      try {
        const run = await createRun({
          workspaceId: project.workspaceId,
          project,
          job,
          environmentId: job.environmentId,
          commands: job.commands,
          overridden: false,
          user: null,
          trigger: `Merge to ${branch} · ${short}`,
          kind: "merge",
          gitSha: payload.after,
          gitMessage: payload.head_commit?.message?.split("\n")[0] ?? "",
        });
        created.push(run.number);
        metric("RunsCreated", 1, { dimensions: { Kind: "merge" } });
        checks.push({ run, sha: payload.after });
      } catch (e) {
        if (!(e instanceof HTTPException && e.status === 402)) throw e;
        skipped = e.message;
      }
    }
    await recordDelivery(
      project.id,
      "push",
      skipped
        ? `${branch} @ ${short} · not built: ${skipped}`
        : `${branch} @ ${short} · triggered merge ${created.map((n) => `#${n}`).join(", ")}`,
      skipped ? 402 : 202,
    );
  }
  return { created, checks };
}

/** Queues a CI run per `pr` job of every project on this repository and base branch. */
async function buildPullRequest(payload: PullRequestEvent, workspaceId: string) {
  const projects = await projectsOn(
    workspaceId,
    payload.repository.full_name,
    payload.pull_request.base.ref,
  );
  const created: number[] = [];
  const checks: Check[] = [];
  for (const project of projects) {
    const jobs = await jobsOn(project.id, "pr");
    let skipped = "";
    for (const job of jobs) {
      try {
        const run = await createRun({
          workspaceId: project.workspaceId,
          project,
          job,
          environmentId: job.environmentId,
          commands: job.commands,
          overridden: false,
          user: null,
          trigger: `Pull request #${payload.number} · ${payload.pull_request.head.ref}`,
          kind: "ci",
          // The full SHA: the runner fetches it by name, and git refuses an abbreviation there.
          // Screens abbreviate it where they show it.
          gitSha: payload.pull_request.head.sha,
          gitMessage: payload.pull_request.title,
          // Names the schema in the CI environment: one per pull request, rebuilt on each push.
          prNumber: payload.number,
        });
        created.push(run.number);
        metric("RunsCreated", 1, { dimensions: { Kind: "ci" } });
        checks.push({ run, sha: payload.pull_request.head.sha });
      } catch (e) {
        // Out of trial minutes: record why on the delivery instead of failing GitHub's request.
        if (!(e instanceof HTTPException && e.status === 402)) throw e;
        skipped = e.message;
      }
    }
    await recordDelivery(
      project.id,
      "pull_request",
      skipped
        ? `#${payload.number} ${payload.action} · not built: ${skipped}`
        : `#${payload.number} ${payload.action} · triggered ci ${created.map((n) => `#${n}`).join(", ") || "(no pr job)"}`,
      skipped ? 402 : 202,
    );
  }
  return { created, checks };
}

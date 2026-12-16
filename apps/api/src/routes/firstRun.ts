import {
  GetStarted,
  SampleProjectCreated,
  SampleProjectInput,
  WorkspacePlan,
} from "@starfield/contracts";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { getDb, schema } from "../db";
import {
  type AppContext,
  requireUser,
  requireWorkspace,
  requireWorkspaceAdmin,
} from "../lib/context";
import { attachStartUrl, installStartUrl, manageStartUrl } from "../lib/github";
import { badRequest } from "../lib/http";
import { defineRoute, newRouter } from "../lib/openapi";
import {
  assertCanRun,
  planOf,
  SAMPLE_CONNECTION_SLUG,
  SAMPLE_PROJECT_SLUG,
  SAMPLE_SECRET,
} from "../lib/plan";
import { ago } from "../lib/time";
import { createRun } from "./runs";

type Vars = AppContext["var"];

const guard = [requireUser, requireWorkspace] as const;

/**
 * The guided first run: the Get started read model, the plan meter and the one-click sample
 * project. Nothing here is stored as "onboarding state" — each step is read off the rows the
 * step creates (a GitHub installation, a passing connection test, a project).
 */
export const firstRunRoutes = newRouter<Vars>()
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/plan", {
      tags: ["workspace"],
      summary: "Get the workspace's plan usage and limits",
      guard,
      response: WorkspacePlan,
    }),
    async (c) => c.json(WorkspacePlan.parse(await planOf(c.get("tenant").workspace))),
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/get-started", {
      tags: ["workspace"],
      summary: "Get the guided first-run checklist",
      guard,
      response: GetStarted,
    }),
    async (c) => {
      const { workspace, membership } = c.get("tenant");
      const db = getDb();
      const notSample = ne(schema.connections.secretArn, SAMPLE_SECRET);
      const [counts, [passing], [project], [sample], [team], [installation]] = await Promise.all([
        db.execute<{ connections: number }>(sql`
        select (select count(*) from connections
                 where workspace_id = ${workspace.id} and secret_arn <> ${SAMPLE_SECRET})::int as connections`),
        db
          .select({ name: schema.connections.name, at: schema.connections.lastTestAt })
          .from(schema.connections)
          .where(
            and(
              eq(schema.connections.workspaceId, workspace.id),
              eq(schema.connections.lastTestStatus, "ok"),
              notSample,
            ),
          )
          .orderBy(desc(schema.connections.lastTestAt))
          .limit(1),
        db
          .select({ slug: schema.projects.slug, name: schema.projects.name })
          .from(schema.projects)
          .where(
            and(eq(schema.projects.workspaceId, workspace.id), eq(schema.projects.sample, false)),
          )
          .orderBy(asc(schema.projects.createdAt))
          .limit(1),
        db
          .select({ id: schema.projects.id, slug: schema.projects.slug })
          .from(schema.projects)
          .where(
            and(eq(schema.projects.workspaceId, workspace.id), eq(schema.projects.sample, true)),
          )
          .limit(1),
        db
          .select({ slug: schema.teams.slug, name: schema.teams.name })
          .from(schema.teams)
          .where(eq(schema.teams.workspaceId, workspace.id))
          .orderBy(asc(schema.teams.createdAt))
          .limit(1),
        db
          .select()
          .from(schema.githubInstallations)
          .where(eq(schema.githubInstallations.workspaceId, workspace.id))
          .limit(1),
      ]);
      const [run] = sample
        ? await db
            .select({
              number: schema.runs.number,
              status: schema.runs.status,
              progressPct: schema.runs.progressPct,
              progressLabel: schema.runs.progressLabel,
            })
            .from(schema.runs)
            .where(eq(schema.runs.projectId, sample.id))
            .orderBy(desc(schema.runs.number))
            .limit(1)
        : [];
      const n = counts.rows[0] ?? { connections: 0 };
      // Step 1 is an installation this workspace owns that GitHub has not suspended — not a row count.
      const installed = Boolean(installation && !installation.suspendedAt);
      return c.json(
        GetStarted.parse({
          canAdmin: membership.role === "owner" || membership.role === "admin",
          github: {
            installed,
            account: installation?.accountLogin ?? "",
            repositories: installation?.repositoryCount ?? 0,
            // Nothing is probed until a repository is picked.
            dbtRepositories: 0,
            installUrl: installStartUrl(workspace.slug),
            attachUrl: attachStartUrl(workspace.slug),
            manageUrl: manageStartUrl(workspace.slug),
            installation: installation
              ? {
                  installationId: installation.installationId,
                  account: installation.accountLogin,
                  accountType: installation.accountType === "User" ? "User" : "Organization",
                  repositorySelection:
                    installation.repositorySelection === "all" ? "all" : "selected",
                  repositoryCount: installation.repositoryCount,
                  suspended: installation.suspendedAt !== null,
                  connected: ago(installation.createdAt),
                }
              : null,
          },
          warehouse: {
            connections: n.connections,
            passing: passing ? { name: passing.name, when: ago(passing.at) } : null,
          },
          project: project ?? null,
          sample: sample ? { slug: sample.slug, run: run ?? null } : null,
          defaultTeam: team ? { id: team.slug, name: team.name } : null,
          done: (installed ? 1 : 0) + (passing ? 1 : 0) + (project ? 1 : 0),
        }),
      );
    },
  )

  /**
   * Creates the sample and queues its first run in one transaction. The sample is a real project
   * (runs, logs, lineage, model detail all work) whose code ships in the runner image and whose
   * warehouse is a DuckDB file the runner makes inside each run's workdir and deletes with it.
   * Its runs bill compute minutes like any other; it never takes the plan's project slot.
   */
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/sample-project", {
      tags: ["workspace"],
      summary: "Create the built-in sample project and start its first run",
      guard: [...guard, requireWorkspaceAdmin],
      // Not wired as `request.body`: the handler tolerates a missing/invalid body itself
      // (`safeParse` + a specific message) rather than a hard parse failure, and adding
      // schema-triggered validation here would short-circuit that with a generic 400 instead.
      response: SampleProjectCreated,
      status: 201,
    }),
    async (c) => {
      const { workspace, user } = c.get("tenant");
      if (!SampleProjectInput.safeParse(await c.req.json().catch(() => ({}))).success)
        throw badRequest("Confirm compute usage to create the sample project.");
      const db = getDb();
      const [existing] = await db
        .select({ slug: schema.projects.slug, sample: schema.projects.sample })
        .from(schema.projects)
        .where(
          and(
            eq(schema.projects.workspaceId, workspace.id),
            sql`(${schema.projects.sample} or ${schema.projects.slug} = ${SAMPLE_PROJECT_SLUG})`,
          ),
        )
        .limit(1);
      if (existing?.sample)
        throw new HTTPException(409, { message: "This workspace already has the sample project." });
      if (existing)
        throw badRequest(
          `A project named ${SAMPLE_PROJECT_SLUG} already exists in this workspace.`,
        );
      await assertCanRun(workspace.id);

      const [team] = await db
        .select({ slug: schema.teams.slug })
        .from(schema.teams)
        .where(eq(schema.teams.workspaceId, workspace.id))
        .orderBy(asc(schema.teams.createdAt))
        .limit(1);
      const ownerTeam = team?.slug ?? "";
      // Kept when the sample project is deleted, so creating it again reuses the connection.
      const [connection] = await db
        .select()
        .from(schema.connections)
        .where(
          and(
            eq(schema.connections.workspaceId, workspace.id),
            eq(schema.connections.secretArn, SAMPLE_SECRET),
          ),
        )
        .limit(1);
      const sampleConnection =
        connection ??
        (
          await db
            .insert(schema.connections)
            .values({
              workspaceId: workspace.id,
              slug: SAMPLE_CONNECTION_SLUG,
              name: "Sample database",
              type: "DuckDB",
              account: "temporary · one per run",
              region: "",
              authMethod: "None",
              secretArn: SAMPLE_SECRET,
              ownerTeam,
              allowedProjectIds: [SAMPLE_PROJECT_SLUG],
              allowed: "allowed: sample project",
            })
            .returning()
        )[0];
      if (!sampleConnection) throw badRequest("Could not create the sample database connection.");

      const [project] = await db
        .insert(schema.projects)
        .values({
          workspaceId: workspace.id,
          slug: SAMPLE_PROJECT_SLUG,
          name: SAMPLE_PROJECT_SLUG,
          description:
            "Built-in sample: 5 models, 3 seeds and 16 tests, built in a temporary DuckDB database on each run.",
          repoFullName: "starfield/sample-analytics",
          repoBranch: "main",
          ownerTeam,
          modelsCount: 5,
          sample: true,
          lastSyncedAt: new Date(),
        })
        .returning();
      if (!project) throw badRequest("Could not create the sample project.");
      const [environment] = await db
        .insert(schema.environments)
        .values({
          workspaceId: workspace.id,
          projectId: project.id,
          slug: "prod",
          name: "Sample",
          kind: "production",
          connectionId: sampleConnection.id,
          schema: "analytics",
          threads: 4,
        })
        .returning();
      if (!environment) throw badRequest("Could not create the sample environment.");
      const [job] = await db
        .insert(schema.jobs)
        .values({
          workspaceId: workspace.id,
          projectId: project.id,
          environmentId: environment.id,
          slug: "job_sample_build",
          name: "sample_build",
          description: "Seeds, models, tests and docs of the sample project. Runs when you run it.",
          commands: ["dbt run", "dbt test"],
          // No cron: the scheduler never starts it.
          trigger: "cron",
          cron: null,
          threads: 4,
          generateDocs: true,
          nextRunLabel: "When you run it",
        })
        .returning();
      if (!job) throw badRequest("Could not create the sample job.");
      await db.insert(schema.repositories).values({
        workspaceId: workspace.id,
        projectId: project.id,
        installation: "Built-in sample project · no GitHub access needed",
        sha: "sample",
        branches: [{ name: "main", note: "sample" }],
      });
      await db.insert(schema.auditEvents).values({
        workspaceId: workspace.id,
        actorUserId: user.id,
        actorLabel: user.name,
        tag: "SETTINGS",
        text: "Created the sample project and started its first run",
        projectSlug: project.slug,
      });
      const run = await createRun({
        workspaceId: workspace.id,
        project,
        job,
        environmentId: environment.id,
        commands: job.commands,
        overridden: false,
        user,
        trigger: "Sample project · first run",
      });
      return c.json(SampleProjectCreated.parse({ slug: project.slug, runNumber: run.number }), 201);
    },
  );

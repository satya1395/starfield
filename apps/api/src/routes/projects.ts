import { asDbtLine, dbtVersionOf, ProjectDetail, SearchIndex } from "@starfield/contracts";
import { desc, eq, inArray, max } from "drizzle-orm";
import { getDb, schema } from "../db";
import { type AppContext, requireProject, requireUser, requireWorkspace } from "../lib/context";
import { defineRoute, newRouter } from "../lib/openapi";
import { ago } from "../lib/time";
import { publicRunId, toEnvironmentSummary } from "./mappers";

type Vars = AppContext["var"];

export async function projectEnvironments(projectId: string) {
  const db = getDb();
  const envs = await db
    .select()
    .from(schema.environments)
    .where(eq(schema.environments.projectId, projectId))
    .orderBy(schema.environments.createdAt);
  const connectionIds = [...new Set(envs.map((e) => e.connectionId))];
  const conns = connectionIds.length
    ? await db
        .select()
        .from(schema.connections)
        .where(inArray(schema.connections.id, connectionIds))
    : [];
  // One row per environment, not the project's whole run history.
  const lastRuns = await db
    .select({ environmentId: schema.runs.environmentId, startedAt: max(schema.runs.startedAt) })
    .from(schema.runs)
    .where(eq(schema.runs.projectId, projectId))
    .groupBy(schema.runs.environmentId);
  return envs.map((e) => ({
    env: e,
    summary: toEnvironmentSummary(
      e,
      conns.find((c) => c.id === e.connectionId),
      lastRuns.find((r) => r.environmentId === e.id)?.startedAt ?? null,
    ),
  }));
}

const guard = [requireUser, requireWorkspace, requireProject] as const;

export const projectRoutes = newRouter<Vars>()
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project", {
      tags: ["projects"],
      summary: "Get project detail",
      guard,
      response: ProjectDetail,
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const p = c.get("project");
      const envs = await projectEnvironments(p.id);
      return c.json(
        ProjectDetail.parse({
          workspace: { id: workspace.slug, slug: workspace.slug, name: workspace.name },
          project: {
            id: p.slug,
            workspaceId: workspace.slug,
            slug: p.slug,
            name: p.name,
            description: p.description,
            repository: {
              provider: "github",
              fullName: p.repoFullName,
              branch: p.repoBranch,
              subdirectory: p.repoSubdirectory === "/" ? "" : p.repoSubdirectory,
            },
            ownerTeam: p.ownerTeam,
            paused: p.paused,
            archived: p.archived,
          },
          environments: envs.map((e) => e.summary),
          dbtVersion: dbtVersionOf(asDbtLine(p.dbtVersion)),
          dbtLine: asDbtLine(p.dbtVersion),
          syncedAgo: ago(p.lastSyncedAt ?? p.createdAt),
          // Resolved once by `requireProject`; the console hides mutations from a viewer with it.
          role: c.get("projectRole"),
        }),
      );
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/search-index", {
      tags: ["projects"],
      summary: "Get the project's command-palette search index",
      guard,
      response: SearchIndex,
    }),
    async (c) => {
      const p = c.get("project");
      const db = getDb();
      const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.projectId, p.id));
      const envs = await db
        .select()
        .from(schema.environments)
        .where(eq(schema.environments.projectId, p.id));
      const runs = await db
        .select()
        .from(schema.runs)
        .where(eq(schema.runs.projectId, p.id))
        .orderBy(desc(schema.runs.number))
        .limit(20);
      const models = await db
        .select({ name: schema.models.name, path: schema.models.path })
        .from(schema.models)
        .where(eq(schema.models.projectId, p.id))
        .orderBy(schema.models.name);
      const tests = await db
        .select({ name: schema.tests.name, model: schema.tests.model })
        .from(schema.tests)
        .where(eq(schema.tests.projectId, p.id))
        .orderBy(schema.tests.name);
      const sources = await db
        .select({ name: schema.sources.name, loader: schema.sources.loader })
        .from(schema.sources)
        .where(eq(schema.sources.projectId, p.id))
        .orderBy(schema.sources.name);
      return c.json(
        SearchIndex.parse({
          jobs: jobs.map((j) => ({
            id: j.slug,
            name: j.name,
            meta: `${j.cron ?? "On pull request"} · ${envs.find((e) => e.id === j.environmentId)?.name ?? ""}`,
          })),
          runs: runs.map((r) => ({
            id: publicRunId(r.number),
            label: `#${r.number} · ${r.jobName}`,
            meta: `${r.status} · ${ago(r.startedAt ?? r.createdAt)}`,
          })),
          tests: tests.map((t) => ({ id: t.name, name: t.name, model: t.model })),
          sources: sources.map((s) => ({ id: s.name, name: s.name, loader: s.loader })),
          // Real nodes from the ingested manifest; the id is the node name the screens route by.
          models: models.map((m) => ({ id: m.name, name: m.name, path: m.path })),
        }),
      );
    },
  );

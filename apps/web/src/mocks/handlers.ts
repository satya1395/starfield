import {
  AlertRuleInput,
  AlertsAction,
  ChannelInput,
  ChannelsAction,
  ConnectionInput,
  ConnectionsAction,
  ConnectionUpdate,
  EnvironmentInput,
  EnvironmentsAction,
  GovernanceInput,
  IssuesAction,
  JobAction,
  JobInput,
  MembersAction,
  MetricPanelSqlQuery,
  NewProjectInput,
  ProjectSettingsAction,
  RepositorySettings,
  RunAction,
  RunsQuery,
  RunTriggerRequest,
  SourcesAction,
  TestsAction,
  WorkspaceCreateInput,
  WorkspaceProjectsAction,
  WorkspaceSettingsAction,
} from "@starfield/contracts";
import * as fx from "@starfield/fixtures";
import { HttpResponse, http } from "msw";

const notFound = (message: string) => HttpResponse.json({ message }, { status: 404 });

/** The front door's fixtures: one invitation from Sam Lee, as the seed has it. */
const pendingInvite = {
  token: "inv_acme",
  workspaceName: "Acme Data",
  workspaceInitials: "AD",
  inviterName: "Sam Lee",
  role: "member" as const,
  projects: "2 projects",
  expires: "expires in 6 days",
};
const inviteDetail = {
  token: "inv_acme",
  state: "ok" as const,
  workspace: { name: "Acme Data", slug: "acme-data" },
  inviter: { name: "Sam Lee", email: "sam@acme.com", initials: "SL" },
  sent: "2 days ago",
  expiresOn: "Sep 8",
  role: "member" as const,
  roleDescription: "work in the projects you are given access to",
  projects: [
    { slug: "acme-analytics", role: "developer" as const },
    { slug: "marketing-attribution", role: "viewer" as const },
  ],
  email: "uma@acme.example",
  signedInAs: "uma@acme.example",
};

/** Mock API used in dev (VITE_API_MOCK) and tests. Shapes follow @starfield/contracts. */
export const handlers = [
  http.get("/api/health", () =>
    HttpResponse.json({ ok: true, service: "starfield-api (mock)", version: "0.0.0" }),
  ),
  http.get("/api/me", () => HttpResponse.json(fx.me)),

  // Before `/api/workspaces/:workspace`, as in the API: MSW answers with the first match.
  http.get("/api/workspaces/slug-available", ({ request }) => {
    const slug = new URL(request.url).searchParams.get("slug") ?? "";
    const taken = slug === "acme-data";
    return HttpResponse.json({ slug, available: !taken, reason: taken ? "Already taken" : "" });
  }),

  http.get("/api/workspaces/:workspace", ({ params }) => {
    const ws = fx.workspaces[params.workspace as keyof typeof fx.workspaces];
    if (!ws) return notFound("Workspace not found");
    return HttpResponse.json({ workspace: ws, projects: fx.projects[ws.slug] ?? [] });
  }),

  http.get("/api/workspaces/:workspace/projects/:project", ({ params }) => {
    const detail = fx.projectDetail(String(params.workspace), String(params.project));
    return detail ? HttpResponse.json(detail) : notFound("Project not found");
  }),

  http.get("/api/workspaces/:workspace/projects/:project/home", ({ params, request }) => {
    const detail = fx.projectDetail(String(params.workspace), String(params.project));
    if (!detail) return notFound("Project not found");
    const env = new URL(request.url).searchParams.get("env") ?? "prod";
    if (!detail.environments.some((e) => e.slug === env)) return notFound("Environment not found");
    return HttpResponse.json(fx.homeSummary(env));
  }),

  http.post("/api/workspaces/:workspace/projects/:project/runs", async ({ request }) => {
    const body = RunTriggerRequest.parse(await request.json());
    const job = fx.getJob(body.jobId);
    if (!job) return notFound("Job not found");
    return HttpResponse.json(fx.startRun(body.environmentSlug, job.name, body.commands), {
      status: 201,
    });
  }),

  http.get("/api/workspaces/:workspace/projects/:project/runs/active", ({ request }) =>
    HttpResponse.json(fx.activeRuns(new URL(request.url).searchParams.get("env") ?? "prod")),
  ),

  http.get("/api/workspaces/:workspace/projects/:project/runs", ({ params, request }) => {
    const detail = fx.projectDetail(String(params.workspace), String(params.project));
    if (!detail) return notFound("Project not found");
    const sp = new URL(request.url).searchParams;
    const raw = Object.fromEntries(sp.entries());
    const query = RunsQuery.parse({
      ...raw,
      page: raw.page ? Number(raw.page) : undefined,
      pageSize: raw.pageSize ? Number(raw.pageSize) : undefined,
    });
    return HttpResponse.json(fx.listRuns(query));
  }),

  http.get("/api/workspaces/:workspace/projects/:project/runs/:runId", ({ params }) => {
    const detail = fx.projectDetail(String(params.workspace), String(params.project));
    if (!detail) return notFound("Project not found");
    fx.syncRunRow(String(params.runId));
    const environment =
      detail.environments.find((e) => e.slug === "prod") ?? detail.environments[0];
    if (!environment) return notFound("Environment not found");
    const run = fx.runDetail(String(params.runId), environment);
    return run ? HttpResponse.json(run) : notFound("Run not found");
  }),

  http.get(
    "/api/workspaces/:workspace/projects/:project/runs/:runId/logs",
    ({ params, request }) => {
      const sp = new URL(request.url).searchParams;
      const step = Number(sp.get("step") ?? "1");
      return HttpResponse.json(
        fx.stepLogs(String(params.runId), step, Number(sp.get("since") ?? "0")),
      );
    },
  ),

  http.get("/api/workspaces/:workspace/projects/:project/runs/:runId/status", ({ params }) => {
    fx.syncRunRow(String(params.runId));
    const status = fx.runStatus(String(params.runId));
    return status ? HttpResponse.json(status) : notFound("Run not found");
  }),

  http.get("/api/workspaces/:workspace/projects/:project/runs/:runId/models", ({ params }) =>
    HttpResponse.json(fx.runModels(String(params.runId))),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/runs/:runId/tests", ({ params }) =>
    HttpResponse.json(fx.runTests(String(params.runId))),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/runs/:runId/sources", ({ params }) =>
    HttpResponse.json(fx.runSources(String(params.runId))),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/runs/:runId/artifacts", ({ params }) =>
    HttpResponse.json(fx.runArtifacts(String(params.runId))),
  ),

  http.post(
    "/api/workspaces/:workspace/projects/:project/runs/:runId/actions",
    async ({ params, request }) => {
      const body = RunAction.parse(await request.json());
      return HttpResponse.json(fx.runAction(String(params.runId), body.action));
    },
  ),

  http.get(
    "/api/workspaces/:workspace/projects/:project/tests/:test/rows",
    ({ params, request }) => {
      const sp = new URL(request.url).searchParams;
      return HttpResponse.json(
        fx.failingRows(
          String(params.test),
          sp.get("model") ?? "model",
          Number(sp.get("total") ?? 5),
        ),
      );
    },
  ),
  http.get(
    "/api/workspaces/:workspace/projects/:project/tests/:test/sql",
    ({ params, request }) => {
      const model = new URL(request.url).searchParams.get("model") ?? "model";
      return HttpResponse.json(fx.compiledSql(String(params.test), model));
    },
  ),
  http.get("/api/workspaces/:workspace/projects/:project/lineage", () =>
    HttpResponse.json(fx.mockLineageGraph),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/models/:model", ({ params, request }) => {
    const env = new URL(request.url).searchParams.get("env") ?? "prod";
    const detail = fx.mockModelDetail(String(params.model), env);
    return detail ? HttpResponse.json(detail) : notFound("Model not found");
  }),
  http.get("/api/workspaces/:workspace/projects/:project/models/:model/columns", () =>
    HttpResponse.json(fx.mockModelColumns),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/models/:model/runs", () =>
    HttpResponse.json(fx.mockModelRuns),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/models/:model/sql", () =>
    HttpResponse.json(fx.mockModelSql),
  ),
  http.post("/api/workspaces/:workspace/projects/:project/models/:model/run", () =>
    HttpResponse.json({ ok: true, run: { id: "run_4841", number: 4841 } }),
  ),

  http.get("/api/workspaces/:workspace/projects/:project/upgrade-report", ({ request }) => {
    const days = Number(new URL(request.url).searchParams.get("days") ?? "30");
    return HttpResponse.json(fx.upgradeReport(days));
  }),

  http.get("/api/workspaces/:workspace/channels", () => HttpResponse.json(fx.channels)),

  http.get("/api/workspaces/:workspace/projects/:project/jobs", ({ request }) =>
    HttpResponse.json(fx.listJobs(new URL(request.url).searchParams.get("env") ?? "prod")),
  ),
  http.post("/api/workspaces/:workspace/projects/:project/jobs", async ({ request }) =>
    HttpResponse.json(fx.createJob(JobInput.parse(await request.json())), { status: 201 }),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/jobs/:jobId", ({ params }) => {
    const job = fx.getJob(String(params.jobId));
    return job ? HttpResponse.json(job) : notFound("Job not found");
  }),
  http.put(
    "/api/workspaces/:workspace/projects/:project/jobs/:jobId",
    async ({ params, request }) => {
      const job = fx.updateJob(String(params.jobId), JobInput.parse(await request.json()));
      return job ? HttpResponse.json(job) : notFound("Job not found");
    },
  ),
  http.post(
    "/api/workspaces/:workspace/projects/:project/jobs/:jobId/actions",
    async ({ params, request }) => {
      const body = JobAction.parse(await request.json());
      const result = fx.jobAction(
        String(params.jobId),
        body.action,
        body.commands,
        body.saveCommands,
      );
      return result ? HttpResponse.json(result) : notFound("Job not found");
    },
  ),

  http.get("/api/workspaces/:workspace/projects/:project/tests", ({ request }) =>
    HttpResponse.json(fx.testsPage(new URL(request.url).searchParams.get("env") ?? "prod")),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/tests/:test/recent", ({ params }) => {
    const d = fx.testDetail(String(params.test));
    return d ? HttpResponse.json(d) : notFound("Test not found");
  }),
  http.post("/api/workspaces/:workspace/projects/:project/tests/actions", async ({ request }) =>
    HttpResponse.json(fx.testsAction(TestsAction.parse(await request.json()))),
  ),

  http.get("/api/workspaces/:workspace/projects/:project/metrics", ({ request }) =>
    HttpResponse.json(fx.metricsPage(new URL(request.url).searchParams.get("env") ?? "prod")),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/agents", () =>
    HttpResponse.json(fx.agentsPage()),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/agents/:agent", ({ params }) => {
    const detail = fx.agentDetail(String(params.agent));
    return detail
      ? HttpResponse.json(detail)
      : HttpResponse.json({ message: "Agent not found" }, { status: 404 });
  }),
  http.get(
    "/api/workspaces/:workspace/projects/:project/metrics/:metric",
    ({ params, request }) => {
      const d = fx.metricPanel(
        String(params.metric),
        new URL(request.url).searchParams.get("env") ?? "prod",
      );
      return d ? HttpResponse.json(d) : notFound("Metric not found");
    },
  ),
  http.get(
    "/api/workspaces/:workspace/projects/:project/metrics/:metric/sql",
    ({ params, request }) => {
      const q = MetricPanelSqlQuery.parse(Object.fromEntries(new URL(request.url).searchParams));
      const d = fx.metricPanelSql(String(params.metric), q);
      return d ? HttpResponse.json(d) : notFound("Metric not found");
    },
  ),

  http.get("/api/workspaces/:workspace/projects/:project/sources", ({ request }) =>
    HttpResponse.json(fx.sourcesPage(new URL(request.url).searchParams.get("env") ?? "prod")),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/sources/:name/checks", ({ params }) => {
    const d = fx.sourceChecks(String(params.name));
    return d ? HttpResponse.json(d) : notFound("Source not found");
  }),
  http.post("/api/workspaces/:workspace/projects/:project/sources/actions", async ({ request }) =>
    HttpResponse.json(fx.sourcesAction(SourcesAction.parse(await request.json()))),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/issues", ({ request }) =>
    HttpResponse.json(fx.issuesPage(new URL(request.url).searchParams.get("env") ?? "prod")),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/issues/:id", ({ params }) => {
    const d = fx.issueDetail(String(params.id));
    return d ? HttpResponse.json(d) : notFound("Issue not found");
  }),
  http.post("/api/workspaces/:workspace/projects/:project/issues/actions", async ({ request }) =>
    HttpResponse.json(fx.issuesAction(IssuesAction.parse(await request.json()))),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/alerts", () =>
    HttpResponse.json(fx.alertsPage()),
  ),
  http.post("/api/workspaces/:workspace/projects/:project/alerts", async ({ request }) =>
    HttpResponse.json(fx.saveRule(null, AlertRuleInput.parse(await request.json())), {
      status: 201,
    }),
  ),
  http.put("/api/workspaces/:workspace/projects/:project/alerts/:id", async ({ params, request }) =>
    HttpResponse.json(fx.saveRule(String(params.id), AlertRuleInput.parse(await request.json()))),
  ),
  http.post("/api/workspaces/:workspace/projects/:project/alerts/actions", async ({ request }) =>
    HttpResponse.json(fx.alertsAction(AlertsAction.parse(await request.json()))),
  ),
  http.post("/api/workspaces/:workspace/projects/:project/channels/:id/test", () =>
    HttpResponse.json({ ok: false, detail: "no webhook configured for this channel in the mock" }),
  ),

  http.get("/api/workspaces/:workspace/connections", ({ request }) => {
    const sp = new URL(request.url).searchParams;
    const rows = fx.connectionsList();
    if (sp.get("fields") !== "pick") return HttpResponse.json(rows);
    const q = (sp.get("q") ?? "").toLowerCase();
    return HttpResponse.json(
      rows
        .filter(
          (c) => !q || c.name.toLowerCase().includes(q) || c.account.toLowerCase().includes(q),
        )
        .slice(0, Number(sp.get("limit") ?? 50))
        .map((c) => ({ id: c.id, name: c.name, type: c.type, account: c.account })),
    );
  }),
  http.get("/api/workspaces/:workspace/connections-page", ({ request }) => {
    const sp = new URL(request.url).searchParams;
    return HttpResponse.json(
      fx.connectionsPage({
        q: sp.get("q") ?? "",
        type: sp.get("type") ?? "all",
        owner: sp.get("owner") ?? "all",
        expiring: sp.get("expiring") === "true",
        page: Number(sp.get("page") ?? 1) || 1,
        pageSize: Number(sp.get("pageSize") ?? 50) || 50,
      }),
    );
  }),
  http.post("/api/workspaces/:workspace/connections", async ({ request }) =>
    HttpResponse.json(fx.createConnection(ConnectionInput.parse(await request.json())), {
      status: 201,
    }),
  ),
  http.get("/api/workspaces/:workspace/connections/:id", ({ params }) => {
    const c = fx.connectionDetail(String(params.id));
    return c
      ? HttpResponse.json(c)
      : HttpResponse.json({ message: "Connection not found" }, { status: 404 });
  }),
  http.put("/api/workspaces/:workspace/connections/:id", async ({ params, request }) => {
    const c = fx.updateConnection(String(params.id), ConnectionUpdate.parse(await request.json()));
    return c
      ? HttpResponse.json(c)
      : HttpResponse.json({ message: "Connection not found" }, { status: 404 });
  }),
  http.post("/api/workspaces/:workspace/connections/:id/test", ({ params }) =>
    HttpResponse.json(fx.startConnectionTest(String(params.id)), { status: 202 }),
  ),
  http.get("/api/workspaces/:workspace/connections/:id/test", ({ params }) =>
    HttpResponse.json(fx.latestConnectionTest(String(params.id))),
  ),
  http.post("/api/workspaces/:workspace/connections/actions", async ({ request }) =>
    HttpResponse.json(fx.connectionsAction(ConnectionsAction.parse(await request.json()))),
  ),
  http.get("/api/workspaces/:workspace/projects-overview", () =>
    HttpResponse.json(fx.workspaceProjectsPage()),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/exists", ({ params }) =>
    HttpResponse.json({
      exists: fx.wsProjects.some((p) => p.slug === String(params.project)),
    }),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/governance", ({ params }) => {
    const g = fx.projectGovernance(String(params.project));
    return g ? HttpResponse.json(g) : notFound("Project not found");
  }),
  http.put(
    "/api/workspaces/:workspace/projects/:project/governance",
    async ({ params, request }) => {
      const p = fx.saveGovernance(
        String(params.project),
        GovernanceInput.parse(await request.json()),
      );
      return p ? HttpResponse.json(p) : notFound("Project not found");
    },
  ),
  http.post("/api/workspaces/:workspace/projects-actions", async ({ request }) =>
    HttpResponse.json(
      fx.workspaceProjectsAction(WorkspaceProjectsAction.parse(await request.json())),
    ),
  ),
  http.post("/api/workspaces/:workspace/projects", async ({ request }) =>
    HttpResponse.json(fx.createProject(NewProjectInput.parse(await request.json())), {
      status: 201,
    }),
  ),
  http.get("/api/workspaces/:workspace/github/repositories", ({ request }) => {
    if (!fx.getStarted().github.installed) return notFound("Connect GitHub first");
    const sp = new URL(request.url).searchParams;
    const q = (sp.get("q") ?? "").trim().toLowerCase();
    const matches = fx.githubRepos.filter((r) => !q || r.fullName.toLowerCase().includes(q));
    return HttpResponse.json({ repos: matches.slice(0, 20), truncated: matches.length > 20 });
  }),
  http.get(
    "/api/workspaces/:workspace/github/repositories/:owner/:repo/dbt-project",
    ({ params, request }) => {
      const sp = new URL(request.url).searchParams;
      return HttpResponse.json(
        fx.dbtProbe(
          String(params.owner),
          String(params.repo),
          sp.get("branch") ?? "main",
          sp.get("subdirectory") ?? "/",
        ),
      );
    },
  ),
  http.get("/api/workspaces/:workspace/members-page", () =>
    HttpResponse.json(fx.membersOverview()),
  ),
  http.get("/api/workspaces/:workspace/members-page/people", ({ request }) => {
    const sp = new URL(request.url).searchParams;
    return HttpResponse.json(
      fx.membersPeoplePage(
        sp.get("q") ?? "",
        sp.get("role") ?? "all",
        sp.get("status") ?? "active",
      ),
    );
  }),
  http.get("/api/workspaces/:workspace/members-page/groups", () =>
    HttpResponse.json(fx.membersGroups()),
  ),
  http.get("/api/workspaces/:workspace/members-page/service-accounts", () =>
    HttpResponse.json(fx.membersServiceAccounts()),
  ),
  http.get("/api/workspaces/:workspace/members-page/requests", () =>
    HttpResponse.json(fx.membersRequests()),
  ),
  http.get("/api/workspaces/:workspace/members-page/roles", () =>
    HttpResponse.json(fx.membersRoles()),
  ),
  http.post("/api/workspaces/:workspace/members/actions", async ({ request }) =>
    HttpResponse.json(fx.membersAction(MembersAction.parse(await request.json()))),
  ),
  http.get("/api/workspaces/:workspace/channels-page", () => HttpResponse.json(fx.channelsList())),
  http.post("/api/workspaces/:workspace/channels", async ({ request }) =>
    HttpResponse.json(fx.createChannel(ChannelInput.parse(await request.json())), { status: 201 }),
  ),
  http.post("/api/workspaces/:workspace/channels/actions", async ({ request }) =>
    HttpResponse.json(fx.channelsAction(ChannelsAction.parse(await request.json()))),
  ),
  http.get("/api/workspaces/:workspace/billing", () => HttpResponse.json(fx.billingPage())),
  http.get("/api/workspaces/:workspace/plan", () => HttpResponse.json(fx.workspacePlan())),
  http.get("/api/workspaces/:workspace/get-started", () => HttpResponse.json(fx.getStarted())),
  http.post("/api/workspaces/:workspace/sample-project", async ({ request }) => {
    const body = (await request.json()) as { acknowledgeCompute?: boolean };
    if (body.acknowledgeCompute !== true)
      return HttpResponse.json(
        { message: "Confirm compute usage to create the sample project." },
        { status: 400 },
      );
    return HttpResponse.json({ slug: "sample-analytics", runNumber: 4801 }, { status: 201 });
  }),
  http.get("/api/workspaces/:workspace/audit", ({ request }) => {
    const sp = new URL(request.url).searchParams;
    return HttpResponse.json(
      fx.auditPage({
        q: sp.get("q") ?? "",
        tag: sp.get("tag") ?? "all",
        range: (sp.get("range") ?? "30d") as "24h" | "7d" | "30d" | "1y",
        page: Number(sp.get("page") ?? 1) || 1,
        pageSize: Number(sp.get("pageSize") ?? 50) || 50,
      }),
    );
  }),
  http.get("/api/workspaces/:workspace/settings", () =>
    HttpResponse.json(fx.workspaceSettingsPage()),
  ),
  http.post("/api/workspaces/:workspace/settings/actions", async ({ request }) =>
    HttpResponse.json(
      fx.workspaceSettingsAction(WorkspaceSettingsAction.parse(await request.json())),
    ),
  ),
  http.get("/api/workspaces/:workspace/teams", () => HttpResponse.json(fx.teams)),
  http.get("/api/workspaces/:workspace/members", () => HttpResponse.json(fx.members)),

  http.get("/api/workspaces/:workspace/projects/:project/environments", () =>
    HttpResponse.json(fx.environmentsPage()),
  ),
  http.post("/api/workspaces/:workspace/projects/:project/environments", async ({ request }) =>
    HttpResponse.json(fx.saveEnvironment(null, EnvironmentInput.parse(await request.json())), {
      status: 201,
    }),
  ),
  http.put(
    "/api/workspaces/:workspace/projects/:project/environments/:id",
    async ({ params, request }) =>
      HttpResponse.json(
        fx.saveEnvironment(String(params.id), EnvironmentInput.parse(await request.json())),
      ),
  ),
  http.post(
    "/api/workspaces/:workspace/projects/:project/environments/actions",
    async ({ request }) =>
      HttpResponse.json(fx.environmentsAction(EnvironmentsAction.parse(await request.json()))),
  ),

  http.get("/api/workspaces/:workspace/projects/:project/repository", () =>
    HttpResponse.json(fx.repositoryPage()),
  ),
  http.put(
    "/api/workspaces/:workspace/projects/:project/repository/settings",
    async ({ request }) =>
      HttpResponse.json(fx.saveRepositorySettings(RepositorySettings.parse(await request.json()))),
  ),

  http.get("/api/workspaces/:workspace/projects/:project/badges", () =>
    HttpResponse.json(fx.projectBadges()),
  ),

  http.get("/api/workspaces/:workspace/projects/:project/settings", () =>
    HttpResponse.json(fx.projectSettingsPage()),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/settings/general", () =>
    HttpResponse.json(fx.projectSettingsGeneralTab()),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/settings/members", () =>
    HttpResponse.json(fx.projectSettingsMembersTab()),
  ),
  http.get("/api/workspaces/:workspace/projects/:project/settings/tokens", () =>
    HttpResponse.json(fx.projectSettingsTokensTab()),
  ),
  http.post(
    "/api/workspaces/:workspace/projects/:project/settings/actions",
    async ({ params, request }) => {
      const body = ProjectSettingsAction.parse(await request.json());
      if (body.action === "delete")
        fx.workspaceProjectsAction({ action: "delete", ids: [String(params.project)] });
      return HttpResponse.json(fx.projectSettingsAction(body));
    },
  ),

  http.get("/api/workspaces/:workspace/notifications", () => HttpResponse.json(fx.notifications)),
  http.post("/api/workspaces/:workspace/notifications/read", async ({ request }) => {
    const { ids } = (await request.json()) as { ids: string[] | "all" };
    for (const n of fx.notifications) if (ids === "all" || ids.includes(n.id)) n.read = true;
    return HttpResponse.json({ ok: true });
  }),

  http.get("/api/workspaces/:workspace/projects/:project/search-index", () =>
    HttpResponse.json(fx.searchIndex),
  ),

  // --- Front door: sign-in, invitations, creating a workspace ------------------------------
  http.get("/api/auth/providers", () => HttpResponse.json({ workos: true, devLogin: false })),
  http.post("/api/auth/logout", () => HttpResponse.json({ ok: true })),
  http.get("/api/me/invites", () => HttpResponse.json([pendingInvite])),
  http.get("/api/invites/:token", ({ params }) =>
    params.token === inviteDetail.token ? HttpResponse.json(inviteDetail) : notFound("No invite"),
  ),
  http.post("/api/invites/:token/accept", () =>
    HttpResponse.json({ workspaceSlug: "acme-data", projectSlug: "acme-analytics" }),
  ),
  http.post("/api/invites/:token/request-renewal", () => HttpResponse.json({ ok: true })),
  http.post("/api/workspaces", async ({ request }) => {
    const body = WorkspaceCreateInput.parse(await request.json());
    return HttpResponse.json({ slug: body.slug, name: body.name }, { status: 201 });
  }),
];

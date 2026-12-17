# API routes

_Generated from the running Hono app and the route files by `pnpm docs:gen`. Do not edit by hand._

140 routes. Everything is under `/api` on the web app's origin. "Contracts" are the `@starfield/contracts` schemas the handler calls `.parse` on: request bodies and queries on the way in, read models on the way out. Who may call what: [code-map/auth-and-tenancy.md](../code-map/auth-and-tenancy.md).

## [app.ts](../../apps/api/src/app.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/docs`](../../apps/api/src/app.ts#L100) |  |

## [auth/routes.ts](../../apps/api/src/auth/routes.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/auth/providers`](../../apps/api/src/auth/routes.ts#L100) |  |
| POST | [`/api/auth/dev-login`](../../apps/api/src/auth/routes.ts#L108) |  |
| GET | [`/api/auth/login`](../../apps/api/src/auth/routes.ts#L129) |  |
| GET | [`/api/auth/callback`](../../apps/api/src/auth/routes.ts#L159) |  |
| POST | [`/api/auth/logout`](../../apps/api/src/auth/routes.ts#L215) |  |

## [routes/agents.ts](../../apps/api/src/routes/agents.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/workspaces/:workspace/projects/:project/agents`](../../apps/api/src/routes/agents.ts#L17) |  |
| GET | [`/api/workspaces/:workspace/projects/:project/agents/:agent`](../../apps/api/src/routes/agents.ts#L29) |  |

## [routes/firstRun.ts](../../apps/api/src/routes/firstRun.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/workspaces/:workspace/plan`](../../apps/api/src/routes/firstRun.ts#L40) | `WorkspacePlan` |
| GET | [`/api/workspaces/:workspace/get-started`](../../apps/api/src/routes/firstRun.ts#L50) | `GetStarted` |
| POST | [`/api/workspaces/:workspace/sample-project`](../../apps/api/src/routes/firstRun.ts#L164) | `SampleProjectInput`, `SampleProjectCreated` |

## [routes/github.ts](../../apps/api/src/routes/github.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/github/install`](../../apps/api/src/routes/github.ts#L153) |  |
| GET | [`/api/github/manage`](../../apps/api/src/routes/github.ts#L163) |  |
| GET | [`/api/github/attach`](../../apps/api/src/routes/github.ts#L177) |  |
| GET | [`/api/github/setup`](../../apps/api/src/routes/github.ts#L192) |  |
| GET | [`/api/workspaces/:workspace/github/repositories`](../../apps/api/src/routes/github.ts#L368) | `GithubRepoPage` |
| GET | [`/api/workspaces/:workspace/github/repositories/:owner/:repo/dbt-project`](../../apps/api/src/routes/github.ts#L384) | `DbtProbe` |

## [routes/internal.ts](../../apps/api/src/routes/internal.ts)

| Method | Path | Contracts |
|---|---|---|
| POST | [`/api/internal/scheduler/tick`](../../apps/api/src/routes/internal.ts#L34) |  |

## [routes/jobs.ts](../../apps/api/src/routes/jobs.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/workspaces/:workspace/projects/:project/jobs`](../../apps/api/src/routes/jobs.ts#L303) | `JobsPage` |
| POST | [`/api/workspaces/:workspace/projects/:project/jobs`](../../apps/api/src/routes/jobs.ts#L354) | `JobInput`, `JobDetail` |
| GET | [`/api/workspaces/:workspace/projects/:project/jobs/:jobId`](../../apps/api/src/routes/jobs.ts#L413) | `JobDetail` |
| PUT | [`/api/workspaces/:workspace/projects/:project/jobs/:jobId`](../../apps/api/src/routes/jobs.ts#L436) | `JobInput`, `JobDetail` |
| POST | [`/api/workspaces/:workspace/projects/:project/jobs/:jobId/actions`](../../apps/api/src/routes/jobs.ts#L498) | `RunRow`, `JobAction` |
| POST | [`/api/workspaces/:workspace/projects/:project/runs`](../../apps/api/src/routes/jobs.ts#L568) | `RunTriggerRequest`, `RunRow` |

## [routes/metrics.ts](../../apps/api/src/routes/metrics.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/workspaces/:workspace/projects/:project/metrics`](../../apps/api/src/routes/metrics.ts#L31) |  |
| GET | [`/api/workspaces/:workspace/projects/:project/metrics/:metric`](../../apps/api/src/routes/metrics.ts#L51) |  |
| GET | [`/api/workspaces/:workspace/projects/:project/metrics/:metric/sql`](../../apps/api/src/routes/metrics.ts#L77) | `MetricPanelSqlQuery` |

## [routes/metricSql.ts](../../apps/api/src/routes/metricSql.ts)

| Method | Path | Contracts |
|---|---|---|
| POST | [`/api/metrics/sql`](../../apps/api/src/routes/metricSql.ts#L12) |  |

## [routes/models.ts](../../apps/api/src/routes/models.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/workspaces/:workspace/projects/:project/lineage`](../../apps/api/src/routes/models.ts#L533) |  |
| GET | [`/api/workspaces/:workspace/projects/:project/models/:model`](../../apps/api/src/routes/models.ts#L544) |  |
| GET | [`/api/workspaces/:workspace/projects/:project/models/:model/columns`](../../apps/api/src/routes/models.ts#L562) |  |
| GET | [`/api/workspaces/:workspace/projects/:project/models/:model/runs`](../../apps/api/src/routes/models.ts#L576) | `ModelRuns` |
| GET | [`/api/workspaces/:workspace/projects/:project/models/:model/sql`](../../apps/api/src/routes/models.ts#L644) | `ModelSql` |
| POST | [`/api/workspaces/:workspace/projects/:project/models/:model/run`](../../apps/api/src/routes/models.ts#L695) | `QualityActionResult` |

## [routes/onboarding.ts](../../apps/api/src/routes/onboarding.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/me/invites`](../../apps/api/src/routes/onboarding.ts#L77) |  |
| GET | [`/api/invites/:token`](../../apps/api/src/routes/onboarding.ts#L125) | `InviteDetail` |
| POST | [`/api/invites/:token/accept`](../../apps/api/src/routes/onboarding.ts#L180) | `InviteAccepted` |
| POST | [`/api/invites/:token/decline`](../../apps/api/src/routes/onboarding.ts#L251) |  |
| POST | [`/api/invites/:token/request-renewal`](../../apps/api/src/routes/onboarding.ts#L299) |  |
| GET | [`/api/workspaces/slug-available`](../../apps/api/src/routes/onboarding.ts#L337) | `SlugAvailability` |
| POST | [`/api/workspaces`](../../apps/api/src/routes/onboarding.ts#L380) | `WorkspaceCreateInput`, `WorkspaceCreated` |

## [routes/projects.ts](../../apps/api/src/routes/projects.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/workspaces/:workspace/projects/:project`](../../apps/api/src/routes/projects.ts#L45) | `ProjectDetail` |
| GET | [`/api/workspaces/:workspace/projects/:project/search-index`](../../apps/api/src/routes/projects.ts#L86) | `SearchIndex` |

## [routes/projectSettings.ts](../../apps/api/src/routes/projectSettings.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/workspaces/:workspace/projects/:project/environments`](../../apps/api/src/routes/projectSettings.ts#L160) | `EnvironmentsPage` |
| POST | [`/api/workspaces/:workspace/projects/:project/environments`](../../apps/api/src/routes/projectSettings.ts#L261) | `EnvironmentInput`, `EnvironmentConfig` |
| PUT | [`/api/workspaces/:workspace/projects/:project/environments/:id`](../../apps/api/src/routes/projectSettings.ts#L314) | `EnvironmentInput`, `EnvironmentConfig` |
| POST | [`/api/workspaces/:workspace/projects/:project/environments/actions`](../../apps/api/src/routes/projectSettings.ts#L379) | `EnvironmentsAction` |
| GET | [`/api/workspaces/:workspace/projects/:project/repository`](../../apps/api/src/routes/projectSettings.ts#L468) | `RepositoryPage` |
| PUT | [`/api/workspaces/:workspace/projects/:project/repository/settings`](../../apps/api/src/routes/projectSettings.ts#L494) | `RepositorySettings` |
| GET | [`/api/workspaces/:workspace/projects/:project/settings`](../../apps/api/src/routes/projectSettings.ts#L521) | `ProjectSettingsPage` |
| GET | [`/api/workspaces/:workspace/projects/:project/settings/general`](../../apps/api/src/routes/projectSettings.ts#L554) | `ProjectSettingsGeneralTab` |
| GET | [`/api/workspaces/:workspace/projects/:project/settings/members`](../../apps/api/src/routes/projectSettings.ts#L589) | `ProjectSettingsMembersTab` |
| GET | [`/api/workspaces/:workspace/projects/:project/settings/tokens`](../../apps/api/src/routes/projectSettings.ts#L664) | `ProjectSettingsTokensTab` |
| POST | [`/api/workspaces/:workspace/projects/:project/settings/actions`](../../apps/api/src/routes/projectSettings.ts#L692) | `ProjectSettingsAction` |
| GET | [`/api/workspaces/:workspace/projects/:project/home`](../../apps/api/src/routes/projectSettings.ts#L902) | `HomeSummary` |
| GET | [`/api/workspaces/:workspace/projects/:project/badges`](../../apps/api/src/routes/projectSettings.ts#L1170) | `ProjectBadges` |

## [routes/quality.ts](../../apps/api/src/routes/quality.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/workspaces/:workspace/projects/:project/tests`](../../apps/api/src/routes/quality.ts#L246) | `TestsPage` |
| GET | [`/api/workspaces/:workspace/projects/:project/tests/:test/recent`](../../apps/api/src/routes/quality.ts#L337) | `TestDetail` |
| POST | [`/api/workspaces/:workspace/projects/:project/tests/actions`](../../apps/api/src/routes/quality.ts#L370) | `TestsAction` |
| GET | [`/api/workspaces/:workspace/projects/:project/tests/:test/rows`](../../apps/api/src/routes/quality.ts#L403) | `FailingRows` |
| GET | [`/api/workspaces/:workspace/projects/:project/tests/:test/sql`](../../apps/api/src/routes/quality.ts#L429) | `CompiledSql` |
| GET | [`/api/workspaces/:workspace/projects/:project/sources`](../../apps/api/src/routes/quality.ts#L452) | `SourcesPage` |
| GET | [`/api/workspaces/:workspace/projects/:project/sources/:name/checks`](../../apps/api/src/routes/quality.ts#L513) | `SourceChecks` |
| POST | [`/api/workspaces/:workspace/projects/:project/sources/actions`](../../apps/api/src/routes/quality.ts#L554) | `SourcesAction` |
| GET | [`/api/workspaces/:workspace/projects/:project/issues`](../../apps/api/src/routes/quality.ts#L608) | `IssuesPage` |
| GET | [`/api/workspaces/:workspace/projects/:project/issues/:id`](../../apps/api/src/routes/quality.ts#L664) | `IssueDetail` |
| POST | [`/api/workspaces/:workspace/projects/:project/issues/actions`](../../apps/api/src/routes/quality.ts#L700) | `IssuesAction` |
| GET | [`/api/workspaces/:workspace/projects/:project/alerts`](../../apps/api/src/routes/quality.ts#L726) | `AlertsPage` |
| POST | [`/api/workspaces/:workspace/projects/:project/alerts`](../../apps/api/src/routes/quality.ts#L836) | `AlertRuleInput`, `AlertRule` |
| PUT | [`/api/workspaces/:workspace/projects/:project/alerts/:id`](../../apps/api/src/routes/quality.ts#L858) | `AlertRuleInput`, `AlertRule` |
| POST | [`/api/workspaces/:workspace/projects/:project/channels/:id/test`](../../apps/api/src/routes/quality.ts#L894) | `ChannelTestResult` |
| POST | [`/api/workspaces/:workspace/projects/:project/alerts/actions`](../../apps/api/src/routes/quality.ts#L938) | `AlertsAction` |

## [routes/runner.ts](../../apps/api/src/routes/runner.ts)

| Method | Path | Contracts |
|---|---|---|
| POST | [`/api/runner/claim`](../../apps/api/src/routes/runner.ts#L609) | `RunnerClaimRequest` |
| POST | [`/api/runner/connection-tests/:id/finish`](../../apps/api/src/routes/runner.ts#L667) | `ConnectionTestFinish` |
| GET | [`/api/runner/runs/:id/defer-manifest`](../../apps/api/src/routes/runner.ts#L706) |  |
| POST | [`/api/runner/runs/:id/heartbeat`](../../apps/api/src/routes/runner.ts#L721) | `RunnerHeartbeat` |
| PATCH | [`/api/runner/runs/:id/steps/:index`](../../apps/api/src/routes/runner.ts#L744) | `RunnerStepUpdate` |
| POST | [`/api/runner/runs/:id/logs`](../../apps/api/src/routes/runner.ts#L801) | `RunnerLogBatch` |
| POST | [`/api/runner/runs/:id/results`](../../apps/api/src/routes/runner.ts#L851) | `RunnerResultsBatch` |
| POST | [`/api/runner/runs/:id/artifacts/:name`](../../apps/api/src/routes/runner.ts#L994) |  |
| POST | [`/api/runner/runs/:id/finish`](../../apps/api/src/routes/runner.ts#L1047) | `RunnerFinish` |

## [routes/runs.ts](../../apps/api/src/routes/runs.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/workspaces/:workspace/projects/:project/runs`](../../apps/api/src/routes/runs.ts#L186) | `RunsQuery`, `RunsPage` |
| GET | [`/api/workspaces/:workspace/projects/:project/runs/active`](../../apps/api/src/routes/runs.ts#L330) | `ActiveRuns` |
| GET | [`/api/workspaces/:workspace/projects/:project/runs/:runId`](../../apps/api/src/routes/runs.ts#L379) | `RunDetail` |
| GET | [`/api/workspaces/:workspace/projects/:project/runs/:runId/status`](../../apps/api/src/routes/runs.ts#L585) | `RunStatusUpdate` |
| GET | [`/api/workspaces/:workspace/projects/:project/runs/:runId/models`](../../apps/api/src/routes/runs.ts#L636) | `RunModelsTab` |
| GET | [`/api/workspaces/:workspace/projects/:project/runs/:runId/tests`](../../apps/api/src/routes/runs.ts#L676) | `RunTestsTab` |
| GET | [`/api/workspaces/:workspace/projects/:project/runs/:runId/sources`](../../apps/api/src/routes/runs.ts#L734) | `RunSourcesTab` |
| GET | [`/api/workspaces/:workspace/projects/:project/runs/:runId/artifacts`](../../apps/api/src/routes/runs.ts#L763) | `RunArtifactsTab` |
| GET | [`/api/workspaces/:workspace/projects/:project/runs/:runId/artifacts/:name`](../../apps/api/src/routes/runs.ts#L806) |  |
| GET | [`/api/workspaces/:workspace/projects/:project/runs/:runId/logs`](../../apps/api/src/routes/runs.ts#L831) | `StepLogs` |
| GET | [`/api/workspaces/:workspace/projects/:project/runs/:runId/logs/stream`](../../apps/api/src/routes/runs.ts#L879) |  |
| POST | [`/api/workspaces/:workspace/projects/:project/runs/:runId/actions`](../../apps/api/src/routes/runs.ts#L914) | `RunAction`, `RunActionResult` |

## [routes/staff.ts](../../apps/api/src/routes/staff.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/staff/workspaces`](../../apps/api/src/routes/staff.ts#L218) | `ListQuery`, `StaffWorkspaceList` |
| GET | [`/api/staff/workspaces/:slug`](../../apps/api/src/routes/staff.ts#L258) |  |
| PATCH | [`/api/staff/workspaces/:slug/overrides`](../../apps/api/src/routes/staff.ts#L271) | `WorkspaceOverridesPatch` |
| POST | [`/api/staff/workspaces/:slug/extend-trial`](../../apps/api/src/routes/staff.ts#L290) | `StaffExtendTrial` |
| POST | [`/api/staff/workspaces/:slug/pause-runs`](../../apps/api/src/routes/staff.ts#L314) |  |
| POST | [`/api/staff/workspaces/:slug/resume-runs`](../../apps/api/src/routes/staff.ts#L330) |  |

## [routes/upgradeReport.ts](../../apps/api/src/routes/upgradeReport.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/workspaces/:workspace/projects/:project/upgrade-report`](../../apps/api/src/routes/upgradeReport.ts#L155) |  |

## [routes/workspace.ts](../../apps/api/src/routes/workspace.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/me`](../../apps/api/src/routes/workspace.ts#L54) | `Me` |
| GET | [`/api/workspaces/:workspace`](../../apps/api/src/routes/workspace.ts#L87) |  |
| GET | [`/api/workspaces/:workspace/channels`](../../apps/api/src/routes/workspace.ts#L120) |  |
| GET | [`/api/workspaces/:workspace/teams`](../../apps/api/src/routes/workspace.ts#L142) |  |
| GET | [`/api/workspaces/:workspace/connections`](../../apps/api/src/routes/workspace.ts#L169) | `ConnectionTestStatus` |
| GET | [`/api/workspaces/:workspace/connections-page`](../../apps/api/src/routes/workspace.ts#L249) | `ConnectionsQuery`, `ConnectionTestStatus`, `ConnectionsPage` |
| GET | [`/api/workspaces/:workspace/members`](../../apps/api/src/routes/workspace.ts#L381) |  |
| GET | [`/api/workspaces/:workspace/notifications`](../../apps/api/src/routes/workspace.ts#L418) |  |
| POST | [`/api/workspaces/:workspace/notifications/read`](../../apps/api/src/routes/workspace.ts#L462) | `NotificationsReadInput` |

## [routes/workspaceAdmin.ts](../../apps/api/src/routes/workspaceAdmin.ts)

| Method | Path | Contracts |
|---|---|---|
| GET | [`/api/workspaces/:workspace/projects-overview`](../../apps/api/src/routes/workspaceAdmin.ts#L321) | `WorkspaceProjectsPage` |
| GET | [`/api/workspaces/:workspace/projects/:project/exists`](../../apps/api/src/routes/workspaceAdmin.ts#L340) |  |
| GET | [`/api/workspaces/:workspace/projects/:project/governance`](../../apps/api/src/routes/workspaceAdmin.ts#L362) | `ProjectGovernance` |
| PUT | [`/api/workspaces/:workspace/projects/:project/governance`](../../apps/api/src/routes/workspaceAdmin.ts#L376) | `GovernanceInput`, `ProjectGovernance` |
| POST | [`/api/workspaces/:workspace/projects-actions`](../../apps/api/src/routes/workspaceAdmin.ts#L430) | `WorkspaceProjectsAction` |
| POST | [`/api/workspaces/:workspace/projects`](../../apps/api/src/routes/workspaceAdmin.ts#L454) | `NewProjectInput`, `WorkspaceProject` |
| POST | [`/api/workspaces/:workspace/connections`](../../apps/api/src/routes/workspaceAdmin.ts#L643) | `ConnectionInput`, `ConnectionDetail` |
| GET | [`/api/workspaces/:workspace/connections/:id`](../../apps/api/src/routes/workspaceAdmin.ts#L701) | `ConnectionDetail` |
| PUT | [`/api/workspaces/:workspace/connections/:id`](../../apps/api/src/routes/workspaceAdmin.ts#L716) | `ConnectionUpdate`, `ConnectionDetail` |
| POST | [`/api/workspaces/:workspace/connections/:id/test`](../../apps/api/src/routes/workspaceAdmin.ts#L773) | `ConnectionTest` |
| GET | [`/api/workspaces/:workspace/connections/:id/test`](../../apps/api/src/routes/workspaceAdmin.ts#L790) | `ConnectionTest` |
| POST | [`/api/workspaces/:workspace/connections/actions`](../../apps/api/src/routes/workspaceAdmin.ts#L811) | `ConnectionsAction` |
| GET | [`/api/workspaces/:workspace/members-page`](../../apps/api/src/routes/workspaceAdmin.ts#L837) | `MembersOverview` |
| GET | [`/api/workspaces/:workspace/members-page/people`](../../apps/api/src/routes/workspaceAdmin.ts#L889) | `MembersPeoplePage` |
| GET | [`/api/workspaces/:workspace/members-page/groups`](../../apps/api/src/routes/workspaceAdmin.ts#L968) |  |
| GET | [`/api/workspaces/:workspace/members-page/service-accounts`](../../apps/api/src/routes/workspaceAdmin.ts#L996) |  |
| GET | [`/api/workspaces/:workspace/members-page/requests`](../../apps/api/src/routes/workspaceAdmin.ts#L1026) |  |
| GET | [`/api/workspaces/:workspace/members-page/roles`](../../apps/api/src/routes/workspaceAdmin.ts#L1058) |  |
| POST | [`/api/workspaces/:workspace/members/actions`](../../apps/api/src/routes/workspaceAdmin.ts#L1120) | `MembersAction` |
| GET | [`/api/workspaces/:workspace/channels-page`](../../apps/api/src/routes/workspaceAdmin.ts#L1428) | `WorkspaceChannel` |
| POST | [`/api/workspaces/:workspace/channels`](../../apps/api/src/routes/workspaceAdmin.ts#L1472) | `ChannelInput`, `Channel` |
| POST | [`/api/workspaces/:workspace/channels/actions`](../../apps/api/src/routes/workspaceAdmin.ts#L1521) | `ChannelsAction` |
| GET | [`/api/workspaces/:workspace/billing`](../../apps/api/src/routes/workspaceAdmin.ts#L1547) | `BillingPage` |
| GET | [`/api/workspaces/:workspace/audit`](../../apps/api/src/routes/workspaceAdmin.ts#L1586) | `AuditQuery`, `AuditPage` |
| GET | [`/api/workspaces/:workspace/settings`](../../apps/api/src/routes/workspaceAdmin.ts#L1655) | `WorkspaceSettingsPage` |
| POST | [`/api/workspaces/:workspace/settings/actions`](../../apps/api/src/routes/workspaceAdmin.ts#L1719) | `WorkspaceSettingsAction` |

## [webhooks/github.ts](../../apps/api/src/webhooks/github.ts)

| Method | Path | Contracts |
|---|---|---|
| POST | [`/api/webhooks/github`](../../apps/api/src/webhooks/github.ts#L226) |  |

## Unlocated

Served by the app but not declared as a literal path the scan recognises.

- GET `/api/health`
- POST `/api/mcp`
- GET `/api/mcp`
- GET `/api/openapi.json`

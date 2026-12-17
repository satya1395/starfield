# Module map

_Generated from import statements by `pnpm docs:gen`. Do not edit by hand. Tests, stories and generated files are left out._

## Workspace packages

An arrow means the package on the left depends on the one on the right (`workspace:*`).

```mermaid
flowchart LR
  apps_api["apps/api"]
  apps_web["apps/web"]
  packages_config["packages/config"]
  packages_contracts["packages/contracts"]
  packages_db["packages/db"]
  packages_fixtures["packages/fixtures"]
  packages_ui["packages/ui"]
  infra_cdk["infra/cdk"]
  apps_api --> packages_contracts
  apps_api --> packages_db
  apps_api --> packages_fixtures
  apps_web --> packages_contracts
  apps_web --> packages_fixtures
  apps_web --> packages_ui
  packages_db --> packages_fixtures
  packages_fixtures --> packages_contracts
```

`@starfield/config` (shared tsconfig, biome and vitest presets) is used by every package and left off the diagram.

## apps/web

119 source files in 26 folders. An arrow means "imports from"; the label is how many import statements.

```mermaid
flowchart LR
  apps_web__root_["(root)"]
  apps_web_features_agents["features/agents"]
  apps_web_features_alerts["features/alerts"]
  apps_web_features_environments["features/environments"]
  apps_web_features_home["features/home"]
  apps_web_features_issues["features/issues"]
  apps_web_features_jobs["features/jobs"]
  apps_web_features_lineage["features/lineage"]
  apps_web_features_metrics["features/metrics"]
  apps_web_features_models["features/models"]
  apps_web_features_onboarding["features/onboarding"]
  apps_web_features_profile["features/profile"]
  apps_web_features_repository["features/repository"]
  apps_web_features_runs["features/runs"]
  apps_web_features_settings["features/settings"]
  apps_web_features_shared["features/shared"]
  apps_web_features_shell["features/shell"]
  apps_web_features_sources["features/sources"]
  apps_web_features_tests["features/tests"]
  apps_web_features_upgrade["features/upgrade"]
  apps_web_features_workspace["features/workspace"]
  apps_web_lib["lib"]
  apps_web_lib_api["lib/api"]
  apps_web_lib_stores["lib/stores"]
  apps_web_mocks["mocks"]
  apps_web_routes["routes"]
  apps_web__root_ -->|1| apps_web_lib
  apps_web__root_ -->|2| apps_web_mocks
  apps_web__root_ -->|1| apps_web_routes
  apps_web_features_agents -->|1| apps_web_features_shell
  apps_web_features_agents -->|4| apps_web_lib
  apps_web_features_agents -->|4| apps_web_lib_api
  apps_web_features_alerts -->|1| apps_web_features_jobs
  apps_web_features_alerts -->|1| apps_web_features_shell
  apps_web_features_alerts -->|1| apps_web_lib
  apps_web_features_alerts -->|1| apps_web_lib_api
  apps_web_features_environments -->|1| apps_web_features_shared
  apps_web_features_environments -->|1| apps_web_lib
  apps_web_features_environments -->|1| apps_web_lib_api
  apps_web_features_home -->|1| apps_web_features_runs
  apps_web_features_home -->|2| apps_web_features_shell
  apps_web_features_home -->|4| apps_web_lib
  apps_web_features_home -->|1| apps_web_lib_api
  apps_web_features_home -->|1| apps_web_lib_stores
  apps_web_features_issues -->|1| apps_web_features_shell
  apps_web_features_issues -->|1| apps_web_lib
  apps_web_features_issues -->|1| apps_web_lib_api
  apps_web_features_jobs -->|1| apps_web_features_shell
  apps_web_features_jobs -->|6| apps_web_lib
  apps_web_features_jobs -->|4| apps_web_lib_api
  apps_web_features_lineage -->|1| apps_web_features_shell
  apps_web_features_lineage -->|2| apps_web_lib
  apps_web_features_lineage -->|1| apps_web_lib_api
  apps_web_features_metrics -->|2| apps_web_features_agents
  apps_web_features_metrics -->|2| apps_web_features_lineage
  apps_web_features_metrics -->|2| apps_web_features_shell
  apps_web_features_metrics -->|4| apps_web_lib
  apps_web_features_metrics -->|2| apps_web_lib_api
  apps_web_features_models -->|1| apps_web_features_lineage
  apps_web_features_models -->|1| apps_web_features_shell
  apps_web_features_models -->|1| apps_web_features_tests
  apps_web_features_models -->|2| apps_web_lib
  apps_web_features_models -->|2| apps_web_lib_api
  apps_web_features_onboarding -->|7| apps_web_lib_api
  apps_web_features_profile -->|1| apps_web_lib_api
  apps_web_features_profile -->|1| apps_web_lib_stores
  apps_web_features_repository -->|1| apps_web_lib
  apps_web_features_repository -->|1| apps_web_lib_api
  apps_web_features_runs -->|1| apps_web_features_lineage
  apps_web_features_runs -->|2| apps_web_features_shared
  apps_web_features_runs -->|2| apps_web_features_shell
  apps_web_features_runs -->|1| apps_web_features_tests
  apps_web_features_runs -->|7| apps_web_lib
  apps_web_features_runs -->|2| apps_web_lib_api
  apps_web_features_settings -->|1| apps_web_features_agents
  apps_web_features_settings -->|2| apps_web_features_shared
  apps_web_features_settings -->|1| apps_web_features_shell
  apps_web_features_settings -->|2| apps_web_lib
  apps_web_features_settings -->|1| apps_web_lib_api
  apps_web_features_shared -->|1| apps_web_lib_api
  apps_web_features_shell -->|1| apps_web_features_lineage
  apps_web_features_shell -->|4| apps_web_lib
  apps_web_features_shell -->|5| apps_web_lib_api
  apps_web_features_shell -->|2| apps_web_lib_stores
  apps_web_features_sources -->|1| apps_web_features_lineage
  apps_web_features_sources -->|1| apps_web_features_shell
  apps_web_features_sources -->|1| apps_web_features_tests
  apps_web_features_sources -->|2| apps_web_lib
  apps_web_features_sources -->|1| apps_web_lib_api
  apps_web_features_tests -->|1| apps_web_features_lineage
  apps_web_features_tests -->|1| apps_web_features_shell
  apps_web_features_tests -->|2| apps_web_lib
  apps_web_features_tests -->|2| apps_web_lib_api
  apps_web_features_upgrade -->|1| apps_web_features_shell
  apps_web_features_upgrade -->|1| apps_web_lib_api
  apps_web_features_workspace -->|2| apps_web_features_jobs
  apps_web_features_workspace -->|8| apps_web_features_shared
  apps_web_features_workspace -->|7| apps_web_lib
  apps_web_features_workspace -->|10| apps_web_lib_api
  apps_web_lib_api -->|1| apps_web_lib
  apps_web_lib -->|1| apps_web_lib_api
  apps_web_routes -->|1| apps_web_features_agents
  apps_web_routes -->|1| apps_web_features_alerts
  apps_web_routes -->|1| apps_web_features_environments
  apps_web_routes -->|1| apps_web_features_home
  apps_web_routes -->|1| apps_web_features_issues
  apps_web_routes -->|2| apps_web_features_jobs
  apps_web_routes -->|1| apps_web_features_lineage
  apps_web_routes -->|1| apps_web_features_metrics
  apps_web_routes -->|2| apps_web_features_models
  apps_web_routes -->|3| apps_web_features_onboarding
  apps_web_routes -->|1| apps_web_features_profile
  apps_web_routes -->|1| apps_web_features_repository
  apps_web_routes -->|2| apps_web_features_runs
  apps_web_routes -->|1| apps_web_features_settings
  apps_web_routes -->|5| apps_web_features_shell
  apps_web_routes -->|1| apps_web_features_sources
  apps_web_routes -->|1| apps_web_features_tests
  apps_web_routes -->|1| apps_web_features_upgrade
  apps_web_routes -->|9| apps_web_features_workspace
  apps_web_routes -->|17| apps_web_lib
  apps_web_routes -->|28| apps_web_lib_api
  apps_web_routes -->|3| apps_web_lib_stores
```

Workspace packages imported, by folder:

| Folder | Imports |
|---|---|
| features/agents | `@starfield/contracts`, `@starfield/ui` |
| features/alerts | `@starfield/contracts`, `@starfield/ui` |
| features/environments | `@starfield/contracts`, `@starfield/ui` |
| features/home | `@starfield/contracts`, `@starfield/ui` |
| features/issues | `@starfield/contracts`, `@starfield/ui` |
| features/jobs | `@starfield/contracts`, `@starfield/ui` |
| features/lineage | `@starfield/contracts`, `@starfield/ui` |
| features/metrics | `@starfield/contracts`, `@starfield/ui` |
| features/models | `@starfield/contracts`, `@starfield/ui` |
| features/onboarding | `@starfield/contracts`, `@starfield/ui` |
| features/profile | `@starfield/ui` |
| features/repository | `@starfield/contracts`, `@starfield/ui` |
| features/runs | `@starfield/contracts`, `@starfield/ui` |
| features/settings | `@starfield/contracts`, `@starfield/ui` |
| features/shared | `@starfield/contracts`, `@starfield/ui` |
| features/shell | `@starfield/contracts`, `@starfield/ui` |
| features/sources | `@starfield/contracts`, `@starfield/ui` |
| features/tests | `@starfield/contracts`, `@starfield/ui` |
| features/upgrade | `@starfield/contracts`, `@starfield/ui` |
| features/workspace | `@starfield/contracts`, `@starfield/ui` |
| lib | `@starfield/contracts`, `@starfield/ui` |
| lib/api | `@starfield/contracts` |
| mocks | `@starfield/contracts`, `@starfield/fixtures` |
| routes | `@starfield/contracts`, `@starfield/ui` |

Most depended-on files (change these carefully):

| File | Imported by |
|---|---|
| [src/lib/api/queries.ts](../../apps/web/src/lib/api/queries.ts) | 72 files |
| [src/lib/search.ts](../../apps/web/src/lib/search.ts) | 22 files |
| [src/features/shell/useProjectNav.ts](../../apps/web/src/features/shell/useProjectNav.ts) | 19 files |
| [src/lib/role.ts](../../apps/web/src/lib/role.ts) | 13 files |
| [src/lib/status.ts](../../apps/web/src/lib/status.ts) | 12 files |
| [src/lib/analytics.ts](../../apps/web/src/lib/analytics.ts) | 11 files |
| [src/features/lineage/nav.ts](../../apps/web/src/features/lineage/nav.ts) | 8 files |
| [src/lib/api/client.ts](../../apps/web/src/lib/api/client.ts) | 7 files |
| [src/lib/stores/ui.ts](../../apps/web/src/lib/stores/ui.ts) | 7 files |
| [src/features/shared/pickers.tsx](../../apps/web/src/features/shared/pickers.tsx) | 6 files |
| [src/features/shared/Avatar.tsx](../../apps/web/src/features/shared/Avatar.tsx) | 5 files |
| [src/features/agents/connect.ts](../../apps/web/src/features/agents/connect.ts) | 4 files |

## apps/api

63 source files in 8 folders. An arrow means "imports from"; the label is how many import statements.

```mermaid
flowchart LR
  apps_api__root_["(root)"]
  apps_api_alerts["alerts"]
  apps_api_auth["auth"]
  apps_api_dev["dev"]
  apps_api_lib["lib"]
  apps_api_routes["routes"]
  apps_api_scheduler["scheduler"]
  apps_api_webhooks["webhooks"]
  apps_api__root_ -->|1| apps_api_alerts
  apps_api__root_ -->|1| apps_api_auth
  apps_api__root_ -->|1| apps_api_dev
  apps_api__root_ -->|2| apps_api_lib
  apps_api__root_ -->|19| apps_api_routes
  apps_api__root_ -->|1| apps_api_scheduler
  apps_api__root_ -->|1| apps_api_webhooks
  apps_api_alerts -->|3| apps_api__root_
  apps_api_alerts -->|3| apps_api_lib
  apps_api_auth -->|4| apps_api__root_
  apps_api_auth -->|2| apps_api_lib
  apps_api_dev -->|1| apps_api__root_
  apps_api_dev -->|1| apps_api_lib
  apps_api_lib -->|26| apps_api__root_
  apps_api_lib -->|1| apps_api_alerts
  apps_api_lib -->|1| apps_api_auth
  apps_api_lib -->|5| apps_api_routes
  apps_api_routes -->|23| apps_api__root_
  apps_api_routes -->|1| apps_api_alerts
  apps_api_routes -->|1| apps_api_auth
  apps_api_routes -->|103| apps_api_lib
  apps_api_routes -->|5| apps_api_scheduler
  apps_api_scheduler -->|2| apps_api__root_
  apps_api_scheduler -->|4| apps_api_lib
  apps_api_scheduler -->|2| apps_api_routes
  apps_api_webhooks -->|2| apps_api__root_
  apps_api_webhooks -->|5| apps_api_lib
  apps_api_webhooks -->|1| apps_api_routes
```

Workspace packages imported, by folder:

| Folder | Imports |
|---|---|
| (root) | `@starfield/db` |
| alerts | `@starfield/contracts` |
| auth | `@starfield/contracts` |
| lib | `@starfield/contracts`, `@starfield/fixtures` |
| routes | `@starfield/contracts`, `@starfield/fixtures` |
| scheduler | `@starfield/db` |

Most depended-on files (change these carefully):

| File | Imported by |
|---|---|
| [src/db.ts](../../apps/api/src/db.ts) | 38 files |
| [src/env.ts](../../apps/api/src/env.ts) | 25 files |
| [src/lib/openapi.ts](../../apps/api/src/lib/openapi.ts) | 21 files |
| [src/lib/http.ts](../../apps/api/src/lib/http.ts) | 18 files |
| [src/lib/context.ts](../../apps/api/src/lib/context.ts) | 15 files |
| [src/lib/time.ts](../../apps/api/src/lib/time.ts) | 14 files |
| [src/routes/mappers.ts](../../apps/api/src/routes/mappers.ts) | 13 files |
| [src/lib/plan.ts](../../apps/api/src/lib/plan.ts) | 8 files |
| [src/lib/github.ts](../../apps/api/src/lib/github.ts) | 6 files |
| [src/lib/metrics.ts](../../apps/api/src/lib/metrics.ts) | 6 files |
| [src/routes/runs.ts](../../apps/api/src/routes/runs.ts) | 6 files |
| [src/lib/agentReads.ts](../../apps/api/src/lib/agentReads.ts) | 5 files |

## packages/ui

31 source files in 3 folders. An arrow means "imports from"; the label is how many import statements.

```mermaid
flowchart LR
  packages_ui__root_["(root)"]
  packages_ui_components["components"]
  packages_ui_lib["lib"]
  packages_ui__root_ -->|28| packages_ui_components
  packages_ui__root_ -->|1| packages_ui_lib
  packages_ui_components -->|26| packages_ui_lib
```

Most depended-on files (change these carefully):

| File | Imported by |
|---|---|
| [src/lib/cn.ts](../../packages/ui/src/lib/cn.ts) | 27 files |
| [src/components/status-dot.tsx](../../packages/ui/src/components/status-dot.tsx) | 5 files |
| [src/components/button.tsx](../../packages/ui/src/components/button.tsx) | 4 files |
| [src/components/misc.tsx](../../packages/ui/src/components/misc.tsx) | 4 files |
| [src/components/dropdown-menu.tsx](../../packages/ui/src/components/dropdown-menu.tsx) | 2 files |
| [src/components/popover.tsx](../../packages/ui/src/components/popover.tsx) | 2 files |
| [src/components/status-badge.tsx](../../packages/ui/src/components/status-badge.tsx) | 2 files |
| [src/components/app-shell.tsx](../../packages/ui/src/components/app-shell.tsx) | 1 file |
| [src/components/checkbox.tsx](../../packages/ui/src/components/checkbox.tsx) | 1 file |
| [src/components/chip.tsx](../../packages/ui/src/components/chip.tsx) | 1 file |
| [src/components/command-palette.tsx](../../packages/ui/src/components/command-palette.tsx) | 1 file |
| [src/components/composites.tsx](../../packages/ui/src/components/composites.tsx) | 1 file |

## infra/cdk stacks

Read from `buildApp` in [infra/cdk/bin/starfield.ts](../../infra/cdk/bin/starfield.ts). An arrow means the stack on the left is built with something from the stack on the right, so deploying the right one can change the left one's inputs. Stack ids are `starfield-<stage>-<name>`; `ecr` and `www` are shared across stages.

```mermaid
flowchart LR
  cdk_ecr["ecr: EcrStack"]
  cdk_network["network: NetworkStack"]
  cdk_dns["dns: DnsStack"]
  cdk_secrets["secrets: SecretsStack"]
  cdk_data["data: DataStack"]
  cdk_api["api: ApiStack"]
  cdk_runner["runner: RunnerStack"]
  cdk_cert["cert: CertStack"]
  cdk_edge["edge: EdgeStack"]
  cdk_web["web: WebStack"]
  cdk_observability["observability: ObservabilityStack"]
  cdk_ci["ci: CiStack"]
  cdk_data --> cdk_network
  cdk_api --> cdk_network
  cdk_api --> cdk_dns
  cdk_api --> cdk_secrets
  cdk_api --> cdk_data
  cdk_runner --> cdk_secrets
  cdk_runner --> cdk_api
  cdk_cert --> cdk_dns
  cdk_web --> cdk_dns
  cdk_web --> cdk_api
  cdk_web --> cdk_cert
  cdk_web --> cdk_edge
  cdk_observability --> cdk_api
```

| Stack | Class | Declared |
|---|---|---|
| ecr | [lib/ecr-stack.ts](../../infra/cdk/lib/ecr-stack.ts) | [bin/starfield.ts:39](../../infra/cdk/bin/starfield.ts#L39) |
| network | [lib/network-stack.ts](../../infra/cdk/lib/network-stack.ts) | [bin/starfield.ts:42](../../infra/cdk/bin/starfield.ts#L42) |
| dns | [lib/dns-stack.ts](../../infra/cdk/lib/dns-stack.ts) | [bin/starfield.ts:43](../../infra/cdk/bin/starfield.ts#L43) |
| secrets | [lib/secrets-stack.ts](../../infra/cdk/lib/secrets-stack.ts) | [bin/starfield.ts:46](../../infra/cdk/bin/starfield.ts#L46) |
| data | [lib/data-stack.ts](../../infra/cdk/lib/data-stack.ts) | [bin/starfield.ts:47](../../infra/cdk/bin/starfield.ts#L47) |
| api | [lib/api-stack.ts](../../infra/cdk/lib/api-stack.ts) | [bin/starfield.ts:48](../../infra/cdk/bin/starfield.ts#L48) |
| runner | [lib/runner-stack.ts](../../infra/cdk/lib/runner-stack.ts) | [bin/starfield.ts:56](../../infra/cdk/bin/starfield.ts#L56) |
| cert | [lib/cert-stack.ts](../../infra/cdk/lib/cert-stack.ts) | [bin/starfield.ts:57](../../infra/cdk/bin/starfield.ts#L57) |
| edge | [lib/edge-stack.ts](../../infra/cdk/lib/edge-stack.ts) | [bin/starfield.ts:67](../../infra/cdk/bin/starfield.ts#L67) |
| web | [lib/web-stack.ts](../../infra/cdk/lib/web-stack.ts) | [bin/starfield.ts:71](../../infra/cdk/bin/starfield.ts#L71) |
| observability | [lib/observability-stack.ts](../../infra/cdk/lib/observability-stack.ts) | [bin/starfield.ts:81](../../infra/cdk/bin/starfield.ts#L81) |
| ci | [lib/ci-stack.ts](../../infra/cdk/lib/ci-stack.ts) | [bin/starfield.ts:82](../../infra/cdk/bin/starfield.ts#L82) |

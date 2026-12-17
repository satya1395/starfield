# Database schema

_Generated from `packages/db/src/schema.ts` by `pnpm docs:gen`. Do not edit by hand._

38 tables. Row-level security policies live in the migrations under `packages/db/drizzle/`, not here; see [docs/SECURITY.md](../SECURITY.md) and [code-map/auth-and-tenancy.md](../code-map/auth-and-tenancy.md).

## Relationships

Keys only (primary keys and foreign-key columns); full columns are listed per table below. Almost every table references `workspaces` through `workspace_id` (the tenant key); those edges are left out so the rest of the shape is readable.

```mermaid
erDiagram
  access_requests {
    uuid id PK
    uuid workspace_id FK
  }
  agent_questions {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
    uuid token_id FK
  }
  alert_deliveries {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
    uuid run_id FK
  }
  alert_rules {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
  }
  api_tokens {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
    uuid created_by_user_id FK
  }
  artifacts {
    uuid id PK
    uuid workspace_id FK
    uuid run_id FK
  }
  audit_events {
    uuid id PK
    uuid workspace_id FK
    uuid actor_user_id FK
  }
  budgets {
    uuid id PK
    uuid workspace_id FK
  }
  channels {
    uuid id PK
    uuid workspace_id FK
  }
  connection_tests {
    uuid id PK
    uuid workspace_id FK
    uuid connection_id FK
  }
  connections {
    uuid id PK
    uuid workspace_id FK
  }
  environments {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
    uuid connection_id FK
  }
  github_installations {
    bigint installation_id PK
    uuid workspace_id FK
    uuid connected_by FK
  }
  groups {
    uuid id PK
    uuid workspace_id FK
  }
  invites {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
    uuid invited_by FK
  }
  issues {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
  }
  jobs {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
    uuid environment_id FK
  }
  memberships {
    uuid id PK
    uuid workspace_id FK
    uuid user_id FK
  }
  metrics {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
  }
  models {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
    uuid last_built_run_id FK
  }
  notifications {
    uuid id PK
    uuid workspace_id FK
    uuid user_id FK
  }
  project_env_vars {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
  }
  project_grants {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
    uuid user_id FK
  }
  projects {
    uuid id PK
    uuid workspace_id FK
  }
  repositories {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
  }
  run_logs {
    uuid id PK
    uuid workspace_id FK
    uuid run_id FK
  }
  run_results {
    uuid id PK
    uuid workspace_id FK
    uuid run_id FK
  }
  run_steps {
    uuid id PK
    uuid workspace_id FK
    uuid run_id FK
  }
  runs {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
    uuid job_id FK
    uuid environment_id FK
    uuid triggered_by_user_id FK
    uuid rerun_of_run_id FK
  }
  service_accounts {
    uuid id PK
    uuid workspace_id FK
  }
  sessions {
    uuid id PK
    uuid user_id FK
  }
  sources {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
  }
  teams {
    uuid id PK
    uuid workspace_id FK
  }
  tests {
    uuid id PK
    uuid workspace_id FK
    uuid project_id FK
  }
  usage_records {
    uuid id PK
    uuid workspace_id FK
    uuid run_id FK
  }
  users {
    uuid id PK
  }
  workspace_settings {
    uuid workspace_id PK
  }
  workspaces {
    uuid id PK
  }
  projects ||--|{ agent_questions : project_id
  api_tokens ||--o{ agent_questions : token_id
  projects ||--|{ alert_deliveries : project_id
  runs ||--o{ alert_deliveries : run_id
  projects ||--|{ alert_rules : project_id
  projects ||--o{ api_tokens : project_id
  users ||--o{ api_tokens : created_by_user_id
  runs ||--|{ artifacts : run_id
  users ||--o{ audit_events : actor_user_id
  connections ||--|{ connection_tests : connection_id
  projects ||--|{ environments : project_id
  connections ||--|{ environments : connection_id
  users ||--o{ github_installations : connected_by
  projects ||--o{ invites : project_id
  users ||--o{ invites : invited_by
  projects ||--|{ issues : project_id
  projects ||--|{ jobs : project_id
  environments ||--|{ jobs : environment_id
  users ||--|{ memberships : user_id
  projects ||--|{ metrics : project_id
  projects ||--|{ models : project_id
  runs ||--o{ models : last_built_run_id
  users ||--o{ notifications : user_id
  projects ||--|{ project_env_vars : project_id
  projects ||--|{ project_grants : project_id
  users ||--o{ project_grants : user_id
  projects ||--|{ repositories : project_id
  runs ||--|{ run_logs : run_id
  runs ||--|{ run_results : run_id
  runs ||--|{ run_steps : run_id
  projects ||--|{ runs : project_id
  jobs ||--o{ runs : job_id
  environments ||--|{ runs : environment_id
  users ||--o{ runs : triggered_by_user_id
  runs ||--o{ runs : rerun_of_run_id
  users ||--|{ sessions : user_id
  projects ||--|{ sources : project_id
  projects ||--|{ tests : project_id
  runs ||--o{ usage_records : run_id
```

## Tables

### access_requests

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| requester | text |  |  |  |
| email | text |  |  |  |
| team | text |  | `` |  |
| project_slug | text |  |  |  |
| role | project_role: admin / developer / viewer |  |  |  |
| reason | text |  | `` |  |
| external | boolean |  | `false` |  |
| created_at | timestamp with time zone |  | yes |  |

### agent_questions

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| token_id | uuid | null |  | api_tokens.id (on delete set null) |
| agent_name | text |  |  |  |
| tool | text |  |  |  |
| metric | text | null |  |  |
| subject | text | null |  |  |
| environment_slug | text | null |  |  |
| environment_name | text | null |  |  |
| outcome | text |  |  |  |
| warned | boolean |  | `false` |  |
| held | boolean |  | `false` |  |
| detail | text | null |  |  |
| sql | text | null |  |  |
| created_at | timestamp with time zone |  | yes |  |

### alert_deliveries

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| severity | severity: error / warning / info |  | `info` |  |
| text | text |  |  |  |
| rule | text |  |  |  |
| channel | text |  |  |  |
| ok | boolean |  | `true` |  |
| run_id | uuid | null |  | runs.id (on delete set null) |
| created_at | timestamp with time zone |  | yes |  |

### alert_rules

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| slug | text |  |  |  |
| name | text |  |  |  |
| event | text |  |  |  |
| severity | text |  | `any` |  |
| jobs | jsonb |  | yes |  |
| selector | text |  | `` |  |
| channel_ids | jsonb |  | yes |  |
| throttle | text |  | `once per issue` |  |
| threshold | text |  | `10m` |  |
| enabled | boolean |  | `true` |  |
| last_fired_at | timestamp with time zone | null |  |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: alert_rules_project_slug_idx

### api_tokens

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid | null |  | projects.id (on delete cascade) |
| name | text |  |  |  |
| prefix | text |  |  |  |
| hash | text |  | `` |  |
| scope | text |  |  |  |
| last_used_at | timestamp with time zone | null |  |  |
| window_started_at | timestamp with time zone | null |  |  |
| window_calls | integer |  | `0` |  |
| expires_at | timestamp with time zone | null |  |  |
| client | text | null |  |  |
| created_by_user_id | uuid | null |  | users.id (on delete set null) |
| created_at | timestamp with time zone |  | yes |  |

Unique: api_tokens_hash_idx

### artifacts

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| run_id | uuid |  |  | runs.id (on delete cascade) |
| name | text |  |  |  |
| size | integer |  | `0` |  |
| storage_key | text |  |  |  |
| content_type | text |  | `application/octet-stream` |  |
| tables | jsonb | null |  |  |
| created_at | timestamp with time zone |  | yes |  |

Unique: artifacts_run_name_idx

### audit_events

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| actor_user_id | uuid | null |  | users.id |
| actor_label | text |  |  |  |
| tag | text |  |  |  |
| text | text |  |  |  |
| project_slug | text |  | `workspace` |  |
| source | text |  | `UI` |  |
| created_at | timestamp with time zone |  | yes |  |

### budgets

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| team | text |  |  |  |
| projects | text |  | `` |  |
| spend_tenths | integer |  | `0` |  |
| budget | integer |  | `0` |  |
| alert | boolean |  | `false` |  |

### channels

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| slug | text |  |  |  |
| name | text |  |  |  |
| kind | channel_kind: slack / pagerduty / email / github / webhook / teams |  |  |  |
| target | text |  | `` |  |
| secret_arn | text |  | `` |  |
| owner_team | text |  | `` |  |
| allowed | text |  | `allowed: all projects` |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: channels_workspace_slug_idx

### connection_tests

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| connection_id | uuid |  |  | connections.id (on delete cascade) |
| status | text |  | `queued` |  |
| message | text |  | `` |  |
| requested_by | text |  | `` |  |
| runner_id | text | null |  |  |
| runner_token_hash | text | null |  |  |
| runner_token_expires_at | timestamp with time zone | null |  |  |
| claimed_at | timestamp with time zone | null |  |  |
| finished_at | timestamp with time zone | null |  |  |
| created_at | timestamp with time zone |  | yes |  |

### connections

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| slug | text |  |  |  |
| name | text |  |  |  |
| type | connection_type: Snowflake / BigQuery / Databricks / Redshift / Postgres / DuckDB |  |  |  |
| account | text |  |  |  |
| region | text |  | `us-east-1` |  |
| role | text |  | `` |  |
| auth_method | text |  |  |  |
| secret_arn | text |  | `` |  |
| details | jsonb |  | yes |  |
| credentials_set_at | timestamp with time zone | null |  |  |
| credentials_set_by | text | null |  |  |
| allowed_project_ids | jsonb | null |  |  |
| last_test_at | timestamp with time zone | null |  |  |
| last_test_status | text |  | `never` |  |
| last_test_message | text |  | `` |  |
| key_expires_at | timestamp with time zone | null |  |  |
| owner_team | text |  | `` |  |
| allowed | text |  | `all teams` |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: connections_workspace_slug_idx

### environments

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| slug | text |  |  |  |
| name | text |  |  |  |
| kind | environment_kind: production / staging / ci / custom |  |  |  |
| connection_id | uuid |  |  | connections.id |
| database | text |  | `` |  |
| schema | text |  |  |  |
| size | text |  | `XS` |  |
| threads | integer |  | `8` |  |
| role | text |  | `` |  |
| contributes_to_lineage | boolean |  | `true` |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: environments_project_slug_idx

### github_installations

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| installation_id | bigint |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| account_login | text |  |  |  |
| account_type | text |  | `Organization` |  |
| repository_selection | text |  | `selected` |  |
| repository_count | integer |  | `0` |  |
| suspended_at | timestamp with time zone | null |  |  |
| connected_by | uuid | null |  | users.id (on delete set null) |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

### groups

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| name | text |  |  |  |
| okta_id | text |  | `` |  |
| people | integer |  | `0` |  |
| mappings | jsonb |  | yes |  |
| synced_at | timestamp with time zone | null |  |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: groups_workspace_name_idx

### invites

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid | null |  | projects.id (on delete cascade) |
| email | text |  |  |  |
| role | text |  | `member` |  |
| token | text |  |  |  |
| invited_by | uuid | null |  | users.id (on delete set null) |
| expires_at | timestamp with time zone |  | yes |  |
| accepted_at | timestamp with time zone | null |  |  |
| declined_at | timestamp with time zone | null |  |  |
| grants | jsonb |  | yes |  |
| created_at | timestamp with time zone |  | yes |  |

### issues

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| key | text |  |  |  |
| title | text |  |  |  |
| kind | text |  |  |  |
| severity | issue_severity: error / warning |  |  |  |
| status | issue_status: open / muted / resolved |  | `open` |  |
| count | integer |  | `1` |  |
| trend | text |  | `00000000000001` |  |
| first_seen_at | timestamp with time zone |  | yes |  |
| last_seen_at | timestamp with time zone |  | yes |  |
| jobs | jsonb |  | yes |  |
| models | jsonb |  | yes |  |
| regressed | boolean |  | `false` |  |
| example | text |  | `` |  |
| full | text |  | `` |  |
| hint | text |  | `` |  |
| occurrences | jsonb |  | yes |  |
| more | integer |  | `0` |  |
| resolved_at | timestamp with time zone | null |  |  |
| muted_until | timestamp with time zone | null |  |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: issues_project_key_idx

### jobs

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| environment_id | uuid |  |  | environments.id |
| slug | text |  |  |  |
| name | text |  |  |  |
| description | text |  | `` |  |
| commands | jsonb |  |  |  |
| trigger | job_trigger: hourly / daily / weekly / cron / pr / merge |  | `daily` |  |
| cron | text | null |  |  |
| enabled | boolean |  | `true` |  |
| threads | integer |  | `8` |  |
| timeout | text |  | `45 min` |  |
| generate_docs | boolean |  | `false` |  |
| defer | boolean |  | `false` |  |
| notify_channel_ids | jsonb |  | yes |  |
| next_run_label | text |  | `` |  |
| next_run_at | timestamp with time zone | null |  |  |
| last_scheduled_at | timestamp with time zone | null |  |  |
| scheduler_arn | text | null |  |  |
| dbt_version | text | null |  |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: jobs_project_slug_idx

### memberships

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| user_id | uuid |  |  | users.id (on delete cascade) |
| role | workspace_role: owner / admin / member / service |  | `member` |  |
| identity | identity_kind: okta / sso / local / token |  | `okta` |  |
| mfa | boolean |  | `true` |  |
| groups | jsonb |  | yes |  |
| prefs | jsonb |  | yes |  |
| last_active_at | timestamp with time zone | null |  |  |
| deprovisioned_at | timestamp with time zone | null |  |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: memberships_workspace_user_idx

### metrics

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| name | text |  |  |  |
| unique_id | text |  | `` |  |
| label | text |  | `` |  |
| description | text |  | `` |  |
| type | text |  | `simple` |  |
| formula | text |  | `` |  |
| filter | text |  | `` |  |
| time_dimension | text |  | `` |  |
| dimensions | jsonb |  | yes |  |
| models | jsonb |  | yes |  |
| inputs | jsonb |  | yes |  |
| owner | text |  | `` |  |
| file | text |  | `` |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: metrics_project_name_idx

### models

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| name | text |  |  |  |
| path | text |  | `` |  |
| materialization | text |  | `view` |  |
| folder | text |  | `` |  |
| downstream | integer |  | `0` |  |
| has_tests | boolean |  | `true` |  |
| suggested_tests | jsonb |  | yes |  |
| unique_id | text |  | `` |  |
| description | text |  | `` |  |
| schema | text |  | `` |  |
| tags | jsonb |  | yes |  |
| owner | text |  | `` |  |
| columns | jsonb |  | yes |  |
| upstream | jsonb |  | yes |  |
| raw_sql | text |  | `` |  |
| compiled_sql | text |  | `` |  |
| last_built_run_id | uuid | null |  | runs.id (on delete set null) |
| last_built_at | timestamp with time zone | null |  |  |
| last_status | text |  | `` |  |
| last_rows | integer | null |  |  |
| last_duration_ms | integer | null |  |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: models_project_name_idx

### notifications

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| user_id | uuid | null |  | users.id (on delete cascade) |
| severity | severity: error / warning / info |  | `info` |  |
| text | text |  |  |  |
| rule | text |  | `` |  |
| channel | text |  | `` |  |
| to | text |  | `` |  |
| read_at | timestamp with time zone | null |  |  |
| created_at | timestamp with time zone |  | yes |  |

### project_env_vars

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| key | text |  |  |  |
| value | text |  | `` |  |
| secret | boolean |  | `false` |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: project_env_vars_key_idx

### project_grants

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| user_id | uuid | null |  | users.id (on delete cascade) |
| group_name | text | null |  |  |
| role | project_role: admin / developer / viewer |  |  |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

### projects

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| slug | text |  |  |  |
| name | text |  |  |  |
| description | text |  | `` |  |
| repo_full_name | text |  |  |  |
| repo_branch | text |  | `main` |  |
| repo_subdirectory | text |  | `/` |  |
| owner_team | text |  |  |  |
| dbt_version | text |  | `1.12` |  |
| timezone | text |  | `UTC` |  |
| log_retention | text |  | `90d` |  |
| artifacts | boolean |  | `true` |  |
| models_count | integer |  | `0` |  |
| paused | boolean |  | `false` |  |
| archived | boolean |  | `false` |  |
| scheduler_paused | boolean |  | `false` |  |
| last_synced_at | timestamp with time zone | null |  |  |
| sample | boolean |  | `false` |  |
| agent_rule | jsonb | null |  |  |
| installation_id | bigint | null |  |  |
| github_disconnected_at | timestamp with time zone | null |  |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: projects_workspace_slug_idx

### repositories

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| installation | text |  | `` |  |
| sha | text |  | `` |  |
| packages | jsonb |  | yes |  |
| webhook | text |  | `` |  |
| syncing_until | timestamp with time zone | null |  |  |
| branches | jsonb |  | yes |  |
| deliveries | jsonb |  | yes |  |
| commits | jsonb |  | yes |  |
| pulls | jsonb |  | yes |  |
| deploy_key | text |  | `` |  |
| permissions | text |  | `` |  |
| installed_by | text |  | `` |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

### run_logs

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| run_id | uuid |  |  | runs.id (on delete cascade) |
| step | integer |  |  |  |
| n | integer |  |  |  |
| ts | text |  |  |  |
| level | log_level: INFO / WARN / ERROR |  | `INFO` |  |
| msg | text |  |  |  |
| hl | boolean |  | `false` |  |
| collapse_group | integer | null |  |  |

### run_results

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| run_id | uuid |  |  | runs.id (on delete cascade) |
| step | integer |  |  |  |
| unique_id | text |  |  |  |
| type | text |  |  |  |
| name | text |  |  |  |
| status | text |  |  |  |
| execution_ms | integer |  | `0` |  |
| rows | integer | null |  |  |
| failures | integer | null |  |  |
| freshness_minutes | integer | null |  |  |
| max_loaded_at | timestamp with time zone | null |  |  |
| message | text |  | `` |  |
| created_at | timestamp with time zone |  | yes |  |

### run_steps

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| run_id | uuid |  |  | runs.id (on delete cascade) |
| index | integer |  |  |  |
| name | text |  |  |  |
| command | text | null |  |  |
| state | step_state: pass / fail / run / skip / pending / cancel |  | `pending` |  |
| seconds | integer |  | `0` |  |
| sub | text |  | `` |  |
| progress | integer | null |  |  |
| errors | integer |  | `0` |  |
| warnings | integer |  | `0` |  |

Unique: run_steps_run_index_idx

### runs

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| number | integer |  |  |  |
| job_id | uuid | null |  | jobs.id (on delete set null) |
| job_name | text |  |  |  |
| environment_id | uuid |  |  | environments.id |
| status | run_status: queued / running / succeeded / warning / failed / cancelled |  | `queued` |  |
| kind | run_kind: scheduled / manual / ci / merge |  | `manual` |  |
| trigger | text |  |  |  |
| triggered_by_user_id | uuid | null |  | users.id |
| triggered_by_label | text |  | `Scheduler` |  |
| commands | jsonb |  |  |  |
| overridden | boolean |  | `false` |  |
| git_sha | text | null |  |  |
| git_message | text | null |  |  |
| pr_number | integer | null |  |  |
| result | text |  | `` |  |
| progress_pct | integer | null |  |  |
| progress_label | text | null |  |  |
| duration_ms | integer | null |  |  |
| retries | integer |  | `0` |  |
| fixed_on_retry | boolean |  | `false` |  |
| notified | boolean |  | `false` |  |
| stored_failures | text | null |  |  |
| started_at | timestamp with time zone | null |  |  |
| finished_at | timestamp with time zone | null |  |  |
| artifacts_prefix | text | null |  |  |
| claimed_at | timestamp with time zone | null |  |  |
| heartbeat_at | timestamp with time zone | null |  |  |
| runner_id | text | null |  |  |
| runner_token_hash | text | null |  |  |
| runner_token_expires_at | timestamp with time zone | null |  |  |
| runner_protocol | integer | null |  |  |
| cancel_requested | boolean |  | `false` |  |
| requeues | integer |  | `0` |  |
| launch_attempts | integer |  | `0` |  |
| last_launched_at | timestamp with time zone | null |  |  |
| check_run_id | bigint | null |  |  |
| check_head_sha | text | null |  |  |
| dbt_version | text | null |  |  |
| rerun_of_run_id | uuid | null |  | runs.id (on delete set null) |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: runs_project_number_idx

### service_accounts

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| slug | text |  |  |  |
| name | text |  |  |  |
| description | text |  | `` |  |
| owner | text |  | `` |  |
| tokens | integer |  | `1` |  |
| scopes | text |  | `` |  |
| enabled | boolean |  | `true` |  |
| last_used_at | timestamp with time zone | null |  |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

### sessions

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| user_id | uuid |  |  | users.id (on delete cascade) |
| expires_at | timestamp with time zone |  |  |  |
| created_at | timestamp with time zone |  | yes |  |

### sources

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| name | text |  |  |  |
| loader | text |  |  |  |
| schedule | text |  | `` |  |
| lag_minutes | integer |  | `0` |  |
| warn_after | text |  | `2h` |  |
| error_after | text |  | `12h` |  |
| last_loaded_at | timestamp with time zone | null |  |  |
| rows | text |  | `` |  |
| used_by | integer |  | `0` |  |
| file | text |  | `` |  |
| loaded_at_field | text |  | `` |  |
| columns | integer |  | `0` |  |
| downstream | jsonb |  | yes |  |
| note | text |  | `` |  |
| history | text |  | `gggggggggggggggggggggggg` |  |
| snoozed_until | timestamp with time zone | null |  |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: sources_project_name_idx

### teams

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| slug | text |  |  |  |
| name | text |  |  |  |
| meta | text |  | `` |  |
| group_name | text |  | `` |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: teams_workspace_slug_idx

### tests

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| project_id | uuid |  |  | projects.id (on delete cascade) |
| name | text |  |  |  |
| model | text |  |  |  |
| type | text |  |  |  |
| severity | text |  | `error` |  |
| status | test_status: fail / warn / pass |  | `pass` |  |
| rows | integer |  | `0` |  |
| history | text |  | `gggggggggggggg` |  |
| muted | boolean |  | `false` |  |
| description | text |  | `` |  |
| file | text |  | `` |  |
| owner | text |  | `` |  |
| config | jsonb |  | yes |  |
| compiled_sql | text |  | `` |  |
| last_run_at | timestamp with time zone | null |  |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

Unique: tests_project_name_idx

### usage_records

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workspace_id | uuid |  |  | workspaces.id (on delete cascade) |
| run_id | uuid | null |  | runs.id (on delete set null) |
| project_slug | text |  | `` |  |
| minutes | integer |  |  |  |
| created_at | timestamp with time zone |  | yes |  |

Unique: usage_records_run_idx

### users

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| workos_user_id | text | null |  |  |
| email | text |  |  |  |
| name | text |  |  |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

### workspace_settings

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| workspace_id | uuid |  | PK | workspaces.id (on delete cascade) |
| sso | jsonb |  |  |  |
| security | jsonb |  |  |  |
| streams | jsonb |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

### workspaces

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id | uuid |  | PK |  |
| slug | text |  |  |  |
| name | text |  |  |  |
| region | text |  | `us-east-1` |  |
| default_dbt_version | text |  | `1.12` |  |
| timezone | text |  | `UTC` |  |
| join_policy | text |  | `invite` |  |
| join_domain | text | null |  |  |
| workos_organization_id | text | null |  |  |
| plan | text |  | `trial` |  |
| trial_ends_at | timestamp with time zone | null |  |  |
| overrides | jsonb | null |  |  |
| created_at | timestamp with time zone |  | yes |  |
| updated_at | timestamp with time zone |  | yes |  |

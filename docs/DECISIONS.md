# Design decisions

Why starfield is shaped the way it is: the problem it takes on, the options weighed for each
major choice, and what it costs to run. The component-level detail is in `docs/ARCHITECTURE.md`.

## The problem

A team that adopts dbt gets a command-line tool. To run it in production they still need
somewhere to execute it on a schedule, a place to keep warehouse credentials, a record of what
ran and what broke, checks on pull requests, and alerts when a test fails. Most companies
assemble this from a general-purpose orchestrator, a secrets manager, a CI system and a chat
webhook, and a platform team maintains the glue. The alternative is a hosted service, which
means sending warehouse credentials and metadata to a vendor.

starfield is that layer as software a company runs in its own cloud account, for all of its data
teams at once. Each team gets a workspace: its own projects, warehouse credentials, members and
alert channels.

Two requirements drive most of the design:

1. **It executes arbitrary project code with real credentials.** A dbt project is SQL and Jinja
   that runs with a warehouse login. One team's project must not be able to reach another team's
   credentials, runs or data through the platform, even when the platform has a bug. The docs
   call this the tenant boundary, with a workspace as the tenant.
2. **Work is always in flight.** Teams schedule runs around the clock, so the platform has to be
   upgradable without a quiet hour and without interrupting a run.

## Goals

- A new team is running its first scheduled job within an hour of being given a workspace.
- No credential is ever readable from a browser, a log line or another workspace.
- A platform upgrade never changes the dbt version a project runs on.
- An idle deployment costs tens of dollars a month, and compute scales with runs, not with teams.
- Every screen loads the data it shows and nothing more.

## Options weighed

### Where dbt runs

| Option | Assessment |
|---|---|
| In the API process | A run can use gigabytes and minutes of CPU; one project would starve everyone's API. Ruled out. |
| A pool of long-lived workers | Cheapest per run, but a worker that ran team A's code is then handed team B's credentials. Isolation would depend on cleanup being perfect. |
| **One container task per run** | Chosen. A fresh Fargate task per run, pinned to its image and destroyed afterwards. It costs tens of seconds of start-up and buys isolation by construction. A deploy never touches a run in flight. |

### Keeping workspaces apart in the database

| Option | Assessment |
|---|---|
| A workspace filter in every query | What most applications do. One forgotten `where` is a cross-workspace read, and nothing catches it. |
| A database or schema per workspace | Strong isolation, but migrations multiply by the number of workspaces and cross-workspace work (the scheduler, the run queue) becomes awkward. |
| **Row-level security with a per-request workspace** | Chosen. The API connects as a role that policies apply to and sets the workspace for one transaction. With none set, every table returns nothing. Forcing the policies on the table owner as well was ruled out: data backfills in migrations would silently touch zero rows. |

### Authenticating runners

A single shared runner secret would let any runner that leaked it report on any workspace's run.
Instead the shared secret buys only a claim, and the claim returns a token valid for that one run
until it finishes. The runner protocol is versioned, and an unsupported runner is refused when
it claims, never in the middle of a run.

### The metadata database

| Option | Assessment |
|---|---|
| Aurora Serverless | Three to four times the cost of the alternatives at this size, for capacity not needed. |
| RDS Postgres | The default on AWS. Supported by the CDK app for a company that wants everything in one account; it brings patching and instance sizing with it. |
| **Serverless Postgres (Neon) in the reference deployment** | Chosen as the default. One engine and one set of roles from laptop to production, and a throwaway branch per CI run so tests execute against the real engine. The store holds runs and configuration, never warehouse data. |

### Scheduling

An in-process tick guarded by a Postgres advisory lock: no extra infrastructure, and its failure
mode (a late run) is visible and recoverable. EventBridge Scheduler is the designed replacement
for larger installs.

### dbt upgrades

A new runner image must not move every project to a new dbt version on its next run. The runner
image carries several dbt lines; each project pins one, moving up is the owning team's action,
and a line is retired only with notice.

### Rendering the console

The console sits entirely behind a login, has no pages to index, and shares one origin with the
API. A static single-page app on a CDN is simpler to operate than server rendering and has no
server to scale.

## What it costs to run

Measured on the reference deployment on AWS, idle apart from scheduled sample runs:

| Deployment | Per month | Made of |
|---|---|---|
| Small (public subnets, no NAT gateway) | about $40 | one small API task, a load balancer, DNS |
| Production-shaped network | about $130 | adds a NAT gateway and private interface endpoints, which are most of the difference |

Per run, a runner task (1 vCPU, 2 GB) costs roughly $0.0008 a minute on Fargate, so a five-minute
dbt build is under half a cent of compute. A connection test (`dbt debug`, about a minute) is
about a tenth of a cent.

Where the design holds cost down:

- **One task per run, no idle worker pool.** Compute is paid for only while a run executes.
- **No NAT gateway in the small deployment**, about $60 a month less. Security groups still admit
  only the load balancer and runner traffic.
- **Small status endpoints instead of re-sending pages.** A naive live view re-sends a run's
  whole payload every second, around 70 MB an hour per open tab. The console polls a response
  under 500 bytes and fetches each log line once. Every screen was measured against the same
  rule, which cut initial payloads by 60 to 98 percent.
- **Aggregates in SQL.** Counts and summaries are one query each, never a table loaded into the
  API to be counted.

## Open questions

- Whether single-workspace installs should hide workspaces entirely or keep one visible default.
- Where secrets should live for a company that is not on AWS; today it is Secrets Manager.
- How far the trial-plan limits should be generalised into per-workspace quotas a platform team
  can set.

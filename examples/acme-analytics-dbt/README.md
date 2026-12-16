# acme-analytics example dbt project

A tiny dbt project (DuckDB adapter) so starfield can execute real runs on a laptop with no
warehouse. The runner maps the seeded project's repository `acme/analytics` to this folder
with `RUNNER_LOCAL_REPOS=acme/analytics=<repo>/examples/acme-analytics-dbt`.

Two tests fail at warn level on purpose (`orders.customer_id` for guest checkouts and
`customers.email`), so the Tests and Issues screens have real warnings to show.

`models/marts/metrics.yml` defines the project's metric layer: semantic models on `orders` and
`customers`, six metrics on them (simple, ratio and derived), and the time spine dbt's semantic
layer needs. starfield reads them from the manifest and shows each metric's health.

On an empty database, run `dbt seed` before `dbt build`: `stg_payments` reads a seed through a
source, which dbt does not order before it.

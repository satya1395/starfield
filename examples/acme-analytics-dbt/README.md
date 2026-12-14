# acme-analytics example dbt project

A tiny dbt project (DuckDB adapter) so starfield can execute real runs on a laptop with no
warehouse. The runner maps the seeded project's repository `acme/analytics` to this folder
with `RUNNER_LOCAL_REPOS=acme/analytics=<repo>/examples/acme-analytics-dbt`.

Two tests fail at warn level on purpose (`orders.customer_id` for guest checkouts and
`customers.email`), so the Tests and Issues screens have real warnings to show.

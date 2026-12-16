#!/usr/bin/env bash
# Fails when the scheduler fired jobs in the last 26 hours but none of their scheduled runs
# succeeded, or when a job is more than an hour overdue (the scheduler is not firing). See the SQL
# alongside for why this exists. psql is preinstalled on GitHub's ubuntu runners; the connection
# string never reaches the log, and psql's own stderr is scrubbed in case it echoes one.
set -uo pipefail
stage="${1:?usage: run-heartbeat.sh <stage>}"
[ -n "${DATABASE_URL:-}" ] || { echo "DATABASE_URL is not set for $stage"; exit 2; }

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out=$(psql "$DATABASE_URL" -At -F'|' -f "$here/run-heartbeat.sql" 2> >(sed 's#postgres[^ ]*#<url>#g' >&2))
status=$?
[ $status -eq 0 ] || { echo "$stage: could not query the database"; exit 2; }

IFS='|' read -r fired good overdue last expired <<< "$out"
echo "$stage: $fired job(s) fired in 26h, $good good scheduled run(s) of them, $overdue overdue, last scheduled run $last"
[ "$expired" = "-" ] || echo "$stage: WORKSPACES PAST THEIR TRIAL: $expired"

if [ "$overdue" -gt 0 ]; then
  echo "$stage: SCHEDULER NOT FIRING — $overdue job(s) more than an hour past their next run"
  exit 1
fi
if [ "$fired" -eq 0 ]; then
  echo "$stage: no job was due in the last 26 hours, so nothing is expected"
  exit 0
fi
if [ "$good" -eq 0 ]; then
  echo "$stage: DOWN IN EFFECT — the API may answer, but no scheduled run has succeeded in 26 hours"
  exit 1
fi
echo "$stage: ok"

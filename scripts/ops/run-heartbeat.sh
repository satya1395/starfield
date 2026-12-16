#!/usr/bin/env bash
# Fails when a stage has enabled jobs due at least daily but no scheduled run of them has succeeded
# in 26 hours. See the SQL
# alongside for why this exists. psql is preinstalled on GitHub's ubuntu runners; the connection
# string never reaches the log, and psql's own stderr is scrubbed in case it echoes one.
set -uo pipefail
stage="${1:?usage: run-heartbeat.sh <stage>}"
[ -n "${DATABASE_URL:-}" ] || { echo "DATABASE_URL is not set for $stage"; exit 2; }

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out=$(psql "$DATABASE_URL" -At -F'|' -f "$here/run-heartbeat.sql" 2> >(sed 's#postgres[^ ]*#<url>#g' >&2))
status=$?
[ $status -eq 0 ] || { echo "$stage: could not query the database"; exit 2; }

IFS='|' read -r jobs good last expired <<< "$out"
echo "$stage: $jobs job(s) due daily or more, $good good scheduled run(s) in 26h, last scheduled run $last"
[ "$expired" = "-" ] || echo "$stage: WORKSPACES PAST THEIR TRIAL: $expired"

if [ "$jobs" -eq 0 ]; then
  echo "$stage: no enabled job is due daily or more often, so nothing is expected"
  exit 0
fi
if [ "$good" -eq 0 ]; then
  echo "$stage: DOWN IN EFFECT — the API may answer, but no scheduled run has succeeded in 26 hours"
  exit 1
fi
echo "$stage: ok"

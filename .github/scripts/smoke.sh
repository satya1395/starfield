#!/usr/bin/env bash
# Smoke test one stage after a deploy: the API answers, and the site serves the bundle that was
# just built. Used by release.yml; runnable from a laptop as
#   ./.github/scripts/smoke.sh dev.example.com
# from a checkout whose apps/web/dist is the bundle that was deployed.
set -euo pipefail

zone="${1:?usage: smoke.sh <zone>, e.g. dev.example.com}"
dist="${2:-apps/web/dist}"

echo "== GET https://$zone/api/health"
body=""
for attempt in 1 2 3 4 5 6; do
  if body=$(curl -fsS --max-time 20 "https://$zone/api/health" 2>/dev/null); then
    break
  fi
  if [ "$attempt" = 6 ]; then
    echo "::error::/api/health never answered"
    exit 1
  fi
  echo "  attempt $attempt failed; waiting 15s"
  sleep 15
done
echo "  $body"
case "$body" in
  *'"ok":true'*) ;;
  *) echo "::error::/api/health did not report ok"; exit 1 ;;
esac

# The web stack uploads the local dist, invalidates only /index.html and keeps old hashed chunks,
# so the check that the deploy landed is: the shell the edge serves names this build's entry chunk.
entry=$(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' "$dist/index.html" | head -1 || true)
if [ -z "$entry" ]; then
  echo "::error::no assets/index-*.js in $dist/index.html — was the web bundle built here?"
  exit 1
fi
echo "== built entry chunk: $entry"

for attempt in 1 2 3 4 5 6; do
  served=$(curl -fsS --max-time 20 -H 'Cache-Control: no-cache' \
    "https://$zone/index.html?release=${GITHUB_RUN_ID:-local}-$attempt" || true)
  case "$served" in
    *"$entry"*)
      echo "  the edge serves $entry"
      curl -fsS --max-time 20 -o /dev/null "https://$zone/$entry"
      echo "  and $entry is fetchable"
      exit 0
      ;;
  esac
  echo "  attempt $attempt: index.html does not name $entry yet; waiting 20s"
  sleep 20
done

echo "::error::https://$zone/ still does not serve $entry"
echo "$served" | grep -o 'assets/index-[A-Za-z0-9_-]*\.js' | head -1 || true
exit 1

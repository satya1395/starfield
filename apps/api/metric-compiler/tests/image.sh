#!/bin/sh
# Checks the metric compiler inside the API image, started exactly as the API starts it:
#   docker build -f apps/api/Dockerfile -t starfield-api . && apps/api/metric-compiler/tests/image.sh starfield-api
set -eu
image=$1
here=$(cd "$(dirname "$0")" && pwd)

# 1. It compiles.
node -e '
  const manifest = require("node:fs").readFileSync(process.argv[1], "utf8");
  const request = { metrics: ["gross_sales"], grain: "month", dimensions: ["status"] };
  console.log(JSON.stringify({ key: "a", dialect: "snowflake", manifest, request }));
' "$here/semantic_manifest.json" |
  docker run --rm -i "$image" sh -c '$METRIC_COMPILER' | tee /dev/stderr |
  grep -q '"ok": {"sql": "SELECT.*analytics.marts.orders'

# 2. It runs as its own user, which cannot read the API process's environment. A stdin that never
#    closes holds it open; busybox cuts user names to eight letters.
docker run --rm "$image" sh -c '
  (sleep 30 | $METRIC_COMPILER >/dev/null) &
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    pid=$(ps -o pid,user,args | awk "\$2 ~ /^metricf/ { print \$1; exit }")
    [ -n "$pid" ] && break
    sleep 1
  done
  [ -n "$pid" ] || { echo "the compiler did not start as metricflow"; exit 1; }
  [ "$(stat -c %u "/proc/$pid")" != "$(id -u)" ] || { echo "it shares the API user"; exit 1; }
'

# 3. The API user may run that command as metricflow, and no other.
if docker run --rm "$image" doas -n -u metricflow /bin/sh -c id 2>/dev/null; then
  echo "doas allows more than the compiler"; exit 1
fi
if docker run --rm "$image" doas -n /bin/sh -c id 2>/dev/null; then
  echo "doas allows root"; exit 1
fi
echo "ok: compiles, as its own user, with nothing else allowed"

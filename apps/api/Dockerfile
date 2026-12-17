# Build context is the repository root:  docker build -f apps/api/Dockerfile .
# What the API runs on. Python is for the metric compiler, and `doas` lets the API start it as
# another user; both stages below share this layer, so they get the same Python.
FROM node:22-alpine AS base
RUN apk add --no-cache python3 doas

# dbt's MetricFlow, from wheels alone, compiled to bytecode: its user cannot write a cache later.
FROM base AS metricflow
COPY --from=ghcr.io/astral-sh/uv:0.12.8 /uv /usr/local/bin/uv
ENV UV_PROJECT_ENVIRONMENT=/opt/metricflow UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy \
  UV_PYTHON_DOWNLOADS=never
WORKDIR /src
COPY apps/api/metric-compiler/pyproject.toml apps/api/metric-compiler/uv.lock ./
RUN uv sync --frozen --no-dev --no-build

FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo
# Manifests first so the dependency layer caches across source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/fixtures/package.json packages/fixtures/
COPY packages/ui/package.json packages/ui/
COPY infra/cdk/package.json infra/cdk/
RUN pnpm install --frozen-lockfile --filter @starfield/api...
COPY packages ./packages
COPY apps/api ./apps/api
# Bundles the API and its workspace packages into one file (dist/server.cjs).
RUN pnpm --filter @starfield/api build

FROM base
# The compiler parses files and requests from outside, so it runs as a user that cannot read the
# API's environment. The API may run this one command as that user, and nothing else.
RUN adduser -S -D -H metricflow \
 && mkdir -p /etc/doas.d \
 && echo 'permit nopass node as metricflow cmd /opt/metricflow/bin/python args -I /app/metric-compiler/compiler.py' \
    > /etc/doas.d/metricflow.conf \
 && chmod 0400 /etc/doas.d/metricflow.conf \
 && doas -C /etc/doas.d/metricflow.conf
ENV NODE_ENV=production API_PORT=8787 ARTIFACTS_DIR=/tmp/artifacts \
  METRIC_COMPILER="/usr/bin/doas -u metricflow /opt/metricflow/bin/python -I /app/metric-compiler/compiler.py"
WORKDIR /app
COPY --from=metricflow /opt/metricflow /opt/metricflow
COPY apps/api/metric-compiler/compiler.py ./metric-compiler/compiler.py
COPY --from=build /repo/apps/api/dist/server.cjs /repo/apps/api/dist/server.cjs.map ./
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:8787/api/health || exit 1
CMD ["node", "--enable-source-maps", "server.cjs"]

# Build context is the repository root:  docker build -f apps/api/Dockerfile .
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

FROM node:22-alpine
ENV NODE_ENV=production API_PORT=8787 ARTIFACTS_DIR=/tmp/artifacts
WORKDIR /app
COPY --from=build /repo/apps/api/dist/server.cjs /repo/apps/api/dist/server.cjs.map ./
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:8787/api/health || exit 1
CMD ["node", "--enable-source-maps", "server.cjs"]

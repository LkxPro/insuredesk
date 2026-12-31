FROM node:24.19.0-alpine AS base

# Optional registry/engine mirrors. Default to official sources (so GitHub CI
# stays global); override for mainland-China / restricted networks, e.g.:
#   docker build \
#     --build-arg NPM_REGISTRY=https://registry.npmmirror.com \
#     --build-arg PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma \
#     -f apps/api/Dockerfile -t insuredesk-api .
# See docs/deployment.md → "Building behind a restricted network". Declared once
# here; both derived stages inherit the resulting ENV/files, so build-args reach
# whichever stage the build targets.
ARG NPM_REGISTRY=https://registry.npmjs.org
ARG PRISMA_ENGINES_MIRROR=https://binaries.prisma.sh

# Prisma's query engine needs openssl on Alpine (musl) at generate + runtime.
RUN apk add --no-cache openssl
# pnpm via corepack, pinned to the repo's packageManager field.
RUN corepack enable

# Skip Prisma's telemetry/version-check network call; point its engine
# downloader at the chosen mirror (this env is honored by Prisma directly).
ENV CHECKPOINT_DISABLE=1
ENV PRISMA_ENGINES_MIRROR=$PRISMA_ENGINES_MIRROR

# Retry wrapper: the Prisma engine CDN and npm registry drop connections under
# load; retry network-heavy steps rather than fail the build on one dropped
# packet. Usage: `retry <cmd> <args...>`.
RUN printf '#!/bin/sh\nn=0\nuntil "$@"; do\n  n=$((n+1))\n  [ "$n" -ge 8 ] && echo "failed after $n attempts: $*" && exit 1\n  echo "retry $n: $*"\n  sleep 5\ndone\n' > /usr/local/bin/retry \
    && chmod +x /usr/local/bin/retry

WORKDIR /app

# Point pnpm at the chosen npm registry via a project .npmrc — reliably honored
# (unlike npm_config_registry env or `npm config set`, which write to a path
# pnpm-under-corepack doesn't read). Lockfile v9 pins integrity only, so tarball
# URLs are rebuilt from this registry.
RUN echo "registry=$NPM_REGISTRY" > /app/.npmrc

FROM base AS build

# Manifests + lockfile first so the install layer caches across source edits.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/shared/package.json ./packages/shared/
# install 的 postinstall 要跑 prisma generate，schema 必须提前在场；
# 生成物落在 src/generated，.dockerignore 把它挡在构建上下文外，只能在镜像内生成。
COPY apps/api/prisma/schema.prisma ./apps/api/prisma/schema.prisma
COPY apps/api/prisma.config.ts ./apps/api/

RUN retry pnpm install --frozen-lockfile

# Sources (node_modules, dist, .env, tests excluded via .dockerignore).
COPY apps/api ./apps/api
COPY apps/web ./apps/web
COPY packages/shared ./packages/shared
# The web build inlines changelog yaml + screenshots via import.meta.glob;
# a missing dir makes the glob silently empty, so this COPY is load-bearing.
COPY changelog ./changelog

ARG APP_VERSION=dev
RUN VITE_APP_VERSION=$APP_VERSION pnpm --filter @insuredesk/web run build

FROM base AS runtime
RUN apk add --no-cache poppler-utils poppler-data font-noto-cjk python3 py3-pillow tesseract-ocr tesseract-ocr-data-chi_sim tesseract-ocr-data-eng

ENV NODE_ENV=production

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/shared/package.json ./packages/shared/
# 同 build 阶段：postinstall 的 prisma generate 需要 schema 提前在场。
COPY apps/api/prisma/schema.prisma ./apps/api/prisma/schema.prisma
COPY apps/api/prisma.config.ts ./apps/api/
RUN retry pnpm install --prod --frozen-lockfile --filter "@insuredesk/api..."

COPY apps/api/src ./apps/api/src
COPY apps/api/prisma ./apps/api/prisma
COPY apps/api/tsconfig.json apps/api/prisma.config.ts apps/api/docker-entrypoint.sh ./apps/api/
COPY docs/退费异常类工单/workorder-api.openapi.yaml ./docs/退费异常类工单/
COPY packages/shared/src ./packages/shared/src
COPY packages/shared/tsconfig.json ./packages/shared/

COPY --from=build /app/apps/web/dist ./apps/web/dist

# Server config. HOST 0.0.0.0 so it's reachable inside the container network;
# the compose file binds it to 127.0.0.1 on the host. WEB_DIST_PATH points the
# static server (src/server.ts) at the bundle.
ENV HOST=0.0.0.0
ENV PORT=3000
ENV WEB_DIST_PATH=/app/apps/web/dist
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
EXPOSE 3000

# Scripts assume cwd = apps/api (relative .env load, Prisma schema path).
WORKDIR /app/apps/api
CMD ["./docker-entrypoint.sh"]

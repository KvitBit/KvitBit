# syntax=docker/dockerfile:1.7

ARG BUN_VERSION=1.4.2

# -----------------------------------------------------------------------------
# Stage 1: Full workspace dependencies + optional static builds (web & mobile)
# -----------------------------------------------------------------------------
FROM oven/bun:${BUN_VERSION}-debian AS builder

WORKDIR /app

# Copy dependency inputs first so source edits reuse the install layer.
COPY package.json bun.lock ./
COPY patches ./patches
COPY packages/adapters/package.json ./packages/adapters/package.json
COPY packages/api-contract/package.json ./packages/api-contract/package.json
COPY packages/brand/package.json ./packages/brand/package.json
COPY packages/cli/package.json ./packages/cli/package.json
COPY packages/config-contract/package.json ./packages/config-contract/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/domain/package.json ./packages/domain/package.json
COPY packages/effect-ui-jsx/package.json ./packages/effect-ui-jsx/package.json
COPY packages/local-adapters/package.json ./packages/local-adapters/package.json
COPY packages/theme/package.json ./packages/theme/package.json
COPY packages/ui-port/package.json ./packages/ui-port/package.json
COPY apps/edge-worker/package.json ./apps/edge-worker/package.json
COPY apps/mail-forwarder/package.json ./apps/mail-forwarder/package.json
COPY apps/mobile/package.json ./apps/mobile/package.json
COPY apps/server/package.json ./apps/server/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY infra/alchemy/package.json ./infra/alchemy/package.json

RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

COPY tsconfig.base.json tsconfig.effect.json turbo.json ./
COPY assets ./assets
COPY packages ./packages
COPY apps ./apps

ARG TURBO_API=""
ARG TURBO_TEAM=""

RUN --mount=type=cache,target=/app/.turbo/cache \
    --mount=type=secret,id=turbo_token,required=false \
    set -eu; \
    if [ -s /run/secrets/turbo_token ]; then \
      export TURBO_TOKEN="$(cat /run/secrets/turbo_token)"; \
    fi; \
    export EXPO_NO_TELEMETRY=1; \
    mkdir -p /app/public/web /app/public/web-ssr /app/public/app; \
    bunx --no-install turbo run build --filter=@kvitbit/web --filter=@kvitbit/mobile; \
    cp -R apps/web/dist/. /app/public/web/; \
    cp -R apps/web/dist-ssr/. /app/public/web-ssr/; \
    cp -R apps/mobile/dist/. /app/public/app/

# -----------------------------------------------------------------------------
# Stage 2: Clean production-only dependencies (fresh stage so devDeps are absent)
# -----------------------------------------------------------------------------
FROM oven/bun:${BUN_VERSION}-debian AS prod-deps

WORKDIR /app

COPY package.json bun.lock ./
COPY patches ./patches
COPY packages/adapters/package.json ./packages/adapters/package.json
COPY packages/api-contract/package.json ./packages/api-contract/package.json
COPY packages/brand/package.json ./packages/brand/package.json
COPY packages/cli/package.json ./packages/cli/package.json
COPY packages/config-contract/package.json ./packages/config-contract/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/domain/package.json ./packages/domain/package.json
COPY packages/effect-ui-jsx/package.json ./packages/effect-ui-jsx/package.json
COPY packages/local-adapters/package.json ./packages/local-adapters/package.json
COPY packages/theme/package.json ./packages/theme/package.json
COPY packages/ui-port/package.json ./packages/ui-port/package.json
COPY apps/edge-worker/package.json ./apps/edge-worker/package.json
COPY apps/mail-forwarder/package.json ./apps/mail-forwarder/package.json
COPY apps/mobile/package.json ./apps/mobile/package.json
COPY apps/server/package.json ./apps/server/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY infra/alchemy/package.json ./infra/alchemy/package.json

RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production

COPY packages ./packages
COPY apps ./apps

# -----------------------------------------------------------------------------
# Stage 3: Hardened Debian runtime with Bun, Chromium, Czech PDF fonts, and tini
# -----------------------------------------------------------------------------
FROM oven/bun:${BUN_VERSION}-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
       ca-certificates \
       chromium \
       fonts-dejavu-core \
       fonts-liberation \
       tini \
  && rm -rf /var/lib/apt/lists/*

RUN groupadd --gid 10001 kvitbit \
  && useradd --uid 10001 --gid 10001 --home-dir /var/lib/kvitbit --shell /usr/sbin/nologin kvitbit \
  && install -d -o 10001 -g 10001 -m 0750 /var/lib/kvitbit /var/lib/kvitbit/blobs /var/lib/kvitbit/mobile

WORKDIR /app

COPY --from=prod-deps --chown=10001:10001 /app/node_modules ./node_modules
COPY --from=prod-deps --chown=10001:10001 /app/package.json ./package.json
COPY --from=prod-deps --chown=10001:10001 /app/bun.lock ./bun.lock
COPY --from=prod-deps --chown=10001:10001 /app/packages ./packages
COPY --from=prod-deps --chown=10001:10001 /app/apps ./apps
COPY --from=builder --chown=10001:10001 /app/public ./public
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/kvitbit
COPY docker/database-target.sh /usr/local/bin/database-target.sh

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    KVITBIT_RUNNER_MODE=single \
    KVITBIT_BLOB_DIR=/var/lib/kvitbit/blobs \
    KVITBIT_BLOB_BUCKET="" \
    KVITBIT_GCS_PROJECT="" \
    KVITBIT_WEB_DIR=/app/public/web \
    KVITBIT_PWA_DIR=/app/public/app \
    KVITBIT_CHROMIUM_PATH=/usr/bin/chromium \
    CHROMIUM_PATH=/usr/bin/chromium \
    KVITBIT_TRUSTED_PROXY_HOPS=0 \
    KVITBIT_SHARE_KEY_VERSION=1 \
    KVITBIT_MOBILE_STORAGE_BUCKET="" \
    KVITBIT_MOBILE_STORAGE_DIR=/var/lib/kvitbit/mobile \
    KVITBIT_ANDROID_ASSETLINKS_SHA256=""

USER 10001:10001

EXPOSE 8080 34431

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["/usr/local/bin/kvitbit", "healthcheck"]

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/kvitbit"]
CMD ["server"]

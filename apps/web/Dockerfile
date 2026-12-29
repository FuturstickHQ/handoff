# syntax=docker/dockerfile:1.7
# Build from the repository root:
#   docker build -f apps/web/Dockerfile -t fosi-drop-web .

FROM node:22-alpine AS build
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    npm_config_store_dir=/pnpm/store \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo

# Install workspace dependencies first so Docker layer caching survives source edits.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/signaling/package.json apps/signaling/
COPY apps/web/package.json apps/web/
COPY packages/protocol/package.json packages/protocol/
COPY packages/shared/package.json packages/shared/
COPY packages/transfer-engine/package.json packages/transfer-engine/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @fosi-drop/web...

COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps/web ./apps/web

# Optional build-time override for hosting signaling on a separate origin.
# Leave empty for the bundled same-origin deployment (Caddy proxies /api and /socket.io).
ARG VITE_SIGNALING_URL=
ENV VITE_SIGNALING_URL=${VITE_SIGNALING_URL}

RUN pnpm --filter @fosi-drop/protocol build \
 && pnpm --filter @fosi-drop/shared build \
 && pnpm --filter @fosi-drop/transfer-engine build \
 && pnpm --filter @fosi-drop/web build

FROM caddy:2.11-alpine AS runtime
COPY --from=build /repo/apps/web/dist /srv
COPY infra/reverse-proxy /etc/caddy
EXPOSE 80 443 443/udp
# Caddy keeps certificates and state in /data and /config; mount volumes there.
# The image's default command runs `caddy run --config /etc/caddy/Caddyfile`.

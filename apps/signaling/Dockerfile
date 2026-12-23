# syntax=docker/dockerfile:1.7
# Build from the repository root:
#   docker build -f apps/signaling/Dockerfile -t fosi-drop-signaling .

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
    pnpm install --frozen-lockfile --filter @fosi-drop/signaling...

COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps/signaling ./apps/signaling

RUN pnpm --filter @fosi-drop/protocol build \
 && pnpm --filter @fosi-drop/shared build \
 && pnpm --filter @fosi-drop/signaling build

# Self-contained production bundle: dist/ plus production node_modules/.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @fosi-drop/signaling deploy --prod /out

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "dist/index.js"]

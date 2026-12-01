# syntax=docker/dockerfile:1.7

# Varian HMIS ships one image for every node role. The same image serves
# `next start`, the drizzle migrations, the seed, the sync worker and the
# backup job, so the runtime stage keeps the full dependency tree (drizzle-kit,
# tsx and typescript are devDependencies but are required at container start).
#
# Build:   docker build -t varian-hmis .
# Run:     docker compose -f deploy/docker-compose.hq.yml up -d

FROM node:22-bookworm-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

# ---------------------------------------------------------------- dependencies
FROM base AS deps
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund

# --------------------------------------------------------------------- build
FROM deps AS build
COPY . .

# `next build` imports every route module to collect its config, and
# src/server/env.ts refuses to load without DATABASE_URL. These placeholders
# are never used to reach a database; real values are injected at runtime.
ENV NODE_ENV=production \
    APP_MODE=cloud \
    DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build \
    BETTER_AUTH_URL=http://localhost:3000 \
    BETTER_AUTH_SECRET=build-time-placeholder-not-a-real-secret

RUN npm run build

# ------------------------------------------------------------------- runtime
FROM base AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN groupadd --system --gid 1001 nodejs \
    && useradd --system --uid 1001 --gid nodejs --create-home nextjs

COPY --from=deps  --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=build --chown=nextjs:nodejs /app/.next        ./.next

# Config and assets the server and the tsx scripts read at runtime.
COPY --chown=nextjs:nodejs package.json package-lock.json next.config.ts tsconfig.json drizzle.config.ts ./
COPY --chown=nextjs:nodejs public    ./public
COPY --chown=nextjs:nodejs drizzle   ./drizzle
COPY --chown=nextjs:nodejs data      ./data
COPY --chown=nextjs:nodejs scripts   ./scripts
COPY --chown=nextjs:nodejs src       ./src

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "start"]

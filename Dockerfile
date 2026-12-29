FROM node:20-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

FROM base AS deps
COPY package.json package-lock.json* ./
COPY prisma ./prisma
RUN npm install --no-audit --no-fund

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate
# `npm run build` chains next build + esbuild worker bundle → /app/dist-worker/index.js.
RUN npm run build

FROM base AS runner
ENV NODE_ENV=production
ENV PORT=3000
RUN groupadd --system --gid 1001 app && useradd --system --uid 1001 --gid app app

# Runtime modules shared by both web and worker. Keep the full tree so the
# worker can require @eneris/push-receiver and @prisma/client, and so the
# web entry can reach prisma CLI for `db push` on boot.
COPY --from=deps    --chown=app:app /app/node_modules          ./node_modules
# Prisma client generated during build goes on top of the base node_modules.
COPY --from=builder --chown=app:app /app/node_modules/.prisma  ./node_modules/.prisma
COPY --from=builder --chown=app:app /app/node_modules/@prisma  ./node_modules/@prisma

# Web runtime: Next.js standalone output + static + public.
COPY --from=builder --chown=app:app /app/public                ./public
COPY --from=builder --chown=app:app /app/.next/standalone      ./
COPY --from=builder --chown=app:app /app/.next/static          ./.next/static

# Prisma schema is needed by `prisma db push` on web boot, and by Prisma
# Client runtime engine resolution for both services.
COPY --from=builder --chown=app:app /app/prisma                ./prisma

# Pre-compiled worker bundle (esbuild CJS, external @prisma/client +
# @eneris/push-receiver). One file; no tsx at runtime.
COPY --from=builder --chown=app:app /app/dist-worker           ./dist-worker

COPY --from=builder --chown=app:app /app/package.json          ./package.json

USER app
EXPOSE 3000

# Service mode is picked by START_CMD:
#   (unset)  → web:    prisma db push + next start
#   worker   → worker: node dist-worker/index.js, no prisma push
#   <other>  → raw shell command, executed verbatim (escape hatch)
#
# Expected Railway setup: one service leaves START_CMD empty (web), a
# second service (same image) sets START_CMD=worker.
CMD ["sh", "-c", "case \"${START_CMD:-}\" in \"\") exec sh -c 'node node_modules/prisma/build/index.js db push --skip-generate --accept-data-loss && exec node server.js' ;; worker) exec node dist-worker/index.js ;; *) echo \"unknown START_CMD: '$START_CMD' (expected empty or 'worker')\" >&2; exit 1 ;; esac"]

# One image for both backend processes:
#   API     -> node dist/server.js        (the default command)
#   worker  -> node dist/worker-entry.js  (set in docker-compose.prod.yml)
# Secrets are never baked in: .dockerignore excludes .env; values come from the environment at runtime.

# ── Build stage: install, generate the Prisma client, compile TypeScript ─────────────────────────
FROM node:22-bookworm-slim AS build
WORKDIR /app
# Prisma's query engine links against OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

# Dependencies first, so this layer is cached until package*.json changes.
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci

COPY . .
# The Prisma client is generated for this exact OS/OpenSSL, the same as the runtime stage below.
RUN npx prisma generate && npm run build

# ── Runtime stage ─────────────────────────────────────────────────────────────────────────────────
FROM node:22-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production

# node_modules keeps the dev tools on purpose: `prisma migrate deploy` (prisma CLI) and the helper
# scripts (`npm run seed:senders`, `reindex`, ... run with tsx) are run inside this image on the server.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/src ./src
COPY --from=build /app/package.json /app/tsconfig.json ./

# Don't run as root inside the container.
USER node
EXPOSE 4000
CMD ["node", "dist/server.js"]

# The public entry point: Caddy serves the built React app and proxies API paths to the api container.
# Caddy also gets and renews the HTTPS certificate for $DOMAIN automatically (Let's Encrypt).
# Build context: the repository root (see docker-compose.prod.yml).

# ── Build the React app ───────────────────────────────────────────────────────────────────────────
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# Baked in at build time (Vite replaces import.meta.env.VITE_API_URL in the bundle).
# Same origin as the site, e.g. https://yourdomain.com, because Caddy routes /api and /auth to the API.
ARG VITE_API_URL
ENV VITE_API_URL=${VITE_API_URL}
RUN npm run build

# ── Serve with Caddy ──────────────────────────────────────────────────────────────────────────────
FROM caddy:2-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv/frontend

#!/usr/bin/env bash
# Deploy or update on the server, from the repository root:   ./deploy/deploy.sh
# Safe to run again for every update: builds, applies new migrations, restarts with zero lost emails
# (workers finish in-flight sends on SIGTERM; delayed jobs wait in Redis).
set -euo pipefail
cd "$(dirname "$0")/.."

COMPOSE=(docker compose -f docker-compose.prod.yml --env-file deploy/.env.prod)

if [[ ! -f deploy/.env.prod ]]; then
  echo "Missing deploy/.env.prod: copy deploy/env.prod.example and fill it in." >&2
  exit 1
fi

echo "==> Pull latest code"
git pull --ff-only

echo "==> Build images"
"${COMPOSE[@]}" build

echo "==> Start databases"
"${COMPOSE[@]}" up -d --wait postgres redis elasticsearch

echo "==> Apply database migrations (incl. the email version trigger)"
"${COMPOSE[@]}" run --rm --no-deps api npx prisma migrate deploy

echo "==> Start / restart the app"
"${COMPOSE[@]}" up -d --wait

echo "==> Status"
"${COMPOSE[@]}" ps
echo
echo "Done. Check: https://$(grep -E '^DOMAIN=' deploy/.env.prod | cut -d= -f2)/health"
echo "First deploy only: create senders with"
echo "  ${COMPOSE[*]} run --rm api npm run seed:senders -- 3"

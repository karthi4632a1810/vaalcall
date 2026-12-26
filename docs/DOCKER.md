# Docker

Files: `docker-compose.yml` (production), `docker-compose.dev.yml` (overrides below),
`env.example.txt` (rename to `.env`), per-service Dockerfiles (multi-stage, non-root),
`infrastructure/` configs.

```
cp env.example.txt .env   # fill secrets first!
docker compose -f docker-compose.yml up -d --build
docker compose -f docker-compose.yml -f docker-compose.dev.yml up   # local dev overrides
```

## Services
frontend · backend · postgres · redis · livekit · coturn · nginx · prometheus · grafana · loki

- Multi-stage builds; backend/frontend containers run as non-root users.
- Healthchecks on postgres/redis/backend/livekit; `restart: unless-stopped`; resource limits
  on app containers; persistent volumes (`pgdata`, `redisdata`, …).
- Networks: `private` (internal: DB/Redis/metrics) and `media` (LiveKit/Coturn relay ports).
- Graceful shutdown: Fastify `app.close()` + Prisma/Redis disconnect on SIGINT/SIGTERM.
- Migrations: run `npx prisma migrate deploy` as a release step before starting backend
  containers (or a one-off `docker compose run --rm backend npx prisma migrate deploy`).

## Dev overrides (`docker-compose.dev.yml`)
Publish postgres/redis/livekit ports to localhost, mount backend `src` with `tsx watch`,
set `NODE_ENV=development`, relax TURN credential templating. Create it from the prod file:

```yaml
services:
  backend:
    environment: { NODE_ENV: development }
    volumes: ["./backend/src:/app/src"]
    command: ["npm", "run", "dev"]
  postgres: { ports: ["5432:5432"] }
  redis:    { ports: ["6379:6379"] }
```

## Coturn credential templating
`turnserver.conf` contains `__TURN_USERNAME__/__TURN_CREDENTIAL__` placeholders — render it
from `.env` before first start: `sed -e "s/__TURN_USERNAME__/$TURN_USERNAME/" -e "s/__TURN_CREDENTIAL__/$TURN_CREDENTIAL/" infrastructure/coturn/turnserver.conf > /tmp/turnserver.conf`
(or switch to TURN REST credentials; see WEBRTC.md). Never bake secrets into images.

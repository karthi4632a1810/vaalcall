# Deployment (Linux)

## 1. Host prep
- Ubuntu/Debian host, Docker Engine + Compose v2, ≥2 CPU / 4 GB RAM for small deployments.
- DNS: `calls.example.com` → host. Open firewall: **80, 443** (nginx), **7881/tcp** +
  **50000–60000/udp** (LiveKit media), **3478/udp+tcp, 5349/tcp, 49152–65535/udp** (Coturn).
  Keep 5432/6379/9090/3100 closed to the internet (compose keeps them internal).
-⚠ WebRTC media does **not** go through the HTTP proxy — those UDP/TCP ranges must reach
  the host directly, and LiveKit/Coturn need the host's public IP (`use_external_ip`).

## 2. Configure
```
cp src/production/env.example.txt .env   # rename! fill every secret
openssl rand -hex 32                     # JWT / postgres / grafana secrets
npx web-push generate-vapid-keys         # VAPID pair
# LiveKit: LIVEKIT_API_KEY (any id) + openssl rand -hex 32 for the secret
```
Set `CORS_ORIGINS`, `PUBLIC_*` URLs to your domain. Render the Coturn config (DOCKER.md).

## 3. TLS
```
certbot certonly --standalone -d calls.example.com   # or DNS-01
```
Mount certs into nginx per `infrastructure/nginx/nginx.conf` paths.

## 4. Start + migrate
```
docker compose -f src/production/docker-compose.yml up -d --build
docker compose -f src/production/docker-compose.yml run --rm backend npx prisma migrate deploy
docker compose -f src/production/docker-compose.yml ps     # all healthy?
curl https://calls.example.com/health                      # via nginx? api path: /api health is at backend root — check /health on 4000 internally
```

## 5. Verify end-to-end
Two browsers (different networks if possible): register two `name@vaal` accounts, call
voice → accept; video; screen share; close one tab mid-call → push/pending behaviour;
expired invite (wait >30 s) → MISSED in history.

## 6. Backups & restore
- Nightly: `docker compose exec postgres pg_dump -U vaal vaalcall | gzip > backup-$(date +%F).sql.gz`
  (plus Redis RDB/AOF volumes and Grafana dashboards export).
- Restore: stop backend, `gunzip -c backup.sql.gz | psql …`, restart, run migrations.
- Rollback: keep previous images tagged; config is env-driven, so redeploying the old
  image with the old `.env` is the rollback. DB rollbacks need the pre-deploy dump.

## 7. Updates
`git pull && docker compose build && docker compose run --rm backend npx prisma migrate deploy && docker compose up -d`
Watch `/health`, Grafana (active calls, error rate) for 15 minutes post-deploy.

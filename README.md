# vaalcall

Self-hosted voice and video calling platform built with Fastify, Prisma/PostgreSQL, Redis, LiveKit SFU, Coturn, React + Vite, and Nginx (with Prometheus, Grafana, and Loki monitoring).

## Features

- User authentication with `@vaal` handles (Argon2id passwords, JWT access tokens, rotating refresh cookies; first user becomes `SUPER_ADMIN`)
- Real-time presence, contacts directory, user search, and block list
- 1-to-1 and group voice/video calls with WebSocket signaling and LiveKit SFU
- Screen sharing and audio/video/speaker device switching
- Live Web Audio equalizer visuals and voice-reactive avatar rings
- Live captions with English (`en-IN`, `en-US`) and Tamil (`ta-IN`) support over LiveKit data channels
- Bottom-right active-call recovery popup (`Return to call` / `End call`)
- Call history and admin dashboard (stats, user suspend/reactivate, audit logs, system config)

## Quick Start (Local Docker — `1099` Port Series)

1. Copy `env.example.txt` to `.env` and fill in generated secrets (Postgres, JWT, LiveKit, TURN, VAPID, Grafana).
2. Create `infrastructure/local/turnserver.conf` from `infrastructure/coturn/turnserver.conf` with your TURN credentials, and generate a local self-signed TLS cert in `infrastructure/local/certs/{cert,key}.pem` (with SANs for `localhost`, `127.0.0.1`, and your LAN IP) if accessing from LAN devices over HTTPS.
3. Start the stack and push the Prisma schema:

```bash
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
```

| Service | Host Port |
| --- | --- |
| Nginx (HTTP / HTTPS) | `1099` / `1499` |
| Backend API | `2099` |
| Frontend (direct) | `3099` |
| PostgreSQL | `4099` |
| Redis | `5099` |
| Grafana | `6099` |
| LiveKit (signaling / RTC TCP / UDP) | `7099` / `7199` / `52000-52050` |
| Prometheus | `8099` |
| Loki | `9099` |
| Coturn (STUN/TURN / UDP relay) | `3499` / `49200-49250` |

See `docs/` for architecture, API, WebSocket, WebRTC, deployment, and troubleshooting documentation.

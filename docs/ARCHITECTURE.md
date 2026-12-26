# Architecture

## Overview

```
Browser (React + LiveKit client / PWA)
   |  HTTPS REST            |  WSS signaling        |  WebRTC media (DTLS-SRTP)
   v                        v                       v
Nginx --> Fastify API <--> Redis (presence, locks, pub/sub)
              |  \-------> PostgreSQL (Prisma)  [users, calls, history, audit]
              |  mints short-lived LiveKit tokens (secret server-side only)
              v
        LiveKit SFU  <--- Coturn STUN/TURN for restrictive NATs
```

Media never traverses the API or WebSocket. The backend is authoritative for call
state; clients request transitions and render what the server confirms.

## Repo layout (production form)

- `apps/web` (target) / `frontend/` here: React + Vite + Tailwind + LiveKit React SDK, PWA.
- `backend/`: Fastify modules — `auth.ts` (Argon2id, JWT access + rotating refresh cookies),
  `calls.ts` (state machine, LiveKit tokens, Web Push, signaling hub), `db.ts`
  (Prisma/Redis/presence), `index.ts` (REST + admin + metrics + WS).
- `packages/shared-types`, `packages/validation`, `packages/constants` (target monorepo).
- `infrastructure/`: nginx, LiveKit, Coturn, monitoring configs in this folder.

## Key decisions

- **LiveKit SFU** for 1-to-1 and group media (spec §7): participants only join rooms the
  backend authorized; tokens are short-lived (1 h) with publish/subscribe scoped to one room.
- **One live call per user** enforced with a Redis marker set inside a DB transaction
  (race-safe accept; see `transitionCall`).
- **Presence in Redis** with TTL heartbeats (spec §6/§12), never a Postgres boolean alone.
- **Web Push** only as a wake-up/alert path; a closed browser cannot hold a call (§10, NOTIFICATIONS.md).
- **Perchance form** (`src/app.js`): same domain model on the server-plugin runtime —
  durable `state` DB, authenticated sockets, native WebRTC mesh instead of an SFU.
  See `src/README.md` for the exact deltas and limits.

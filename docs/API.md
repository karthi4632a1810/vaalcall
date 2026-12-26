# API (`/api/v1`)

All bodies validated with Zod. Errors: `{ "error": string }` (+ `details` for 400s).
Auth: `Authorization: Bearer <access JWT, 15m>`; refresh via HttpOnly SameSite=Strict cookie
(path-scoped to `/api/v1/auth`, rotated on every use).

## Auth
- `POST /auth/register` — `{username, displayName, password, email?}` → `{accessToken, user}`. First user becomes SUPER_ADMIN. Rate-limited 5/min/IP.
- `POST /auth/login` — `{loginId, password}` → `{accessToken, user}`. Rate-limited 10/min/IP.
- `POST /auth/refresh` — rotates cookie session → `{accessToken}`.
- `POST /auth/logout` / `POST /auth/logout-all` — revoke session(s).
- `GET /auth/me` — current profile.

## Users / contacts / devices
- `GET /users/search?q=` (min 2 chars) · `GET /users/:id` · `GET /users/:id/presence`
- `GET|POST /contacts`, `DELETE /contacts/:id`
- `POST /users/:id/block`
- `GET /devices`, `DELETE /devices/:id`

## Calls
- `POST /calls` — `{type: VOICE|VIDEO, calleeId | roomId, idempotencyKey?}` → ringing call, or `{busy:true}`.
- `GET /calls`, `GET /calls/history`, `GET /calls/:id`
- `POST /calls/:id/accept|reject|cancel|end`
- `POST /calls/:id/token` — after accept: `{token, url, room, iceServers}` (LiveKit JWT, 1 h TTL).

Example — initiate + join media:
```
POST /api/v1/calls { "type":"VIDEO", "calleeId":"<uuid>", "idempotencyKey":"web-1717-abc" }
→ { call: { id, state:"RINGING", livekitRoom:"call-…", ringingExpiresAt } }
POST /api/v1/calls/<id>/accept
POST /api/v1/calls/<id>/token   → use with LiveKit Room.connect(url, token)
```

## Rooms (groups)
- `POST /rooms` `{name, memberIds?}` · `GET /rooms/:id`
- `POST /rooms/:id/invite` `{userId}` · `POST /rooms/:id/join` · `POST /rooms/:id/leave`

## Push
- `POST /push/subscribe` `{endpoint, keys:{p256dh, auth}}`
- `DELETE /push/subscriptions/:id` · `POST /push/test`

## Admin (ADMIN+ enforced server-side)
- `GET /admin/dashboard` · `GET /admin/users` · `PATCH /admin/users/:id/status` `{suspended}`
- `GET /admin/audit-logs` · `GET /admin/system`

## Health / metrics
- `GET /health` · `GET /metrics` (Prometheus; restrict to internal network).

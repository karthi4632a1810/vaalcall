# Security (spec §17)

## Implemented (production backend)
- **Passwords:** Argon2id (`argon2` package), never stored/transmitted in plaintext.
- **Sessions:** 15-minute JWT access tokens; opaque refresh tokens hashed at rest,
  rotated on every use, revocable per-device or globally (`logout-all`, suspend).
- **Cookies:** HttpOnly, Secure (prod), SameSite=Strict, path-scoped to `/api/v1/auth`;
  cookie-auth endpoints require POST + a custom header (CSRF defense-in-depth).
- **Rate limiting:** global + strict auth limits (register 5/min, login 10/min per IP);
  audit-logged failures.
- **Validation:** Zod on every request; Prisma parameterized queries (no SQL injection surface).
- **Headers:** Helmet + strict CSP in nginx; CORS allowlist from env (never `*` with credentials).
- **WebSocket:** JWT-authenticated first message; per-event participant checks server-side.
- **Authorization:** backend checks on every call/room/admin action (RBAC: SUPER_ADMIN/ADMIN/USER);
  LiveKit tokens minted only for verified participants, scoped to one room, 1 h TTL.
- **Blocking:** blocked pairs cannot call each other (checked at initiation, server-side).
- **Secrets:** env-only; server scripts that ship to browsers contain no credentials.
- **Logging:** structured JSON logs; no passwords/tokens/push keys/content ever logged.
- **Transport:** TLS everywhere; media DTLS-SRTP. **Not E2EE** — never marketed as such.

## Perchance form differences
Salted iterated SHA-256 (runtime has no Argon2), tokens hashed in durable state,
invite/presence logic identical in shape. Production must use the stack above.

## Abuse handling
Suspend accounts (revokes sessions), block users, raise rate limits, inspect `audit_logs`.
Rotate `JWT_ACCESS_SECRET`, LiveKit secret, TURN credential and VAPID private key on any
suspected compromise (VAPID rotation forces clients to re-subscribe).

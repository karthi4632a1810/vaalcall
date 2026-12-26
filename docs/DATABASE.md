# Database

PostgreSQL via Prisma (`backend/prisma/schema.prisma`). Migrations are generated with
`npx prisma migrate dev --name <change>` and applied in deployments with `prisma migrate deploy`.
Never edit applied migrations; add new ones.

## Tables (§11)

| Table | Purpose | Notable constraints |
|---|---|---|
| `users` | accounts | `username`, `loginId` unique; role enum; `presencePref` is a *preference* only |
| `user_sessions` | refresh sessions | `refreshTokenHash` unique (SHA-256 of opaque token); rotation revokes+reissues |
| `devices` | per-user browsers | unique `(userId, deviceKey)` |
| `contacts` / `blocked_users` | directory graph | unique owner+target pairs |
| `push_subscriptions` | Web Push endpoints | `endpoint` unique; pruned on 404/410 |
| `rooms` / `room_members` | group rooms | `livekitRoom` unique, unguessable (UUID-derived) |
| `calls` | call records/history | `idempotencyKey` unique; indexes on caller+time and state+expiry |
| `call_participants` | membership + join/leave times | composite PK |
| `call_events` | append-only state history | index `(callId, createdAt)` |
| `audit_logs` | admin/security audit | indexes on time and actor |
| `system_settings` | admin-editable config (JSONB) | key/value |

## Rules

- UUID PKs; TIMESTAMPTZ everywhere; JSONB only for metadata/detail blobs.
- Call history persists in `calls`; **no media or recordings are stored** (spec §11).
- Critical transitions (accept/end) run in Prisma transactions guarded by current state.
- Backups: nightly `pg_dump` + WAL archiving; restore drill documented in DEPLOYMENT.md.
- Passwords: Argon2id hashes only (`passwordHash`). Refresh tokens: hashes only.

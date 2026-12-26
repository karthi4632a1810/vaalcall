# Testing

## Automated (this repo)
- **Perchance form integration** (`scratch/vaal-test.js` in the editor workspace): two raw
  sockets exercise register/login/dup/wrong-password, search, contacts, initiate→ringing,
  idempotency, signal-before-accept rejection, accept→ACTIVE, busy callee, end→history,
  reject, cancel, group room+call, token rotation. 27 checks, all passing.
- **Production backend:** add Vitest suites mirroring the same scenarios against Fastify
  `inject()` + a test Postgres/Redis (testcontainers). Suggested files:
  `backend/test/auth.test.ts`, `calls.state-machine.test.ts`, `ws-signaling.test.ts`.

## Manual matrix (spec §21)
1. Both users online · 2. Different Wi-Fi · 3. Restrictive NAT (mobile hotspot) ·
4. TURN fallback (block direct UDP) · 5. Recipient backgrounded tab ·
6. Recipient browser closed → push → click → auth → pending call joins ·
7. Expired invitation (>30 s) → MISSED · 8. Simultaneous accept race →
exactly one wins (server transaction) · 9. Disconnect/reconnect mid-call ·
10. Camera/mic permission denied paths · 11. Blocked user calls → rejected server-side ·
12. Unauthorized room join by guessed ID → 403 · 13. Host mute/remove in group ·
14. Screen share + display audio (Chrome) · 15. Multi-device: second device rings,
accepting on one makes the other busy · 16. Logout-all revokes other devices.

## Browsers
Chrome, Edge, Firefox, Safari (desktop + mobile). Note Safari/Firefox display-audio limits,
iOS `setSinkId` absence, and autoplay policies for ringtone/notification sounds.

## Load (targeted, not fake numbers)
k6: sustained signaling (presence heartbeats + call setup/teardown) and REST read load;
LiveKit load-test tooling for media capacity. Record `vaal_active_calls`,
acceptance-rate and p95 setup latency before/after each change.

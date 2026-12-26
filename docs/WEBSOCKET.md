# WebSocket signaling (`/api/v1/ws`)

Authenticated socket (which handles call invitations, presence and control events —
**never media**). Connect, then first message:

```
→ { "type":"auth", "token":"<access JWT>" }
← { "type":"authed", "ts":…, "pendingCalls":[ …ringing calls for you… ] }
```

## Client → server
| Event | Payload | Notes |
|---|---|---|
| `device:heartbeat` | — | refreshes Redis presence (also automatic every 20 s) |
| `presence:update` | `{presence: online\|away\|busy\|dnd}` | broadcast to contacts |
| `call:signal` | `{callId, to, kind, data}` | relayed only between participants of ACCEPTED/ACTIVE calls |
| `ping` | — | heartbeat; replies `pong` |

## Server → client
Every event carries `eventId` (UUID) and `ts` (epoch ms):
`call:incoming`, `call:ringing`, `call:accepted`, `call:rejected`, `call:cancelled`,
`call:busy` (+`reason`), `call:timeout`, `call:ended`, `call:active`,
`presence:changed`, `room:invited`, `pong`, `authed`.

## Reliability
- Critical operations (initiate/accept/…) are REST RPCs with acknowledgements; the socket
  is for fan-out. Reconnect with capped exponential backoff + jitter, re-authenticate, then
  use `pendingCalls` from `authed` to resync (missed-event recovery, spec §9).
- Multi-instance: events publish through Redis pub/sub (`vaal:events`) with eventId dedupe.
- Close codes: 4401 unauthorized (do not loop), 1012 server restart (reconnect), 4429 back off.
- Heartbeat TTL is 45 s in Redis: a vanished browser becomes `offline` automatically.

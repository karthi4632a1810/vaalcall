# WebRTC / LiveKit

Production media uses **LiveKit SFU** (spec §7). The Perchance form uses native
`RTCPeerConnection` mesh — same controls, no SFU. This doc covers production.

## Flow
1. `POST /calls/:id/token` (after accept) → backend mints a 1 h LiveKit JWT:
   `roomJoin`, scoped to that call's room, `canPublish/canSubscribe/canPublishData` per role.
2. Client `Room.connect(url, token)`; local tracks publish with adaptive layers
   (LiveKit simulcast + Dynacast) tuned by `TrackPublishOptions`.
3. Screen share = second publish (`LocalTrackPublication` source SCREEN_SHARE_VIDEO,
   `contentHint: detail`); display audio publishes as a separate audio track where the
   browser captures it (`getDisplayMedia({audio:true})` — Chrome/Edge; Firefox video-only).

## Connectivity
- ICE servers returned by the token endpoint: STUN + Coturn TURN (UDP/TCP 3478, TLS 5349).
- Prefer TURN-REST short-lived credentials in real deployments (HMAC over expiry:username
  with the shared `TURN_CREDENTIAL` secret) instead of one static username/password.
- Firewall: open LiveKit UDP 50000–60000 + TCP 7881 and Coturn 3478/5349 + relay range.
  Media does **not** go through nginx (see DEPLOYMENT.md).
- `use_external_ip: true` in `livekit.yaml` unless you pin `node_ip` correctly behind NAT.

## Controls implemented client-side
Mute/unmute, camera on/off, camera/mic/speaker switching (`enumerateDevices` + `setSinkId`
where supported), screen share, active-speaker grid, connection quality
(`Participant.connectionQuality`, `Room` stats), auto-reconnect (LiveKit engine),
host mute/remove via LiveKit RPC + server authorization re-check.

## Security
DTLS-SRTP transport encryption. This is **not** end-to-end encryption — the SFU forwards
media. Do not claim E2EE without client-side key management (spec §17).

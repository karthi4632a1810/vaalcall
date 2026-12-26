# Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Calls ring but no media (both sides frozen/black) | UDP media ports blocked or LiveKit external IP wrong | Open 50000–60000/udp + 7881/tcp; set `use_external_ip`/`node_ip` in livekit.yaml; check TURN fallback in `chrome://webrtc-internals` |
| Works on Wi-Fi, fails on mobile data | Symmetric NAT, no TURN reachable | Verify Coturn 3478/5349 + relay range open; check TURN credentials; `turns:` needs valid TLS cert |
| Signaling connects, calls never ring | WS auth/Zod rejection; user in another call (one-call rule) | Check backend logs for 4401/409; presence shows busy |
| Push never arrives when browser closed | No/expired VAPID, OS battery saver, tab discarded | Regenerate VAPID + resubscribe; test OS notification settings; delivery is best-effort by design |
| Notification arrives but call already expired | 30 s invite window passed | Increase `INVITE_TIMEOUT_SEC`; normal if user was slow to click |
| Screen share has no audio | Browser (Firefox/Safari) can't capture display audio | Known platform limit — video still shares; works in Chrome/Edge |
| Camera/mic black or denied | Permissions, device in use, wrong device selected | Browser site settings; pick device in call screen; other app may hold the camera |
| Login loops / 401 after refresh | Cookie path/same-site mismatch behind proxy | Refresh cookie path is `/api/v1/auth`; ensure nginx preserves cookies and `PUBLIC_API_URL` matches the page origin |
| Admin endpoints 403 | Role not ADMIN+ | Promote via DB/first-user bootstrap; check `role` on the user |
| High CPU in backend | Presence sweep/pub-sub storms | Scale backend replicas (stateless; Redis bridges events); check `vaal_ws_connections` |

Perchance form specifics: if the preview says media permission denied, that's the embedding
browser blocking `getUserMedia` — open the saved generator page directly and allow mic/camera.

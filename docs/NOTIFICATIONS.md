# Notifications & closed-browser calls (Web Push)

## Honest model
A closed browser cannot answer a call or hold a microphone. What we *can* do: the backend
creates a pending invitation (default 30 s, `INVITE_TIMEOUT_SEC`), sends it over any live
WebSocket, and otherwise sends an **encrypted Web Push** that wakes the service worker to
show a notification. Clicking it opens the PWA, which re-authenticates, fetches pending
calls (`authed.pendingCalls`), verifies the invitation is still valid, and only then mints
a LiveKit token. Delivery is best-effort (OS/browser permitting) — never guaranteed.

## Setup
1. Generate VAPID keys: `npx web-push generate-vapid-keys` → `VAPID_PUBLIC_KEY/PRIVATE_KEY` in `.env`.
2. Frontend: `serviceWorker.register('/sw.js')`, `pushManager.subscribe({userVisibleOnly:true, applicationServerKey})`.
3. `POST /api/v1/push/subscribe {endpoint, keys}`. One row per endpoint; multi-device OK.
4. Backend `sendPushToUser()` prunes endpoints that return 404/410.

## Payload rules
Notifications contain only `{title, body, callId, url}` — **never tokens or secrets**.
`tag` collapses repeats per call. `requireInteraction: true` for incoming calls.

## Service worker (`frontend/public/sw.js` in the target app; `src/sw.js` in the Perchance form)
- `push` → `showNotification`
- `notificationclick` → focus existing client + navigate to `/?incoming=<callId>`, else `openWindow`
- `skipWaiting` + `clients.claim` on install/activate; serve `sw.js` with `Cache-Control: no-cache`.

## Perchance deployment difference
The generator runtime cannot send VAPID push (no keys/web-push on the server), so the
shipped app stores subscriptions via RPC scaffolding and shows local notifications while a
tab is open/backgrounded. Closed-browser delivery requires this production backend.

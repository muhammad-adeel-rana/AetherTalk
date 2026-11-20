# AetherTalk

Secure phone-number messaging with a **hybrid architecture**: a TypeScript server provides identity, a
public-key directory and store-and-forward delivery (acks, delivered/read receipts, offline queue), while
WebRTC (PeerJS) provides a direct peer-to-peer fast path and file transfer when both people are online.

```
client/   React + Vite + Tailwind. IndexedDB (Dexie) storage, outbox, relay socket, WebRTC.
server/   Express 5 + ws + Postgres (layered MVC). REST API, WebSocket relay, PeerJS signaling.
```

## Run (development)
```bash
# 1) server  (private Postgres on :5433, API :4100, PeerJS :9000)
cd server && npm install && npm run db:up && cp .env.example .env   # set JWT_SECRET (32+ chars)
npm run dev

# 2) client  (:5173) – defaults to the server on the same host, so it also works from a phone on your LAN
cd client && npm install && npm run dev -- --host
```
Open two browser profiles (or one normal + one private window), sign up with Pakistani numbers
(`03001234567`). SMS is stubbed: the verification code is shown on screen in development.

## Test
```bash
cd server && npm test        # 15 integration tests (auth, key directory, relay, receipts, offline queue)
cd client && npm run lint
```

## Status
| Phase | State |
|---|---|
| 0 Stabilize client | done |
| 1 Backend: auth, key directory, relay, receipts, offline queue, IndexedDB, hybrid client | done |
| 2 Real E2EE (per-conversation keys, protected private keys) | next – messages still use a shared demo key |
| 3 Product features (server-side groups, media, calls, push, multi-device) | planned |
| 4 Quality & ops (TypeScript client, CI, deployment, telemetry/research) | planned |

Known limits: group chats and files are still P2P-only; OTP is a stub; private keys live in localStorage until Phase 2.

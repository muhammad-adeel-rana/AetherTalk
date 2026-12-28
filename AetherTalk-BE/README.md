# AetherTalk backend

TypeScript (Express 5 + `ws` + Postgres). One process runs:
- **REST API + WebSocket** on `PORT` (default 4100)
- **PeerJS signaling** on `PEER_PORT` (default 9000), used only for WebRTC handshakes

## Architecture (MVC, layered)
```
src/
  index.ts            entry: wiring + listen
  app.ts              Express app (middleware + routes)
  container.ts        composition root: models -> services
  config/env.ts       validated environment
  database/           pg pool + migration runner
  models/             M — SQL only; rows in/out        (user, otp, refreshToken, message)
  views/              V — JSON presenters / WS frames  (user.view, message.view)
  controllers/        C — HTTP in/out, no SQL/rules    (auth, user, health)
  services/           business rules                   (auth, user, message, otpSender)
  routes/             URL -> controller mapping
  middlewares/        auth, rate limit, errors
  validators/         zod request/frame schemas
  realtime/           WebSocket transport + socket controller + connection registry
  errors/ utils/      HttpError; phone + crypto helpers
```
Dependency direction: `routes/realtime -> controllers -> services -> models -> database`. Controllers never touch SQL, models never contain business rules.

## Run
```bash
npm ci
npm run db:up      # private Postgres on :5433 (no Docker/sudo); creates aethertalk + aethertalk_test
cp .env.example .env   # then set a long random JWT_SECRET
npm run dev
npm test           # uses the local aethertalk_test database, or TEST_DATABASE_URL
npm run typecheck
```

Run `npm run build` followed by `npm start` to exercise the compiled server. Keep the `migrations/` directory next to `dist/`. The server applies pending migrations at startup before opening its listeners. `GET /health` checks database connectivity and returns HTTP 503 when the database is unavailable.

The OTP stub is available in development and private staging. Startup refuses it with `NODE_ENV=production`. Set `TRUST_PROXY_HOPS=1` only when requests reach the app exclusively through one trusted reverse proxy that sets the forwarded IP headers. Direct development requests use the default of zero.

## REST
| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/auth/request-otp` `{phone}` | – | Stub: code is logged and returned as `devCode`. 3 per 10 min per phone. |
| POST | `/auth/register` `{phone, otp, displayName, password, publicKey}` | – | OTP max 5 attempts, 5 min TTL. Password hashed with argon2id. |
| POST | `/auth/login` `{phone, password}` | – | Same error for unknown user / wrong password. |
| POST | `/auth/refresh` `{refreshToken}` | – | Rotating, single-use refresh tokens (stored hashed). |
| POST | `/auth/logout` `{refreshToken}` | – | |
| GET | `/me`, PUT `/me/key` | Bearer | |
| GET | `/users/lookup?phone=` | Bearer | Key directory: returns `id`, `displayName`, `publicKey`. |

Access tokens: JWT (15 min). Phones are normalized to `923xxxxxxxxx`.

## WebSocket `/ws` (JSON frames)
1. Client sends `{type:"auth", token}` within 5 s (else closed with 4401). Server replies `{type:"ready", pending, receipts}` after flushing queued messages and missed receipts.
2. Client → server
   - `{type:"send", id:<uuid>, to:<userId>, ciphertext, signature?, clientTs?}`
   - `{type:"delivered", id}` · `{type:"read", ids:[…]}` · `{type:"ping"}`
3. Server → client
   - `{type:"ack", id, status:"stored"|"duplicate", serverTs}` — message is safely queued
   - `{type:"message", id, from, ciphertext, signature, clientTs, serverTs}`
   - `{type:"receipt", id, status:"delivered"|"read", at}`
   - `{type:"error", code, id?}`

Properties: idempotent sends (client-generated UUID), per-connection rate limit, 128 KB frame cap, heartbeat, multi-device fan-out per user. The server treats `ciphertext` as an opaque blob and **purges it once delivery is confirmed**, keeping only metadata.

### Reliable one-to-one delivery

The web frontend sends `{type:"auth", token, reliable:true}`. A server that supports this mode replies with `ready.reliable: true`. The server sends `sync_needed` when a message or receipt is available. The client also polls while connected to recover missed notifications.

- `{type:"sync", requestId, after?}` returns `sync_page` with up to 20 messages and up to 50 outstanding sender receipts. The client echoes the page's optional `next` ID as `after` to fetch the next page. A new sweep starts without a cursor so unconfirmed messages can be retried.
- After saving a message, the recipient sends `{type:"delivered_batch", ids}`. The server keeps unconfirmed messages available for replay. A successful `read` update returns `read_ack` so the recipient can remove the read receipt from its local queue.
- The sender applies delivery/read receipts to its saved messages and then sends `{type:"receipt_seen", delivered, read}`, with message IDs in the corresponding lists. The server replays receipts until it gets that confirmation.
- Outbox retries reuse their message IDs so that resending after a lost acknowledgement is idempotent. A connection without `reliable: true` uses the original push protocol described above.

## Known limits (next phases)
- Messages are opaque to the server but real E2EE key agreement lands in Phase 2.
- 1:1 only (groups need fan-out + membership).
- OTP is a stub; swap in an SMS provider behind the same endpoint.

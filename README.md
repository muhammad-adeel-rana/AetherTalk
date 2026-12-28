# AetherTalk

AetherTalk is a phone-number messaging app. The React client keeps chat history and its outbox in IndexedDB. An Express and PostgreSQL backend handles accounts, public keys, delivery, and receipts. WebRTC provides a direct path when both contacts are online and powers the current group and file-transfer features.

## Project structure

| Folder | Purpose |
| --- | --- |
| [AetherTalk-Web-FE](AetherTalk-Web-FE/) | React web frontend |
| [AetherTalk-BE](AetherTalk-BE/) | TypeScript backend, database migrations, WebSocket relay, and PeerJS signaling |
| [AetherTalk-App-FE](AetherTalk-App-FE/) | Reserved for the future mobile frontend |
| [deploy](deploy/) | Staging gateway configuration |

## Run locally

Use Node.js 24. The local database script defaults to PostgreSQL 14 and port 5433. You can also set `DATABASE_URL` to an existing development database.

```bash
nvm use
cd AetherTalk-BE
npm ci
npm run db:up
cp .env.example .env
# Set JWT_SECRET in AetherTalk-BE/.env to a fresh random value of at least 32 characters.
npm run dev
```

Start the client from the project root in a second terminal.

```bash
cd AetherTalk-Web-FE
npm ci
npm run dev
```

Open `http://localhost:5173` in two browser profiles and register distinct Pakistani mobile numbers such as `03001234567` and `03001234568`. The development client shows the verification code. Register both users before adding either as a contact.

## Run private staging

The included Docker Compose stack builds the client and compiled server, runs PostgreSQL on a persistent volume, and serves the client, REST API, WebSocket relay, and PeerJS through one loopback address. Use Docker Engine 28 or newer with the Compose plugin. Use synthetic accounts and messages for this preview.

Create a root `.env.staging` once with fresh staging credentials.

```bash
(umask 077; set -o noclobber; {
  printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)"
  printf 'JWT_SECRET=%s\n' "$(openssl rand -hex 32)"
} > .env.staging)
docker compose --env-file .env.staging up --build --wait
curl -fsS http://127.0.0.1:8080/api/health
```

Open `http://localhost:8080`. On a remote staging host, use an SSH tunnel such as `ssh -N -L 8080:127.0.0.1:8080 user@staging-host`. Keep the staging gateway private. The server starts in staging mode so the OTP stub is available. Stop with `docker compose --env-file .env.staging down` to keep the database volume for the next run.

## Verify a change

Run `npm run typecheck`, `npm run build`, and `npm test` from `AetherTalk-BE/`. The tests truncate data in `aethertalk_test` or in the database selected by `TEST_DATABASE_URL`, so use a dedicated test database. Run `npm run lint`, `npm test`, and `npm run build` from `AetherTalk-Web-FE/`. CI runs these checks and exercises the staging gateway. [GitHub Actions workflow](.github/workflows/ci.yml)

## Public launch scope

Start with verified accounts and reliable one-to-one text messaging. Groups, attachments, calls, push notifications, and multi-device synchronization can follow once the core works in a pilot.

| Area | Work before public launch |
| --- | --- |
| Phone verification | Select an SMS provider that supports Pakistani numbers, replace the stub, and define account recovery. |
| Message privacy | Replace the shared demo key using an established end-to-end messaging protocol and implementation. Define identity verification, device key storage and recovery, and treatment of old demo messages. |
| Message reliability | Acknowledge delivery only after a durable client write. Test large offline queues, retries across disconnects, duplicates, and refresh during reconnect. |
| Accounts and abuse | Protect refresh sessions, authorize signaling identities, and add account deletion, blocking, and reporting. |
| Operations | Choose a host and domain. Configure TLS, managed PostgreSQL or tested backups, monitoring, retention, and a rollback procedure. Run a private pilot and verify the core flow across devices and networks. |

The current relay registry is process-local. Run one backend process until live delivery can be coordinated across replicas. The current group and file features require a live peer connection. Some networks require TURN, and private staging uses STUN without a default TURN service.

# AetherTalk web frontend

The React client uses IndexedDB for chat history and the outgoing queue. The server WebSocket handles offline delivery and receipts. PeerJS handles the WebRTC fast path, groups, and file transfers.

One-to-one messages are saved with their outbox entries before sending. The client retries pending entries automatically, confirms delivery after saving incoming messages, and queues read confirmations across reloads. History is stored in the current browser profile.

## Code layout

| Directory | Responsibility |
| --- | --- |
| [pages](src/pages/) | Compose full screens. `App.jsx` selects the page from the current session. |
| [components](src/components/) | Render reusable parts of a screen. `components/ui/` contains shared UI with no feature dependencies. |
| [features/auth](src/features/auth/) | Manage sign-in, registration, and OTP form behavior |
| [features/chat](src/features/chat/) | Coordinate chat state, contacts, direct messages, groups, attachment transfers, and packet routing |
| [realtime](src/realtime/) | Manage PeerJS and relay connections, reconnects, and delivery retries |
| [store](src/store/) | Define IndexedDB schemas and transactions for message history, outbox entries, and receipts |
| [api](src/api/) | Make HTTP requests and manage the user session |

Run `npm ci` and `npm run dev` with the backend running. The development client uses ports 4100 for the API and 9000 for PeerJS. Open the application at `http://localhost:5173` so browser cryptography is available. On another device, use a secure context.

`npm run lint` checks the source, `npm test` exercises session refresh, and `npm run build` produces the static site in `dist`. The Docker staging build sets `VITE_SAME_ORIGIN=true`, which serves the API and relay under `/api` and PeerJS under `/myapp`. [.env.example](.env.example)

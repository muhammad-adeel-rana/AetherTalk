import type { Server } from 'node:http';
import { WebSocketServer } from 'ws';
import type { Config } from '../config/env.js';
import type { Container } from '../container.js';
import { verifyAccess } from '../utils/security.js';
import { clientFrameSchema, type ClientFrame } from '../validators/realtime.validator.js';
import { errorFrame } from '../views/message.view.js';
import { type Conn, ConnectionRegistry, sendFrame } from './registry.js';
import { createSocketController } from './socket.controller.js';

const AUTH_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 30_000;
const BUCKET_SIZE = 30;      // burst
const BUCKET_REFILL_PER_S = 10;

/** Wires the WebSocket transport: auth handshake, rate limiting, heartbeat. */
export function attachRealtime(server: Server, cfg: Config, container: Container) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 128 * 1024 });
  const registry = new ConnectionRegistry();
  const controller = createSocketController(container.services.messages, registry);

  wss.on('connection', (ws: Conn) => {
    ws.alive = true;
    ws.tokens = BUCKET_SIZE;
    ws.lastRefill = Date.now();
    ws.on('pong', () => { ws.alive = true; });

    const authTimer = setTimeout(() => { if (!ws.userId) ws.close(4401, 'auth timeout'); }, AUTH_TIMEOUT_MS);

    ws.on('message', async (raw) => {
      const now = Date.now();
      ws.tokens = Math.min(BUCKET_SIZE, (ws.tokens ?? 0) + ((now - (ws.lastRefill ?? now)) / 1000) * BUCKET_REFILL_PER_S);
      ws.lastRefill = now;
      if (ws.tokens < 1) return sendFrame(ws, errorFrame('rate_limited'));
      ws.tokens -= 1;

      let input: unknown;
      try { input = JSON.parse(raw.toString()); }
      catch { return sendFrame(ws, errorFrame('bad_frame')); }
      const parsed = clientFrameSchema.safeParse(input);
      if (!parsed.success) {
        const candidate = input as { type?: unknown; id?: unknown } | null;
        const id = candidate?.type === 'send' && typeof candidate.id === 'string' && candidate.id.length <= 36
          ? candidate.id : undefined;
        return sendFrame(ws, errorFrame('bad_frame', id));
      }
      const frame: ClientFrame = parsed.data;

      try {
        if (!ws.userId) {
          if (frame.type !== 'auth') return ws.close(4401, 'auth required');
          const claims = verifyAccess(cfg, frame.token);
          if (!claims) return ws.close(4401, 'bad token');
          ws.userId = claims.sub;
          ws.reliable = frame.reliable === true;
          clearTimeout(authTimer);
          registry.add(claims.sub, ws);
          return await controller.onAuthenticated(ws);
        }
        await controller.onFrame(ws, frame);
      } catch (e) {
        console.error('ws handler error:', e);
        sendFrame(ws, errorFrame('internal_error'));
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      if (ws.userId) registry.remove(ws.userId, ws);
    });
    ws.on('error', () => ws.terminate());
  });

  const heartbeat = setInterval(() => {
    wss.clients.forEach((c) => {
      const ws = c as Conn;
      if (!ws.alive) return ws.terminate();
      ws.alive = false;
      ws.ping();
    });
  }, HEARTBEAT_MS);

  return {
    wss,
    close: () => new Promise<void>((resolve) => {
      clearInterval(heartbeat);
      wss.clients.forEach(c => c.terminate());
      wss.close(() => resolve());
    }),
  };
}

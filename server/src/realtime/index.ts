import type { Server } from 'node:http';
import { WebSocketServer } from 'ws';
import type { Config } from '../config/env';
import type { Container } from '../container';
import { verifyAccess } from '../utils/security';
import { clientFrameSchema, type ClientFrame } from '../validators/realtime.validator';
import { errorFrame } from '../views/message.view';
import { type Conn, ConnectionRegistry, sendFrame } from './registry';
import { createSocketController } from './socket.controller';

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

      let frame: ClientFrame;
      try { frame = clientFrameSchema.parse(JSON.parse(raw.toString())); }
      catch { return sendFrame(ws, errorFrame('bad_frame')); }

      try {
        if (!ws.userId) {
          if (frame.type !== 'auth') return ws.close(4401, 'auth required');
          const claims = verifyAccess(cfg, frame.token);
          if (!claims) return ws.close(4401, 'bad token');
          ws.userId = claims.sub;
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

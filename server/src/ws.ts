import type { Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';
import type { Config } from './config';
import type { Pool } from './db';
import { verifyAccess } from './security';

const uuid = z.string().uuid();
const frames = z.discriminatedUnion('type', [
  z.object({ type: z.literal('auth'), token: z.string() }),
  z.object({
    type: z.literal('send'), id: uuid, to: uuid,
    ciphertext: z.string().min(1).max(100_000),
    signature: z.string().max(2_000).optional(),
    clientTs: z.number().int().optional(),
  }),
  z.object({ type: z.literal('delivered'), id: uuid }),
  z.object({ type: z.literal('read'), ids: z.array(uuid).min(1).max(100) }),
  z.object({ type: z.literal('ping') }),
]);

interface Conn extends WebSocket { userId?: string; alive?: boolean; tokens?: number; lastRefill?: number }

export function attachRealtime(server: Server, cfg: Config, pool: Pool) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 128 * 1024 });
  const online = new Map<string, Set<Conn>>(); // userId -> live sockets (multi-tab/device)

  const send = (ws: WebSocket, obj: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); };
  const sendToUser = (userId: string, obj: unknown) => {
    const set = online.get(userId);
    set?.forEach(ws => send(ws, obj));
    return !!set && set.size > 0;
  };

  async function flushPending(ws: Conn) {
    const userId = ws.userId!;
    const pending = await pool.query(
      `SELECT id, sender_id, ciphertext, signature, client_ts, server_ts FROM messages
       WHERE recipient_id=$1 AND delivered_at IS NULL ORDER BY server_ts`, [userId]);
    pending.rows.forEach(m => send(ws, toMessageFrame(m)));

    // Receipts the sender missed while offline
    const receipts = await pool.query(
      `SELECT id, delivered_at, read_at FROM messages
       WHERE sender_id=$1 AND delivered_at IS NOT NULL AND sender_seen < CASE WHEN read_at IS NOT NULL THEN 2 ELSE 1 END
       ORDER BY server_ts`, [userId]);
    for (const m of receipts.rows) {
      send(ws, { type: 'receipt', id: m.id, status: m.read_at ? 'read' : 'delivered', at: (m.read_at ?? m.delivered_at) });
    }
    if (receipts.rowCount) {
      await pool.query(
        `UPDATE messages SET sender_seen = CASE WHEN read_at IS NOT NULL THEN 2 ELSE 1 END WHERE id = ANY($1)`,
        [receipts.rows.map(m => m.id)]);
    }
    send(ws, { type: 'ready', pending: pending.rowCount, receipts: receipts.rowCount });
  }

  const toMessageFrame = (m: { id: string; sender_id: string; ciphertext: string; signature: string | null; client_ts: Date | null; server_ts: Date }) => ({
    type: 'message', id: m.id, from: m.sender_id, ciphertext: m.ciphertext, signature: m.signature,
    clientTs: m.client_ts, serverTs: m.server_ts,
  });

  async function handle(ws: Conn, frame: z.infer<typeof frames>) {
    if (frame.type === 'ping') return send(ws, { type: 'pong' });
    if (frame.type === 'auth') return; // already authenticated
    const me = ws.userId!;

    if (frame.type === 'send') {
      if (frame.to === me) return send(ws, { type: 'error', code: 'cannot_message_self', id: frame.id });
      try {
        const ins = await pool.query(
          `INSERT INTO messages (id, sender_id, recipient_id, ciphertext, signature, client_ts)
           VALUES ($1,$2,$3,$4,$5, CASE WHEN $6::bigint IS NULL THEN NULL ELSE to_timestamp($6::bigint / 1000.0) END)
           ON CONFLICT (id) DO NOTHING RETURNING id, sender_id, ciphertext, signature, client_ts, server_ts`,
          [frame.id, me, frame.to, frame.ciphertext, frame.signature ?? null, frame.clientTs ?? null]);

        if (!ins.rowCount) {
          const existing = (await pool.query('SELECT sender_id, server_ts FROM messages WHERE id=$1', [frame.id])).rows[0];
          if (!existing || existing.sender_id !== me) return send(ws, { type: 'error', code: 'id_conflict', id: frame.id });
          return send(ws, { type: 'ack', id: frame.id, status: 'duplicate', serverTs: existing.server_ts });
        }
        const row = ins.rows[0];
        send(ws, { type: 'ack', id: frame.id, status: 'stored', serverTs: row.server_ts });
        sendToUser(frame.to, toMessageFrame(row)); // live push if the recipient is connected
      } catch (e) {
        if ((e as { code?: string }).code === '23503') return send(ws, { type: 'error', code: 'unknown_recipient', id: frame.id });
        throw e;
      }
      return;
    }

    if (frame.type === 'delivered') {
      // Purge the ciphertext: after delivery the server keeps only metadata.
      const row = (await pool.query(
        `UPDATE messages SET delivered_at = now(), ciphertext = NULL, signature = NULL
         WHERE id=$1 AND recipient_id=$2 AND delivered_at IS NULL RETURNING sender_id, delivered_at`,
        [frame.id, me])).rows[0];
      if (row && sendToUser(row.sender_id, { type: 'receipt', id: frame.id, status: 'delivered', at: row.delivered_at })) {
        await pool.query('UPDATE messages SET sender_seen = GREATEST(sender_seen, 1) WHERE id=$1', [frame.id]);
      }
      return;
    }

    if (frame.type === 'read') {
      const rows = (await pool.query(
        `UPDATE messages SET read_at = now(), delivered_at = COALESCE(delivered_at, now()), ciphertext = NULL, signature = NULL
         WHERE id = ANY($1) AND recipient_id=$2 AND read_at IS NULL RETURNING id, sender_id, read_at`,
        [frame.ids, me])).rows;
      for (const m of rows) {
        if (sendToUser(m.sender_id, { type: 'receipt', id: m.id, status: 'read', at: m.read_at })) {
          await pool.query('UPDATE messages SET sender_seen = 2 WHERE id=$1', [m.id]);
        }
      }
    }
  }

  wss.on('connection', (ws: Conn) => {
    ws.alive = true;
    ws.tokens = 30;
    ws.lastRefill = Date.now();
    ws.on('pong', () => { ws.alive = true; });

    const authTimer = setTimeout(() => { if (!ws.userId) ws.close(4401, 'auth timeout'); }, 5000);

    ws.on('message', async (raw) => {
      // token bucket: burst 30, refill 10/s
      const now = Date.now();
      ws.tokens = Math.min(30, (ws.tokens ?? 0) + ((now - (ws.lastRefill ?? now)) / 1000) * 10);
      ws.lastRefill = now;
      if (ws.tokens < 1) return send(ws, { type: 'error', code: 'rate_limited' });
      ws.tokens -= 1;

      let frame: z.infer<typeof frames>;
      try { frame = frames.parse(JSON.parse(raw.toString())); }
      catch { return send(ws, { type: 'error', code: 'bad_frame' }); }

      try {
        if (!ws.userId) {
          if (frame.type !== 'auth') return ws.close(4401, 'auth required');
          const claims = verifyAccess(cfg, frame.token);
          if (!claims) return ws.close(4401, 'bad token');
          ws.userId = claims.sub;
          clearTimeout(authTimer);
          if (!online.has(claims.sub)) online.set(claims.sub, new Set());
          online.get(claims.sub)!.add(ws);
          return await flushPending(ws);
        }
        await handle(ws, frame);
      } catch (e) {
        console.error('ws handler error:', e);
        send(ws, { type: 'error', code: 'internal_error' });
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      if (ws.userId) {
        const set = online.get(ws.userId);
        set?.delete(ws);
        if (set && set.size === 0) online.delete(ws.userId);
      }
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
  }, 30_000);
  wss.on('close', () => clearInterval(heartbeat));

  return { wss, close: () => new Promise<void>(res => { clearInterval(heartbeat); wss.clients.forEach(c => c.terminate()); wss.close(() => res()); }) };
}

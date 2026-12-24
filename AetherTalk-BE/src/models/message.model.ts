import type { Pool } from '../database/pool.js';
import type { MessageRow } from './types.js';

export interface NewMessage {
  id: string; senderId: string; recipientId: string;
  ciphertext: string; signature?: string | undefined; clientTs?: number | undefined;
}
export type QueuedMessage = Pick<MessageRow, 'id' | 'sender_id' | 'ciphertext' | 'signature' | 'client_ts' | 'server_ts'>;

const QUEUED_COLUMNS = 'id, sender_id, ciphertext, signature, client_ts, server_ts';

export const createMessageModel = (pool: Pool) => ({
  /** Inserts a message. Returns null if the id already exists (idempotent retry). Throws pg 23503 on unknown recipient. */
  async insert(m: NewMessage): Promise<QueuedMessage | null> {
    const res = await pool.query(
      `INSERT INTO messages (id, sender_id, recipient_id, ciphertext, signature, client_ts)
       VALUES ($1,$2,$3,$4,$5, CASE WHEN $6::bigint IS NULL THEN NULL ELSE to_timestamp($6::bigint / 1000.0) END)
       ON CONFLICT (id) DO NOTHING RETURNING ${QUEUED_COLUMNS}`,
      [m.id, m.senderId, m.recipientId, m.ciphertext, m.signature ?? null, m.clientTs ?? null]);
    return res.rows[0] ?? null;
  },

  async findOwnership(id: string): Promise<{ sender_id: string; recipient_id: string; server_ts: Date } | undefined> {
    return (await pool.query('SELECT sender_id, recipient_id, server_ts FROM messages WHERE id=$1', [id])).rows[0];
  },

  /** Marks delivered and purges the ciphertext (the server keeps only metadata afterwards). */
  async markDelivered(ids: string[], recipientId: string): Promise<{ id: string; sender_id: string; delivered_at: Date }[]> {
    return (await pool.query(
      `UPDATE messages SET delivered_at = now(), ciphertext = NULL, signature = NULL
       WHERE id = ANY($1) AND recipient_id=$2 AND delivered_at IS NULL RETURNING id, sender_id, delivered_at`,
      [ids, recipientId])).rows;
  },

  async markRead(ids: string[], recipientId: string): Promise<{ id: string; sender_id: string; read_at: Date }[]> {
    return (await pool.query(
      `UPDATE messages SET read_at = now(), delivered_at = COALESCE(delivered_at, now()), ciphertext = NULL, signature = NULL
       WHERE id = ANY($1) AND recipient_id=$2 AND read_at IS NULL RETURNING id, sender_id, read_at`,
      [ids, recipientId])).rows;
  },

  async pendingFor(recipientId: string): Promise<QueuedMessage[]> {
    return (await pool.query(
      `SELECT ${QUEUED_COLUMNS} FROM messages WHERE recipient_id=$1 AND delivered_at IS NULL ORDER BY server_ts, id`,
      [recipientId])).rows;
  },

  async pendingPage(recipientId: string, limit: number, after?: string): Promise<QueuedMessage[]> {
    return (await pool.query(
      `SELECT ${QUEUED_COLUMNS} FROM messages
       WHERE recipient_id=$1 AND delivered_at IS NULL
         AND ($2::uuid IS NULL OR (server_ts, id) > (
           SELECT server_ts, id FROM messages WHERE id=$2 AND recipient_id=$1
         ))
       ORDER BY server_ts, id LIMIT $3`,
      [recipientId, after ?? null, limit])).rows;
  },

  /** Receipts the sender has not been told about yet. */
  async unsyncedReceiptsFor(senderId: string, limit?: number): Promise<{ id: string; delivered_at: Date; read_at: Date | null }[]> {
    return (await pool.query(
      `SELECT id, delivered_at, read_at FROM messages
       WHERE sender_id=$1 AND delivered_at IS NOT NULL AND sender_seen < CASE WHEN read_at IS NOT NULL THEN 2 ELSE 1 END
       ORDER BY server_ts, id LIMIT $2`, [senderId, limit ?? null])).rows;
  },

  /** Records the highest receipt level (1 delivered, 2 read) the sender has been told about. */
  async markSenderSeen(senderId: string, ids: string[], level: 1 | 2): Promise<void> {
    await pool.query(
      `UPDATE messages SET sender_seen = GREATEST(sender_seen, $3)
       WHERE sender_id=$1 AND id = ANY($2) AND delivered_at IS NOT NULL
       AND ($3 <> 2 OR read_at IS NOT NULL) AND sender_seen < $3`,
      [senderId, ids, level]);
  },
});
export type MessageModel = ReturnType<typeof createMessageModel>;

import type { Pool } from '../database/pool.js';

export const createRefreshTokenModel = (pool: Pool) => ({
  async create(userId: string, tokenHash: string, ttlSec: number): Promise<void> {
    await pool.query(
      `INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1,$2, now() + make_interval(secs => $3))`,
      [userId, tokenHash, ttlSec]);
  },

  /** Atomically revokes a valid token and returns its owner (single-use rotation). */
  async consume(tokenHash: string): Promise<string | undefined> {
    const row = (await pool.query(
      `UPDATE refresh_tokens SET revoked_at = now()
       WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at > now() RETURNING user_id`, [tokenHash])).rows[0];
    return row?.user_id;
  },

  async revoke(tokenHash: string): Promise<void> {
    await pool.query('UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash=$1 AND revoked_at IS NULL', [tokenHash]);
  },
});
export type RefreshTokenModel = ReturnType<typeof createRefreshTokenModel>;

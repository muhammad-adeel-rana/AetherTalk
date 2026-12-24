import type { Pool } from '../database/pool.js';

export interface ActiveOtp { id: number; code_hash: string }

export const createOtpModel = (pool: Pool) => ({
  async createWithinLimit(phone: string, codeHash: string, ttlSec: number, windowMinutes: number, limit: number): Promise<boolean> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('aethertalk:otp'), hashtext($1))", [phone]);
      const result = await client.query(
        `INSERT INTO otp_codes (phone, code_hash, created_at, expires_at)
         SELECT $1, $2, statement_timestamp(), statement_timestamp() + make_interval(secs => $3)
         WHERE (SELECT count(*) FROM otp_codes
                WHERE phone=$1 AND created_at > statement_timestamp() - make_interval(mins => $4)) < $5`,
        [phone, codeHash, ttlSec, windowMinutes, limit],
      );
      await client.query('COMMIT');
      return result.rowCount === 1;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  async claimAttempt(phone: string, limit: number): Promise<ActiveOtp | undefined> {
    return (await pool.query(
      `UPDATE otp_codes SET attempts = attempts + 1
       WHERE id = (
         SELECT id FROM otp_codes
         WHERE phone=$1 AND consumed_at IS NULL AND expires_at > now()
         ORDER BY created_at DESC, id DESC LIMIT 1
       )
       AND attempts < $2 AND consumed_at IS NULL AND expires_at > now()
       RETURNING id, code_hash`, [phone, limit])).rows[0];
  },

  async consume(id: number): Promise<void> {
    await pool.query('UPDATE otp_codes SET consumed_at = now() WHERE id=$1', [id]);
  },
});
export type OtpModel = ReturnType<typeof createOtpModel>;

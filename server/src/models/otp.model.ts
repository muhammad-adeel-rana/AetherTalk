import type { Pool } from '../database/pool';

export interface ActiveOtp { id: number; code_hash: string; attempts: number }

export const createOtpModel = (pool: Pool) => ({
  async countRecent(phone: string, minutes: number): Promise<number> {
    const res = await pool.query(
      `SELECT count(*)::int AS n FROM otp_codes WHERE phone=$1 AND created_at > now() - make_interval(mins => $2)`,
      [phone, minutes]);
    return res.rows[0].n;
  },

  async create(phone: string, codeHash: string, ttlSec: number): Promise<void> {
    await pool.query(
      `INSERT INTO otp_codes (phone, code_hash, expires_at) VALUES ($1,$2, now() + make_interval(secs => $3))`,
      [phone, codeHash, ttlSec]);
  },

  async findActive(phone: string): Promise<ActiveOtp | undefined> {
    return (await pool.query(
      `SELECT id, code_hash, attempts FROM otp_codes
       WHERE phone=$1 AND consumed_at IS NULL AND expires_at > now()
       ORDER BY created_at DESC LIMIT 1`, [phone])).rows[0];
  },

  async incrementAttempts(id: number): Promise<void> {
    await pool.query('UPDATE otp_codes SET attempts = attempts + 1 WHERE id=$1', [id]);
  },

  async consume(id: number): Promise<void> {
    await pool.query('UPDATE otp_codes SET consumed_at = now() WHERE id=$1', [id]);
  },
});
export type OtpModel = ReturnType<typeof createOtpModel>;

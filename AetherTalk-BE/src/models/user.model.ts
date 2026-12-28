import type { Pool } from '../database/pool.js';
import type { UserRow } from './types.js';

export interface NewUser { phone: string; displayName: string; passwordHash: string; publicKey: unknown }

export const createUserModel = (pool: Pool) => ({
  async findById(id: string): Promise<UserRow | undefined> {
    return (await pool.query('SELECT * FROM users WHERE id=$1', [id])).rows[0];
  },

  async findByPhone(phone: string): Promise<UserRow | undefined> {
    return (await pool.query('SELECT * FROM users WHERE phone=$1', [phone])).rows[0];
  },

  /** Returns null when the phone number is already registered. */
  async create(u: NewUser): Promise<UserRow | null> {
    try {
      const res = await pool.query(
        `INSERT INTO users (phone, display_name, password_hash, public_key) VALUES ($1,$2,$3,$4) RETURNING *`,
        [u.phone, u.displayName, u.passwordHash, JSON.stringify(u.publicKey)]);
      return res.rows[0];
    } catch (e) {
      if ((e as { code?: string }).code === '23505') return null;
      throw e;
    }
  },

  async updatePublicKey(id: string, publicKey: unknown): Promise<void> {
    await pool.query('UPDATE users SET public_key=$2 WHERE id=$1', [id, JSON.stringify(publicKey)]);
  },
});
export type UserModel = ReturnType<typeof createUserModel>;

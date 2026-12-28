import type { RequestHandler } from 'express';
import type { Pool } from '../database/pool.js';

export const createHealthController = (pool: Pool): RequestHandler => async (_req, res) => {
  try { await pool.query('SELECT 1'); res.json({ ok: true }); }
  catch { res.status(503).json({ ok: false }); }
};

import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { Config } from './config';
import type { Pool } from './db';
import { errorHandler } from './http';
import { authRouter } from './routes/auth';

export function createApp(cfg: Config, pool: Pool, opts: { rateLimit?: boolean } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: cfg.CORS_ORIGIN.split(',') }));
  app.use(express.json({ limit: '32kb' }));

  app.get('/health', async (_req, res) => {
    try { await pool.query('SELECT 1'); res.json({ ok: true }); }
    catch { res.status(503).json({ ok: false }); }
  });
  app.use(authRouter(cfg, pool, opts));
  app.use((_req, res) => void res.status(404).json({ error: 'not_found' }));
  app.use(errorHandler);
  return app;
}

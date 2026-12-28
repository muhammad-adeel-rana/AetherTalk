import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { Config } from './config/env.js';
import type { Container } from './container.js';
import { errorHandler, notFound } from './middlewares/error.middleware.js';
import { buildRoutes } from './routes/index.js';

export function createApp(cfg: Config, container: Container, opts: { rateLimit?: boolean } = {}) {
  const app = express();
  if (cfg.TRUST_PROXY_HOPS > 0) app.set('trust proxy', cfg.TRUST_PROXY_HOPS);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: cfg.CORS_ORIGIN.split(',').map(origin => origin.trim()) }));
  app.use(express.json({ limit: '32kb' }));

  app.use(buildRoutes(cfg, container, opts.rateLimit !== false));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

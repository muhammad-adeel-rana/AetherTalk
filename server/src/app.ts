import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { Config } from './config/env';
import type { Container } from './container';
import { errorHandler, notFound } from './middlewares/error.middleware';
import { buildRoutes } from './routes';

export function createApp(cfg: Config, container: Container, opts: { rateLimit?: boolean } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: cfg.CORS_ORIGIN.split(',') }));
  app.use(express.json({ limit: '32kb' }));

  app.use(buildRoutes(cfg, container, opts.rateLimit !== false));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

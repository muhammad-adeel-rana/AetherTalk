import { Router } from 'express';
import type { Config } from '../config/env';
import { createAuthController } from '../controllers/auth.controller';
import { createHealthController } from '../controllers/health.controller';
import { createUserController } from '../controllers/user.controller';
import type { Container } from '../container';
import { requireAuth } from '../middlewares/auth.middleware';
import { authRoutes } from './auth.routes';
import { userRoutes } from './user.routes';

export function buildRoutes(cfg: Config, c: Container, rateLimit: boolean) {
  const r = Router();
  r.get('/health', createHealthController(c.pool));
  r.use('/auth', authRoutes(createAuthController(c.services.auth), rateLimit));
  r.use(userRoutes(createUserController(c.services.users), requireAuth(cfg), rateLimit));
  return r;
}

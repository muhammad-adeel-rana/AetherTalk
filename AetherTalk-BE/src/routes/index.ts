import { Router } from 'express';
import type { Config } from '../config/env.js';
import { createAuthController } from '../controllers/auth.controller.js';
import { createHealthController } from '../controllers/health.controller.js';
import { createUserController } from '../controllers/user.controller.js';
import type { Container } from '../container.js';
import { requireAuth } from '../middlewares/auth.middleware.js';
import { authRoutes } from './auth.routes.js';
import { userRoutes } from './user.routes.js';

export function buildRoutes(cfg: Config, c: Container, rateLimit: boolean) {
  const r = Router();
  r.get('/health', createHealthController(c.pool));
  r.use('/auth', authRoutes(createAuthController(c.services.auth), rateLimit));
  r.use(userRoutes(createUserController(c.services.users), requireAuth(cfg), rateLimit));
  return r;
}

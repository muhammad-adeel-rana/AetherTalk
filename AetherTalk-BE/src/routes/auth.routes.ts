import { Router } from 'express';
import type { createAuthController } from '../controllers/auth.controller.js';
import { rateLimiter } from '../middlewares/rateLimit.middleware.js';

export function authRoutes(c: ReturnType<typeof createAuthController>, rateLimit: boolean) {
  const r = Router();
  r.post('/request-otp', rateLimiter(10, rateLimit), c.requestOtp);
  r.post('/register', rateLimiter(10, rateLimit), c.register);
  r.post('/login', rateLimiter(20, rateLimit), c.login);
  r.post('/refresh', rateLimiter(30, rateLimit), c.refresh);
  r.post('/logout', c.logout);
  return r;
}

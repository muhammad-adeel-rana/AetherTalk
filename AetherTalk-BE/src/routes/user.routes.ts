import { Router, type RequestHandler } from 'express';
import type { createUserController } from '../controllers/user.controller.js';
import { rateLimiter } from '../middlewares/rateLimit.middleware.js';

export function userRoutes(c: ReturnType<typeof createUserController>, auth: RequestHandler, rateLimit: boolean) {
  const r = Router();
  r.get('/me', auth, c.me);
  r.put('/me/key', auth, c.updateKey);
  r.get('/users/lookup', auth, rateLimiter(60, rateLimit), c.lookup);
  r.get('/users/:id', auth, rateLimiter(120, rateLimit), c.byId); // after /users/lookup
  return r;
}

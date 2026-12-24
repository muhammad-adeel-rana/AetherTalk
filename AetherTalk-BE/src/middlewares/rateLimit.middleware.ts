import type { RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';

/** Per-IP request limiter (disabled in tests). */
export const rateLimiter = (max: number, enabled = true): RequestHandler =>
  enabled ? rateLimit({ windowMs: 60_000, max, standardHeaders: true, legacyHeaders: false }) : (_req, _res, next) => next();

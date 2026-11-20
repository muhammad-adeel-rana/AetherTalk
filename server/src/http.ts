import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError, type ZodType } from 'zod';
import type { Config } from './config';
import { verifyAccess } from './security';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string) { super(message ?? code); }
}

export const wrap = (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => { fn(req, res).catch(next); };

export const parse = <T>(schema: ZodType<T>, data: unknown): T => schema.parse(data);

export const errorHandler = (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return void res.status(err.status).json({ error: err.code, message: err.message });
  if (err instanceof ZodError) return void res.status(400).json({ error: 'invalid_request', issues: err.issues.map(i => ({ path: i.path.join('.'), message: i.message })) });
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'internal_error' });
};

declare module 'express-serve-static-core' {
  interface Request { auth?: { userId: string; phone: string } }
}

export const requireAuth = (cfg: Config): RequestHandler => (req, _res, next) => {
  const h = req.header('authorization');
  const claims = h?.startsWith('Bearer ') ? verifyAccess(cfg, h.slice(7)) : null;
  if (!claims) return next(new HttpError(401, 'unauthorized'));
  req.auth = { userId: claims.sub, phone: claims.phone };
  next();
};

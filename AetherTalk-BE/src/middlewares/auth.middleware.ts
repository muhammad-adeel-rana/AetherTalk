import type { RequestHandler } from 'express';
import type { Config } from '../config/env.js';
import { HttpError } from '../errors/HttpError.js';
import { verifyAccess } from '../utils/security.js';

declare module 'express-serve-static-core' {
  interface Request { auth?: { userId: string; phone: string } }
}

export const requireAuth = (cfg: Config): RequestHandler => (req, _res, next) => {
  const header = req.header('authorization');
  const claims = header?.startsWith('Bearer ') ? verifyAccess(cfg, header.slice(7)) : null;
  if (!claims) return next(new HttpError(401, 'unauthorized'));
  req.auth = { userId: claims.sub, phone: claims.phone };
  next();
};

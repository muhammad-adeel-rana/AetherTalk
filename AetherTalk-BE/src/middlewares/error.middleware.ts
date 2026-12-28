import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { HttpError } from '../errors/HttpError.js';

export const notFound: RequestHandler = (_req, res) => { res.status(404).json({ error: 'not_found' }); };

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) return void res.status(err.status).json({ error: err.code, message: err.message });
  if (err instanceof ZodError) {
    return void res.status(400).json({
      error: 'invalid_request',
      issues: err.issues.map(i => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'internal_error' });
};

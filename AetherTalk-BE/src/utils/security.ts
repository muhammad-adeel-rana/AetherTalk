import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import type { Config } from '../config/env.js';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const hashPassword = (pw: string) => argon2.hash(pw, { type: argon2.argon2id });
export const verifyPassword = (hash: string, pw: string) => argon2.verify(hash, pw).catch(() => false);

export const newOtp = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const otpHash = (phone: string, code: string) => sha256(`${phone}:${code}`);
export const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export const newRefreshToken = () => randomBytes(32).toString('base64url');

export interface AccessClaims { sub: string; phone: string }

export const signAccess = (cfg: Config, claims: AccessClaims) =>
  jwt.sign(claims, cfg.JWT_SECRET, { expiresIn: cfg.ACCESS_TOKEN_TTL_SEC, algorithm: 'HS256' });

export const verifyAccess = (cfg: Config, token: string): AccessClaims | null => {
  try {
    const p = jwt.verify(token, cfg.JWT_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    return typeof p.sub === 'string' ? { sub: p.sub, phone: String(p.phone) } : null;
  } catch {
    return null;
  }
};

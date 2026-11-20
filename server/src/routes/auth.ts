import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { Config } from '../config';
import type { Pool } from '../db';
import { HttpError, parse, requireAuth, wrap } from '../http';
import { normalizePhone } from '../phone';
import {
  hashPassword, newOtp, newRefreshToken, otpHash, safeEqual, sha256, signAccess, verifyPassword,
} from '../security';

const phoneSchema = z.string().transform((v, ctx) => {
  const p = normalizePhone(v);
  if (!p) ctx.addIssue({ code: 'custom', message: 'Must be a Pakistani mobile number (e.g. 03001234567)' });
  return p ?? '';
});

const jwkSchema = z.object({ kty: z.literal('RSA'), n: z.string(), e: z.string() }).passthrough();

const OTP_TTL_MS = 5 * 60_000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_PER_10MIN = 3;
// Real argon2 hash so a login for an unknown phone costs the same as a wrong password
const DUMMY_HASH = await hashPassword('dummy-password-for-timing');

interface UserRow { id: string; phone: string; display_name: string; password_hash: string; public_key: unknown }
const publicUser = (u: UserRow) => ({ id: u.id, phone: u.phone, displayName: u.display_name, publicKey: u.public_key });

export function authRouter(cfg: Config, pool: Pool, opts: { rateLimit?: boolean } = {}) {
  const r = Router();
  const limit = (max: number) =>
    opts.rateLimit === false ? (((_q, _s, n) => n()) as import('express').RequestHandler)
      : rateLimit({ windowMs: 60_000, max, standardHeaders: true, legacyHeaders: false });

  async function issueSession(user: UserRow) {
    const refreshToken = newRefreshToken();
    await pool.query(
      `INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1,$2, now() + make_interval(secs => $3))`,
      [user.id, sha256(refreshToken), cfg.REFRESH_TOKEN_TTL_SEC],
    );
    return {
      accessToken: signAccess(cfg, { sub: user.id, phone: user.phone }),
      refreshToken,
      user: publicUser(user),
    };
  }

  // 1) Ask for an OTP (stub: logged + returned in dev)
  r.post('/auth/request-otp', limit(10), wrap(async (req, res) => {
    const { phone } = parse(z.object({ phone: phoneSchema }), req.body);
    const recent = await pool.query(
      `SELECT count(*)::int AS n FROM otp_codes WHERE phone=$1 AND created_at > now() - interval '10 minutes'`, [phone]);
    if (recent.rows[0].n >= OTP_MAX_PER_10MIN) throw new HttpError(429, 'otp_rate_limited', 'Too many codes requested. Try again later.');

    const code = newOtp();
    await pool.query(`INSERT INTO otp_codes (phone, code_hash, expires_at) VALUES ($1,$2, now() + make_interval(secs => $3))`,
      [phone, otpHash(phone, code), OTP_TTL_MS / 1000]);

    console.log(`[OTP stub] ${phone} -> ${code}`);
    res.json({ ok: true, expiresInSec: OTP_TTL_MS / 1000, ...(cfg.OTP_MODE === 'stub' ? { devCode: code } : {}) });
  }));

  // 2) Register (requires a valid OTP for the phone)
  r.post('/auth/register', limit(10), wrap(async (req, res) => {
    const body = parse(z.object({
      phone: phoneSchema,
      otp: z.string().regex(/^\d{6}$/),
      displayName: z.string().trim().min(1).max(40),
      password: z.string().min(8).max(200),
      publicKey: jwkSchema,
    }), req.body);

    const otp = (await pool.query(
      `SELECT id, code_hash, attempts FROM otp_codes
       WHERE phone=$1 AND consumed_at IS NULL AND expires_at > now()
       ORDER BY created_at DESC LIMIT 1`, [body.phone])).rows[0];
    if (!otp || otp.attempts >= OTP_MAX_ATTEMPTS) throw new HttpError(400, 'otp_invalid', 'Code expired or too many attempts. Request a new code.');

    await pool.query('UPDATE otp_codes SET attempts = attempts + 1 WHERE id=$1', [otp.id]);
    if (!safeEqual(otp.code_hash, otpHash(body.phone, body.otp))) throw new HttpError(400, 'otp_invalid', 'Incorrect code.');

    let user: UserRow;
    try {
      const ins = await pool.query(
        `INSERT INTO users (phone, display_name, password_hash, public_key) VALUES ($1,$2,$3,$4) RETURNING *`,
        [body.phone, body.displayName, await hashPassword(body.password), JSON.stringify(body.publicKey)]);
      user = ins.rows[0];
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'phone_taken', 'An account already exists for this number.');
      throw e;
    }
    await pool.query('UPDATE otp_codes SET consumed_at = now() WHERE id=$1', [otp.id]);
    res.status(201).json(await issueSession(user));
  }));

  r.post('/auth/login', limit(20), wrap(async (req, res) => {
    const { phone, password } = parse(z.object({ phone: phoneSchema, password: z.string().max(200) }), req.body);
    const user: UserRow | undefined = (await pool.query('SELECT * FROM users WHERE phone=$1', [phone])).rows[0];
    const ok = await verifyPassword(user?.password_hash ?? DUMMY_HASH, password);
    if (!user || !ok) throw new HttpError(401, 'invalid_credentials', 'Invalid phone number or password.');
    res.json(await issueSession(user));
  }));

  // Refresh-token rotation: each token is single use; reuse of a revoked token revokes nothing else here (kept simple)
  r.post('/auth/refresh', limit(30), wrap(async (req, res) => {
    const { refreshToken } = parse(z.object({ refreshToken: z.string().min(10).max(200) }), req.body);
    const row = (await pool.query(
      `UPDATE refresh_tokens SET revoked_at = now()
       WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at > now() RETURNING user_id`, [sha256(refreshToken)])).rows[0];
    if (!row) throw new HttpError(401, 'invalid_refresh_token');
    const user: UserRow = (await pool.query('SELECT * FROM users WHERE id=$1', [row.user_id])).rows[0];
    res.json(await issueSession(user));
  }));

  r.post('/auth/logout', wrap(async (req, res) => {
    const { refreshToken } = parse(z.object({ refreshToken: z.string().max(200) }), req.body);
    await pool.query('UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash=$1 AND revoked_at IS NULL', [sha256(refreshToken)]);
    res.json({ ok: true });
  }));

  const auth = requireAuth(cfg);

  r.get('/me', auth, wrap(async (req, res) => {
    const user: UserRow | undefined = (await pool.query('SELECT * FROM users WHERE id=$1', [req.auth!.userId])).rows[0];
    if (!user) throw new HttpError(404, 'not_found');
    res.json(publicUser(user));
  }));

  r.put('/me/key', auth, wrap(async (req, res) => {
    const { publicKey } = parse(z.object({ publicKey: jwkSchema }), req.body);
    await pool.query('UPDATE users SET public_key=$2 WHERE id=$1', [req.auth!.userId, JSON.stringify(publicKey)]);
    res.json({ ok: true });
  }));

  // Key directory: look a user up by phone to get their id + public key
  r.get('/users/lookup', auth, limit(60), wrap(async (req, res) => {
    const { phone } = parse(z.object({ phone: phoneSchema }), req.query);
    const user: UserRow | undefined = (await pool.query('SELECT * FROM users WHERE phone=$1', [phone])).rows[0];
    if (!user) throw new HttpError(404, 'user_not_found');
    res.json(publicUser(user));
  }));

  return r;
}

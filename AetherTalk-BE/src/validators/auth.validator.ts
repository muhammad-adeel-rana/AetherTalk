import { z } from 'zod';
import { normalizePhone } from '../utils/phone.js';

const phone = z.string().transform((v, ctx) => {
  const p = normalizePhone(v);
  if (!p) ctx.addIssue({ code: 'custom', message: 'Must be a Pakistani mobile number (e.g. 03001234567)' });
  return p ?? '';
});

const publicKey = z.object({ kty: z.literal('RSA'), n: z.string(), e: z.string() }).passthrough();

export const requestOtpSchema = z.object({ phone });
export const registerSchema = z.object({
  phone,
  otp: z.string().regex(/^\d{6}$/),
  displayName: z.string().trim().min(1).max(40),
  password: z.string().min(8).max(200),
  publicKey,
});
export const loginSchema = z.object({ phone, password: z.string().max(200) });
export const refreshSchema = z.object({ refreshToken: z.string().min(10).max(200) });
export const logoutSchema = z.object({ refreshToken: z.string().max(200) });
export const updateKeySchema = z.object({ publicKey });
export const lookupSchema = z.object({ phone });
export const userIdParamSchema = z.object({ id: z.string().uuid() });

import type { Config } from '../config/env';
import { HttpError } from '../errors/HttpError';
import type { OtpModel } from '../models/otp.model';
import type { RefreshTokenModel } from '../models/refreshToken.model';
import type { UserModel } from '../models/user.model';
import type { UserRow } from '../models/types';
import {
  hashPassword, newOtp, newRefreshToken, otpHash, safeEqual, sha256, signAccess, verifyPassword,
} from '../utils/security';
import type { OtpSender } from './otpSender';
import type { Session } from '../views/user.view';

const OTP_TTL_SEC = 300;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_PER_10MIN = 3;

export interface AuthDeps {
  cfg: Config; users: UserModel; otps: OtpModel; tokens: RefreshTokenModel; otpSender: OtpSender;
}

export function createAuthService({ cfg, users, otps, tokens, otpSender }: AuthDeps) {
  // Real argon2 hash so a login for an unknown phone costs the same as a wrong password
  const dummyHash = hashPassword('dummy-password-for-timing');

  async function issueSession(user: UserRow): Promise<Session> {
    const refreshToken = newRefreshToken();
    await tokens.create(user.id, sha256(refreshToken), cfg.REFRESH_TOKEN_TTL_SEC);
    return { accessToken: signAccess(cfg, { sub: user.id, phone: user.phone }), refreshToken, user };
  }

  return {
    async requestOtp(phone: string) {
      if (await otps.countRecent(phone, 10) >= OTP_MAX_PER_10MIN) {
        throw new HttpError(429, 'otp_rate_limited', 'Too many codes requested. Try again later.');
      }
      const code = newOtp();
      await otps.create(phone, otpHash(phone, code), OTP_TTL_SEC);
      await otpSender.send(phone, code);
      return { expiresInSec: OTP_TTL_SEC, ...(cfg.OTP_MODE === 'stub' ? { devCode: code } : {}) };
    },

    async register(input: { phone: string; otp: string; displayName: string; password: string; publicKey: unknown }) {
      const otp = await otps.findActive(input.phone);
      if (!otp || otp.attempts >= OTP_MAX_ATTEMPTS) {
        throw new HttpError(400, 'otp_invalid', 'Code expired or too many attempts. Request a new code.');
      }
      await otps.incrementAttempts(otp.id);
      if (!safeEqual(otp.code_hash, otpHash(input.phone, input.otp))) {
        throw new HttpError(400, 'otp_invalid', 'Incorrect code.');
      }
      const user = await users.create({
        phone: input.phone, displayName: input.displayName,
        passwordHash: await hashPassword(input.password), publicKey: input.publicKey,
      });
      if (!user) throw new HttpError(409, 'phone_taken', 'An account already exists for this number.');
      await otps.consume(otp.id);
      return issueSession(user);
    },

    async login(phone: string, password: string) {
      const user = await users.findByPhone(phone);
      const ok = await verifyPassword(user?.password_hash ?? await dummyHash, password);
      if (!user || !ok) throw new HttpError(401, 'invalid_credentials', 'Invalid phone number or password.');
      return issueSession(user);
    },

    async refresh(refreshToken: string) {
      const userId = await tokens.consume(sha256(refreshToken));
      const user = userId ? await users.findById(userId) : undefined;
      if (!user) throw new HttpError(401, 'invalid_refresh_token');
      return issueSession(user);
    },

    async logout(refreshToken: string) {
      await tokens.revoke(sha256(refreshToken));
    },
  };
}
export type AuthService = ReturnType<typeof createAuthService>;

import type { Config } from './config/env.js';
import type { Pool } from './database/pool.js';
import { createMessageModel } from './models/message.model.js';
import { createOtpModel } from './models/otp.model.js';
import { createRefreshTokenModel } from './models/refreshToken.model.js';
import { createUserModel } from './models/user.model.js';
import { createAuthService } from './services/auth.service.js';
import { createMessageService } from './services/message.service.js';
import { consoleOtpSender, type OtpSender } from './services/otpSender.js';
import { createUserService } from './services/user.service.js';

/** Composition root: builds models -> services once and hands them to controllers. */
export function buildContainer(cfg: Config, pool: Pool, overrides: { otpSender?: OtpSender } = {}) {
  const models = {
    users: createUserModel(pool),
    otps: createOtpModel(pool),
    refreshTokens: createRefreshTokenModel(pool),
    messages: createMessageModel(pool),
  };

  const services = {
    auth: createAuthService({
      cfg, users: models.users, otps: models.otps, tokens: models.refreshTokens,
      otpSender: overrides.otpSender ?? consoleOtpSender,
    }),
    users: createUserService(models.users),
    messages: createMessageService(models.messages),
  };

  return { pool, models, services };
}
export type Container = ReturnType<typeof buildContainer>;

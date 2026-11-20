import type { Config } from './config/env';
import type { Pool } from './database/pool';
import { createMessageModel } from './models/message.model';
import { createOtpModel } from './models/otp.model';
import { createRefreshTokenModel } from './models/refreshToken.model';
import { createUserModel } from './models/user.model';
import { createAuthService } from './services/auth.service';
import { createMessageService } from './services/message.service';
import { consoleOtpSender, type OtpSender } from './services/otpSender';
import { createUserService } from './services/user.service';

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

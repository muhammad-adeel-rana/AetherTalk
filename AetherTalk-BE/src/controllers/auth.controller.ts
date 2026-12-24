import type { RequestHandler } from 'express';
import type { AuthService } from '../services/auth.service.js';
import {
  loginSchema, logoutSchema, refreshSchema, registerSchema, requestOtpSchema,
} from '../validators/auth.validator.js';
import { toSessionView } from '../views/user.view.js';

export function createAuthController(auth: AuthService) {
  const requestOtp: RequestHandler = async (req, res) => {
    const { phone } = requestOtpSchema.parse(req.body);
    res.json({ ok: true, ...(await auth.requestOtp(phone)) });
  };

  const register: RequestHandler = async (req, res) => {
    const session = await auth.register(registerSchema.parse(req.body));
    res.status(201).json(toSessionView(session));
  };

  const login: RequestHandler = async (req, res) => {
    const { phone, password } = loginSchema.parse(req.body);
    res.json(toSessionView(await auth.login(phone, password)));
  };

  const refresh: RequestHandler = async (req, res) => {
    const { refreshToken } = refreshSchema.parse(req.body);
    res.json(toSessionView(await auth.refresh(refreshToken)));
  };

  const logout: RequestHandler = async (req, res) => {
    const { refreshToken } = logoutSchema.parse(req.body);
    await auth.logout(refreshToken);
    res.json({ ok: true });
  };

  return { requestOtp, register, login, refresh, logout };
}

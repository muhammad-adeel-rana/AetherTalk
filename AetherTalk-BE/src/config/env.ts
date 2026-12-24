import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4100),
  PEER_PORT: z.coerce.number().int().min(1).max(65535).default(9000),
  PEER_PATH: z.string().default('/myapp'),
  DATABASE_URL: z.string().min(1).default('postgres://aethertalk@127.0.0.1:5433/aethertalk'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  OTP_MODE: z.enum(['stub']).default('stub'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
  ACCESS_TOKEN_TTL_SEC: z.coerce.number().int().positive().default(15 * 60),
  REFRESH_TOKEN_TTL_SEC: z.coerce.number().int().positive().default(30 * 24 * 3600),
}).refine(cfg => cfg.NODE_ENV !== 'production' || cfg.OTP_MODE !== 'stub', {
  path: ['OTP_MODE'],
  message: 'The OTP stub cannot run in production. Configure real phone verification before launch.',
});

export const loadConfig = (env: NodeJS.ProcessEnv = process.env) => schema.parse(env);
export type Config = z.infer<typeof schema>;

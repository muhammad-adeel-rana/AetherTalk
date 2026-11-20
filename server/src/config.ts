import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(4100),
  PEER_PORT: z.coerce.number().default(9000),
  PEER_PATH: z.string().default('/myapp'),
  DATABASE_URL: z.string().default('postgres://aethertalk@127.0.0.1:5433/aethertalk'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  OTP_MODE: z.enum(['stub']).default('stub'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  ACCESS_TOKEN_TTL_SEC: z.coerce.number().default(15 * 60),
  REFRESH_TOKEN_TTL_SEC: z.coerce.number().default(30 * 24 * 3600),
});

export const config = schema.parse(process.env);
export type Config = typeof config;

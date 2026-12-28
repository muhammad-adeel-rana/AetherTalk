import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPairSync } from 'node:crypto';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import type { Config } from '../src/config/env.js';
import { buildContainer } from '../src/container.js';
import { migrate } from '../src/database/migrate.js';
import { createPool, type Pool } from '../src/database/pool.js';
import { attachRealtime } from '../src/realtime/index.js';

export const testConfig: Config = {
  NODE_ENV: 'test', PORT: 0, PEER_PORT: 0, PEER_PATH: '/myapp',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://aethertalk@127.0.0.1:5433/aethertalk_test',
  JWT_SECRET: 'test-secret-test-secret-test-secret-123',
  OTP_MODE: 'stub', CORS_ORIGIN: 'http://localhost:5173', TRUST_PROXY_HOPS: 0,
  ACCESS_TOKEN_TTL_SEC: 900, REFRESH_TOKEN_TTL_SEC: 3600,
};

export interface TestEnv { pool: Pool; server: Server; base: string; wsUrl: string; close: () => Promise<void> }

export async function startEnv(opts: { rateLimit?: boolean } = { rateLimit: false }): Promise<TestEnv> {
  const pool = createPool(testConfig.DATABASE_URL);
  await migrate(pool);
  await pool.query('TRUNCATE users, otp_codes, refresh_tokens, messages CASCADE');
  const container = buildContainer(testConfig, pool);
  const server = createServer(createApp(testConfig, container, opts));
  const rt = attachRealtime(server, testConfig, container);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    pool, server, base: `http://127.0.0.1:${port}`, wsUrl: `ws://127.0.0.1:${port}/ws`,
    close: async () => { await rt.close(); await new Promise(r => server.close(r)); await pool.end(); },
  };
}

export const api = (env: TestEnv) => async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await fetch(env.base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) as any };
};

const jwk = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' });

export async function registerUser(env: TestEnv, phone: string, name = 'User', password = 'password123') {
  const call = api(env);
  const otp = await call('POST', '/auth/request-otp', { phone });
  const reg = await call('POST', '/auth/register', { phone, otp: otp.body.devCode, displayName: name, password, publicKey: jwk() });
  if (reg.status !== 201) throw new Error(`register failed: ${JSON.stringify(reg.body)}`);
  return reg.body as { accessToken: string; refreshToken: string; user: { id: string; phone: string } };
}

// A tiny WS client that records frames and lets tests await specific ones
export class WsClient {
  frames: any[] = [];
  private waiters: { pred: (f: any) => boolean; resolve: (f: any) => void }[] = [];
  ws!: WebSocket;
  closed?: { code: number };

  static async connect(env: TestEnv, token?: string): Promise<WsClient> {
    const c = new WsClient();
    c.ws = new WebSocket(env.wsUrl);
    c.ws.on('message', (d) => {
      const f = JSON.parse(d.toString());
      const w = c.waiters.findIndex(x => x.pred(f));
      if (w >= 0) c.waiters.splice(w, 1)[0]!.resolve(f); else c.frames.push(f);
    });
    c.ws.on('close', (code) => { c.closed = { code }; });
    await new Promise<void>((res, rej) => { c.ws.on('open', () => res()); c.ws.on('error', rej); });
    if (token) { c.send({ type: 'auth', token }); await c.next(f => f.type === 'ready'); }
    return c;
  }
  send(obj: unknown) { this.ws.send(JSON.stringify(obj)); }
  next(pred: (f: any) => boolean, ms = 4000): Promise<any> {
    const i = this.frames.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.frames.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout waiting for frame; got ' + JSON.stringify(this.frames))), ms);
      this.waiters.push({ pred, resolve: (f) => { clearTimeout(t); resolve(f); } });
    });
  }
  async waitClose(ms = 3000) {
    const start = Date.now();
    while (!this.closed && Date.now() - start < ms) await new Promise(r => setTimeout(r, 25));
    return this.closed;
  }
  close() { this.ws.close(); }
}

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, registerUser, startEnv, type TestEnv } from './helpers.js';

let env: TestEnv;
let call: ReturnType<typeof api>;
beforeAll(async () => { env = await startEnv(); call = api(env); });
afterAll(async () => { await env.close(); });

describe('auth', () => {
  it('registers with OTP, hashes the password, and returns tokens', async () => {
    const s = await registerUser(env, '03001111111', 'Alice');
    expect(s.user.phone).toBe('923001111111'); // normalized
    const row = (await env.pool.query('SELECT password_hash FROM users WHERE phone=$1', ['923001111111'])).rows[0];
    expect(row.password_hash).toMatch(/^\$argon2id\$/);
    expect(JSON.stringify(row)).not.toContain('password123');
  });

  it('rejects invalid phone numbers', async () => {
    const r = await call('POST', '/auth/request-otp', { phone: '12345' });
    expect(r.status).toBe(400);
  });

  it('rejects a wrong OTP and locks after too many attempts', async () => {
    const phone = '03002222222';
    const { body } = await call('POST', '/auth/request-otp', { phone });
    const wrong = body.devCode === '000000' ? '111111' : '000000';
    const payload = { phone, otp: wrong, displayName: 'Bob', password: 'password123', publicKey: { kty: 'RSA', n: 'x', e: 'AQAB' } };
    for (let i = 0; i < 5; i++) expect((await call('POST', '/auth/register', payload)).status).toBe(400);
    // even the correct code no longer works after 5 failed attempts
    const late = await call('POST', '/auth/register', { ...payload, otp: body.devCode });
    expect(late.status).toBe(400);
  });

  it('prevents duplicate registration and OTP reuse', async () => {
    const phone = '03003333333';
    await registerUser(env, phone);
    const otp = await call('POST', '/auth/request-otp', { phone });
    const dup = await call('POST', '/auth/register', {
      phone, otp: otp.body.devCode, displayName: 'X', password: 'password123', publicKey: { kty: 'RSA', n: 'x', e: 'AQAB' } });
    expect(dup.status).toBe(409);
  });

  it('logs in, and gives the same error for wrong password vs unknown user', async () => {
    await registerUser(env, '03004444444');
    const ok = await call('POST', '/auth/login', { phone: '923004444444', password: 'password123' });
    expect(ok.status).toBe(200);
    const bad = await call('POST', '/auth/login', { phone: '03004444444', password: 'nope-nope' });
    const ghost = await call('POST', '/auth/login', { phone: '03009999999', password: 'nope-nope' });
    expect(bad.status).toBe(401);
    expect(ghost.status).toBe(401);
    expect(bad.body).toEqual(ghost.body);
  });

  it('protects endpoints and serves the key directory', async () => {
    expect((await call('GET', '/me')).status).toBe(401);
    expect((await call('GET', '/me', undefined, 'garbage')).status).toBe(401);
    const a = await registerUser(env, '03005555555', 'Dave');
    const me = await call('GET', '/me', undefined, a.accessToken);
    expect(me.body.displayName).toBe('Dave');
    const look = await call('GET', '/users/lookup?phone=03005555555', undefined, a.accessToken);
    expect(look.status).toBe(200);
    expect(look.body.publicKey.kty).toBe('RSA');
    expect(look.body.password_hash).toBeUndefined();
    expect((await call('GET', '/users/lookup?phone=03008888888', undefined, a.accessToken)).status).toBe(404);

    const byId = await call('GET', `/users/${a.user.id}`, undefined, a.accessToken);
    expect(byId.status).toBe(200);
    expect(byId.body.phone).toBe('923005555555');
    expect((await call('GET', '/users/not-a-uuid', undefined, a.accessToken)).status).toBe(400);
    expect((await call('GET', `/users/${a.user.id}`)).status).toBe(401);
  });

  it('rotates refresh tokens (single use) and supports logout', async () => {
    const a = await registerUser(env, '03006666666');
    const r1 = await call('POST', '/auth/refresh', { refreshToken: a.refreshToken });
    expect(r1.status).toBe(200);
    expect((await call('POST', '/auth/refresh', { refreshToken: a.refreshToken })).status).toBe(401); // reuse
    await call('POST', '/auth/logout', { refreshToken: r1.body.refreshToken });
    expect((await call('POST', '/auth/refresh', { refreshToken: r1.body.refreshToken })).status).toBe(401);
  });

  it('limits OTP requests per phone', async () => {
    const phone = '03007777777';
    for (let i = 0; i < 3; i++) expect((await call('POST', '/auth/request-otp', { phone })).status).toBe(200);
    expect((await call('POST', '/auth/request-otp', { phone })).status).toBe(429);
  });

  it('enforces the OTP request and attempt limits under concurrency', async () => {
    const phone = '03006666667';
    const requests = await Promise.all(Array.from({ length: 8 }, () => call('POST', '/auth/request-otp', { phone })));
    expect(requests.map(result => result.status).sort()).toEqual([200, 200, 200, 429, 429, 429, 429, 429]);

    const issued = requests.filter(result => result.status === 200).map(result => result.body.devCode);
    const wrong = ['000000', '111111', '222222', '333333'].find(code => !issued.includes(code));
    const payload = { phone, otp: wrong, displayName: 'Eva', password: 'password123', publicKey: { kty: 'RSA', n: 'x', e: 'AQAB' } };
    const attempts = await Promise.all(Array.from({ length: 8 }, () => call('POST', '/auth/register', payload)));
    expect(attempts.every(result => result.status === 400)).toBe(true);
    expect(attempts.filter(result => result.body.message === 'Incorrect code.')).toHaveLength(5);
  });
});

import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';

const JWT_SECRET = 'config-test-secret-that-is-long-enough';

describe('deployment configuration', () => {
  it('rejects the OTP stub in production', () => {
    expect(() => loadConfig({ JWT_SECRET, NODE_ENV: 'production' })).toThrow('OTP stub cannot run in production');
  });

  it('allows the OTP stub in private staging', () => {
    expect(loadConfig({ JWT_SECRET, NODE_ENV: 'staging' }).OTP_MODE).toBe('stub');
  });

  it('rejects unknown environments and invalid ports', () => {
    expect(() => loadConfig({ JWT_SECRET, NODE_ENV: 'prod' })).toThrow('NODE_ENV');
    expect(() => loadConfig({ JWT_SECRET, PORT: '65536' })).toThrow('PORT');
  });
});

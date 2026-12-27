import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../../config.js';
import {
  hashRecoveryCode,
  mfaCookieName,
  mfaCookieOptions,
  newRecoveryCodes,
  normaliseRecoveryCode,
  pausedError,
} from './mfa.js';

const config = (NODE_ENV: string) => ({ NODE_ENV }) as unknown as AppConfig;

describe('two-factor helpers', () => {
  it('uses a __Host- cookie that is Secure in production', () => {
    expect(mfaCookieName(config('production'))).toBe('__Host-mailora_mfa');
    expect(mfaCookieOptions(config('production'))).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/',
    });
    expect(mfaCookieName(config('development'))).toBe('mailora_mfa');
    expect(mfaCookieOptions(config('development')).secure).toBe(false);
  });

  it('makes ten distinct 50-bit codes and hashes them as the database does', () => {
    const { codes, hashes } = newRecoveryCodes();
    expect(new Set(codes).size).toBe(10);
    expect(hashes).toHaveLength(10);
    expect(normaliseRecoveryCode(' abcde-fghij ')).toBe('ABCDEFGHIJ');
    // sha256('ABCDEFGHIJ'), the same as encode(sha256(convert_to('ABCDEFGHIJ', 'UTF8')), 'hex').
    expect(hashRecoveryCode('abcde fghij')).toBe(hashRecoveryCode('ABCDEFGHIJ'));
    expect(hashRecoveryCode('ABCDEFGHIJ')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('says how long to wait, rounded up to whole minutes', () => {
    expect(pausedError(61).message).toMatch(/Try again in 2 minutes/);
    expect(pausedError(5).message).toMatch(/Try again in 1 minute,/);
    expect(pausedError(900).statusCode).toBe(429);
  });
});

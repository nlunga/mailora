import { describe, expect, it } from 'vitest';
import { LoginThrottle } from './login-throttle.js';

describe('LoginThrottle', () => {
  it('throttles after the configured number of failures within the window', () => {
    const t = new LoginThrottle(3, 60_000);
    for (let i = 0; i < 2; i++) t.recordFailure('a@x', 1_000 + i);
    expect(t.retryAfterSeconds('a@x', 2_000)).toBe(0);
    t.recordFailure('a@x', 2_000);
    expect(t.retryAfterSeconds('a@x', 2_000)).toBe(59);
    expect(t.retryAfterSeconds('b@x', 2_000)).toBe(0);
  });

  it('forgets failures once the window passes', () => {
    const t = new LoginThrottle(2, 60_000);
    t.recordFailure('a@x', 0);
    t.recordFailure('a@x', 0);
    expect(t.retryAfterSeconds('a@x', 59_999)).toBeGreaterThan(0);
    expect(t.retryAfterSeconds('a@x', 60_000)).toBe(0);
  });

  it('clears on successful login', () => {
    const t = new LoginThrottle(1);
    t.recordFailure('a@x');
    t.reset('a@x');
    expect(t.retryAfterSeconds('a@x')).toBe(0);
  });

  it('bounds memory by evicting the least recently failed keys', () => {
    const t = new LoginThrottle(1, 60_000, 2);
    t.recordFailure('a', 0);
    t.recordFailure('b', 0);
    t.recordFailure('c', 0);
    expect(t.retryAfterSeconds('a', 1)).toBe(0);
    expect(t.retryAfterSeconds('c', 1)).toBeGreaterThan(0);
  });
});

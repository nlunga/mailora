/**
 * Per-account failed-login throttle, complementing the per-IP rate limit so
 * that rotating IPs cannot brute-force one account.
 *
 * In-memory and bounded, like the per-IP limiter: correct for the single API
 * process this deployment runs (ADR-0001). Trade-off: an attacker can make one
 * targeted account wait out the window; they cannot affect other accounts.
 */
export class LoginThrottle {
  private readonly failures = new Map<string, number[]>();

  constructor(
    private readonly maxFailures: number,
    private readonly windowMs = 15 * 60 * 1000,
    private readonly maxKeys = 10_000,
  ) {}

  /** Seconds until the account may try again, or 0 if not throttled. */
  retryAfterSeconds(key: string, now = Date.now()): number {
    const recent = this.recent(key, now);
    if (recent.length < this.maxFailures) return 0;
    const oldest = recent[recent.length - this.maxFailures]!;
    return Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
  }

  recordFailure(key: string, now = Date.now()): void {
    const recent = this.recent(key, now);
    recent.push(now);
    this.failures.delete(key); // re-insert to keep Map order = recency
    this.failures.set(key, recent.slice(-this.maxFailures));
    while (this.failures.size > this.maxKeys) {
      const oldestKey = this.failures.keys().next().value;
      if (oldestKey === undefined) break;
      this.failures.delete(oldestKey);
    }
  }

  reset(key: string): void {
    this.failures.delete(key);
  }

  private recent(key: string, now: number): number[] {
    return (this.failures.get(key) ?? []).filter((t) => now - t < this.windowMs);
  }
}

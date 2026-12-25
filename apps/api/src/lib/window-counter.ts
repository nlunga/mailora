/**
 * Fixed-window counters kept in memory: correct for the single API process
 * this deployment runs (ADR-0001), like @fastify/rate-limit's own store.
 * Bounded: when it holds `maxKeys` keys, expired windows are dropped first,
 * then the oldest keys, so a flood of distinct keys cannot grow it without end.
 */
export class WindowCounter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly maxKeys = 50_000,
  ) {}

  /** Count one hit for `key`; false if it is over the limit (the hit is not counted then). */
  hit(key: string, now = Date.now()): boolean {
    return this.take(key, now).allowed;
  }

  /**
   * Count one hit for `key` and say how many are left in this window and
   * when it resets (for RateLimit headers). A refused hit is not counted.
   */
  take(key: string, now = Date.now()): { allowed: boolean; remaining: number; resetMs: number } {
    const w = this.window(key, now);
    const resetMs = Math.max(0, w.start + this.windowMs - now);
    if (w.count >= this.max) return { allowed: false, remaining: 0, resetMs };
    w.count += 1;
    return { allowed: true, remaining: this.max - w.count, resetMs };
  }

  /** Whether `key` is already at the limit, without counting a hit. */
  isOver(key: string, now = Date.now()): boolean {
    const w = this.windows.get(key);
    return !!w && now - w.start < this.windowMs && w.count >= this.max;
  }

  private window(key: string, now: number): { start: number; count: number } {
    let w = this.windows.get(key);
    if (!w || now - w.start >= this.windowMs) {
      if (!w && this.windows.size >= this.maxKeys) this.evict(now);
      w = { start: now, count: 0 };
      this.windows.delete(key);
      this.windows.set(key, w);
    }
    return w;
  }

  get size(): number {
    return this.windows.size;
  }

  private evict(now: number): void {
    for (const [k, w] of this.windows) {
      if (now - w.start >= this.windowMs) this.windows.delete(k);
    }
    // Still full: drop the oldest tenth (Map keeps insertion order).
    if (this.windows.size >= this.maxKeys) {
      let drop = Math.ceil(this.maxKeys / 10);
      for (const k of this.windows.keys()) {
        if (drop-- <= 0) break;
        this.windows.delete(k);
      }
    }
  }
}

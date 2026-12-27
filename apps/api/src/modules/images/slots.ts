/**
 * A fixed number of places for uploads and imports being received or
 * processed (ADR-0022). Without it every waiting request would keep its body
 * (up to 10 MiB) in memory behind the one-at-a-time optimiser.
 */
export class Slots {
  private used = 0;

  constructor(readonly max: number) {}

  get inUse(): number {
    return this.used;
  }

  /** A release function (safe to call more than once), or null when all places are taken. */
  tryTake(): (() => void) | null {
    if (this.used >= this.max) return null;
    this.used += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.used -= 1;
    };
  }
}

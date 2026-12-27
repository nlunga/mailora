/**
 * Rate limits shared by every process (AUD-228, AUD-235, AUD-203): fixed
 * windows counted in PostgreSQL through `app_rate_take`, so a second API
 * instance or worker cannot double them. Keys are hashed before they leave
 * the process; nothing readable (an address, a key id) is stored.
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import type { WindowCounter } from './window-counter.js';

export interface RateTake {
  allowed: boolean;
  remaining: number;
  resetMs: number;
}

export interface RateCounter {
  /** Count one hit for `key`; a refused hit is not counted. */
  take(key: string): Promise<RateTake>;
  /** Whether `key` is already at the limit, without counting a hit. */
  isOver(key: string): Promise<boolean>;
}

const hashKey = (key: string) => createHash('sha256').update(key).digest();

/** A counter kept in the database. `scope` names the limit (at most 40 characters). */
export function databaseRateCounter(
  db: Database,
  scope: string,
  max: number,
  windowMs: number,
): RateCounter {
  const seconds = Math.max(1, Math.round(windowMs / 1000));
  return {
    async take(key) {
      const [row] = (
        await db.execute<{ allowed: boolean; remaining: number; reset_ms: number }>(
          sql`select allowed, remaining, reset_ms from app_rate_take(${scope}, ${hashKey(key)}, ${max}, ${seconds})`,
        )
      ).rows;
      return {
        allowed: row?.allowed ?? false,
        remaining: Number(row?.remaining ?? 0),
        resetMs: Number(row?.reset_ms ?? windowMs),
      };
    },
    async isOver(key) {
      const [row] = (
        await db.execute<{ over: boolean }>(
          sql`select app_rate_is_over(${scope}, ${hashKey(key)}, ${max}, ${seconds}) as over`,
        )
      ).rows;
      return row?.over ?? false;
    },
  };
}

/** The same interface over an in-memory counter (tests, and limits a process may keep alone). */
export function memoryRateCounter(counter: WindowCounter): RateCounter {
  return {
    take: async (key) => counter.take(key),
    isOver: async (key) => counter.isOver(key),
  };
}

/** Requests the worker sends to customer addresses (AUD-203). */
export const OUTBOUND_LIMITS = {
  /** Per organisation and host, a minute. */
  perOrganisationHost: 60,
  /**
   * Per host across all organisations, a minute: a ceiling against many
   * accounts aimed at one address, set well above what the worker sends
   * (concurrency 2), so shared receivers (automation services, chat
   * webhooks) are not starved by ordinary use.
   */
  perHost: 6000,
  /** How long a held-back request waits before it is tried again. */
  holdSeconds: 30,
} as const;

/**
 * Whether the worker may send a request to `url` for an organisation now:
 * at most OUTBOUND_LIMITS a minute to one host, so no customer can use the
 * worker to flood an address (AUD-203). The host is compared lower-cased.
 */
export type OutboundLimit = (organisationId: string, url: string) => Promise<boolean>;

export function createOutboundLimit(
  perOrganisationHost: RateCounter,
  perHost: RateCounter,
): OutboundLimit {
  return async (organisationId, url) => {
    let host: string;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return true; // Not a URL: the request itself fails, nothing reaches a host.
    }
    // The shared ceiling is read first, so a call it holds back does not spend
    // the organisation's own allowance (only a race between the read and the
    // take can still do that).
    if (await perHost.isOver(host)) return false;
    if (!(await perOrganisationHost.take(`${organisationId} ${host}`)).allowed) return false;
    return (await perHost.take(host)).allowed;
  };
}

export function databaseOutboundLimit(db: Database): OutboundLimit {
  return createOutboundLimit(
    databaseRateCounter(db, 'outbound_org_host', OUTBOUND_LIMITS.perOrganisationHost, 60_000),
    databaseRateCounter(db, 'outbound_host', OUTBOUND_LIMITS.perHost, 60_000),
  );
}

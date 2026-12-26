/**
 * Server errors worth an operator's look (ADR-0017): unhandled API errors and
 * problems logged by billing. They show in the admin portal and drive a
 * resource warning. Never store request bodies, addresses or secrets here:
 * a code, a short message and the route are enough to start looking.
 */
import type { Executor } from '../db/client.js';
import { platformErrors } from '../db/schema/index.js';
import { WindowCounter } from './window-counter.js';

/** At most 60 rows a minute per process: a flood of errors cannot fill the table. */
const budget = new WindowCounter(60, 60_000, 16);

export interface PlatformErrorEntry {
  source: 'api' | 'worker' | 'billing';
  code: string;
  message?: string | null;
  route?: string | null;
  organisationId?: string | null;
}

/** Record an error; never throws (recording must not cause another failure). */
export async function recordPlatformError(db: Executor, entry: PlatformErrorEntry): Promise<void> {
  if (!budget.hit(entry.source)) return;
  try {
    await db.insert(platformErrors).values({
      source: entry.source,
      code: entry.code.slice(0, 100),
      message: entry.message?.slice(0, 300) ?? null,
      route: entry.route?.slice(0, 200) ?? null,
      organisationId: entry.organisationId ?? null,
    });
  } catch {
    // The database may be what failed.
  }
}

/** The error's class or code, without its message (which may quote data). */
export function errorCode(err: unknown): string {
  const e = err as { code?: unknown; name?: unknown };
  if (typeof e?.code === 'string' && e.code) return e.code;
  if (typeof e?.name === 'string' && e.name) return e.name;
  return 'Error';
}

interface WarnErrorLog {
  warn: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
}

/**
 * A logger whose errors are also recorded for the admin portal (billing's
 * "someone must look" problems). The message is the fixed log text, plus the
 * payment reference if there is one (our own `mlr-…` id, which the
 * administrator looks up in Paystack); the rest of the logged object stays in
 * the log only.
 */
export function recordingLog(
  log: WarnErrorLog,
  db: Executor,
  source: PlatformErrorEntry['source'],
): WarnErrorLog {
  return {
    warn: (obj, msg) => log.warn(obj, msg),
    error: (obj, msg) => {
      log.error(obj, msg);
      const { organisationId, reference } = obj as {
        organisationId?: unknown;
        reference?: unknown;
      };
      const ref =
        typeof reference === 'string' && /^[\w-]{1,64}$/.test(reference) ? reference : null;
      void recordPlatformError(db, {
        source,
        code: 'logged_error',
        message: ref ? `${msg} (reference ${ref})` : msg,
        organisationId: typeof organisationId === 'string' ? organisationId : null,
      });
    },
  };
}

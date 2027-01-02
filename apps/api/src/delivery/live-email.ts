/**
 * Real copies of a staging server's email (ADR-0038).
 *
 * The usual provider is a mail catcher, and stays so: its answer alone
 * decides what a campaign or job records. After it accepts a message, and
 * only while an administrator has real email on, the same message also goes
 * through the live relay. The database is asked before every message, by its
 * own clock, so expiry and "turn off" apply to the very next one; if it cannot
 * answer, nothing goes out.
 *
 * A failed copy is counted for the portal and never retried or thrown: a
 * retry would send again what has already gone.
 *
 * A copy that times out may still be waiting in the relay's queue. Until it
 * settles no other is handed over, so a hung relay cannot collect a backlog
 * that would go out after real email is turned off (AUD-609).
 */
import { sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { errorCode } from '../lib/platform-errors.js';
import type { Mailer } from '../mail/mailer.js';
import type { DeliveryProvider } from './providers.js';

export interface LiveRelay {
  provider: DeliveryProvider;
  mailer: Mailer;
  log: { warn: (obj: object, msg: string) => void };
  /** Longest a copy may hold up delivery. */
  timeoutMs?: number;
}

export function withLiveCopies(
  db: Database,
  usual: { provider: DeliveryProvider; mailer: Mailer },
  live: LiveRelay,
): { provider: DeliveryProvider; mailer: Mailer } {
  /** Copies given up on that the relay has not answered yet. */
  let overdue = 0;

  async function attempt(send: () => Promise<string | null>): Promise<string | null> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), live.timeoutMs ?? 20_000);
    });
    // Codes only: a relay's reply can quote the address.
    const sending = send().catch(errorCode);
    const failure = await Promise.race([sending, timeout]);
    clearTimeout(timer);
    if (failure === 'timeout') {
      overdue += 1;
      void sending.then(() => (overdue -= 1));
    }
    return failure;
  }

  /** `send` answers null when the relay took the message, or a short failure code. */
  async function copy(send: () => Promise<string | null>): Promise<void> {
    try {
      const [row] = (
        await db.execute<{ id: string | null }>(sql`select app_live_email_window() as id`)
      ).rows;
      if (!row?.id) return;
      const failure = overdue > 0 ? 'relay_busy' : await attempt(send);
      if (failure) live.log.warn({ code: failure }, 'real copy of a staging email not sent');
      await db.execute(sql`select app_live_email_result(${row.id}::uuid, ${failure})`);
    } catch (err) {
      live.log.warn({ code: errorCode(err) }, 'could not check or record real staging email');
    }
  }

  return {
    provider: {
      name: usual.provider.name,
      async send(message) {
        const outcome = await usual.provider.send(message);
        if (outcome.ok) {
          await copy(async () => {
            const real = await live.provider.send(message);
            return real.ok ? null : real.code;
          });
        }
        return outcome;
      },
      close() {
        usual.provider.close();
        live.provider.close();
      },
    },
    mailer: {
      async send(email) {
        const result = await usual.mailer.send(email);
        await copy(async () => {
          await live.mailer.send(email);
          return null;
        });
        return result;
      },
      close() {
        usual.mailer.close();
        live.mailer.close();
      },
    },
  };
}

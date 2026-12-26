/**
 * Create Mailora's paid plans in Paystack and store their plan codes
 * (ADR-0016). Run once per Paystack account (test, then live), and again
 * after adding a plan. A plan that already has a code is left alone: to
 * change a price, create a new plan in Paystack and update the code by hand,
 * because Paystack keeps existing subscribers on the old amount.
 *
 *   npm run billing:sync-plans -w @mailora/api            # show what would happen
 *   npm run billing:sync-plans -w @mailora/api -- --apply # create and store
 *
 * Needs PAYSTACK_SECRET_KEY and DATABASE_MIGRATION_URL (the plans table is
 * read-only for the application role).
 */
import pg from 'pg';

const say = (line: string) => process.stdout.write(`${line}\n`);

const apply = process.argv.includes('--apply');
const secret = process.env.PAYSTACK_SECRET_KEY;
const url = process.env.DATABASE_MIGRATION_URL;
if (!secret || !/^sk_(live|test)_/.test(secret)) throw new Error('Set PAYSTACK_SECRET_KEY');
if (!url) throw new Error('Set DATABASE_MIGRATION_URL');

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const { rows } = await client.query<{ key: string; name: string; price_minor: number }>(
    `select key, name, price_minor from plans
     where self_serve and price_minor > 0 and paystack_plan_code is null
     order by sort_order`,
  );
  if (rows.length === 0) say('Every paid plan already has a Paystack plan code.');
  for (const plan of rows) {
    const label = `${plan.name} (R ${(plan.price_minor / 100).toFixed(2)} a month)`;
    if (!apply) {
      say(`Would create: ${label}`);
      continue;
    }
    const res = await fetch('https://api.paystack.co/plan', {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: `Mailora ${plan.name}`,
        amount: plan.price_minor,
        interval: 'monthly',
        currency: 'ZAR',
        // Mailora sends its own receipts and invoices.
        send_invoices: false,
        send_sms: false,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: { plan_code?: string };
    };
    const code = body.data?.plan_code;
    if (!res.ok || body.status !== true || !code) {
      throw new Error(`Paystack refused ${plan.name}: ${body.message ?? `HTTP ${res.status}`}`);
    }
    await client.query(
      `update plans set paystack_plan_code = $2, updated_at = now() where key = $1`,
      [plan.key, code],
    );
    say(`Created ${label}: ${code}`);
  }
  if (!apply && rows.length > 0) say('Run again with --apply to create them.');
} finally {
  await client.end();
}

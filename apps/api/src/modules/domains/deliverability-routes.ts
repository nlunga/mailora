/**
 * The deliverability overview (brief §12.2): the organisation's sending
 * domains, the last 30 days of sends, bounces and complaints, suppression,
 * automatic pauses and warnings. Read-only; `deliverability:read`.
 *
 * Figures come from Mailora's own records and the provider's events, so they
 * describe what Mailora sent and heard back. They do not, and cannot, show
 * inbox placement.
 */
import type { FastifyInstance } from 'fastify';
import { asc, eq, sql } from 'drizzle-orm';
import {
  DELIVERABILITY_THRESHOLDS as T,
  type DeliverabilityDay,
  type DeliverabilityOverview,
  type DomainIssue,
  type RecipientFailure,
  deliverabilitySettingsSchema,
} from '@mailora/shared';
import { organisations, sendingDomains } from '../../db/schema/index.js';
import { recordAudit } from '../../lib/audit.js';
import { parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { domainView } from './service.js';

const percent = (rate: number) => `${(rate * 100).toFixed(rate < 0.01 ? 2 : 1)}%`;

export async function deliverabilityRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/api/deliverability',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: userRateLimitKey } } },
    async (request) => {
      const auth = await requireAuth(request);
      return inActiveOrganisation(
        app.db,
        auth,
        'deliverability:read',
        async ({ tx, organisationId }): Promise<DeliverabilityOverview> => {
          const org = organisationId;
          // Whole UTC days: today and the 29 before it.
          const since = sql`date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' - interval '${sql.raw(String(T.periodDays - 1))} days'`;
          const dayOf = (column: string) =>
            sql.raw(`to_char((${column} at time zone 'UTC')::date, 'YYYY-MM-DD')`);

          const domainRows = await tx
            .select()
            .from(sendingDomains)
            .where(eq(sendingDomains.organisationId, org))
            .orderBy(asc(sendingDomains.domain));
          const domains = domainRows.map((r) =>
            domainView(r, {
              spfInclude: app.config.SENDING_SPF_INCLUDE,
              trackingTarget: new URL(app.config.APP_ORIGIN).hostname,
            }),
          );

          const sent = await tx.execute<{ day: string; sent: number; delivered: number }>(sql`
            select ${dayOf('sent_at')} as day, count(*)::int as sent, count(delivered_at)::int as delivered
            from campaign_recipients
            where organisation_id = ${org} and sent_at is not null and sent_at >= ${since}
            group by 1`);
          const bounces = await tx.execute<{ day: string; hard: number; soft: number }>(sql`
            select ${dayOf('bounced_at')} as day,
              count(*) filter (where bounce_type = 'hard')::int as hard,
              count(*) filter (where bounce_type = 'soft')::int as soft
            from campaign_recipients
            where organisation_id = ${org} and bounced_at is not null and bounced_at >= ${since}
            group by 1`);
          const complaints = await tx.execute<{ day: string; n: number }>(sql`
            select ${dayOf('complained_at')} as day, count(*)::int as n
            from campaign_recipients
            where organisation_id = ${org} and complained_at is not null and complained_at >= ${since}
            group by 1`);
          const [unsubscribes] = (
            await tx.execute<{ n: number }>(sql`
              select count(*)::int as n from campaign_recipients
              where organisation_id = ${org} and unsubscribed_at is not null and unsubscribed_at >= ${since}`)
          ).rows;
          const failures = await tx.execute<{
            status: string;
            failure: RecipientFailure;
            n: number;
          }>(sql`
            select r.status, r.failure, count(*)::int as n
            from campaigns c
            join campaign_recipients r on r.campaign_id = c.id and r.organisation_id = c.organisation_id
            where c.organisation_id = ${org} and c.started_at >= ${since}
              and r.status in ('failed', 'skipped') and r.failure is not null
            group by 1, 2`);
          const [last24] = (
            await tx.execute<{ n: number }>(sql`
              select count(*)::int as n from campaign_recipients
              where organisation_id = ${org} and sent_at is not null
                and sent_at >= now() - interval '24 hours'`)
          ).rows;
          const suppressedByReason = await tx.execute<{ reason: string; n: number }>(sql`
            select reason::text, count(*)::int as n from suppressed_addresses
            where organisation_id = ${org} group by 1 order by 2 desc`);
          const inactive = await tx.execute<{ email_status: string; n: number }>(sql`
            select email_status::text, count(*)::int as n from contacts
            where organisation_id = ${org} and email_status <> 'active' group by 1`);
          const pauses = await tx.execute<{
            campaign_id: string;
            name: string | null;
            status: string | null;
            paused_at: string;
            reason: string | null;
            cause: string | null;
          }>(sql`
            select a.target_id as campaign_id, c.name, c.status::text, a.created_at as paused_at,
              a.metadata->>'reason' as reason, a.metadata->>'cause' as cause
            from audit_logs a
            left join campaigns c on c.organisation_id = a.organisation_id and c.id::text = a.target_id
            where a.organisation_id = ${org} and a.action = 'campaign.paused'
              and a.metadata->>'automatic' = 'true' and a.created_at >= ${since}
            order by a.created_at desc
            limit 20`);

          // One entry per day, oldest first, zeros where nothing happened.
          const byDay = new Map<string, DeliverabilityDay>();
          const today = new Date();
          for (let i = T.periodDays - 1; i >= 0; i -= 1) {
            const d = new Date(
              Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i),
            );
            const day = d.toISOString().slice(0, 10);
            byDay.set(day, {
              day,
              sent: 0,
              delivered: 0,
              hardBounces: 0,
              softBounces: 0,
              complaints: 0,
            });
          }
          for (const r of sent.rows) {
            const e = byDay.get(r.day);
            if (e) Object.assign(e, { sent: r.sent, delivered: r.delivered });
          }
          for (const r of bounces.rows) {
            const e = byDay.get(r.day);
            if (e) Object.assign(e, { hardBounces: r.hard, softBounces: r.soft });
          }
          for (const r of complaints.rows) {
            const e = byDay.get(r.day);
            if (e) e.complaints = r.n;
          }
          const days = [...byDay.values()];
          const sum = (k: keyof Omit<DeliverabilityDay, 'day'>) =>
            days.reduce((n, d) => n + d[k], 0);
          const totals = {
            sent: sum('sent'),
            delivered: sum('delivered'),
            hardBounces: sum('hardBounces'),
            softBounces: sum('softBounces'),
            complaints: sum('complaints'),
            unsubscribes: unsubscribes?.n ?? 0,
            failed: failures.rows.filter((r) => r.status === 'failed').reduce((n, r) => n + r.n, 0),
            skipped: failures.rows
              .filter((r) => r.status === 'skipped')
              .reduce((n, r) => n + r.n, 0),
          };
          const enough = totals.sent >= T.minimumVolume;
          const bounceRate = enough ? totals.hardBounces / totals.sent : null;
          const complaintRate = enough ? totals.complaints / totals.sent : null;
          const sentLast24Hours = last24?.n ?? 0;
          const dailyAverage = Math.round(
            Math.max(0, totals.sent - sentLast24Hours) / (T.periodDays - 1),
          );
          const automaticPauses = pauses.rows.map((p) => ({
            campaignId: p.campaign_id,
            name: p.name ?? 'Deleted campaign',
            pausedAt: new Date(p.paused_at).toISOString(),
            reason: p.reason ?? '',
            cause:
              p.cause === 'sending_domain' ? ('sending_domain' as const) : ('provider' as const),
            stillPaused: p.status === 'paused',
          }));

          const warnings: DomainIssue[] = [];
          const warn = (severity: DomainIssue['severity'], code: string, message: string) =>
            warnings.push({ severity, code, message });
          // Under the development-only `warn` policy unverified domains send
          // unsigned mail, so the warnings say that instead of "cannot send".
          const required = app.config.SENDING_DOMAIN_POLICY === 'require';
          if (!domains.some((d) => d.ready)) {
            warn(
              required ? 'error' : 'warning',
              'NO_VERIFIED_DOMAIN',
              !required
                ? 'No sending domain is verified. This server sends unsigned mail from unverified domains (development only): verify one before sending for real.'
                : domains.length === 0
                  ? 'Add and verify a sending domain: campaigns can only be sent from a verified domain.'
                  : 'None of your sending domains is verified yet: campaigns cannot be sent until one is.',
            );
          }
          for (const d of domains) {
            if (!d.ready && d.verifiedAt) {
              warn(
                required ? 'error' : 'warning',
                'DOMAIN_VERIFICATION_LOST',
                required
                  ? `${d.domain} is no longer verified. Campaigns from it pause until it is: open the domain to see why.`
                  : `${d.domain} is no longer verified, so its mail goes out unsigned (development only): open the domain to see why.`,
              );
            }
            if (d.ready && d.dmarc.status === 'missing') {
              warn('warning', 'DMARC_MISSING', `${d.domain} has no DMARC record.`);
            }
            if (d.spf.status === 'invalid') {
              warn(
                'warning',
                'SPF_INVALID',
                `${d.domain} has an SPF record receivers will reject.`,
              );
            }
          }
          if (bounceRate !== null && bounceRate >= T.bounceRateWarning) {
            warn(
              bounceRate >= T.bounceRateCritical ? 'error' : 'warning',
              'HIGH_BOUNCE_RATE',
              `${percent(bounceRate)} of emails in the last ${T.periodDays} days hard-bounced. Remove old or unconfirmed addresses; mailbox providers treat high bounce rates as a sign of a poor list.`,
            );
          }
          if (complaintRate !== null && complaintRate >= T.complaintRateWarning) {
            warn(
              complaintRate >= T.complaintRateCritical ? 'error' : 'warning',
              'HIGH_COMPLAINT_RATE',
              `${percent(complaintRate)} of recipients marked emails as spam. Gmail and Yahoo ask senders to stay under 0.3% (ideally 0.1%): send only to people who asked, and make unsubscribing easy.`,
            );
          }
          const stillPaused = automaticPauses.filter(
            (p) => p.stillPaused && p.cause === 'provider',
          );
          if (stillPaused.length > 0) {
            warn(
              'warning',
              'PROVIDER_RESTRICTION',
              `${stillPaused.length === 1 ? 'A campaign is' : `${stillPaused.length} campaigns are`} paused because the email provider refused or could not take messages. See the reasons below.`,
            );
          }
          if (
            sentLast24Hours >= T.minimumVolume &&
            sentLast24Hours > T.spikeFactor * Math.max(dailyAverage, 1)
          ) {
            warn(
              'warning',
              'SENDING_SPIKE',
              `${sentLast24Hours.toLocaleString('en')} emails went out in the last 24 hours, far above your daily average (${dailyAverage.toLocaleString('en')}). Sudden jumps can trip mailbox providers' filters; build volume up gradually.`,
            );
          }

          const [settings] = await tx
            .select({ softBounceLimit: organisations.softBounceLimit })
            .from(organisations)
            .where(eq(organisations.id, org));
          return {
            periodDays: T.periodDays,
            softBounceLimit: settings?.softBounceLimit ?? null,
            domains: domains.map(({ id, domain, ready, dkim, spf, dmarc, provider }) => ({
              id,
              domain,
              ready,
              dkim,
              spf,
              dmarc,
              provider,
            })),
            totals,
            bounceRate,
            complaintRate,
            days,
            failures: failures.rows
              .filter((r) => r.status === 'failed')
              .map((r) => ({ failure: r.failure, count: r.n }))
              .sort((a, b) => b.count - a.count),
            suppression: {
              suppressedAddresses: suppressedByReason.rows.reduce((n, r) => n + r.n, 0),
              byReason: suppressedByReason.rows.map((r) => ({ reason: r.reason, count: r.n })),
              bouncedContacts: inactive.rows.find((r) => r.email_status === 'bounced')?.n ?? 0,
              suppressedContacts:
                inactive.rows.find((r) => r.email_status === 'suppressed')?.n ?? 0,
            },
            automaticPauses,
            sending: {
              ratePerSecond: app.config.DELIVERY_RATE_PER_SECOND,
              sentLast24Hours,
              dailyAverage,
            },
            warnings,
          };
        },
      );
    },
  );

  /** Deliverability settings (ADR-0030). */
  app.patch('/api/deliverability/settings', async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseInput(deliverabilitySettingsSchema, request.body);
    await inActiveOrganisation(
      app.db,
      auth,
      'deliverability:manage',
      async ({ tx, organisationId }) => {
        const [before] = await tx
          .select({ softBounceLimit: organisations.softBounceLimit })
          .from(organisations)
          .where(eq(organisations.id, organisationId))
          .for('update');
        if (before?.softBounceLimit === input.softBounceLimit) return;
        await tx
          .update(organisations)
          .set({ softBounceLimit: input.softBounceLimit, updatedAt: new Date() })
          .where(eq(organisations.id, organisationId));
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'deliverability.settings_updated',
          targetType: 'organisation',
          targetId: organisationId,
          metadata: {
            softBounceLimit: { from: before?.softBounceLimit ?? null, to: input.softBounceLimit },
          },
          ipAddress: clientMeta(request).ipAddress,
        });
      },
    );
    reply.code(204);
  });
}

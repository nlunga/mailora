/**
 * RSS campaigns (ADR-0029): the feed and its schedule, starting, and the
 * issues sent so far.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import {
  CAMPAIGN_STATUS_LABELS,
  RSS_LIMITS,
  WEEKDAY_NAMES,
  type CampaignCheck,
  type CampaignDetail,
  type RssSettings,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Dialog } from '../../components/ui/Dialog';
import { SelectField } from '../../components/ui/SelectField';
import { TextField } from '../../components/ui/TextField';
import { useCampaignAction } from './api';
import { STATUS_TONES, formatWhen } from './CampaignsPage';

/** The time zones the browser knows, with the current one kept even if it is not listed. */
function timeZones(current: string): string[] {
  const listed =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const all = new Set(['UTC', ...listed]);
  all.add(current);
  return [...all];
}

const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

/** How often, in words: "Every Monday at 09:00 (Africa/Johannesburg)". */
export function rssScheduleText(s: RssSettings): string {
  const when = s.frequency === 'daily' ? 'Every day' : `Every ${WEEKDAY_NAMES[s.weekday]}`;
  return `${when} at ${hourLabel(s.hour)} (${s.timeZone})`;
}

export function RssFieldset({
  value,
  onChange,
  disabled,
  error,
  feedError,
}: {
  value: RssSettings;
  onChange: (v: RssSettings) => void;
  disabled: boolean;
  error?: string;
  feedError?: string;
}) {
  const set = <K extends keyof RssSettings>(key: K, v: RssSettings[K]) =>
    onChange({ ...value, [key]: v });
  return (
    <fieldset disabled={disabled} className="flex flex-col gap-4">
      <legend className="mb-2 text-base font-semibold text-ink-900">Feed</legend>
      <TextField
        label="Feed address"
        type="url"
        value={value.feedUrl}
        onChange={(e) => set('feedUrl', e.target.value)}
        maxLength={RSS_LIMITS.feedUrl}
        placeholder="https://example.com/feed.xml"
        error={feedError}
        hint="An RSS or Atom feed, such as your blog’s. It must start with https://."
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label="How often"
          value={value.frequency}
          onChange={(e) => set('frequency', e.target.value as RssSettings['frequency'])}
          options={[
            { value: 'daily', label: 'Daily' },
            { value: 'weekly', label: 'Weekly' },
          ]}
        />
        {value.frequency === 'weekly' && (
          <SelectField
            label="On"
            value={String(value.weekday)}
            onChange={(e) => set('weekday', Number(e.target.value))}
            options={WEEKDAY_NAMES.map((d, i) => ({ value: String(i), label: d }))}
          />
        )}
        <SelectField
          label="At"
          value={String(value.hour)}
          onChange={(e) => set('hour', Number(e.target.value))}
          options={Array.from({ length: 24 }, (_, h) => ({
            value: String(h),
            label: hourLabel(h),
          }))}
        />
        <SelectField
          label="Time zone"
          value={value.timeZone}
          onChange={(e) => set('timeZone', e.target.value)}
          options={timeZones(value.timeZone).map((z) => ({ value: z, label: z }))}
        />
        <SelectField
          label="Posts per email (at most)"
          value={String(value.maxItems)}
          onChange={(e) => set('maxItems', Number(e.target.value))}
          options={Array.from({ length: RSS_LIMITS.maxItems }, (_, i) => ({
            value: String(i + 1),
            label: String(i + 1),
          }))}
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger-700">
          {error}
        </p>
      )}
      <p className="text-xs text-ink-500">
        At each check, posts published since the campaign started that were not sent before go out
        in a new issue to the audience below, newest first. No new posts, no email.
      </p>
    </fieldset>
  );
}

export function RssStartCard({
  campaign,
  check,
}: {
  campaign: CampaignDetail;
  check: CampaignCheck | undefined;
}) {
  const [confirming, setConfirming] = useState(false);
  const action = useCampaignAction();
  const ready = check?.ready === true;
  const settings = campaign.rss?.settings;
  return (
    <Card className="flex flex-col gap-3 p-5">
      <h2 className="text-base font-semibold text-ink-900">Start</h2>
      <p className="text-sm text-ink-600">
        Once started, the feed is checked {settings ? rssScheduleText(settings) : 'on schedule'}.
        Posts published from then on are sent.
      </p>
      <Button
        disabled={!ready}
        onClick={() => {
          action.reset();
          setConfirming(true);
        }}
      >
        Start…
      </Button>
      {!ready && <p className="text-xs text-ink-500">Fix everything marked “Must fix” first.</p>}
      {confirming && (
        <Dialog
          title="Start this RSS campaign?"
          onClose={() => setConfirming(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button
                loading={action.isPending}
                onClick={() =>
                  action.mutate(
                    { id: campaign.id, action: 'start' },
                    { onSuccess: () => setConfirming(false) },
                  )
                }
              >
                Start
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-3 text-sm text-ink-700">
            <p>
              Each time the feed has new posts, <strong>{campaign.subject}</strong> goes to{' '}
              {campaign.audience ? <strong>{campaign.audience.name}</strong> : 'the audience'} with
              them. To change the email or the feed later, pause it first.
            </p>
            {action.isError && <Alert tone="danger">{action.error.message}</Alert>}
          </div>
        </Dialog>
      )}
    </Card>
  );
}

/** The live status line of an active RSS campaign. */
export function rssStatusText(campaign: CampaignDetail): string {
  const rss = campaign.rss;
  if (!rss) return 'Active.';
  const next = rss.nextCheckAt ? ` Next check ${formatWhen(rss.nextCheckAt)}.` : '';
  const last = rss.lastCheckedAt ? ` Feed last read ${formatWhen(rss.lastCheckedAt)}.` : '';
  return `Active: the feed is checked ${rssScheduleText(rss.settings).replace(/^Every/, 'every')}.${next}${last}`;
}

export function RssIssuesCard({ campaign }: { campaign: CampaignDetail }) {
  const rss = campaign.rss;
  if (!rss) return null;
  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-ink-900">Issues</h2>
      {rss.lastError && (
        <Alert tone="warning" className="mt-3">
          {rss.lastError}
        </Alert>
      )}
      {rss.issues.length === 0 ? (
        <p className="mt-2 text-sm text-ink-600">
          {campaign.status === 'draft'
            ? 'Each email sent with new posts appears here.'
            : 'No new posts yet. Each email sent with new posts appears here.'}
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-ink-100">
          {rss.issues.map((issue) => (
            <li key={issue.id} className="flex items-center justify-between gap-3 py-2">
              <Link
                to={`/app/campaigns/${issue.id}`}
                className="truncate text-sm font-medium text-brand-700 hover:underline"
              >
                {issue.name}
              </Link>
              <Badge tone={STATUS_TONES[issue.status]}>
                {CAMPAIGN_STATUS_LABELS[issue.status]}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      {rss.issueCount > rss.issues.length && (
        <p className="mt-2 text-xs text-ink-500">
          Showing the latest {rss.issues.length} of {rss.issueCount}.
        </p>
      )}
    </Card>
  );
}

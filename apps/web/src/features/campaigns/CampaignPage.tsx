/**
 * One campaign (ADR-0009, ADR-0010): settings, its email, checks, test
 * emails, scheduling, and delivery progress once it is queued. Settings save
 * together; the email is edited in the builder.
 */
import { lazy, Suspense, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  CAMPAIGN_LIMITS,
  CAMPAIGN_STATUS_LABELS,
  campaignUpdateSchema,
  TRANSACTIONAL_LIMITS,
  dataFieldKeySchema,
  isCampaignCancellable,
  isCampaignChangeable,
  isCampaignEditable,
  isCampaignPausable,
  type CampaignCheck,
  type CampaignDetail,
  type CampaignIssue,
  type CampaignUpdateInput,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Checkbox } from '../../components/ui/Checkbox';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { Dialog } from '../../components/ui/Dialog';
import { SelectField } from '../../components/ui/SelectField';
import { Icon } from '../../components/ui/Icon';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { buttonClass } from '../../components/ui/button-styles';
import { ApiError } from '../../lib/api';
import { useCan, useSession } from '../auth/session';
import { useAudiences } from '../contacts/api';
import { useDesignDocument } from '../designs/api';
import { useMembers } from '../organisations/team-api';
import { useSegments } from '../segments/api';
import {
  useCampaign,
  useCampaignAction,
  useCampaignCheck,
  useDuplicateCampaign,
  useScheduleCampaign,
  useSendTest,
  useUpdateCampaign,
} from './api';
import { STATUS_TONES, formatWhen } from './CampaignsPage';
import { AbResultsCard, AbTestFields, abSettings } from './AbTest';
import { DeliveryCard } from './DeliveryCard';
import { TransactionalApiCard, TransactionalStartCard } from './Transactional';
import { RssFieldset, RssIssuesCard, RssStartCard, rssStatusText } from './RssCampaign';
import { ReportCard } from './ReportCard';

const DesignThumbnail = lazy(() => import('../designs/builder/Thumbnail'));
const PreviewPane = lazy(() =>
  import('../designs/builder/PreviewPane').then((m) => ({ default: m.PreviewPane })),
);

export default function CampaignPage() {
  const { id } = useParams<{ id: string }>();
  const campaign = useCampaign(id);
  if (campaign.isPending) {
    return (
      <div className="flex justify-center py-12 text-ink-500">
        <Spinner className="size-5" label="Loading campaign" />
      </div>
    );
  }
  if (campaign.isError) return <Alert tone="danger">{campaign.error.message}</Alert>;
  return <CampaignView campaign={campaign.data} fetchedAt={campaign.dataUpdatedAt} />;
}

/** Statuses in which the campaign can still be sent (or resumed), so its checks still matter. */
const CHECKED_STATUSES: ReadonlySet<CampaignDetail['status']> = new Set([
  'draft',
  'scheduled',
  'paused',
]);

function CampaignView({ campaign, fetchedAt }: { campaign: CampaignDetail; fetchedAt: number }) {
  const canWrite = useCan('campaigns:write');
  const canSend = useCan('campaigns:send');
  const canSeeContacts = useCan('contacts:read');
  const canReadReports = useCan('analytics:read');
  const transactional = campaign.kind === 'transactional';
  const rss = campaign.kind === 'rss';
  // A transactional email or RSS campaign can also change while paused (ADR-0028, ADR-0029).
  const editable =
    canWrite &&
    isCampaignChangeable(campaign.kind, campaign.status, campaign.pauseCause) &&
    !campaign.archivedAt;
  // Checks matter only while the campaign can still be sent (or resumed); once it
  // is under way or finished they are not run, so no stale issue shows on its fields.
  const checked = CHECKED_STATUSES.has(campaign.status);
  const check = useCampaignCheck(campaign.id, checked);
  const issues = checked ? (check.data?.issues ?? []) : [];

  // Remount with fresh values whenever the saved campaign changes.
  const settings = (
    <SettingsForm
      key={campaign.updatedAt}
      campaign={campaign}
      editable={editable}
      issues={issues}
    />
  );

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link to="/app/campaigns" className="text-sm text-ink-500 hover:underline">
          ← Campaigns
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-[1.625rem] leading-tight font-semibold tracking-[-0.022em] text-ink-900">
            {campaign.name}
          </h1>
          <Badge tone={STATUS_TONES[campaign.status]}>
            {CAMPAIGN_STATUS_LABELS[campaign.status]}
          </Badge>
          {campaign.archivedAt && <Badge>Archived</Badge>}
        </div>
        {campaign.rssParent && (
          <p className="mt-1 text-sm text-ink-600">
            An issue of the RSS campaign{' '}
            <Link
              to={`/app/campaigns/${campaign.rssParent.id}`}
              className="font-medium text-brand-700 hover:underline"
            >
              {campaign.rssParent.name}
            </Link>
            .
          </p>
        )}
      </div>
      <StatusBanner
        campaign={campaign}
        fetchedAt={fetchedAt}
        canSend={canSend}
        canWrite={canWrite}
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex flex-col gap-6">
          {campaign.delivery && (
            <DeliveryCard
              campaignId={campaign.id}
              delivery={campaign.delivery}
              // A live transactional email's log is refreshed when opened, not polled.
              live={
                !transactional && (campaign.status === 'queued' || campaign.status === 'sending')
              }
              stopped={campaign.status === 'cancelled' || campaign.status === 'failed'}
              canSeeContacts={canSeeContacts}
            />
          )}
          {rss && <RssIssuesCard campaign={campaign} />}
          {campaign.abTest?.results && (
            <AbResultsCard campaign={campaign} canSend={canSend} fetchedAt={fetchedAt} />
          )}
          {campaign.delivery?.startedAt && canReadReports && (
            <ReportCard
              campaignId={campaign.id}
              live={campaign.status === 'queued' || campaign.status === 'sending'}
            />
          )}
          {editable ? (
            <>
              {settings}
              <ContentCard campaign={campaign} editable issues={issues} />
            </>
          ) : (
            <>
              <ContentCard campaign={campaign} editable={false} issues={issues} />
              {/* Fixed once sent: kept for reference, out of the way of the results. */}
              <details className="group">
                <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-md text-sm font-medium text-ink-700 hover:text-ink-900 [&::-webkit-details-marker]:hidden">
                  <Icon
                    name="chevron"
                    className="size-4 -rotate-90 transition-transform group-open:rotate-0"
                  />
                  Campaign settings
                </summary>
                <div className="mt-3">{settings}</div>
              </details>
            </>
          )}
        </div>
        <div className="flex flex-col gap-6">
          {/* Pre-send checks: moot once the campaign is under way or finished. */}
          {checked && <ChecksCard check={check} />}
          {transactional && <TransactionalApiCard campaign={campaign} />}
          {canWrite && <TestCard campaignId={campaign.id} />}
          {canSend &&
            isCampaignEditable(campaign.status) &&
            !campaign.archivedAt &&
            (transactional ? (
              <TransactionalStartCard campaign={campaign} check={check.data} />
            ) : rss ? (
              <RssStartCard campaign={campaign} check={check.data} />
            ) : (
              <SendCard campaign={campaign} check={check.data} />
            ))}
        </div>
      </div>
    </div>
  );
}

function StatusBanner({
  campaign,
  fetchedAt,
  canSend,
  canWrite,
}: {
  campaign: CampaignDetail;
  /** When the campaign was read: due by then means the worker is on it. */
  fetchedAt: number;
  canSend: boolean;
  canWrite: boolean;
}) {
  const action = useCampaignAction();
  const duplicate = useDuplicateCampaign();
  const navigate = useNavigate();
  const retry = canWrite && (
    <Button
      size="sm"
      variant="secondary"
      loading={duplicate.isPending}
      onClick={() =>
        duplicate.mutate(campaign.id, {
          onSuccess: ({ id }) => navigate(`/app/campaigns/${id}`),
        })
      }
    >
      Duplicate to try again
    </Button>
  );
  const act = (a: 'unschedule' | 'cancel' | 'pause' | 'resume') =>
    action.mutate({ id: campaign.id, action: a });
  const transactional = campaign.kind === 'transactional';
  const rss = campaign.kind === 'rss';
  const live = transactional || rss;
  const cancel = canSend && isCampaignCancellable(campaign.status) && (
    <ConfirmButton
      size="sm"
      variant="ghost"
      confirmLabel={live ? 'Confirm stop for good' : 'Confirm cancel'}
      onConfirm={() => act('cancel')}
    >
      {live ? 'Stop for good' : 'Cancel campaign'}
    </ConfirmButton>
  );
  const pause = canSend && isCampaignPausable(campaign.status) && (
    <Button size="sm" variant="secondary" loading={action.isPending} onClick={() => act('pause')}>
      Pause
    </Button>
  );
  const delivery = campaign.delivery;
  const error = action.isError && <p className="mt-2 text-sm">{action.error.message}</p>;
  if (campaign.status === 'scheduled' && campaign.scheduledAt) {
    return (
      <Alert tone="info">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {Date.parse(campaign.scheduledAt) <= fetchedAt ? (
            <span>Preparing the recipients and email for sending…</span>
          ) : (
            <span>
              Scheduled for <strong>{formatWhen(campaign.scheduledAt)}</strong>. Unschedule it to
              make changes.
            </span>
          )}
          {canSend && (
            <span className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => act('unschedule')}>
                Unschedule
              </Button>
              <ConfirmButton
                size="sm"
                variant="ghost"
                confirmLabel="Confirm cancel"
                onConfirm={() => act('cancel')}
              >
                Cancel campaign
              </ConfirmButton>
            </span>
          )}
        </div>
        {error}
      </Alert>
    );
  }
  if (campaign.kind === 'transactional' && campaign.status === 'sending') {
    return (
      <Alert tone="info">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>
            Live: each request through the API is sent.{' '}
            {delivery
              ? `${delivery.sent.toLocaleString()} sent so far. Pause it to change the email.`
              : 'Pause it to change the email.'}
          </span>
          <span className="flex gap-2">
            {pause}
            {cancel}
          </span>
        </div>
        {error}
      </Alert>
    );
  }
  if (rss && campaign.status === 'sending') {
    return (
      <Alert tone="info">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>{rssStatusText(campaign)} Pause it to change the email or the feed.</span>
          <span className="flex gap-2">
            {pause}
            {cancel}
          </span>
        </div>
        {error}
      </Alert>
    );
  }
  if (campaign.status === 'queued' || campaign.status === 'sending') {
    return (
      <Alert tone="info">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>
            {campaign.status === 'queued' || !delivery
              ? `Queued for ${campaign.recipientCount?.toLocaleString()} recipients: sending starts shortly.`
              : `Sending: ${delivery.sent.toLocaleString()} of ${delivery.total.toLocaleString()} sent so far.`}
          </span>
          <span className="flex gap-2">
            {pause}
            {cancel}
          </span>
        </div>
        {error}
      </Alert>
    );
  }
  if (campaign.status === 'paused') {
    return (
      <Alert tone="warning">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>
            {delivery?.pauseReason ??
              (transactional
                ? 'Paused: requests are kept and sent when it is resumed. You can change the email meanwhile; it is checked again on resume.'
                : rss
                  ? 'Paused: the feed is not checked. You can change the email and the feed meanwhile; they are checked again on resume, and posts published meanwhile go in the next issue.'
                  : 'Paused by a team member. Nothing more is sent until it is resumed.')}
            {transactional && delivery?.pauseReason && (
              <>
                {' '}
                {isCampaignChangeable(campaign.kind, campaign.status, campaign.pauseCause)
                  ? 'Requests are kept meanwhile; you can change the email, and it is checked again on resume.'
                  : 'Requests are kept meanwhile and sent once it resumes by itself.'}
              </>
            )}
          </span>
          {canSend && (
            <span className="flex gap-2">
              <Button size="sm" loading={action.isPending} onClick={() => act('resume')}>
                Resume
              </Button>
              {cancel}
            </span>
          )}
        </div>
        {error}
      </Alert>
    );
  }
  if (campaign.status === 'completed' && delivery) {
    return (
      <Alert tone="success">
        Sent to {delivery.sent.toLocaleString()} of {delivery.total.toLocaleString()} recipients
        {delivery.completedAt ? `, finished ${formatWhen(delivery.completedAt)}` : ''}.
      </Alert>
    );
  }
  if (campaign.status === 'failed' || campaign.status === 'cancelled') {
    return (
      <Alert tone={campaign.status === 'failed' ? 'danger' : 'warning'}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>
            {campaign.status === 'failed'
              ? (campaign.failureReason ?? 'This campaign was not sent.')
              : transactional
                ? 'Stopped: requests for this email are refused.'
                : rss
                  ? 'Stopped: the feed is no longer checked. Issues already sent are kept.'
                  : delivery && delivery.sent > 0
                    ? `Cancelled after sending to ${delivery.sent.toLocaleString()} of ${delivery.total.toLocaleString()} recipients. The rest will not be sent.`
                    : 'This campaign was cancelled and will not be sent.'}
          </span>
          {retry}
        </div>
        {duplicate.isError && <p className="mt-2 text-sm">{duplicate.error.message}</p>}
      </Alert>
    );
  }
  return null;
}

const errorFor = (issues: CampaignIssue[], field: CampaignIssue['field']) =>
  issues.find((i) => i.field === field && i.severity === 'error')?.message;

function SettingsForm({
  campaign,
  editable,
  issues,
}: {
  campaign: CampaignDetail;
  editable: boolean;
  issues: CampaignIssue[];
}) {
  const initial = {
    name: campaign.name,
    fromName: campaign.fromName,
    fromEmail: campaign.fromEmail,
    replyTo: campaign.replyTo,
    subject: campaign.subject,
    preheader: campaign.preheader,
    audienceId: campaign.audience?.id ?? null,
    segmentId: campaign.segment?.id ?? null,
    excludeAudienceIds: campaign.excludeAudienceIds,
    excludeSegmentIds: campaign.excludeSegmentIds,
    trackOpens: campaign.trackOpens,
    trackClicks: campaign.trackClicks,
    abTest: abSettings(campaign.abTest),
    dataFields: campaign.dataFields,
    rss: campaign.rss?.settings ?? null,
  };
  const transactional = campaign.kind === 'transactional';
  const rss = campaign.kind === 'rss';
  const [values, setValues] = useState(initial);
  const audiences = useAudiences();
  const segments = useSegments();
  const update = useUpdateCampaign(campaign.id);

  // Only changed fields are sent.
  const changes: CampaignUpdateInput = {};
  for (const key of Object.keys(initial) as Array<keyof typeof initial>) {
    if (JSON.stringify(values[key]) !== JSON.stringify(initial[key])) {
      (changes as Record<string, unknown>)[key] = values[key];
    }
  }
  const dirty = Object.keys(changes).length > 0;
  const parsed = dirty ? campaignUpdateSchema.safeParse(changes) : null;
  const localErrors: Record<string, string> = {};
  if (parsed && !parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? '');
      localErrors[key] ??= issue.message;
    }
  }
  const serverErrors = update.error instanceof ApiError ? update.error.fieldErrors : {};
  const fieldError = (key: keyof typeof initial, field?: CampaignIssue['field']) =>
    localErrors[key] ?? serverErrors[key]?.[0] ?? (field ? errorFor(issues, field) : undefined);
  const set = <K extends keyof typeof initial>(key: K, value: (typeof initial)[K]) =>
    setValues((v) => ({ ...v, [key]: value }));

  const toggle = (key: 'excludeAudienceIds' | 'excludeSegmentIds', id: string) =>
    set(key, values[key].includes(id) ? values[key].filter((x) => x !== id) : [...values[key], id]);

  const audienceOptions = [
    { value: '', label: 'Choose an audience' },
    ...(audiences.data ?? []).map((a) => ({ value: a.id, label: a.name })),
  ];
  const segmentOptions = [
    { value: '', label: 'Everyone subscribed to the audience' },
    ...(segments.data ?? []).map((s) => ({ value: s.id, label: s.name })),
  ];

  return (
    <Card className="p-5">
      <form
        className="flex flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (parsed?.success) update.mutate(changes);
        }}
      >
        <fieldset disabled={!editable} className="flex flex-col gap-4">
          <legend className="mb-2 text-base font-semibold text-ink-900">Details</legend>
          <TextField
            label="Campaign name"
            value={values.name}
            onChange={(e) => set('name', e.target.value)}
            maxLength={CAMPAIGN_LIMITS.name}
            error={fieldError('name')}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label="Sender name"
              value={values.fromName}
              onChange={(e) => set('fromName', e.target.value)}
              maxLength={CAMPAIGN_LIMITS.fromName}
              error={fieldError('fromName', 'fromName')}
            />
            <TextField
              label="Sender email"
              type="email"
              value={values.fromEmail}
              onChange={(e) => set('fromEmail', e.target.value)}
              error={fieldError('fromEmail', 'fromEmail')}
              hint="An address at your own domain."
            />
          </div>
          <TextField
            label="Reply-to (optional)"
            type="email"
            value={values.replyTo}
            onChange={(e) => set('replyTo', e.target.value)}
            error={fieldError('replyTo')}
            hint="Replies go to the sender email when this is empty."
          />
          <TextField
            label="Subject"
            value={values.subject}
            onChange={(e) => set('subject', e.target.value)}
            maxLength={CAMPAIGN_LIMITS.subject}
            error={fieldError('subject', 'subject')}
            hint="Merge tags such as {{contact.first_name|there}} work here."
          />
          <TextField
            label="Preview text"
            value={values.preheader}
            onChange={(e) => set('preheader', e.target.value)}
            maxLength={200}
            error={fieldError('preheader')}
            hint="Shown after the subject in most inboxes. Saved in the email."
          />
        </fieldset>
        {transactional ? (
          <DataFieldsFieldset
            value={values.dataFields}
            onChange={(v) => set('dataFields', v)}
            disabled={!editable}
            error={localErrors.dataFields ?? serverErrors.dataFields?.[0]}
          />
        ) : (
          <>
            {rss && values.rss && (
              <RssFieldset
                value={values.rss}
                onChange={(v) => set('rss', v)}
                disabled={!editable}
                error={localErrors.rss ?? serverErrors.rss?.[0]}
                feedError={errorFor(issues, 'rss')}
              />
            )}
            <fieldset disabled={!editable} className="flex flex-col gap-4">
              <legend className="mb-2 text-base font-semibold text-ink-900">Recipients</legend>
              <div className="grid gap-4 sm:grid-cols-2">
                <SelectField
                  label="Audience"
                  value={values.audienceId ?? ''}
                  onChange={(e) => set('audienceId', e.target.value || null)}
                  options={audienceOptions}
                  error={fieldError('audienceId', 'audienceId')}
                />
                <SelectField
                  label="Segment (optional)"
                  value={values.segmentId ?? ''}
                  onChange={(e) => set('segmentId', e.target.value || null)}
                  options={segmentOptions}
                  error={fieldError('segmentId', 'segmentId')}
                />
              </div>
              <ExclusionList
                legend="Leave out audiences"
                items={(audiences.data ?? []).filter((a) => a.id !== values.audienceId)}
                selected={values.excludeAudienceIds}
                onToggle={(id) => toggle('excludeAudienceIds', id)}
                error={fieldError('excludeAudienceIds', 'excludeAudienceIds')}
              />
              <ExclusionList
                legend="Leave out segments"
                items={segments.data ?? []}
                selected={values.excludeSegmentIds}
                onToggle={(id) => toggle('excludeSegmentIds', id)}
                error={fieldError('excludeSegmentIds', 'excludeSegmentIds')}
              />
              <p className="text-xs text-ink-500">
                Unsubscribed, pending, bounced and suppressed contacts are always left out.
              </p>
            </fieldset>
          </>
        )}
        <fieldset disabled={!editable} className="flex flex-col gap-3">
          <legend className="mb-2 text-base font-semibold text-ink-900">Tracking</legend>
          <Checkbox
            label="Track opens (adds a small invisible image)"
            checked={values.trackOpens}
            onChange={(e) => set('trackOpens', e.target.checked)}
          />
          <Checkbox
            label="Track clicks (links go through Mailora, then straight on)"
            checked={values.trackClicks}
            onChange={(e) => set('trackClicks', e.target.checked)}
          />
          <p className="text-xs text-ink-500">
            Opens are an estimate: some mail apps load images for the reader (Apple Mail Privacy
            Protection) and others block them. Mailora reports automated opens and clicks
            separately.
          </p>
        </fieldset>
        {!transactional && !rss && (
          <AbTestFields
            value={values.abTest}
            onChange={(abTest) => set('abTest', abTest)}
            disabled={!editable}
            subject={values.subject}
            fromName={values.fromName}
            error={localErrors.abTest ?? serverErrors.abTest?.[0]}
            issues={issues.filter((i) => i.field === 'abTest')}
          />
        )}
        {update.isError &&
          !(update.error instanceof ApiError && Object.keys(serverErrors).length) && (
            <Alert tone="danger">{update.error.message}</Alert>
          )}
        {editable && (
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={!dirty || !parsed?.success} loading={update.isPending}>
              Save changes
            </Button>
            {dirty && (
              <Button type="button" variant="ghost" onClick={() => setValues(initial)}>
                Discard
              </Button>
            )}
            {!dirty && <span className="text-sm text-ink-500">All changes saved</span>}
          </div>
        )}
      </form>
    </Card>
  );
}

/**
 * A transactional email's data fields: the values each API request may send,
 * shown in the email as {{data.<key>}}.
 */
function DataFieldsFieldset({
  value,
  onChange,
  disabled,
  error,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  disabled: boolean;
  error?: string;
}) {
  const [draft, setDraft] = useState('');
  const parsed = dataFieldKeySchema.safeParse(draft);
  const full = value.length >= TRANSACTIONAL_LIMITS.dataFields;
  const duplicate = parsed.success && value.includes(parsed.data);
  const add = () => {
    if (!parsed.success || duplicate || full) return;
    onChange([...value, parsed.data]);
    setDraft('');
  };
  return (
    <fieldset disabled={disabled} className="flex flex-col gap-3">
      <legend className="mb-2 text-base font-semibold text-ink-900">Data fields</legend>
      <p className="text-sm text-ink-600">
        Values your app sends with each email, such as an order number. Use them in the subject and
        email as <code>{'{{data.order_id}}'}</code>; add a fallback with{' '}
        <code>{'{{data.order_id|your order}}'}</code>. The data is deleted once the email is sent.
      </p>
      {value.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label="Data fields">
          {value.map((key) => (
            <li
              key={key}
              className="flex items-center gap-1 rounded-md border border-ink-200 bg-ink-50 px-2 py-1 text-sm"
            >
              <code>{`data.${key}`}</code>
              {!disabled && (
                <button
                  type="button"
                  className="rounded px-1 text-ink-500 hover:text-danger-700"
                  aria-label={`Remove ${key}`}
                  onClick={() => onChange(value.filter((k) => k !== key))}
                >
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-ink-500">No data fields yet.</p>
      )}
      {!disabled && (
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <TextField
              label="New data field"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  add();
                }
              }}
              placeholder="order_id"
              maxLength={40}
              error={
                draft && !parsed.success
                  ? parsed.error.issues[0]?.message
                  : duplicate
                    ? 'Already a data field'
                    : undefined
              }
              hint={
                full
                  ? `At most ${TRANSACTIONAL_LIMITS.dataFields} fields.`
                  : 'Lower-case letters, digits and underscores.'
              }
            />
          </div>
          <Button
            type="button"
            variant="secondary"
            onClick={add}
            disabled={!parsed.success || duplicate || full}
            className="mb-6"
          >
            Add field
          </Button>
        </div>
      )}
      {error && <p className="text-sm text-danger-700">{error}</p>}
    </fieldset>
  );
}

function ExclusionList({
  legend,
  items,
  selected,
  onToggle,
  error,
}: {
  legend: string;
  items: Array<{ id: string; name: string }>;
  selected: string[];
  onToggle: (id: string) => void;
  error?: string;
}) {
  if (items.length === 0 && selected.length === 0) return null;
  const full = selected.length >= CAMPAIGN_LIMITS.exclusions;
  return (
    <fieldset>
      <legend className="text-sm font-medium text-ink-800">{legend}</legend>
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
        {items.map((item) => (
          <Checkbox
            key={item.id}
            label={item.name}
            checked={selected.includes(item.id)}
            disabled={full && !selected.includes(item.id)}
            onChange={() => onToggle(item.id)}
          />
        ))}
      </div>
      {error && <p className="mt-1 text-sm text-danger-700">{error}</p>}
    </fieldset>
  );
}

function ContentCard({
  campaign,
  editable,
  issues,
}: {
  campaign: CampaignDetail;
  editable: boolean;
  issues: CampaignIssue[];
}) {
  const doc = useDesignDocument(campaign.designId);
  const session = useSession();
  const [previewing, setPreviewing] = useState(false);
  const contentErrors = issues.filter((i) => i.field === 'content' && i.severity === 'error');
  return (
    <Card className="flex flex-wrap gap-5 p-5">
      <div className="h-[300px] w-[260px] shrink-0 overflow-hidden rounded-md border border-ink-200 bg-ink-50">
        <Suspense fallback={null}>
          {doc.data && <DesignThumbnail doc={doc.data.document} />}
        </Suspense>
      </div>
      <div className="flex min-w-0 flex-1 basis-52 flex-col gap-3">
        <h2 className="text-base font-semibold text-ink-900">Email</h2>
        <p className="text-sm text-ink-600">
          {editable
            ? "This campaign's own copy of the email. Edit it in the builder; changes save automatically."
            : campaign.kind === 'transactional'
              ? "This email's own copy. Pause it to make changes."
              : "This campaign's own copy of the email. It can be edited only while the campaign is a draft."}
        </p>
        {contentErrors.length > 0 && (
          <p className="text-sm text-danger-700">
            {contentErrors.length === 1
              ? '1 problem in the email needs fixing.'
              : `${contentErrors.length} problems in the email need fixing.`}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Link
            to={`/app/designs/${campaign.designId}/edit`}
            className={buttonClass({ size: 'sm' })}
          >
            {editable ? 'Edit email' : 'View email'}
          </Link>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setPreviewing(true)}
            disabled={!doc.data}
          >
            Preview
          </Button>
        </div>
      </div>
      {previewing && doc.data && (
        <Dialog
          title={`Preview: ${campaign.subject || campaign.name}`}
          size="xl"
          onClose={() => setPreviewing(false)}
        >
          <Suspense fallback={<Spinner className="size-5" label="Loading preview" />}>
            <PreviewPane
              designId={campaign.designId}
              doc={doc.data.document}
              device="desktop"
              organisationName={session.activeOrganisation?.name ?? 'Your organisation'}
            />
          </Suspense>
        </Dialog>
      )}
    </Card>
  );
}

const SEVERITY_LABEL = { error: 'Must fix', warning: 'Check', info: 'Tip' } as const;

function ChecksCard({ check }: { check: ReturnType<typeof useCampaignCheck> }) {
  return (
    <Card className="flex flex-col gap-3 p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold text-ink-900">Checks</h2>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void check.refetch()}
          loading={check.isFetching}
        >
          Check again
        </Button>
      </div>
      {check.isPending && <Spinner className="size-4" label="Checking" />}
      {check.isError && <Alert tone="danger">{check.error.message}</Alert>}
      {check.data && (
        <>
          <p className="text-sm text-ink-700">
            {check.data.recipients === null ? (
              'Recipients: not set up yet'
            ) : (
              <>
                <strong>{check.data.recipients.toLocaleString()}</strong>{' '}
                {check.data.recipients === 1 ? 'recipient' : 'recipients'}
                {check.data.leftOut ? ` (${check.data.leftOut.toLocaleString()} left out)` : ''}
              </>
            )}
          </p>
          {check.data.ready && <Alert tone="success">Ready to send.</Alert>}
          {check.data.issues.length > 0 && (
            <ul className="flex flex-col gap-2" aria-label="Campaign checks">
              {check.data.issues.map((issue, i) => (
                <li key={`${issue.code}-${i}`} className="text-sm">
                  <Badge
                    tone={
                      issue.severity === 'error'
                        ? 'danger'
                        : issue.severity === 'warning'
                          ? 'warning'
                          : 'neutral'
                    }
                  >
                    {SEVERITY_LABEL[issue.severity]}
                  </Badge>{' '}
                  <span className="text-ink-700">{issue.message}</span>
                  {issue.code === 'SENDER_DOMAIN_UNVERIFIED' && (
                    <>
                      {' '}
                      <Link
                        to="/app/deliverability"
                        className="font-medium text-brand-700 hover:underline"
                      >
                        Sending domains
                      </Link>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

function TestCard({ campaignId }: { campaignId: string }) {
  const session = useSession();
  const members = useMembers(session.activeOrganisation?.id);
  const [selected, setSelected] = useState<string[]>([session.user.id]);
  const send = useSendTest(campaignId);
  const list = members.data?.members ?? [];
  const full = selected.length >= CAMPAIGN_LIMITS.testRecipients;
  return (
    <Card className="flex flex-col gap-3 p-5">
      <h2 className="text-base font-semibold text-ink-900">Send a test</h2>
      <p className="text-xs text-ink-500">
        Tests go to members of your organisation, with their own name in merge tags, from Mailora's
        address.
      </p>
      <fieldset className="flex max-h-48 flex-col gap-2 overflow-auto">
        <legend className="sr-only">Send the test to</legend>
        {list.map((m) => (
          <Checkbox
            key={m.userId}
            label={`${m.name} (${m.email})`}
            checked={selected.includes(m.userId)}
            disabled={full && !selected.includes(m.userId)}
            onChange={() =>
              setSelected((s) =>
                s.includes(m.userId) ? s.filter((x) => x !== m.userId) : [...s, m.userId],
              )
            }
          />
        ))}
      </fieldset>
      <Button
        variant="secondary"
        disabled={selected.length === 0}
        loading={send.isPending}
        onClick={() => send.mutate(selected)}
      >
        Send test
      </Button>
      {send.isSuccess && (
        <Alert tone="success">
          Test on its way to {send.data.sent} {send.data.sent === 1 ? 'person' : 'people'}.{' '}
          {send.data.remaining} more tests can be sent this hour.
        </Alert>
      )}
      {send.isError && <Alert tone="danger">{send.error.message}</Alert>}
    </Card>
  );
}

/** A datetime-local value for an hour from now, in the browser's time zone. */
function inAnHour(): string {
  const d = new Date(Date.now() + 3600_000);
  d.setSeconds(0, 0);
  const offset = d.getTimezoneOffset() * 60_000;
  return new Date(d.getTime() - offset).toISOString().slice(0, 16);
}

function SendCard({
  campaign,
  check,
}: {
  campaign: CampaignDetail;
  check: CampaignCheck | undefined;
}) {
  const [mode, setMode] = useState<'now' | 'later'>('now');
  const [when, setWhen] = useState(inAnHour);
  const [confirming, setConfirming] = useState(false);
  // The count confirmed: a new count after a refusal must be confirmed again.
  const [confirmedFor, setConfirmedFor] = useState<number | null>(null);
  const confirmed = confirmedFor !== null && confirmedFor === check?.recipients;
  const schedule = useScheduleCampaign(campaign.id);
  const ready = check?.ready && check.recipients !== null;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const sendAt = mode === 'now' ? 'now' : when ? new Date(when).toISOString() : '';

  const submit = () => {
    if (!check?.recipients || !sendAt) return;
    schedule.mutate(
      { sendAt, confirmRecipients: check.recipients },
      { onSuccess: () => setConfirming(false) },
    );
  };

  return (
    <Card className="flex flex-col gap-3 p-5">
      <h2 className="text-base font-semibold text-ink-900">Send</h2>
      <fieldset className="flex flex-col gap-2">
        <legend className="sr-only">When to send</legend>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="radio"
            name="when"
            checked={mode === 'now'}
            onChange={() => setMode('now')}
          />
          Send now
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="radio"
            name="when"
            checked={mode === 'later'}
            onChange={() => setMode('later')}
          />
          Schedule
        </label>
      </fieldset>
      {mode === 'later' && (
        <TextField
          label="Send at"
          type="datetime-local"
          value={when}
          onChange={(e) => setWhen(e.target.value)}
          hint={`Your time zone: ${zone}`}
        />
      )}
      <Button
        disabled={!ready || !sendAt}
        onClick={() => {
          setConfirmedFor(null);
          schedule.reset();
          setConfirming(true);
        }}
      >
        {mode === 'now' ? 'Send campaign…' : 'Schedule campaign…'}
      </Button>
      {!ready && <p className="text-xs text-ink-500">Fix everything marked “Must fix” first.</p>}
      {confirming && check?.recipients != null && (
        <Dialog
          title={mode === 'now' ? 'Send this campaign?' : 'Schedule this campaign?'}
          onClose={() => setConfirming(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button onClick={submit} disabled={!confirmed} loading={schedule.isPending}>
                {mode === 'now' ? 'Send now' : 'Schedule'}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4 text-sm text-ink-700">
            <p>
              <strong>{campaign.subject}</strong> will go to{' '}
              <strong>{check.recipients.toLocaleString()}</strong>{' '}
              {check.recipients === 1 ? 'person' : 'people'} in {campaign.audience?.name}
              {mode === 'later' && when ? `, on ${formatWhen(new Date(when).toISOString())}` : ''}.
            </p>
            <p>
              Once it is queued, the email and recipients can no longer be changed. It goes out at
              the pace the email provider allows; you can pause or cancel it while it sends.
            </p>
            <Checkbox
              label={`Yes, send to ${check.recipients.toLocaleString()} ${check.recipients === 1 ? 'person' : 'people'}`}
              checked={confirmed}
              onChange={(e) => setConfirmedFor(e.target.checked ? check.recipients : null)}
            />
            {schedule.isError && <Alert tone="danger">{schedule.error.message}</Alert>}
          </div>
        </Dialog>
      )}
    </Card>
  );
}

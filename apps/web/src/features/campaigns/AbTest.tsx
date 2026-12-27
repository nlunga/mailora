/**
 * A/B tests (ADR-0027): versions of the subject line and sender name, tried
 * on a sample first; the version with the best rate goes to everyone else.
 */
import { useState } from 'react';
import {
  AB_LIMITS,
  AB_METRIC_LABELS,
  AB_METRICS,
  AB_VERSION_NAMES,
  CAMPAIGN_LIMITS,
  type AbMetric,
  type AbVersionResult,
  type CampaignAbTestDetail,
  type CampaignDetail,
  type CampaignIssue,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Checkbox } from '../../components/ui/Checkbox';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { SelectField } from '../../components/ui/SelectField';
import { TextField } from '../../components/ui/TextField';
import { useChooseAbWinner } from './api';
import { formatWhen } from './CampaignsPage';

type AbValue = {
  versions: Array<{ subject: string; fromName: string }>;
  testPercent: number;
  metric: AbMetric;
  waitHours: number;
};

/** The editable part of a campaign's A/B test. */
export function abSettings(ab: CampaignAbTestDetail | null): AbValue | null {
  if (!ab) return null;
  return {
    versions: ab.versions.map((v) => ({ subject: v.subject, fromName: v.fromName })),
    testPercent: ab.testPercent,
    metric: ab.metric,
    waitHours: ab.waitHours,
  };
}

const NEW_TEST: AbValue = {
  versions: [{ subject: '', fromName: '' }],
  testPercent: 20,
  metric: 'opens',
  waitHours: 4,
};

const PERCENTS = [10, 20, 30, 40, 50];
const HOURS = [1, 2, 4, 8, 12, 24, 48, 72];

export function AbTestFields({
  value,
  onChange,
  disabled,
  subject,
  fromName,
  error,
  issues,
}: {
  value: AbValue | null;
  onChange: (value: AbValue | null) => void;
  disabled: boolean;
  subject: string;
  fromName: string;
  error?: string;
  issues: CampaignIssue[];
}) {
  // Turning the test off and on again keeps what was typed.
  const [last, setLast] = useState<AbValue | null>(value);
  const setVersion = (i: number, patch: Partial<AbValue['versions'][number]>) =>
    value &&
    onChange({
      ...value,
      versions: value.versions.map((v, j) => (j === i ? { ...v, ...patch } : v)),
    });
  return (
    <fieldset disabled={disabled} className="flex flex-col gap-4">
      <legend className="mb-2 text-base font-semibold text-ink-900">A/B test</legend>
      <Checkbox
        label="Test other subject lines on a sample first"
        checked={value !== null}
        onChange={(e) => {
          if (e.target.checked) onChange(last ?? NEW_TEST);
          else {
            setLast(value);
            onChange(null);
          }
        }}
      />
      {value && (
        <>
          <p className="text-sm text-ink-600">
            Version A is the subject and sender name above
            {subject ? (
              <>
                : <span className="font-medium text-ink-800">“{subject}”</span>
                {fromName && <> from {fromName}</>}
              </>
            ) : (
              '.'
            )}
          </p>
          {value.versions.map((v, i) => {
            const name = AB_VERSION_NAMES[i + 1];
            return (
              <fieldset
                key={i}
                className="flex flex-col gap-3 rounded-md border border-ink-200 p-3"
              >
                <legend className="px-1 text-sm font-medium text-ink-800">Version {name}</legend>
                <TextField
                  label={`Version ${name} subject`}
                  value={v.subject}
                  maxLength={CAMPAIGN_LIMITS.subject}
                  onChange={(e) => setVersion(i, { subject: e.target.value })}
                />
                <TextField
                  label={`Version ${name} sender name (optional)`}
                  value={v.fromName}
                  maxLength={CAMPAIGN_LIMITS.fromName}
                  placeholder={fromName || undefined}
                  hint="Leave empty to use the sender name above."
                  onChange={(e) => setVersion(i, { fromName: e.target.value })}
                />
                {i > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="self-start"
                    onClick={() =>
                      onChange({ ...value, versions: value.versions.filter((_, j) => j !== i) })
                    }
                  >
                    Remove version {name}
                  </Button>
                )}
              </fieldset>
            );
          })}
          {value.versions.length < AB_LIMITS.versions - 1 && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="self-start"
              onClick={() =>
                onChange({ ...value, versions: [...value.versions, { subject: '', fromName: '' }] })
              }
            >
              Add version {AB_VERSION_NAMES[value.versions.length + 1]}
            </Button>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <SelectField
              label="Test on"
              value={String(value.testPercent)}
              onChange={(e) => onChange({ ...value, testPercent: Number(e.target.value) })}
              options={PERCENTS.map((p) => ({ value: String(p), label: `${p}% of recipients` }))}
            />
            <SelectField
              label="Pick the winner by"
              value={value.metric}
              onChange={(e) => onChange({ ...value, metric: e.target.value as AbMetric })}
              options={AB_METRICS.map((m) => ({ value: m, label: AB_METRIC_LABELS[m] }))}
            />
            <SelectField
              label="Choose after"
              value={String(value.waitHours)}
              onChange={(e) => onChange({ ...value, waitHours: Number(e.target.value) })}
              options={HOURS.map((h) => ({
                value: String(h),
                label: h === 1 ? '1 hour' : `${h} hours`,
              }))}
            />
          </div>
          <p className="text-xs text-ink-500">
            The sample is chosen at random and split evenly between the versions. When the time is
            up, the version with the best rate goes to everyone else; you can also choose one
            sooner. The wait starts once the test emails have gone. Each version needs at least{' '}
            {AB_LIMITS.minPerVersion} people in the sample. Open rates are an estimate (some mail
            apps open every email), so click rate is the surer measure when the email has links.
            Test emails use version A.
          </p>
          <div aria-live="polite">
            {error && <p className="text-sm text-danger-700">{error}</p>}
            {issues.length > 0 && (
              <ul className="flex flex-col gap-1 text-sm text-danger-700">
                {issues.map((i) => (
                  <li
                    key={`${i.code}-${i.message}`}
                    className={i.severity === 'error' ? undefined : 'text-ink-600'}
                  >
                    {i.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </fieldset>
  );
}

const pct = (n: number, of: number) =>
  of === 0 ? '–' : `${((n / of) * 100).toFixed(1).replace(/\.0$/, '')}%`;

/** The test's progress and results, and choosing a winner early. */
export function AbResultsCard({
  campaign,
  canSend,
  fetchedAt,
}: {
  campaign: CampaignDetail;
  canSend: boolean;
  /** When the campaign was read: a decision time before it is about to happen. */
  fetchedAt: number;
}) {
  const ab = campaign.abTest!;
  const choose = useChooseAbWinner(campaign.id);
  const results: AbVersionResult[] = ab.results ?? [];
  const versions = [
    { subject: campaign.subject, fromName: campaign.fromName },
    ...ab.versions.map((v) => ({
      subject: v.subject,
      fromName: v.fromName || campaign.fromName,
    })),
  ];
  const open = ab.winner === null;
  const canChoose =
    canSend &&
    open &&
    (campaign.status === 'queued' || campaign.status === 'sending' || campaign.status === 'paused');
  return (
    <Card className="flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-ink-900">A/B test</h2>
        <p className="text-sm text-ink-600">
          {ab.winner !== null
            ? `Version ${AB_VERSION_NAMES[ab.winner]} ${ab.winnerChosenByPerson ? 'was chosen' : 'won'}${ab.decidedAt ? ` on ${formatWhen(ab.decidedAt)}` : ''}, and went to everyone else.`
            : campaign.status === 'cancelled' || campaign.status === 'failed'
              ? 'The test ended without a winner.'
              : ab.decideAt
                ? `Testing on ${ab.testPercent}% of recipients. The winner by ${AB_METRIC_LABELS[ab.metric].toLowerCase()} is chosen ${Date.parse(ab.decideAt) > fetchedAt ? formatWhen(ab.decideAt) : 'shortly'}.`
                : `Testing on ${ab.testPercent}% of recipients. The winner by ${AB_METRIC_LABELS[ab.metric].toLowerCase()} is chosen ${ab.waitHours === 1 ? '1 hour' : `${ab.waitHours} hours`} after the test emails have gone.`}
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Results of each version, in the test sample</caption>
          <thead className="text-xs text-ink-500">
            <tr>
              <th scope="col" className="py-2 pr-3 font-medium">
                Version
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                Subject and sender
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Sent
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Open rate
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Click rate
              </th>
              {canChoose && (
                <th scope="col" className="py-2 font-medium">
                  <span className="sr-only">Choose</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-100">
            {versions.map((v, i) => {
              const r = results[i] ?? { recipients: 0, sent: 0, opened: 0, clicked: 0 };
              const name = AB_VERSION_NAMES[i];
              return (
                <tr key={i}>
                  <th scope="row" className="py-2 pr-3 align-top font-medium text-ink-900">
                    <span className="flex items-center gap-2">
                      {name}
                      {ab.winner === i && <Badge tone="success">Winner</Badge>}
                    </span>
                  </th>
                  <td className="py-2 pr-3 align-top">
                    <span className="block text-ink-900">{v.subject}</span>
                    <span className="block text-xs text-ink-500">From {v.fromName}</span>
                  </td>
                  <td className="py-2 pr-3 text-right align-top tabular-nums">
                    {r.sent.toLocaleString()}
                  </td>
                  <td className="py-2 pr-3 text-right align-top tabular-nums">
                    {pct(r.opened, r.sent)}
                  </td>
                  <td className="py-2 pr-3 text-right align-top tabular-nums">
                    {pct(r.clicked, r.sent)}
                  </td>
                  {canChoose && (
                    <td className="py-2 text-right align-top">
                      <ConfirmButton
                        size="sm"
                        variant="secondary"
                        confirmLabel={`Send ${name} to everyone`}
                        loading={choose.isPending}
                        onConfirm={() => choose.mutate(i)}
                      >
                        Choose {name}
                      </ConfirmButton>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-ink-500">
        Rates are of the sample only, counting people (not privacy proxies or link scanners). The
        report below covers everyone.
      </p>
      {choose.isError && <Alert tone="danger">{choose.error.message}</Alert>}
    </Card>
  );
}

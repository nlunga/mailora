import { useState } from 'react';
import { Link } from 'react-router';
import {
  AUTOMATION_LIMITS,
  AUTOMATION_RUN_STATUS_LABELS,
  AUTOMATION_RUN_STATUSES,
  NODE_LABELS,
  type AutomationGraph,
  type AutomationRunEntry,
  type AutomationRunStatus,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { useCan } from '../auth/session';
import { useRunAction, useRunSteps, useRuns } from './api';
import { describeNode, type Lookups } from './labels';

const TONES: Record<AutomationRunStatus, 'neutral' | 'brand' | 'success' | 'warning' | 'danger'> = {
  active: 'brand',
  waiting: 'brand',
  completed: 'success',
  exited: 'neutral',
  failed: 'danger',
  cancelled: 'neutral',
};

const OUTCOME_LABELS = {
  done: 'Done',
  skipped: 'Skipped',
  failed: 'Failed',
  retrying: 'Will retry',
  waiting: 'Waiting',
} as const;

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Execution history: each contact's run, newest first, with its steps. */
export function RunsTab({
  automationId,
  graph,
  lookups,
}: {
  automationId: string;
  graph: AutomationGraph | null;
  lookups: Lookups;
}) {
  const canRead = useCan('contacts:read');
  const [status, setStatus] = useState<AutomationRunStatus | undefined>();
  const runs = useRuns(automationId, status);
  if (!canRead) {
    return <Alert tone="info">Your role cannot see contacts, so this history is hidden.</Alert>;
  }
  const rows = runs.data?.pages.flatMap((p) => p.runs) ?? [];
  return (
    <div className="flex flex-col gap-4">
      <SelectField
        label="Show"
        className="max-w-xs"
        value={status ?? ''}
        onChange={(e) =>
          setStatus((e.target.value || undefined) as AutomationRunStatus | undefined)
        }
        options={[
          { value: '', label: 'Everyone' },
          ...AUTOMATION_RUN_STATUSES.map((s) => ({
            value: s,
            label: AUTOMATION_RUN_STATUS_LABELS[s],
          })),
        ]}
      />
      {runs.isPending && <Spinner className="size-5" label="Loading history" />}
      {runs.isError && <Alert tone="danger">{runs.error.message}</Alert>}
      {runs.data && rows.length === 0 && (
        <Card className="p-8 text-center text-sm text-ink-600">
          {status ? 'Nobody with this status.' : 'Nobody has entered this automation yet.'}
        </Card>
      )}
      {rows.length > 0 && (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-ink-100">
            {rows.map((r) => (
              <RunRow
                key={r.id}
                run={r}
                automationId={automationId}
                graph={graph}
                lookups={lookups}
              />
            ))}
          </ul>
        </Card>
      )}
      {runs.hasNextPage && (
        <Button
          variant="secondary"
          className="self-start"
          loading={runs.isFetchingNextPage}
          onClick={() => runs.fetchNextPage()}
        >
          Show more
        </Button>
      )}
    </div>
  );
}

function RunRow({
  run,
  automationId,
  graph,
  lookups,
}: {
  run: AutomationRunEntry;
  automationId: string;
  graph: AutomationGraph | null;
  lookups: Lookups;
}) {
  const canWrite = useCan('automations:write');
  const [open, setOpen] = useState(false);
  // Taken once: whether a finished run is past the step-history period (AUD-202).
  const [now] = useState(() => Date.now());
  const stepsRemoved =
    run.finishedAt !== null &&
    now - new Date(run.finishedAt).getTime() >
      AUTOMATION_LIMITS.stepHistoryDays * 24 * 60 * 60 * 1000;
  const steps = useRunSteps(automationId, open ? run.id : null);
  const action = useRunAction(automationId);
  const node = graph?.nodes.find((n) => n.id === run.nodeId);
  const stepName = (id: string, type: keyof typeof NODE_LABELS) => {
    const n = graph?.nodes.find((x) => x.id === id);
    return n
      ? `${NODE_LABELS[n.type]}: ${describeNode(n, lookups, graph!.nodes)}`
      : NODE_LABELS[type];
  };
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {run.contact ? (
              <Link
                to={`/app/contacts/${run.contact.id}`}
                className="truncate font-medium text-ink-900 hover:underline"
              >
                {run.contact.name || run.contact.email}
              </Link>
            ) : (
              <span className="text-ink-500">Deleted contact</span>
            )}
            <Badge tone={TONES[run.status]}>{AUTOMATION_RUN_STATUS_LABELS[run.status]}</Badge>
          </div>
          <p className="mt-0.5 text-sm text-ink-500">
            Entered {when(run.enteredAt)}
            {run.status === 'waiting' && run.wakeAt && ` · next step ${when(run.wakeAt)}`}
            {run.finishedAt && ` · finished ${when(run.finishedAt)}`}
            {node &&
              (run.status === 'active' || run.status === 'waiting' || run.status === 'failed') &&
              ` · at ${NODE_LABELS[node.type]}`}
          </p>
          {run.reason && <p className="mt-0.5 text-sm text-ink-700">{run.reason}</p>}
        </div>
        <div className="flex gap-1.5">
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? 'Hide steps' : 'Steps'}
          </Button>
          {canWrite && run.status === 'failed' && (
            <Button
              size="sm"
              variant="secondary"
              loading={action.isPending}
              onClick={() => action.mutate({ runId: run.id, action: 'retry' })}
            >
              Try again
            </Button>
          )}
          {canWrite && (run.status === 'active' || run.status === 'waiting') && (
            <Button
              size="sm"
              variant="ghost"
              loading={action.isPending}
              onClick={() => action.mutate({ runId: run.id, action: 'cancel' })}
            >
              Stop
            </Button>
          )}
        </div>
      </div>
      {action.isError && (
        <Alert tone="danger" className="mt-2">
          {action.error.message}
        </Alert>
      )}
      {open && (
        <div className="mt-3">
          {steps.isPending && <Spinner className="size-4" label="Loading steps" />}
          {steps.data && steps.data.length === 0 && (
            <p className="text-sm text-ink-500">
              {stepsRemoved
                ? `Step details are kept for ${AUTOMATION_LIMITS.stepHistoryDays} days after a run finishes.`
                : 'No steps yet.'}
            </p>
          )}
          {steps.data && steps.data.length > 0 && (
            <ol className="flex flex-col gap-1 border-l-2 border-ink-100 pl-3 text-sm">
              {steps.data.map((s, i) => (
                <li key={i} className="flex flex-wrap gap-x-2">
                  <span className="text-ink-500">{when(s.at)}</span>
                  <span className="text-ink-900">{stepName(s.nodeId, s.nodeType)}</span>
                  <span className={s.outcome === 'failed' ? 'text-danger-700' : 'text-ink-600'}>
                    {OUTCOME_LABELS[s.outcome]}
                    {s.detail ? `: ${s.detail}` : ''}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </li>
  );
}

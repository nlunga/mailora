import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  AUTOMATION_STATUS_LABELS,
  automationNameSchema,
  graphIssues,
  newNodeId,
  type AutomationDetail,
  type AutomationGraph,
  type AutomationIssue,
  type AutomationNode,
  type AutomationReentry,
  type AutomationTrigger,
  type NodeType,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { useCan } from '../auth/session';
import {
  useAutomation,
  useAutomationAction,
  useCreateEmail,
  useDeleteAutomation,
  useSaveAutomation,
} from './api';
import { AUTOMATION_TONES, useLookups } from './AutomationsPage';
import { FlowCanvas, type Selection } from './FlowCanvas';
import { insertNode, moveNode, removeNode, type Slot } from './graph';
import { RunsTab } from './RunsTab';
import { StepPanel } from './StepPanel';
import { TriggerFields } from './TriggerFields';

/** Problems with the workflow's shape: recomputed while editing, before saving. */
const SHAPE_CODES = new Set([
  'NO_STEPS',
  'START_MISSING',
  'STEP_MISSING',
  'LOOP',
  'SHARED_STEP',
  'DUPLICATE_STEP',
  'TOO_DEEP',
  'UNREACHABLE',
  'CONDITION_EMAIL',
  'CHECK_TOO_SOON',
]);

export default function AutomationPage() {
  const { id } = useParams();
  const automation = useAutomation(id);
  if (automation.isPending) {
    return (
      <div className="flex justify-center py-12 text-ink-500">
        <Spinner className="size-5" label="Loading automation" />
      </div>
    );
  }
  if (automation.isError) return <Alert tone="danger">{automation.error.message}</Alert>;
  return <Editor key={automation.data.id} automation={automation.data} />;
}

interface Edits {
  name: string;
  trigger: AutomationTrigger;
  reentry: AutomationReentry;
  graph: AutomationGraph;
}

function newNode(
  type: NodeType,
  id: string,
  lookups: ReturnType<typeof useLookups>,
  audienceId: string | null,
): AutomationNode {
  switch (type) {
    case 'wait':
      return { id, type, config: { amount: 1, unit: 'days' }, next: null };
    case 'condition':
      return {
        id,
        type,
        config: { rule: { kind: 'email_activity', nodeId: '', action: 'opened' } },
        yes: null,
        no: null,
      };
    case 'add_tag':
    case 'remove_tag':
      return { id, type, config: { tagId: lookups.tags[0]?.id ?? '' }, next: null };
    case 'update_field':
      return { id, type, config: { field: 'first_name', value: null }, next: null };
    case 'subscribe':
      return {
        id,
        type,
        config: {
          audienceId: lookups.audiences.find((a) => a.id !== audienceId)?.id ?? '',
          consentAttested: false as unknown as true,
        },
        next: null,
      };
    case 'unsubscribe':
      return { id, type, config: { audienceId: audienceId ?? '' }, next: null };
    case 'webhook':
      return { id, type, config: { url: 'https://' }, next: null };
    case 'send_email':
      throw new Error('emails are created by the server first');
  }
}

function Editor({ automation }: { automation: AutomationDetail }) {
  const canWrite = useCan('automations:write');
  const canSend = useCan('campaigns:send');
  const navigate = useNavigate();
  const baseLookups = useLookups();
  const lookups = useMemo(
    () => ({ ...baseLookups, emails: automation.emails }),
    [baseLookups, automation.emails],
  );
  const [edits, setEdits] = useState<Edits | null>(null);
  const [tab, setTab] = useState<'workflow' | 'history'>('workflow');
  const [selected, setSelected] = useState<Selection>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = useSaveAutomation(automation.id);
  const action = useAutomationAction(automation.id);
  const createEmail = useCreateEmail(automation.id);
  const remove = useDeleteAutomation();
  const readOnly = !canWrite;

  const current: Edits = edits ?? {
    name: automation.name,
    trigger: automation.trigger,
    reentry: automation.reentry,
    graph: automation.graph,
  };
  const dirty = edits !== null;
  const edit = (patch: Partial<Edits>) => setEdits({ ...current, ...patch });
  const setGraph = (graph: AutomationGraph) => edit({ graph });

  const issues: AutomationIssue[] = useMemo(() => {
    if (!dirty) return automation.issues;
    const ids = new Set(current.graph.nodes.map((n) => n.id));
    return [
      ...graphIssues(current.graph),
      ...automation.issues.filter(
        (i) => !SHAPE_CODES.has(i.code) && (i.nodeId === null || ids.has(i.nodeId)),
      ),
    ];
  }, [dirty, automation.issues, current.graph]);
  const errors = issues.filter((i) => i.severity === 'error');

  const nameCheck = automationNameSchema.safeParse(current.name);
  const persist = (next: Edits, then?: () => void) => {
    // One save at a time: a save stays pending until the refetch brings the new revision,
    // and a second one sent meanwhile would carry the old one and be refused.
    if (save.isPending) return;
    setError(null);
    save.mutate(
      {
        revision: automation.revision,
        name: next.name,
        trigger: next.trigger,
        reentry: next.reentry,
        graph: next.graph,
      },
      {
        onSuccess: () => {
          setEdits(null);
          then?.();
        },
        onError: (err) => setError(err.message),
      },
    );
  };

  const onAdd = (slot: Slot, type: NodeType) => {
    const id = newNodeId(current.graph);
    if (type === 'send_email') {
      // The email exists first; the workflow naming it is saved straight away.
      createEmail.mutate(undefined, {
        onSuccess: (email) => {
          const next = {
            ...current,
            graph: insertNode(current.graph, slot, {
              id,
              type: 'send_email',
              config: { campaignId: email.campaignId },
              next: null,
            }),
          };
          setEdits(next);
          persist(next, () => setSelected(id));
        },
        onError: (err) => setError(err.message),
      });
      return;
    }
    setGraph(
      insertNode(current.graph, slot, newNode(type, id, lookups, automation.audience?.id ?? null)),
    );
    setSelected(id);
  };

  const onMove = (id: string, slot: Slot) => {
    setMoving(null);
    const moved = moveNode(current.graph, id, slot);
    if (!moved) {
      setError(
        'A condition can only move to the end of a path, or where its “Yes” branch is empty.',
      );
      return;
    }
    setGraph(moved);
  };

  const publish = () => {
    setError(null);
    const go = () =>
      action.mutate('publish', {
        onError: (err) => setError(err.message),
        onSuccess: () => setEdits(null),
      });
    if (dirty) persist(current, go);
    else go();
  };

  const selectedNode =
    selected && selected !== 'trigger'
      ? current.graph.nodes.find((n) => n.id === selected)
      : undefined;
  const live = automation.status !== 'draft';

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <Link to="/app/automations" className="text-sm text-ink-600 hover:text-ink-900">
          ← Automations
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            {readOnly ? (
              <h1 className="text-2xl font-semibold text-ink-900">{automation.name}</h1>
            ) : (
              <TextField
                label="Automation name"
                hideLabel
                className="max-w-md"
                value={current.name}
                onChange={(e) => edit({ name: e.target.value })}
                error={nameCheck.success ? undefined : nameCheck.error.issues[0]?.message}
              />
            )}
            <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ink-600">
              <Badge tone={AUTOMATION_TONES[automation.status]}>
                {AUTOMATION_STATUS_LABELS[automation.status]}
              </Badge>
              <span>{automation.audience ? automation.audience.name : 'No audience'}</span>
              <span aria-hidden="true">·</span>
              <span>
                {automation.counts.inProgress.toLocaleString()} in progress ·{' '}
                {automation.counts.completed.toLocaleString()} completed ·{' '}
                {automation.counts.failed.toLocaleString()} failed
              </span>
              {automation.unpublishedChanges && !dirty && (
                <Badge tone="warning">Unpublished changes</Badge>
              )}
              {dirty && <Badge tone="warning">Not saved</Badge>}
            </p>
          </div>
          {canWrite && (
            <div className="flex flex-wrap gap-2">
              {dirty && (
                <>
                  <Button variant="ghost" onClick={() => setEdits(null)}>
                    Discard
                  </Button>
                  <Button
                    variant="secondary"
                    loading={save.isPending}
                    disabled={!nameCheck.success}
                    onClick={() => persist(current)}
                  >
                    Save
                  </Button>
                </>
              )}
              {canSend &&
                (automation.status === 'draft' || dirty || automation.unpublishedChanges) && (
                  <Button
                    onClick={publish}
                    loading={action.isPending && action.variables === 'publish'}
                    // Publishing waits for a save in progress (it would save again).
                    disabled={errors.length > 0 || !nameCheck.success || save.isPending}
                    title={errors.length > 0 ? 'Fix the problems shown first' : undefined}
                  >
                    {automation.status === 'draft' ? 'Publish' : 'Publish changes'}
                  </Button>
                )}
              {automation.status === 'active' && (
                <Button
                  variant="secondary"
                  onClick={() => action.mutate('pause', { onError: (e) => setError(e.message) })}
                >
                  Pause
                </Button>
              )}
              {automation.status === 'paused' && canSend && (
                <Button
                  variant="secondary"
                  onClick={() => action.mutate('resume', { onError: (e) => setError(e.message) })}
                >
                  Resume
                </Button>
              )}
              {automation.status !== 'active' && (
                <ConfirmButton
                  variant="ghost"
                  confirmLabel="Confirm delete"
                  onConfirm={() =>
                    remove.mutate(automation.id, {
                      onSuccess: () => navigate('/app/automations'),
                      onError: (e) => setError(e.message),
                    })
                  }
                >
                  Delete
                </ConfirmButton>
              )}
            </div>
          )}
        </div>
      </div>

      {error && <Alert tone="danger">{error}</Alert>}
      {live && (
        <p className="text-sm text-ink-600">
          {automation.status === 'paused'
            ? 'Paused: nobody enters, and contacts in progress wait where they are. Overdue steps run when you resume.'
            : 'Contacts follow the published version. Changes you save here apply when you publish them; contacts on a step you remove leave the automation.'}
        </p>
      )}

      <div className="flex gap-2" role="group" aria-label="View">
        <Button
          size="sm"
          variant={tab === 'workflow' ? 'primary' : 'secondary'}
          aria-pressed={tab === 'workflow'}
          onClick={() => setTab('workflow')}
        >
          Workflow
        </Button>
        <Button
          size="sm"
          variant={tab === 'history' ? 'primary' : 'secondary'}
          aria-pressed={tab === 'history'}
          onClick={() => setTab('history')}
        >
          History
        </Button>
      </div>

      {tab === 'history' ? (
        <RunsTab automationId={automation.id} graph={current.graph} lookups={lookups} />
      ) : (
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
          <Card className="min-w-0 flex-1 bg-ink-50/50">
            <FlowCanvas
              graph={current.graph}
              trigger={current.trigger}
              lookups={lookups}
              selected={selected}
              onSelect={setSelected}
              issues={issues}
              steps={automation.steps}
              readOnly={readOnly}
              onAdd={onAdd}
              onMove={onMove}
              moving={moving}
              onCancelMove={() => setMoving(null)}
            />
            {createEmail.isPending && (
              <p className="px-4 pb-4 text-sm text-ink-500" role="status">
                Creating the email…
              </p>
            )}
          </Card>
          <Card className="w-full shrink-0 p-5 lg:sticky lg:top-6 lg:w-96">
            {selectedNode ? (
              <StepPanel
                key={selectedNode.id}
                automationId={automation.id}
                node={selectedNode}
                graph={current.graph}
                lookups={lookups}
                issues={issues.filter((i) => i.nodeId === selectedNode.id)}
                readOnly={readOnly}
                onChange={(n) =>
                  setGraph({
                    ...current.graph,
                    nodes: current.graph.nodes.map((x) => (x.id === n.id ? n : x)),
                  })
                }
                onRemove={() => {
                  setGraph(removeNode(current.graph, selectedNode.id));
                  setSelected(null);
                }}
                onMove={() => setMoving(selectedNode.id)}
                onClose={() => setSelected(null)}
                onRevised={() => setEdits(null)}
              />
            ) : selected === 'trigger' ? (
              <section aria-labelledby="trigger-title" className="flex flex-col gap-4">
                <div className="flex items-start justify-between">
                  <h2 id="trigger-title" className="text-base font-semibold text-ink-900">
                    Trigger
                  </h2>
                  <Button size="sm" variant="ghost" onClick={() => setSelected(null)}>
                    Close
                  </Button>
                </div>
                <TriggerFields
                  trigger={current.trigger}
                  onChange={(trigger) => edit({ trigger })}
                  lookups={lookups}
                  disabled={readOnly}
                />
                <SelectField
                  label="Can a contact go through it again?"
                  value={current.reentry}
                  disabled={readOnly}
                  onChange={(e) => edit({ reentry: e.target.value as AutomationReentry })}
                  options={[
                    {
                      value: 'once',
                      label:
                        current.trigger.type === 'date' && current.trigger.yearly
                          ? 'No, once a year only'
                          : 'No, once only',
                    },
                    { value: 'repeat', label: 'Yes, at most once a day, after finishing' },
                  ]}
                />
                {issues
                  .filter((i) => i.nodeId === null && i.code.startsWith('TRIGGER'))
                  .map((i) => (
                    <Alert key={i.code} tone="danger">
                      {i.message}
                    </Alert>
                  ))}
              </section>
            ) : (
              <Overview issues={issues} readOnly={readOnly} />
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

function Overview({ issues, readOnly }: { issues: AutomationIssue[]; readOnly: boolean }) {
  const general = issues.filter((i) => i.nodeId === null);
  const perStep = issues.length - general.length;
  return (
    <section aria-labelledby="overview-title" className="flex flex-col gap-3 text-sm text-ink-700">
      <h2 id="overview-title" className="text-base font-semibold text-ink-900">
        {readOnly ? 'Workflow' : 'Build the workflow'}
      </h2>
      {!readOnly && (
        <p>
          Select the trigger or a step to change it. Use <strong>+</strong> to add a step, and drag
          a step onto another <strong>+</strong> to move it (or select it and choose “Move”).
        </p>
      )}
      {general.map((i) => (
        <Alert key={i.code} tone={i.severity === 'error' ? 'danger' : 'warning'}>
          {i.message}
        </Alert>
      ))}
      {perStep > 0 && (
        <p className="text-ink-600">
          {perStep} {perStep === 1 ? 'step needs' : 'steps need'} attention: look for the markers on
          the steps.
        </p>
      )}
      {!issues.some((i) => i.severity === 'error') && (
        <Alert tone="success">
          {issues.length === 0
            ? 'Ready to publish.'
            : 'Ready to publish once you have checked the warnings.'}
        </Alert>
      )}
    </section>
  );
}

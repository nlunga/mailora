import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import {
  AUTOMATION_LIMITS,
  CAMPAIGN_STATUS_LABELS,
  NODE_LABELS,
  type AutomationEmail,
  type AutomationGraph,
  type AutomationIssue,
  type AutomationNode,
  type ConditionRule,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Checkbox } from '../../components/ui/Checkbox';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { SelectField } from '../../components/ui/SelectField';
import { TextField } from '../../components/ui/TextField';
import { useSession } from '../auth/session';
import { SegmentBuilder } from '../segments/SegmentBuilder';
import {
  emptyDraft,
  fromDefinition,
  toDefinition,
  type SegmentDraft,
} from '../segments/segment-draft';
import {
  useReviseEmail,
  useSendEmailTest,
  useUpdateEmail,
  useWebhookSecret,
  type EmailSettings,
} from './api';
import { emailsBefore, removalCount } from './graph';
import { describeNode, type Lookups } from './labels';

interface Props {
  automationId: string;
  node: AutomationNode;
  graph: AutomationGraph;
  lookups: Lookups;
  issues: AutomationIssue[];
  readOnly: boolean;
  onChange: (node: AutomationNode) => void;
  onRemove: () => void;
  onMove: () => void;
  onClose: () => void;
  /** Saves the workflow first (the email replaced in it by a copy). */
  onRevised: () => void;
}

export function StepPanel(props: Props) {
  const { node, readOnly, issues, graph } = props;
  const removing = removalCount(graph, node.id);
  return (
    <section aria-labelledby="step-panel-title" className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-2">
        <h2 id="step-panel-title" className="text-base font-semibold text-ink-900">
          {NODE_LABELS[node.type]}
        </h2>
        <Button size="sm" variant="ghost" onClick={props.onClose} aria-label="Close step settings">
          Close
        </Button>
      </div>
      {issues.length > 0 && (
        <ul className="flex flex-col gap-2">
          {issues.map((i) => (
            <li key={i.code}>
              <Alert tone={i.severity === 'error' ? 'danger' : 'warning'}>{i.message}</Alert>
            </li>
          ))}
        </ul>
      )}
      <StepFields {...props} />
      {!readOnly && (
        <div className="flex flex-wrap gap-2 border-t border-ink-100 pt-4">
          <Button size="sm" variant="secondary" onClick={props.onMove}>
            Move
          </Button>
          <ConfirmButton
            size="sm"
            variant="ghost"
            confirmLabel={removing > 1 ? `Remove ${removing} steps` : 'Confirm remove'}
            onConfirm={props.onRemove}
          >
            {node.type === 'condition' ? 'Remove with its branches' : 'Remove step'}
          </ConfirmButton>
        </div>
      )}
    </section>
  );
}

function StepFields({ automationId, node, graph, lookups, readOnly, onChange, onRevised }: Props) {
  switch (node.type) {
    case 'send_email': {
      const email = lookups.emails.find((e) => e.campaignId === node.config.campaignId);
      if (!email) return <Alert tone="danger">This email was deleted. Remove the step.</Alert>;
      return (
        <EmailFields
          key={email.campaignId}
          automationId={automationId}
          email={email}
          readOnly={readOnly}
          onRevised={onRevised}
        />
      );
    }
    case 'wait':
      return (
        <div className="flex gap-2">
          <TextField
            label="Wait for"
            type="number"
            min={1}
            className="w-28"
            value={node.config.amount}
            disabled={readOnly}
            onChange={(e) =>
              onChange({
                ...node,
                config: {
                  ...node.config,
                  amount: Math.max(1, Math.trunc(Number(e.target.value) || 1)),
                },
              })
            }
          />
          <SelectField
            label="Unit"
            className="flex-1"
            value={node.config.unit}
            disabled={readOnly}
            onChange={(e) =>
              onChange({ ...node, config: { ...node.config, unit: e.target.value as 'minutes' } })
            }
            options={[
              { value: 'minutes', label: 'minutes' },
              { value: 'hours', label: 'hours' },
              { value: 'days', label: 'days' },
            ]}
          />
        </div>
      );
    case 'condition':
      return (
        <ConditionFields
          node={node}
          graph={graph}
          lookups={lookups}
          readOnly={readOnly}
          onChange={onChange}
        />
      );
    case 'add_tag':
    case 'remove_tag':
      return (
        <SelectField
          label="Tag"
          value={node.config.tagId}
          disabled={readOnly}
          onChange={(e) => onChange({ ...node, config: { tagId: e.target.value } })}
          options={[
            ...(node.config.tagId ? [] : [{ value: '', label: 'Choose a tag' }]),
            ...lookups.tags.map((t) => ({ value: t.id, label: t.name })),
          ]}
        />
      );
    case 'update_field':
      return <FieldUpdate node={node} lookups={lookups} readOnly={readOnly} onChange={onChange} />;
    case 'subscribe':
      return (
        <div className="flex flex-col gap-4">
          <SelectField
            label="Audience"
            value={node.config.audienceId}
            disabled={readOnly}
            onChange={(e) =>
              onChange({ ...node, config: { ...node.config, audienceId: e.target.value } })
            }
            options={[
              ...(node.config.audienceId ? [] : [{ value: '', label: 'Choose an audience' }]),
              ...lookups.audiences.map((a) => ({ value: a.id, label: a.name })),
            ]}
          />
          <Checkbox
            label="I confirm we have permission to email these contacts from this audience too."
            checked={node.config.consentAttested === true}
            disabled={readOnly}
            onChange={(e) =>
              onChange({
                ...node,
                config: { ...node.config, consentAttested: e.target.checked as true },
              })
            }
          />
          <p className="text-xs text-ink-500">
            Contacts who unsubscribed from that audience, or have not confirmed yet, are never
            added. Their history records the automation.
          </p>
        </div>
      );
    case 'unsubscribe':
      return (
        <div className="flex flex-col gap-3">
          <SelectField
            label="Audience"
            value={node.config.audienceId}
            disabled={readOnly}
            onChange={(e) => onChange({ ...node, config: { audienceId: e.target.value } })}
            options={[
              ...(node.config.audienceId ? [] : [{ value: '', label: 'Choose an audience' }]),
              ...lookups.audiences.map((a) => ({ value: a.id, label: a.name })),
            ]}
          />
          <p className="text-xs text-ink-500">
            An unsubscribe is kept: nobody on your team can subscribe them to that audience again,
            only the contact can.
          </p>
        </div>
      );
    case 'webhook':
      return (
        <WebhookFields
          automationId={automationId}
          url={node.config.url}
          readOnly={readOnly}
          onChange={(url) => onChange({ ...node, config: { url } })}
        />
      );
  }
}

function EmailFields({
  automationId,
  email,
  readOnly,
  onRevised,
}: {
  automationId: string;
  email: AutomationEmail;
  readOnly: boolean;
  onRevised: () => void;
}) {
  const live = email.status !== 'draft';
  const [form, setForm] = useState<EmailSettings>({});
  const update = useUpdateEmail(automationId);
  const revise = useReviseEmail(automationId);
  const test = useSendEmailTest();
  const session = useSession();
  const value = { ...email, ...form };
  const changed = Object.keys(form).length > 0;
  const field = (key: keyof EmailSettings) => ({
    value: String(value[key] ?? ''),
    disabled: readOnly || live,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      setForm((f) => ({ ...f, [key]: e.target.value })),
  });

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-ink-600">
        {live
          ? `Live (${CAMPAIGN_STATUS_LABELS[email.status]}). ${email.sent.toLocaleString()} sent · ${email.opensHumanUnique.toLocaleString()} opened · ${email.clicksHumanUnique.toLocaleString()} clicked (people, estimated).`
          : 'Draft: it goes live when you publish.'}
      </p>
      <TextField label="Subject" {...field('subject')} />
      <TextField
        label="Preview text"
        {...field('preheader')}
        hint="Shown after the subject in most inboxes."
      />
      <TextField label="Sender name" {...field('fromName')} />
      <TextField label="Sender email" type="email" {...field('fromEmail')} />
      <TextField label="Reply-to (optional)" type="email" {...field('replyTo')} />
      <Checkbox
        label="Track opens"
        checked={value.trackOpens}
        disabled={readOnly || live}
        onChange={(e) => setForm((f) => ({ ...f, trackOpens: e.target.checked }))}
      />
      <Checkbox
        label="Track clicks"
        checked={value.trackClicks}
        disabled={readOnly || live}
        onChange={(e) => setForm((f) => ({ ...f, trackClicks: e.target.checked }))}
      />
      {update.isError && <Alert tone="danger">{update.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        {!readOnly && !live && (
          <Button
            size="sm"
            disabled={!changed}
            loading={update.isPending}
            onClick={() =>
              update.mutate(
                { campaignId: email.campaignId, ...form },
                { onSuccess: () => setForm({}) },
              )
            }
          >
            Save email settings
          </Button>
        )}
        <Link
          to={`/app/designs/${email.designId}/edit`}
          className="inline-flex h-8 items-center rounded-md border border-ink-200 bg-white px-3 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50"
        >
          {readOnly || live ? 'View the email' : 'Design the email'}
        </Link>
        {!readOnly && live && (
          <Button
            size="sm"
            variant="secondary"
            loading={revise.isPending}
            onClick={() => revise.mutate(email.campaignId, { onSuccess: onRevised })}
          >
            Edit a copy
          </Button>
        )}
        {!readOnly && session.user && (
          <Button
            size="sm"
            variant="ghost"
            loading={test.isPending}
            onClick={() =>
              test.mutate({ campaignId: email.campaignId, userIds: [session.user!.id] })
            }
          >
            Send a test to me
          </Button>
        )}
      </div>
      {live && !readOnly && (
        <p className="text-xs text-ink-500">
          A live email is not changed: “Edit a copy” makes a draft that replaces it when you
          publish. Contacts already sent it keep the original.
        </p>
      )}
      {revise.isError && <Alert tone="danger">{revise.error.message}</Alert>}
      {test.isSuccess && <Alert tone="success">Test sent to your address.</Alert>}
      {test.isError && <Alert tone="danger">{test.error.message}</Alert>}
    </div>
  );
}

function ConditionFields({
  node,
  graph,
  lookups,
  readOnly,
  onChange,
}: {
  node: Extract<AutomationNode, { type: 'condition' }>;
  graph: AutomationGraph;
  lookups: Lookups;
  readOnly: boolean;
  onChange: (node: AutomationNode) => void;
}) {
  const rule = node.config.rule;
  const earlier = emailsBefore(graph, node.id);
  const setRule = (r: ConditionRule) => onChange({ ...node, config: { rule: r } });
  const [draft, setDraft] = useState<SegmentDraft>(() =>
    rule.kind === 'segment' ? fromDefinition(rule.definition) : emptyDraft(),
  );
  const result = useMemo(() => toDefinition(draft, lookups.fields), [draft, lookups.fields]);
  useEffect(() => {
    if (
      rule.kind === 'segment' &&
      result.ok &&
      JSON.stringify(result.definition) !== JSON.stringify(rule.definition)
    ) {
      setRule({ kind: 'segment', definition: result.definition });
    }
    // Only the draft drives this; the rule follows it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  return (
    <div className="flex flex-col gap-4">
      <SelectField
        label="Check"
        value={rule.kind}
        disabled={readOnly}
        onChange={(e) =>
          setRule(
            e.target.value === 'segment'
              ? {
                  kind: 'segment',
                  definition: result.ok ? result.definition : { match: 'all', groups: [] },
                }
              : {
                  kind: 'email_activity',
                  nodeId: earlier[earlier.length - 1]?.id ?? '',
                  action: 'opened',
                },
          )
        }
        options={[
          { value: 'email_activity', label: 'Whether they opened or clicked an email' },
          { value: 'segment', label: 'What we know about the contact' },
        ]}
      />
      {rule.kind === 'email_activity' ? (
        <>
          <SelectField
            label="Email"
            value={rule.nodeId}
            disabled={readOnly}
            onChange={(e) => setRule({ ...rule, nodeId: e.target.value })}
            options={[
              ...(earlier.some((n) => n.id === rule.nodeId)
                ? []
                : [{ value: rule.nodeId, label: 'Choose an earlier email' }]),
              ...earlier.map((n) => ({
                value: n.id,
                label: describeNode(n, lookups, graph.nodes),
              })),
            ]}
            error={earlier.length === 0 ? 'Add a “Send email” step before this one.' : undefined}
          />
          <SelectField
            label="They"
            value={rule.action}
            disabled={readOnly}
            onChange={(e) => setRule({ ...rule, action: e.target.value as 'opened' | 'clicked' })}
            options={[
              { value: 'opened', label: 'opened it' },
              { value: 'clicked', label: 'clicked a link in it' },
            ]}
          />
          <p className="text-xs text-ink-500">
            Counts people only (not privacy proxies or link scanners), so opens are estimates.
          </p>
        </>
      ) : (
        <>
          <SegmentBuilder
            draft={draft}
            onChange={setDraft}
            errors={result.ok ? new Map() : result.errors}
            readOnly={readOnly}
            audiences={lookups.audiences}
            tags={lookups.tags}
            fields={lookups.fields}
          />
          {!result.ok && result.message && <Alert tone="warning">{result.message}</Alert>}
        </>
      )}
    </div>
  );
}

function FieldUpdate({
  node,
  lookups,
  readOnly,
  onChange,
}: {
  node: Extract<AutomationNode, { type: 'update_field' }>;
  lookups: Lookups;
  readOnly: boolean;
  onChange: (node: AutomationNode) => void;
}) {
  const { field, value } = node.config;
  const type =
    field === 'first_name' || field === 'last_name'
      ? 'text'
      : (lookups.fields.find((f) => f.id === field)?.type ?? 'text');
  const set = (v: string | number | boolean | null) =>
    onChange({ ...node, config: { field, value: v } });
  return (
    <div className="flex flex-col gap-4">
      <SelectField
        label="Field"
        value={field}
        disabled={readOnly}
        onChange={(e) => onChange({ ...node, config: { field: e.target.value, value: null } })}
        options={[
          { value: 'first_name', label: 'First name' },
          { value: 'last_name', label: 'Last name' },
          ...lookups.fields.map((f) => ({ value: f.id, label: f.label })),
        ]}
      />
      {type === 'boolean' ? (
        <SelectField
          label="Set to"
          value={value === null ? '' : String(value)}
          disabled={readOnly}
          onChange={(e) => set(e.target.value === '' ? null : e.target.value === 'true')}
          options={[
            { value: '', label: 'Blank' },
            { value: 'true', label: 'Yes' },
            { value: 'false', label: 'No' },
          ]}
        />
      ) : (
        <TextField
          label="Set to"
          type={type === 'number' ? 'number' : type === 'date' ? 'date' : 'text'}
          value={value === null ? '' : String(value)}
          maxLength={AUTOMATION_LIMITS.fieldValue}
          disabled={readOnly}
          hint="Leave empty to clear the field."
          onChange={(e) => {
            const raw = e.target.value;
            if (raw === '') set(null);
            else if (type === 'number') set(Number(raw));
            else set(raw);
          }}
        />
      )}
    </div>
  );
}

function WebhookFields({
  automationId,
  url,
  readOnly,
  onChange,
}: {
  automationId: string;
  url: string;
  readOnly: boolean;
  onChange: (url: string) => void;
}) {
  const secret = useWebhookSecret(automationId);
  return (
    <div className="flex flex-col gap-4">
      <TextField
        label="Address"
        type="url"
        value={url}
        placeholder="https://"
        disabled={readOnly}
        onChange={(e) => onChange(e.target.value)}
        hint="An https:// address on the standard port, on the public internet."
      />
      <div className="rounded-md bg-ink-50 p-3 text-xs text-ink-700">
        <p>
          Mailora POSTs JSON with the contact’s id, email and name. Each request carries a{' '}
          <code>Mailora-Signature: t=…,v1=…</code> header: an HMAC-SHA256 of <code>t.body</code>{' '}
          with this automation’s signing secret, and an <code>Idempotency-Key</code> (a step may be
          delivered more than once). Failures are retried up to {AUTOMATION_LIMITS.webhookAttempts}{' '}
          times; redirects are not followed.
        </p>
      </div>
      {!readOnly && (
        <div className="flex flex-col gap-2">
          {secret.data ? (
            <TextField label="Signing secret" value={secret.data.secret} readOnly />
          ) : null}
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              loading={secret.isPending}
              onClick={() => secret.mutate(false)}
            >
              Show signing secret
            </Button>
            <ConfirmButton
              size="sm"
              variant="ghost"
              confirmLabel="Confirm: old one stops working"
              onConfirm={() => secret.mutate(true)}
            >
              New secret
            </ConfirmButton>
          </div>
          {secret.isError && <Alert tone="danger">{secret.error.message}</Alert>}
        </div>
      )}
    </div>
  );
}

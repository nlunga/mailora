import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link, useBlocker, useNavigate, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  TEMPLATE_CATEGORIES,
  brandIssues,
  copyName,
  designNameSchema,
  emailDocumentSchema,
  knownMergeTags,
  transactionalMergeTags,
  lintEmailDocument,
  normaliseDescription,
  restoreMergeTags,
  type DesignDetail,
  type EmailDocument,
  type EmailIssue,
  type TemplateCategory,
} from '@mailora/shared';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { FullPageLoading, FullPageMessage } from '../../../components/ui/FullPageState';
import { cn } from '../../../lib/cn';
import { useMenuKeyboard } from '../../../lib/use-menu-keyboard';
import { timeAgo } from '../../../lib/time';
import { useCan, useSession } from '../../auth/session';
import { useSendTest } from '../../campaigns/api';
import { SendTestDialog } from '../../campaigns/SendTest';
import { useCustomFields } from '../../contacts/api';
import { Dialog } from '../../../components/ui/Dialog';
import { TextField } from '../../../components/ui/TextField';
import { SelectField } from '../../../components/ui/SelectField';
import {
  previewEmail,
  saveDesign,
  useBrandKits,
  useCopyDesign,
  useCreateDesign,
  useDesign,
} from '../api';
import { Canvas } from './Canvas';
import {
  BuilderContext,
  StableContext,
  isEditingText,
  type BuilderContextValue,
  type Device,
  type StableBuilder,
} from './context';
import type { DragPayload, DropTarget } from './drop';
import { SelectInput, TextArea } from './fields';
import { HistoryPanel } from './HistoryPanel';
import { Inspector } from './Inspector';
import { IssueList } from './IssueList';
import { Library } from './Library';
import {
  builderReducer,
  duplicateBlock,
  duplicateRow,
  findBlock,
  initialState,
  moveBlock,
  moveRow,
  parentsOf,
  removeBlock,
  removeRow,
  rowIndex,
  type BuilderAction,
  type Selection,
} from './model';
import { PreviewPane } from './PreviewPane';
import { UNSAFE_TO_LEAVE, useAutosave, type DesignMeta, type SaveStatus } from './use-autosave';

export default function BuilderPage() {
  const { id } = useParams();
  const design = useDesign(id);
  if (design.isPending) return <FullPageLoading />;
  if (design.isError) {
    return (
      <FullPageMessage title="This email design could not be opened">
        <p>
          {design.error.message}{' '}
          <Link to="/app/designs" className="font-medium text-brand-700 hover:underline">
            Back to email designs
          </Link>
        </p>
      </FullPageMessage>
    );
  }
  const parsed = emailDocumentSchema.safeParse(design.data.document);
  if (!parsed.success) {
    return (
      <FullPageMessage title="This email design could not be opened">
        <p>It was saved in a format this version of Mailora cannot read.</p>
      </FullPageMessage>
    );
  }
  // Remount on reload so the editor starts again from the latest saved revision.
  return (
    <Builder
      key={`${design.data.id}:${design.data.revision}`}
      design={design.data}
      initialDoc={parsed.data}
    />
  );
}

const DEVICES: Array<{ value: Device; label: string }> = [
  { value: 'desktop', label: 'Desktop' },
  { value: 'tablet', label: 'Tablet' },
  { value: 'mobile', label: 'Mobile' },
];

function Builder({ design, initialDoc }: { design: DesignDetail; initialDoc: EmailDocument }) {
  const isCampaign = design.kind === 'campaign';
  // An automation's email (ADR-0013) belongs to the automation.
  const automationId = design.campaign?.automationId ?? null;
  const canWriteCampaigns = useCan('campaigns:write');
  const canWriteAutomations = useCan('automations:write');
  // A campaign's email (ADR-0009) also needs campaign rights, and only drafts change.
  const canWrite =
    useCan('templates:write') &&
    (!isCampaign || (automationId ? canWriteAutomations : canWriteCampaigns));
  const campaignLocked = isCampaign && !design.campaign?.editable;
  const readOnly = !canWrite || campaignLocked;
  // A test changes nothing, so an email that is only locked can still be tested.
  const canTest = useCan(isCampaign ? 'campaigns:write' : 'templates:write');
  const [sendingTest, setSendingTest] = useState(false);
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(builderReducer, initialDoc, initialState);
  const [device, setDevice] = useState<Device>('desktop');
  const [mode, setMode] = useState<'edit' | 'preview'>(readOnly ? 'preview' : 'edit');
  const [panel, setPanel] = useState<'inspector' | 'issues' | 'history' | 'details'>('inspector');
  const isTemplate = design.kind === 'template';
  const [meta, setMeta] = useState<DesignMeta>({
    category: design.category,
    description: design.description,
  });
  const [savingAsTemplate, setSavingAsTemplate] = useState(false);
  const [mobilePanel, setMobilePanel] = useState<'library' | 'inspector' | null>(null);
  const [name, setName] = useState(design.name);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const drag = useRef<DragPayload | null>(null);
  const fields = useCustomFields();

  // A transactional email also has its data fields, {{data.<key>}} (ADR-0028).
  const dataFields = design.campaign?.dataFields;
  const mergeTagSet = useMemo(
    () =>
      transactionalMergeTags(
        knownMergeTags((fields.data ?? []).map((f) => f.key)),
        dataFields ?? [],
      ),
    [fields.data, dataFields],
  );
  const transactional = design.campaign?.kind === 'transactional';
  const mergeTags = useMemo(() => [...mergeTagSet].sort(), [mergeTagSet]);
  const kits = useBrandKits();
  const brandKit = kits.data?.find((k) => k.id === state.doc.settings.brandKitId);
  const issues = useMemo(
    () => [
      // A transactional email (a receipt, a reset link) needs no unsubscribe link.
      ...lintEmailDocument(state.doc, { mergeTags: mergeTagSet }).filter(
        (i) => !(transactional && i.code === 'UNSUBSCRIBE_MISSING'),
      ),
      ...(brandKit ? brandIssues(state.doc, brandKit.kit, brandKit.name) : []),
    ],
    [state.doc, mergeTagSet, brandKit, transactional],
  );
  // Keyed on the issues' content, not the array: typing rarely changes the
  // issues, and an unchanged map lets canvas rows skip re-rendering.
  const issuesKey = JSON.stringify(issues);
  const issuesById = useMemo(() => {
    const map = new Map<string, EmailIssue[]>();
    for (const issue of JSON.parse(issuesKey) as EmailIssue[]) {
      const key = issue.blockId ?? issue.columnId ?? issue.rowId;
      if (key) map.set(key, [...(map.get(key) ?? []), issue]);
    }
    return map;
  }, [issuesKey]);

  // Only a valid name is saved: an invalid one would make every save fail.
  const nameCheck = designNameSchema.safeParse(name);
  const [lastGoodName, setLastGoodName] = useState(design.name);
  if (nameCheck.success && nameCheck.data !== lastGoodName) setLastGoodName(nameCheck.data);
  const validName = nameCheck.success ? nameCheck.data : lastGoodName;
  const autosave = useAutosave({
    initialRevision: design.revision,
    doc: state.doc,
    name: validName,
    meta: isTemplate ? meta : undefined,
    save: useCallback((input) => saveDesign(design.id, input), [design.id]),
    enabled: !readOnly,
  });

  // Held here, not in the dialog: closing the dialog mid-send must not hide the
  // send, or reopening it would invite sending twice.
  const testSend = useSendTest(
    design.campaign
      ? { type: 'campaign', id: design.campaign.id }
      : { type: 'design', id: design.id },
    // The server sends the saved email, so save the latest changes first.
    autosave.settle,
  );
  const openSendTest = () => {
    // The last result is old news; a send still in progress is not.
    if (!testSend.isPending) testSend.reset();
    setSendingTest(true);
  };

  const selectIssue = useCallback((issue: EmailIssue) => {
    const selection: Selection = issue.blockId
      ? { kind: 'block', id: issue.blockId }
      : issue.columnId
        ? { kind: 'column', id: issue.columnId }
        : issue.rowId
          ? { kind: 'row', id: issue.rowId }
          : null;
    setMode('edit');
    setPanel('inspector');
    dispatch({ type: 'select', selection });
  }, []);

  // While a restore runs, nothing can be edited: the builder reloads from the
  // restored revision, and edits made meanwhile would be refused and lost.
  const [restoring, setRestoring] = useState(false);
  useKeyboardShortcuts(state.selection, dispatch, readOnly || restoring || mode !== 'edit');

  // Leaving within the app while changes cannot be saved loses them: ask first.
  const leavingSafely = useRef(false);
  const blocker = useBlocker(
    () => !readOnly && !leavingSafely.current && UNSAFE_TO_LEAVE.has(autosave.status),
  );
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm('Your latest changes are not saved and will be lost. Leave anyway?')) {
      blocker.proceed();
    } else {
      blocker.reset();
    }
  }, [blocker]);

  const stable = useMemo<StableBuilder>(
    () => ({
      dispatch,
      readOnly,
      getDrag: () => drag.current,
      setDrag: (p) => {
        drag.current = p;
      },
      setDropTarget,
      mergeTags,
    }),
    [readOnly, mergeTags],
  );
  const ctx: BuilderContextValue = {
    ...stable,
    state,
    device,
    dropTarget,
    issuesById,
    allowRss: design.campaign?.kind === 'rss',
  };

  const create = useCreateDesign();
  const saveCopy = () =>
    create.mutate(
      { name: copyName(validName), document: state.doc },
      {
        onSuccess: ({ id }) => {
          // The changes are safe in the copy, so leaving needs no warning.
          leavingSafely.current = true;
          navigate(`/app/designs/${id}/edit`);
        },
      },
    );
  const copy = useCopyDesign();
  const [copyError, setCopyError] = useState<string | null>(null);
  /** A new email from this template: save first, so the copy has the latest changes. */
  const emailFromTemplate = async () => {
    setCopyError(null);
    try {
      await autosave.settle();
      const { id } = await copy.mutateAsync({ id: design.id, body: { kind: 'design' } });
      leavingSafely.current = true;
      navigate(`/app/designs/${id}/edit`);
    } catch (err) {
      setCopyError(err instanceof Error ? err.message : 'The email could not be created.');
    }
  };
  const backTo =
    isCampaign && automationId
      ? `/app/automations/${automationId}`
      : isCampaign && design.campaign
        ? `/app/campaigns/${design.campaign.id}`
        : isTemplate
          ? '/app/templates?tab=yours'
          : '/app/designs';
  const backLabel = automationId
    ? 'Back to the automation'
    : isCampaign
      ? 'Back to the campaign'
      : isTemplate
        ? 'Back to templates'
        : 'Back to email designs';
  const reload = () => {
    void queryClient.invalidateQueries({
      queryKey: ['organisation', session.activeOrganisation?.id, 'designs'],
    });
  };

  return (
    <BuilderContext.Provider value={ctx}>
      <StableContext.Provider value={stable}>
        <div className="fixed inset-0 flex flex-col bg-ink-50">
          <header className="flex h-14 shrink-0 items-center gap-2 border-b border-ink-200 bg-white px-3">
            <Link
              to={backTo}
              onClick={autosave.flush}
              className="flex size-8 items-center justify-center rounded-md text-ink-600 hover:bg-ink-100"
              aria-label={backLabel}
              title={backLabel}
            >
              <svg className="size-4" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  d="M12.5 4.5 7 10l5.5 5.5"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </Link>
            {(isTemplate || isCampaign) && (
              <span className="rounded bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700">
                {isTemplate ? 'Template' : 'Campaign email'}
              </span>
            )}
            <label className="sr-only" htmlFor="design-name">
              {isTemplate ? 'Template name' : 'Design name'}
            </label>
            <input
              id="design-name"
              value={name}
              maxLength={80}
              // A campaign's email is named after the campaign (renamed there).
              readOnly={readOnly || isCampaign}
              title={isCampaign ? 'Rename the campaign to rename its email' : undefined}
              aria-invalid={!nameCheck.success || undefined}
              aria-describedby={nameCheck.success ? undefined : 'design-name-error'}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => !nameCheck.success && setName(validName)}
              className="h-8 w-40 min-w-0 rounded-md border border-transparent px-2 text-sm font-semibold text-ink-900 hover:border-ink-200 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 focus:outline-none sm:w-56"
            />
            {!nameCheck.success && (
              <span id="design-name-error" className="text-xs text-danger-700">
                {nameCheck.error.issues[0]?.message}
              </span>
            )}
            {readOnly ? (
              <span className="rounded bg-ink-100 px-2 py-0.5 text-xs font-medium text-ink-600">
                {campaignLocked && canWrite
                  ? automationId
                    ? 'Live in the automation: view only'
                    : 'Campaign scheduled or sent: view only'
                  : 'View only'}
              </span>
            ) : (
              <SaveIndicator status={autosave.status} savedAt={autosave.savedAt} />
            )}
            <div className="ml-auto flex items-center gap-1.5">
              {!readOnly && mode === 'edit' && (
                <>
                  <ToolbarButton
                    label="Undo (Ctrl+Z)"
                    disabled={state.past.length === 0}
                    onClick={() => dispatch({ type: 'undo' })}
                  >
                    <svg className="size-4" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                      <path
                        d="M7.5 5 4 8.5 7.5 12M4.5 8.5H12a4 4 0 0 1 0 8H9"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </ToolbarButton>
                  <ToolbarButton
                    label="Redo (Ctrl+Shift+Z)"
                    disabled={state.future.length === 0}
                    onClick={() => dispatch({ type: 'redo' })}
                  >
                    <svg className="size-4" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                      <path
                        d="M12.5 5 16 8.5 12.5 12M15.5 8.5H8a4 4 0 0 0 0 8h3"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </ToolbarButton>
                </>
              )}
              <div
                role="radiogroup"
                aria-label="Device"
                className="hidden gap-0.5 rounded-md bg-ink-100 p-0.5 md:flex"
              >
                {DEVICES.map((d) => (
                  <button
                    key={d.value}
                    type="button"
                    role="radio"
                    aria-checked={device === d.value}
                    onClick={() => setDevice(d.value)}
                    className={cn(
                      'h-7 rounded-[7px] px-2.5 text-xs font-medium transition-colors',
                      device === d.value
                        ? 'bg-white text-ink-900 shadow-sm'
                        : 'text-ink-600 hover:text-ink-900',
                    )}
                  >
                    {d.label}
                  </button>
                ))}
              </div>
              {!readOnly && (
                <Button
                  variant="secondary"
                  size="sm"
                  aria-pressed={panel === 'issues'}
                  onClick={() => {
                    setMode('edit');
                    setPanel((p) => (p === 'issues' ? 'inspector' : 'issues'));
                    setMobilePanel('inspector');
                  }}
                >
                  Issues
                  <span
                    className={cn(
                      'rounded-full px-1.5 text-xs',
                      issues.length ? 'bg-warning-50 text-warning-700' : 'bg-ink-100 text-ink-600',
                    )}
                  >
                    {issues.length}
                  </span>
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                aria-pressed={panel === 'history'}
                onClick={() => {
                  const closing = panel === 'history';
                  setPanel(closing ? 'inspector' : 'history');
                  setMobilePanel('inspector');
                  // Viewers read the history beside the (read-only) canvas, then return to the preview.
                  setMode(readOnly && closing ? 'preview' : 'edit');
                }}
              >
                History
              </Button>
              {(!readOnly || canTest) && (
                // View only: just the test, which has its own button on wide screens.
                <span className={cn(readOnly && 'lg:hidden')}>
                  <MoreMenu
                    items={[
                      ...(canTest
                        ? [
                            {
                              label: 'Send test',
                              hint: 'To members of your organisation',
                              disabled: restoring,
                              onSelect: openSendTest,
                            },
                          ]
                        : []),
                      ...(readOnly
                        ? []
                        : isTemplate
                          ? [
                              {
                                label: 'Template details',
                                hint: 'Category and description',
                                onSelect: () => {
                                  setMode('edit');
                                  setPanel('details');
                                  setMobilePanel('inspector');
                                },
                              },
                              {
                                label: 'Create an email from this template',
                                onSelect: () => void emailFromTemplate(),
                              },
                            ]
                          : [
                              {
                                label: 'Save as template',
                                hint: 'Keep a copy as a starting point',
                                onSelect: () => setSavingAsTemplate(true),
                              },
                            ]),
                    ]}
                  />
                </span>
              )}
              {/* On narrow screens it is in the More actions menu only. */}
              {canTest && (
                <span className="hidden lg:inline-flex">
                  <Button variant="secondary" size="sm" disabled={restoring} onClick={openSendTest}>
                    Send test
                  </Button>
                </span>
              )}
              <ExportMenu doc={state.doc} name={validName} />
              {!readOnly && (
                <Button
                  size="sm"
                  variant={mode === 'preview' ? 'secondary' : 'primary'}
                  onClick={() => {
                    autosave.flush();
                    setMode((m) => (m === 'edit' ? 'preview' : 'edit'));
                  }}
                >
                  {mode === 'edit' ? 'Preview' : 'Back to editing'}
                </Button>
              )}
            </div>
          </header>

          {autosave.status === 'conflict' && (
            <Alert tone="warning" className="rounded-none border-x-0">
              <span className="font-medium">{autosave.message}</span> Your recent changes are not
              saved.{' '}
              <span className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" loading={create.isPending} onClick={saveCopy}>
                  Save my version as a copy
                </Button>
                <Button size="sm" variant="ghost" onClick={reload}>
                  Discard my changes and load the latest
                </Button>
              </span>
            </Alert>
          )}
          {autosave.status === 'failed' && (
            <Alert tone="danger" className="rounded-none border-x-0">
              <span className="font-medium">{autosave.message}</span>{' '}
              {canWrite && (
                <Button size="sm" variant="secondary" loading={create.isPending} onClick={saveCopy}>
                  Save my version as a new design
                </Button>
              )}
            </Alert>
          )}
          {copyError && (
            <Alert tone="danger" className="rounded-none border-x-0">
              {copyError}
            </Alert>
          )}
          {autosave.status === 'invalid' && (
            <Alert tone="danger" className="rounded-none border-x-0">
              {autosave.message} {Object.values(autosave.problems).flat().slice(0, 3).join(' · ')}
            </Alert>
          )}
          {state.notice && (
            <Alert
              tone="warning"
              className="flex items-center justify-between gap-3 rounded-none border-x-0"
            >
              <span>{state.notice}</span>
              <button
                type="button"
                className="text-xs font-medium underline"
                onClick={() => dispatch({ type: 'dismissNotice' })}
              >
                Dismiss
              </button>
            </Alert>
          )}

          {!readOnly && mode === 'edit' && (
            <div className="flex gap-2 border-b border-ink-200 bg-white px-3 py-1.5 lg:hidden">
              <Button
                size="sm"
                variant={mobilePanel === 'library' ? 'primary' : 'secondary'}
                onClick={() => setMobilePanel((p) => (p === 'library' ? null : 'library'))}
              >
                Add
              </Button>
              <Button
                size="sm"
                variant={mobilePanel === 'inspector' ? 'primary' : 'secondary'}
                onClick={() => setMobilePanel((p) => (p === 'inspector' ? null : 'inspector'))}
              >
                Properties
              </Button>
            </div>
          )}

          <div className="relative flex min-h-0 flex-1">
            {!readOnly && mode === 'edit' && (
              <Panel side="left" label="Components" open={mobilePanel === 'library'}>
                <div inert={restoring}>
                  <Library />
                </div>
              </Panel>
            )}
            <main
              data-canvas
              className="min-w-0 flex-1 overflow-auto"
              aria-label={mode === 'edit' ? 'Email canvas' : 'Email preview'}
              aria-busy={restoring || undefined}
              inert={restoring}
            >
              {mode === 'edit' ? (
                <Canvas />
              ) : (
                <PreviewPane
                  designId={design.id}
                  doc={state.doc}
                  device={device}
                  organisationName={session.activeOrganisation?.name ?? 'Your organisation'}
                  onSelectIssue={selectIssue}
                />
              )}
            </main>
            {mode === 'edit' && (!readOnly || panel === 'history') && (
              <Panel side="right" label={PANEL_LABELS[panel]} open={mobilePanel === 'inspector'}>
                {panel === 'history' ? (
                  <HistoryPanel
                    designId={design.id}
                    readOnly={readOnly}
                    organisationName={session.activeOrganisation?.name ?? 'Your organisation'}
                    settle={autosave.settle}
                    onRestoring={setRestoring}
                    onRestored={() => {
                      leavingSafely.current = true;
                      reload();
                    }}
                  />
                ) : panel === 'details' ? (
                  <TemplateDetails meta={meta} onChange={setMeta} />
                ) : panel === 'issues' ? (
                  <div className="flex flex-col gap-3 p-4">
                    <h2 className="text-sm font-semibold text-ink-900">Design checks</h2>
                    <IssueList
                      issues={issues}
                      onSelect={selectIssue}
                      empty="No problems found. Open the preview for the rendered-email checks."
                    />
                  </div>
                ) : (
                  <Inspector />
                )}
              </Panel>
            )}
          </div>
        </div>
        {sendingTest && <SendTestDialog send={testSend} onClose={() => setSendingTest(false)} />}
        {savingAsTemplate && (
          <SaveAsTemplateDialog
            defaultName={validName}
            onClose={() => setSavingAsTemplate(false)}
            onSave={async (name, category) => {
              await autosave.settle();
              return copy.mutateAsync({
                id: design.id,
                body: { kind: 'template', name, category },
              });
            }}
          />
        )}
      </StableContext.Provider>
    </BuilderContext.Provider>
  );
}

const PANEL_LABELS = {
  inspector: 'Properties',
  issues: 'Issues',
  history: 'Version history',
  details: 'Template details',
} as const;

const CATEGORY_OPTIONS = [
  { value: '' as const, label: 'No category' },
  ...(Object.keys(TEMPLATE_CATEGORIES) as TemplateCategory[]).map((value) => ({
    value,
    label: TEMPLATE_CATEGORIES[value],
  })),
];

function TemplateDetails({
  meta,
  onChange,
}: {
  meta: DesignMeta;
  onChange: (meta: DesignMeta) => void;
}) {
  return (
    <div className="flex flex-col gap-4 p-4">
      <h2 className="text-sm font-semibold text-ink-900">Template details</h2>
      <SelectInput
        label="Category"
        value={meta.category ?? ''}
        options={CATEGORY_OPTIONS}
        onChange={(v) => onChange({ ...meta, category: v || null })}
      />
      <TextArea
        label="Description"
        value={meta.description}
        rows={4}
        maxLength={300}
        onChange={(description) =>
          onChange({ ...meta, description: normaliseDescription(description) })
        }
        hint="Shown on the template’s card. Saved automatically."
      />
    </div>
  );
}

function SaveAsTemplateDialog({
  defaultName,
  onClose,
  onSave,
}: {
  defaultName: string;
  onClose: () => void;
  onSave: (name: string, category: TemplateCategory | null) => Promise<{ id: string }>;
}) {
  const [name, setName] = useState(defaultName);
  const [category, setCategory] = useState<TemplateCategory | ''>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const check = designNameSchema.safeParse(name);
  return (
    <Dialog
      title="Save as template"
      onClose={onClose}
      footer={
        saved ? (
          <>
            <Link
              to={`/app/designs/${saved}/edit`}
              className="inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-brand-700 hover:bg-brand-50"
            >
              Open the template
            </Link>
            <Button onClick={onClose}>Keep editing</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="save-template-form"
              loading={busy}
              disabled={!check.success}
            >
              Save template
            </Button>
          </>
        )
      }
    >
      {saved ? (
        <p className="text-sm text-ink-700">
          Saved. Your team can start new emails from it on the Templates page.
        </p>
      ) : (
        <form
          id="save-template-form"
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!check.success) return;
            setBusy(true);
            setError(null);
            onSave(check.data, category || null)
              .then(({ id }) => setSaved(id))
              .catch((err: unknown) =>
                setError(err instanceof Error ? err.message : 'The template could not be saved.'),
              )
              .finally(() => setBusy(false));
          }}
        >
          <p className="text-sm text-ink-600">
            Saves a copy of this email as it is now. Editing either one later does not change the
            other.
          </p>
          <TextField
            label="Template name"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            error={check.success ? undefined : check.error.issues[0]?.message}
            autoFocus
          />
          <SelectField
            label="Category"
            value={category}
            onChange={(e) => setCategory(e.target.value as TemplateCategory | '')}
            options={CATEGORY_OPTIONS}
          />
          {error && <Alert tone="danger">{error}</Alert>}
        </form>
      )}
    </Dialog>
  );
}

function MoreMenu({
  items,
}: {
  items: Array<{ label: string; hint?: string; disabled?: boolean; onSelect: () => void }>;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { triggerRef, menuRef, onKeyDown } = useMenuKeyboard(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <Button
        ref={triggerRef}
        variant="secondary"
        size="sm"
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="More actions"
        onClick={() => setOpen((o) => !o)}
      >
        ⋯
      </Button>
      {open && (
        <div
          ref={menuRef}
          onKeyDown={onKeyDown}
          aria-label="More actions"
          role="menu"
          className="absolute right-0 z-50 mt-1 w-64 rounded-md border border-ink-200 bg-white p-1 shadow-lg"
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className="block w-full rounded px-3 py-2 text-left text-sm text-ink-800 hover:bg-ink-50 disabled:text-ink-400"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.label}
              {item.hint && <span className="block text-xs text-ink-500">{item.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Panel({
  side,
  label,
  open,
  children,
}: {
  side: 'left' | 'right';
  label: string;
  open: boolean;
  children: ReactNode;
}) {
  return (
    <aside
      aria-label={label}
      className={cn(
        'shrink-0 overflow-y-auto border-ink-200 bg-white',
        side === 'left' ? 'w-64 border-r' : 'w-80 border-l',
        // Below the large breakpoint the panels float over the canvas when opened.
        'max-lg:absolute max-lg:inset-y-0 max-lg:z-40 max-lg:shadow-lg',
        side === 'left' ? 'max-lg:left-0' : 'max-lg:right-0',
        !open && 'max-lg:hidden',
      )}
    >
      {children}
    </aside>
  );
}

function ToolbarButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-8 items-center justify-center rounded-md text-lg text-ink-700 hover:bg-ink-100 disabled:text-ink-300 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

const STATUS_TEXT: Record<SaveStatus, string> = {
  saved: 'Saved',
  pending: 'Unsaved changes',
  saving: 'Saving…',
  error: 'Not saved, retrying',
  conflict: 'Not saved',
  invalid: 'Not saved',
  failed: 'Not saved',
};

function SaveIndicator({ status, savedAt }: { status: SaveStatus; savedAt: Date | null }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const bad = UNSAFE_TO_LEAVE.has(status);
  return (
    <span
      role="status"
      aria-live="polite"
      className={cn(
        'hidden text-xs sm:inline',
        bad ? 'font-medium text-danger-700' : 'text-ink-500',
      )}
    >
      {STATUS_TEXT[status]}
      {status === 'saved' && savedAt && ` · ${timeAgo(savedAt.toISOString())}`}
    </span>
  );
}

function download(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ExportMenu({ doc, name }: { doc: EmailDocument; name: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const base =
    name
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-|-$/g, '')
      .toLowerCase() || 'email';

  const { triggerRef, menuRef, onKeyDown } = useMenuKeyboard(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  const rendered = async (format: 'html' | 'text') => {
    setBusy(true);
    setError(null);
    try {
      const r = await previewEmail(doc);
      if (format === 'html')
        download(`${base}.html`, restoreMergeTags(r.html, r.merge, 'html'), 'text/html');
      else download(`${base}.txt`, restoreMergeTags(r.text, r.merge, 'text'), 'text/plain');
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setBusy(false);
    }
  };

  const item =
    'block w-full rounded px-3 py-2 text-left text-sm text-ink-800 hover:bg-ink-50 disabled:text-ink-400';
  return (
    <div ref={ref} className="relative">
      <Button
        ref={triggerRef}
        variant="secondary"
        size="sm"
        aria-expanded={open}
        aria-haspopup="menu"
        loading={busy}
        onClick={() => setOpen((o) => !o)}
      >
        Export
      </Button>
      {open && (
        <div
          ref={menuRef}
          onKeyDown={onKeyDown}
          aria-label="Export"
          role="menu"
          className="absolute right-0 z-50 mt-1 w-64 rounded-md border border-ink-200 bg-white p-1 shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            className={item}
            disabled={busy}
            onClick={() => void rendered('html')}
          >
            HTML file
            <span className="block text-xs text-ink-500">Rendered email with merge tags kept</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={item}
            disabled={busy}
            onClick={() => void rendered('text')}
          >
            Plain-text file
          </button>
          <button
            type="button"
            role="menuitem"
            className={item}
            onClick={() => {
              download(`${base}.mailora.json`, JSON.stringify(doc, null, 2), 'application/json');
              setOpen(false);
            }}
          >
            Design file (JSON)
            <span className="block text-xs text-ink-500">The editable design, for backup</span>
          </button>
          {error && <p className="px-3 py-2 text-xs text-danger-700">{error}</p>}
        </div>
      )}
    </div>
  );
}

/** Builder shortcuts, active when focus is not in a text field or inline editor. */
function useKeyboardShortcuts(
  selection: Selection,
  dispatch: React.Dispatch<BuilderAction>,
  disabled: boolean,
) {
  useEffect(() => {
    if (disabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (isEditingText(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z') {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? 'redo' : 'undo' });
        return;
      }
      if (mod && key === 'y') {
        e.preventDefault();
        dispatch({ type: 'redo' });
        return;
      }
      if (!selection) return;
      // Selection shortcuts act only from the canvas (or nowhere in particular),
      // never while a toolbar or inspector control has focus.
      const target = e.target as HTMLElement | null;
      if (target && target !== document.body && !target.closest('[data-canvas]')) return;
      if (e.key === 'Escape') {
        dispatch({
          type: 'edit',
          apply: (d) => ({ doc: d, select: parentSelection(d, selection) }),
        });
        return;
      }
      if (selection.kind === 'column') return;
      const id = selection.id;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        dispatch({
          type: 'edit',
          apply: (d) => (selection.kind === 'block' ? removeBlock(d, id) : removeRow(d, id)),
        });
      } else if (mod && key === 'd') {
        e.preventDefault();
        dispatch({
          type: 'edit',
          apply: (d) => {
            const r = selection.kind === 'block' ? duplicateBlock(d, id) : duplicateRow(d, id);
            return { doc: r.doc, select: { kind: selection.kind, id: r.id } };
          },
        });
      } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        const delta = e.key === 'ArrowUp' ? -1 : 2;
        dispatch({
          type: 'edit',
          apply: (d) => {
            if (selection.kind === 'row') return moveRow(d, id, rowIndex(d, id) + delta);
            const at = findBlock(d, id);
            if (!at) return d;
            return moveBlock(d, id, d.rows[at.row]!.columns[at.column]!.id, at.index + delta);
          },
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selection, dispatch, disabled]);
}

function parentSelection(doc: EmailDocument, s: NonNullable<Selection>): Selection {
  if (s.kind === 'row') return null;
  const p = parentsOf(doc, s.id);
  if (s.kind === 'block' && p.columnId) return { kind: 'column', id: p.columnId };
  return { kind: 'row', id: p.rowId };
}

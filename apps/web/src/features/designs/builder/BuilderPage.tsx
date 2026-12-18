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
  copyName,
  designNameSchema,
  emailDocumentSchema,
  knownMergeTags,
  lintEmailDocument,
  restoreMergeTags,
  type DesignDetail,
  type EmailDocument,
  type EmailIssue,
} from '@mailora/shared';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { FullPageLoading, FullPageMessage } from '../../../components/ui/FullPageState';
import { cn } from '../../../lib/cn';
import { timeAgo } from '../../../lib/time';
import { useCan, useSession } from '../../auth/session';
import { useCustomFields } from '../../contacts/api';
import { previewEmail, saveDesign, useCreateDesign, useDesign } from '../api';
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
import { UNSAFE_TO_LEAVE, useAutosave, type SaveStatus } from './use-autosave';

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
  const canWrite = useCan('templates:write');
  const readOnly = !canWrite;
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(builderReducer, initialDoc, initialState);
  const [device, setDevice] = useState<Device>('desktop');
  const [mode, setMode] = useState<'edit' | 'preview'>(readOnly ? 'preview' : 'edit');
  const [panel, setPanel] = useState<'inspector' | 'issues'>('inspector');
  const [mobilePanel, setMobilePanel] = useState<'library' | 'inspector' | null>(null);
  const [name, setName] = useState(design.name);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const drag = useRef<DragPayload | null>(null);
  const fields = useCustomFields();

  const mergeTagSet = useMemo(
    () => knownMergeTags((fields.data ?? []).map((f) => f.key)),
    [fields.data],
  );
  const mergeTags = useMemo(() => [...mergeTagSet].sort(), [mergeTagSet]);
  const issues = useMemo(
    () => lintEmailDocument(state.doc, { mergeTags: mergeTagSet }),
    [state.doc, mergeTagSet],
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
    save: useCallback((input) => saveDesign(design.id, input), [design.id]),
    enabled: !readOnly,
  });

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

  useKeyboardShortcuts(state.selection, dispatch, readOnly || mode !== 'edit');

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
  const ctx: BuilderContextValue = { ...stable, state, device, dropTarget, issuesById };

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
              to="/app/designs"
              onClick={autosave.flush}
              className="flex size-8 items-center justify-center rounded-md text-ink-600 hover:bg-ink-100"
              aria-label="Back to email designs"
              title="Back to email designs"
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
            <label className="sr-only" htmlFor="design-name">
              Design name
            </label>
            <input
              id="design-name"
              value={name}
              maxLength={80}
              readOnly={readOnly}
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
                View only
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
                className="hidden rounded-md border border-ink-200 bg-ink-50 p-0.5 md:flex"
              >
                {DEVICES.map((d) => (
                  <button
                    key={d.value}
                    type="button"
                    role="radio"
                    aria-checked={device === d.value}
                    onClick={() => setDevice(d.value)}
                    className={cn(
                      'h-7 rounded px-2.5 text-xs font-medium',
                      device === d.value
                        ? 'bg-white text-ink-900 shadow-xs'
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
                <Library />
              </Panel>
            )}
            <main
              data-canvas
              className="min-w-0 flex-1 overflow-auto"
              aria-label={mode === 'edit' ? 'Email canvas' : 'Email preview'}
            >
              {mode === 'edit' ? (
                <Canvas />
              ) : (
                <PreviewPane
                  doc={state.doc}
                  device={device}
                  organisationName={session.activeOrganisation?.name ?? 'Your organisation'}
                  onSelectIssue={selectIssue}
                />
              )}
            </main>
            {!readOnly && mode === 'edit' && (
              <Panel
                side="right"
                label={panel === 'issues' ? 'Issues' : 'Properties'}
                open={mobilePanel === 'inspector'}
              >
                {panel === 'issues' ? (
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
      </StableContext.Provider>
    </BuilderContext.Provider>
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

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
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

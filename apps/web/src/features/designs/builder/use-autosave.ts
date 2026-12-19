import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  emailDocumentSchema,
  type DesignSaved,
  type DesignUpdateInput,
  type EmailDocument,
  type TemplateCategory,
} from '@mailora/shared';
import { ApiError } from '../../../lib/api';

export type SaveStatus =
  | 'saved'
  | 'pending'
  | 'saving'
  | 'error'
  | 'conflict'
  | 'invalid'
  /** Will never succeed: the design was deleted, or the user lost edit rights. */
  | 'failed';

/** States in which leaving the builder would lose changes for good. */
export const UNSAFE_TO_LEAVE: ReadonlySet<SaveStatus> = new Set([
  'error',
  'conflict',
  'invalid',
  'failed',
]);

export interface AutosaveOptions {
  initialRevision: number;
  doc: EmailDocument;
  name: string;
  /** A template's category and description, saved with the design. */
  meta?: DesignMeta;
  save: (input: DesignUpdateInput) => Promise<DesignSaved>;
  enabled: boolean;
  /** Quiet time after the last change before saving. */
  delayMs?: number;
  /** Longest a change waits while editing continues. */
  maxWaitMs?: number;
}

export interface DesignMeta {
  category: TemplateCategory | null;
  description: string;
}

export interface AutosaveState {
  status: SaveStatus;
  /** Validation problems keyed by path (from the schema or the API). */
  problems: Record<string, string[]>;
  message: string | null;
  savedAt: Date | null;
  /** Save now (e.g. before previewing or leaving). */
  flush: () => void;
  /**
   * Save anything pending and resolve with the saved revision, for actions
   * that must name it (naming or restoring a version). Rejects if the design
   * cannot be saved right now.
   */
  settle: () => Promise<number>;
}

const RETRY_MS = [2000, 5000, 15_000, 30_000];

function problemsOf(error: { issues: Array<{ path: PropertyKey[]; message: string }> }) {
  const out: Record<string, string[]> = {};
  for (const issue of error.issues.slice(0, 50)) {
    const key = ['document', ...issue.path.map(String)].join('.');
    (out[key] ??= []).push(issue.message);
  }
  return out;
}

/**
 * Saves the design shortly after each change. One save is in flight at a
 * time; changes made meanwhile are saved right after it. A save that names
 * an old revision is refused by the API (someone else saved first): the
 * builder then stops saving and asks the user what to do, so nothing is
 * overwritten silently. Invalid documents are not sent.
 */
const metaKey = (meta: DesignMeta | undefined) => (meta ? JSON.stringify(meta) : '');

export function useAutosave({
  initialRevision,
  doc,
  name,
  meta,
  save,
  enabled,
  delayMs = 1500,
  maxWaitMs = 10_000,
}: AutosaveOptions): AutosaveState {
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [problems, setProblems] = useState<Record<string, string[]>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<Date | null>(null);

  const key = metaKey(meta);
  const latest = useRef({ doc, name, meta, key, save, enabled });
  useLayoutEffect(() => {
    latest.current = { doc, name, meta, key, save, enabled };
  });
  /** The save function, for timers scheduled from inside it. */
  const runRef = useRef<() => void>(() => {});
  const saved = useRef({ doc, name, key, revision: initialRevision });
  const inFlight = useRef(false);
  const stopped = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingSince = useRef<number | null>(null);
  const failures = useRef(0);
  const mounted = useRef(true);

  const dirty = () =>
    latest.current.doc !== saved.current.doc ||
    latest.current.name !== saved.current.name ||
    latest.current.key !== saved.current.key;

  const run = useCallback(async () => {
    clearTimeout(timer.current);
    if (inFlight.current || stopped.current || !latest.current.enabled || !dirty()) return;
    const { doc: sentDoc, name: sentName, meta: sentMeta, key: sentKey } = latest.current;
    const parsed = emailDocumentSchema.safeParse(sentDoc);
    if (!parsed.success) {
      if (mounted.current) {
        setStatus('invalid');
        setProblems(problemsOf(parsed.error));
        setMessage('Fix the highlighted problems to save.');
      }
      return;
    }
    const input: DesignUpdateInput = { revision: saved.current.revision };
    if (sentDoc !== saved.current.doc) input.document = sentDoc;
    if (sentName !== saved.current.name) input.name = sentName;
    if (sentMeta && sentKey !== saved.current.key) {
      input.category = sentMeta.category;
      input.description = sentMeta.description;
    }

    inFlight.current = true;
    pendingSince.current = null;
    if (mounted.current) setStatus('saving');
    let retryIn: number | null = null;
    let succeeded = false;
    try {
      const result = await latest.current.save(input);
      succeeded = true;
      saved.current = {
        doc: sentDoc,
        name: sentName,
        key: sentKey,
        revision: result.revision,
      };
      failures.current = 0;
      if (mounted.current) {
        setSavedAt(new Date(result.updatedAt));
        setProblems({});
        setMessage(null);
        setStatus(dirty() ? 'pending' : 'saved');
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'REVISION_CONFLICT') {
        stopped.current = true;
        if (mounted.current) {
          setStatus('conflict');
          setMessage(err.message);
        }
      } else if (
        err instanceof ApiError &&
        (err.status === 403 || err.status === 404 || err.code === 'CAMPAIGN_LOCKED')
      ) {
        // Refused for good: retrying would be refused again.
        stopped.current = true;
        if (mounted.current) {
          setStatus('failed');
          setMessage(
            err.status === 404
              ? 'This design was deleted, so your changes cannot be saved.'
              : err.code === 'CAMPAIGN_LOCKED'
                ? 'This campaign was scheduled, so its email can no longer be changed. Unschedule it to edit, or save your version as a new design.'
                : 'You no longer have permission to edit this design.',
          );
        }
      } else if (err instanceof ApiError && err.status === 413) {
        // Not retried: the same design would be refused again until it shrinks.
        if (mounted.current) {
          setStatus('invalid');
          setProblems({});
          setMessage(
            'This design is too large to save. Remove some content, such as long HTML blocks.',
          );
        }
      } else if (err instanceof ApiError && err.status === 400) {
        if (mounted.current) {
          setStatus('invalid');
          setProblems(err.fieldErrors);
          setMessage(err.message);
        }
      } else {
        retryIn = RETRY_MS[Math.min(failures.current, RETRY_MS.length - 1)]!;
        failures.current += 1;
        if (mounted.current) {
          setStatus('error');
          setMessage(err instanceof Error ? err.message : 'Could not save.');
        }
      }
    } finally {
      inFlight.current = false;
    }
    if (stopped.current) return;
    if (!mounted.current) {
      // The builder closed while this save was in flight: save what was typed meanwhile.
      if (succeeded && dirty()) runRef.current();
      return;
    }
    if (retryIn !== null) timer.current = setTimeout(() => runRef.current(), retryIn);
    // Changes made while saving are saved next. After a refusal (invalid or too
    // large) nothing is retried until the design changes again.
    else if (succeeded && dirty()) timer.current = setTimeout(() => runRef.current(), 0);
  }, []);
  useLayoutEffect(() => {
    runRef.current = () => void run();
  }, [run]);

  // Schedule a save after each change.
  useEffect(() => {
    if (!enabled || stopped.current) return;
    if (!dirty()) return;
    const now = Date.now();
    pendingSince.current ??= now;
    if (!inFlight.current) setStatus((s) => (s === 'error' ? s : 'pending'));
    clearTimeout(timer.current);
    const wait = Math.max(0, Math.min(delayMs, pendingSince.current + maxWaitMs - now));
    timer.current = setTimeout(() => void run(), wait);
  }, [doc, name, key, enabled, delayMs, maxWaitMs, run]);

  // Warn before closing the tab with unsaved changes.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (latest.current.enabled && dirty()) e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // Leaving the builder inside the app: save what is left (the request outlives the page component).
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
      void run();
    };
  }, [run]);

  const flush = useCallback(() => void run(), [run]);
  const settle = useCallback(async () => {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (stopped.current) throw new Error('This design cannot be saved right now.');
      if (inFlight.current) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        continue;
      }
      if (!dirty()) return saved.current.revision;
      await run();
      // Still unsaved after a save attempt that ran: it was refused or failed.
      if (!inFlight.current && dirty() && attempt > 2) break;
    }
    throw new Error('Your latest changes are not saved yet. Try again in a moment.');
  }, [run]);
  return { status, problems, message, savedAt, flush, settle };
}

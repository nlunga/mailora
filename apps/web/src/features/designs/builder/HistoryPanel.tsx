/**
 * Version history (ADR-0008): automatic snapshots taken while editing, named
 * versions, and the state saved before each restore. Restoring saves pending
 * changes first, then replaces the design (the server keeps the replaced
 * state as a snapshot, so a restore can itself be undone).
 */
import { useState } from 'react';
import { versionLabelSchema, type DesignVersionSummary, type EmailDocument } from '@mailora/shared';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { ConfirmButton } from '../../../components/ui/ConfirmButton';
import { Dialog } from '../../../components/ui/Dialog';
import { Spinner } from '../../../components/ui/Spinner';
import { timeAgo } from '../../../lib/time';
import {
  deleteDesignVersion,
  fetchDesignVersion,
  nameDesignVersion,
  restoreDesignVersion,
  useDesignVersions,
} from '../api';
import { TextInput } from './fields';
import { PreviewPane } from './PreviewPane';

const KIND_LABELS: Record<DesignVersionSummary['kind'], string> = {
  auto: 'Saved while editing',
  named: 'Named version',
  restore: 'Before a restore',
};

export function HistoryPanel({
  designId,
  readOnly,
  organisationName,
  settle,
  onRestoring,
  onRestored,
}: {
  designId: string;
  readOnly: boolean;
  organisationName: string;
  /** Saves pending changes and resolves with the saved revision. */
  settle: () => Promise<number>;
  /** Called with true once pending changes are saved, and false if the restore fails. */
  onRestoring: (restoring: boolean) => void;
  /** The design changed on the server: reload it. */
  onRestored: () => void;
}) {
  const versions = useDesignVersions(designId, true);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<{
    version: DesignVersionSummary;
    doc: EmailDocument;
  } | null>(null);
  const labelCheck = versionLabelSchema.safeParse(label);

  const run = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(null);
    }
  };

  const nameVersion = () =>
    run('name', async () => {
      if (!labelCheck.success) return;
      await settle();
      await nameDesignVersion(designId, labelCheck.data);
      setLabel('');
      await versions.refetch();
    });

  const restore = (v: DesignVersionSummary) =>
    run(`restore:${v.id}`, async () => {
      const revision = await settle();
      onRestoring(true);
      try {
        await restoreDesignVersion(designId, v.id, revision);
      } catch (err) {
        onRestoring(false);
        throw err;
      }
      onRestored();
    });

  const preview = (v: DesignVersionSummary) =>
    run(`preview:${v.id}`, async () => {
      const detail = await fetchDesignVersion(designId, v.id);
      setPreviewing({ version: v, doc: detail.document });
    });

  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <h2 className="text-sm font-semibold text-ink-900">Version history</h2>
        <p className="mt-1 text-xs text-ink-500">
          A version is kept every 10 minutes while you edit. Name a version to keep it for good.
        </p>
      </div>
      {!readOnly && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void nameVersion();
          }}
        >
          <TextInput
            label="Name this version"
            value={label}
            onChange={setLabel}
            maxLength={80}
            placeholder="e.g. Approved by legal"
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            className="self-start"
            loading={busy === 'name'}
            disabled={!labelCheck.success || busy !== null}
          >
            Save named version
          </Button>
        </form>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      {versions.isPending && <Spinner className="size-4" label="Loading versions" />}
      {versions.isError && <Alert tone="danger">{versions.error.message}</Alert>}
      {versions.data && (
        <ol className="flex flex-col gap-2" aria-label="Versions">
          {versions.data.map((v) => (
            <li key={v.id} className="rounded-md border border-ink-200 bg-white px-3 py-2">
              <p className="text-sm font-medium text-ink-900">{v.label ?? KIND_LABELS[v.kind]}</p>
              <p className="text-xs text-ink-500">
                {v.label && `${KIND_LABELS[v.kind]} · `}
                {timeAgo(v.createdAt)}
                {v.createdBy && ` · ${v.createdBy.name}`}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  loading={busy === `preview:${v.id}`}
                  onClick={() => void preview(v)}
                  aria-label={`Preview ${v.label ?? KIND_LABELS[v.kind]} from ${timeAgo(v.createdAt)}`}
                >
                  Preview
                </Button>
                {!readOnly && (
                  <ConfirmButton
                    size="sm"
                    variant="secondary"
                    confirmLabel="Replace the current design"
                    disabled={busy !== null}
                    onConfirm={() => void restore(v)}
                  >
                    Restore
                  </ConfirmButton>
                )}
                {!readOnly && v.kind === 'named' && (
                  <ConfirmButton
                    size="sm"
                    confirmLabel="Confirm delete"
                    disabled={busy !== null}
                    aria-label={`Delete ${v.label}`}
                    onConfirm={() =>
                      void run(`delete:${v.id}`, async () => {
                        await deleteDesignVersion(designId, v.id);
                        await versions.refetch();
                      })
                    }
                  >
                    Delete
                  </ConfirmButton>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
      {previewing && (
        <Dialog
          title={`${previewing.version.label ?? KIND_LABELS[previewing.version.kind]} · ${timeAgo(previewing.version.createdAt)}`}
          onClose={() => setPreviewing(null)}
          size="xl"
        >
          <div className="h-[65vh] overflow-hidden rounded-md border border-ink-200">
            <PreviewPane
              doc={previewing.doc}
              device="desktop"
              organisationName={organisationName}
            />
          </div>
        </Dialog>
      )}
    </div>
  );
}

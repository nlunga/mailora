import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { DesignSummary } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { timeAgo } from '../../lib/time';
import { useCan } from '../auth/session';
import { useCreateDesign, useDeleteDesign, useDesigns, useDuplicateDesign } from './api';

export default function DesignsPage() {
  const canWrite = useCan('templates:write');
  const designs = useDesigns();
  const create = useCreateDesign();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  const newDesign = () => {
    setError(null);
    create.mutate(
      { name: 'Untitled email' },
      {
        onSuccess: ({ id }) => navigate(`/app/designs/${id}/edit`),
        onError: (err) => setError(err.message),
      },
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Email designs"
        description="Design emails with the drag-and-drop builder. Campaigns will send them."
        actions={
          canWrite && (
            <>
              <Link
                to="/app/templates"
                className="inline-flex h-10 items-center rounded-md border border-ink-200 bg-white px-4 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50"
              >
                Start from a template
              </Link>
              <Button onClick={newDesign} loading={create.isPending}>
                New email design
              </Button>
            </>
          )
        }
      />
      {error && <Alert tone="danger">{error}</Alert>}
      {designs.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading email designs" />
        </div>
      )}
      {designs.isError && <Alert tone="danger">{designs.error.message}</Alert>}
      {designs.data && designs.data.length === 0 && (
        <Card className="px-6 py-12 text-center">
          <h2 className="text-base font-semibold text-ink-900">No email designs yet</h2>
          <p className="mt-1 text-sm text-ink-500">
            {canWrite
              ? 'Start from a template, or from a simple layout with a heading, text, a button and a footer.'
              : 'Email designs created by your team will appear here.'}
          </p>
        </Card>
      )}
      {designs.data && designs.data.length > 0 && (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-ink-100">
            {designs.data.map((d) => (
              <DesignRow key={d.id} design={d} canWrite={canWrite} onError={setError} />
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function DesignRow({
  design: d,
  canWrite,
  onError,
}: {
  design: DesignSummary;
  canWrite: boolean;
  onError: (message: string) => void;
}) {
  const duplicate = useDuplicateDesign();
  const remove = useDeleteDesign();
  return (
    <li className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <Link
          to={`/app/designs/${d.id}/edit`}
          className="font-medium text-ink-900 hover:text-brand-700"
        >
          {d.name}
        </Link>
        <p className="mt-0.5 text-xs text-ink-500">
          {d.rowCount} {d.rowCount === 1 ? 'section' : 'sections'} · Edited {timeAgo(d.updatedAt)}
          {d.updatedBy && ` by ${d.updatedBy.name}`}
        </p>
      </div>
      {canWrite && (
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            loading={duplicate.isPending}
            aria-label={`Duplicate ${d.name}`}
            onClick={() => duplicate.mutate(d.id, { onError: (err) => onError(err.message) })}
          >
            Duplicate
          </Button>
          <ConfirmButton
            size="sm"
            confirmLabel="Confirm delete"
            aria-label={`Delete ${d.name}`}
            disabled={remove.isPending}
            onConfirm={() => remove.mutate(d.id, { onError: (err) => onError(err.message) })}
          >
            Delete
          </ConfirmButton>
        </div>
      )}
    </li>
  );
}

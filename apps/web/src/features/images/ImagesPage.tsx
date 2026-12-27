/**
 * Images (slice 11b): the organisation's image library, for emails, brand
 * kits and form pages.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { formatBytes, imageAltSchema, imageNameSchema, type ImageSummary } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { CopyButton } from '../../components/ui/CopyButton';
import { Dialog } from '../../components/ui/Dialog';
import { PageHeader } from '../../components/ui/PageHeader';
import { TextAreaField } from '../../components/ui/TextAreaField';
import { TextField } from '../../components/ui/TextField';
import { useCan } from '../auth/session';
import { useDeleteImage, useImageUsage, useUpdateImage } from './api';
import { ImageLibrary } from './ImageLibrary';

export default function ImagesPage() {
  const [open, setOpen] = useState<ImageSummary | null>(null);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Images"
        description="Images for your emails, brand kits and form pages. Mailora resizes them for email and serves them from its own address."
      />
      <ImageLibrary onSelect={setOpen} selectLabel="Open" />
      {open && <ImageDetails key={open.id} image={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ImageDetails({ image, onClose }: { image: ImageSummary; onClose: () => void }) {
  const canWrite = useCan('templates:write');
  const update = useUpdateImage();
  const remove = useDeleteImage();
  const usage = useImageUsage(image.id);
  const [name, setName] = useState(image.name);
  const [alt, setAlt] = useState(image.alt);
  const [errors, setErrors] = useState<{ name?: string; alt?: string; form?: string }>({});
  const uses = usage.data
    ? usage.data.designs.length + usage.data.brandKits.length + usage.data.forms.length
    : 0;

  function save() {
    const n = imageNameSchema.safeParse(name);
    const a = imageAltSchema.safeParse(alt);
    if (!n.success || !a.success) {
      setErrors({ name: n.error?.issues[0]?.message, alt: a.error?.issues[0]?.message });
      return;
    }
    setErrors({});
    update.mutate(
      { id: image.id, name: n.data, alt: a.data },
      { onSuccess: onClose, onError: (err) => setErrors({ form: err.message }) },
    );
  }

  return (
    <Dialog
      title={image.name}
      onClose={onClose}
      size="lg"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          {canWrite ? (
            <ConfirmButton
              confirmLabel={uses > 0 ? `Delete (used in ${uses})` : 'Confirm delete'}
              loading={remove.isPending}
              onConfirm={() =>
                remove.mutate(image.id, {
                  onSuccess: onClose,
                  onError: (err) => setErrors({ form: err.message }),
                })
              }
            >
              Delete image
            </ConfirmButton>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              {canWrite ? 'Cancel' : 'Close'}
            </Button>
            {canWrite && (
              <Button onClick={save} loading={update.isPending}>
                Save
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {errors.form && <Alert tone="danger">{errors.form}</Alert>}
        <div className="flex max-h-72 justify-center rounded-md bg-ink-50 p-2">
          <img src={image.url} alt={image.alt} className="max-h-full max-w-full object-contain" />
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
          <dt className="text-ink-500">Size</dt>
          <dd>
            {image.width}×{image.height}
          </dd>
          <dt className="text-ink-500">File</dt>
          <dd>
            {image.contentType.replace('image/', '').toUpperCase()}, {formatBytes(image.bytes)}
          </dd>
          <dt className="text-ink-500">Added</dt>
          <dd>{new Date(image.createdAt).toLocaleDateString()}</dd>
          <dt className="text-ink-500">By</dt>
          <dd>
            {image.createdBy?.name ?? 'A former member'}
            {image.source === 'import' ? ' (imported)' : ''}
          </dd>
        </dl>
        <div className="flex items-center gap-2 text-sm">
          <code className="min-w-0 flex-1 truncate rounded bg-ink-50 px-2 py-1 text-xs">
            {image.url}
          </code>
          <CopyButton value={image.url} label="image address" />
        </div>
        {canWrite ? (
          <>
            <TextField
              label="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              error={errors.name}
              maxLength={120}
            />
            <TextAreaField
              label="Default alt text"
              hint="Describes the image for people who cannot see it. Used when you add the image to an email."
              value={alt}
              onChange={(e) => setAlt(e.target.value)}
              error={errors.alt}
              maxLength={300}
              rows={2}
            />
          </>
        ) : (
          image.alt && <p className="text-sm text-ink-700">Alt text: {image.alt}</p>
        )}
        <UsageList image={image} />
      </div>
    </Dialog>
  );
}

function UsageList({ image }: { image: ImageSummary }) {
  const usage = useImageUsage(image.id);
  if (!usage.data) return null;
  const { designs, brandKits, forms } = usage.data;
  if (designs.length + brandKits.length + forms.length === 0) {
    return <p className="text-xs text-ink-500">Not used in any email, brand kit or form.</p>;
  }
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <p className="font-medium text-ink-900">Used in</p>
      <ul className="flex flex-col gap-1 text-ink-700">
        {designs.map((d) => (
          <li key={d.id}>
            {d.kind === 'campaign'
              ? 'Campaign email'
              : d.kind === 'template'
                ? 'Template'
                : 'Email'}
            :{' '}
            {d.kind === 'campaign' ? (
              d.name
            ) : (
              <Link to={`/app/designs/${d.id}/edit`}>{d.name}</Link>
            )}
          </li>
        ))}
        {brandKits.map((k) => (
          <li key={k.id}>
            Brand kit: <Link to="/app/brand">{k.name}</Link>
          </li>
        ))}
        {forms.map((f) => (
          <li key={f.id}>
            Form: <Link to={`/app/forms/${f.id}`}>{f.name}</Link>
          </li>
        ))}
      </ul>
      <p className="text-xs text-ink-500">
        Deleting removes the file: these, and emails already sent, will show a broken image.
      </p>
    </div>
  );
}

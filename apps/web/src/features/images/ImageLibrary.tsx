/**
 * The image library (slice 11b, ADR-0022): upload by choosing or dropping
 * files, import from an https:// address, search, and pick or manage images.
 * Used by the Images page and by the picker in the builder, brand kits and forms.
 */
import { useId, useRef, useState, type DragEvent } from 'react';
import {
  IMAGE_INPUT_TYPES,
  formatBytes,
  imageImportSchema,
  type ImageStorageUsage,
  type ImageSummary,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { cn } from '../../lib/cn';
import { useDebounced } from '../../lib/use-debounced';
import { useCan } from '../auth/session';
import { uploadProblem, useImages, useImportImage, useUploadImage } from './api';

export function ImageLibrary({
  onSelect,
  selectLabel = 'Open',
}: {
  /** Called with the image chosen (opened on the page, picked in the picker). */
  onSelect: (image: ImageSummary) => void;
  /** Verb for the accessible name of each image button. */
  selectLabel?: string;
}) {
  const canWrite = useCan('templates:write');
  const [search, setSearch] = useState('');
  const term = useDebounced(search.trim(), 300);
  const images = useImages(term);
  const upload = useUploadImage();
  const [busy, setBusy] = useState<string | null>(null);
  const [messages, setMessages] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const items = images.data?.pages.flatMap((p) => p.items) ?? [];
  const storage = images.data?.pages[0]?.storage;

  async function uploadFiles(files: File[]) {
    const problems: string[] = [];
    const accepted = files.filter((f) => {
      const problem = uploadProblem(f);
      if (problem) problems.push(problem);
      return !problem;
    });
    // One at a time: the server optimises images one by one anyway.
    let first: ImageSummary | null = null;
    for (const file of accepted) {
      setBusy(`Uploading ${file.name}…`);
      try {
        const { image, duplicate } = await upload.mutateAsync(file);
        first ??= image;
        if (duplicate) problems.push(`${file.name} is already in the library as “${image.name}”.`);
      } catch (err) {
        problems.push(`${file.name}: ${(err as Error).message}`);
        // Over the storage limit: the rest would be refused too.
        if ((err as { code?: string }).code === 'PLAN_LIMIT') break;
      }
    }
    setBusy(null);
    setMessages(problems);
    if (first && accepted.length === 1) onSelect(first);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    if (!canWrite) return;
    void uploadFiles([...e.dataTransfer.files]);
  }

  return (
    <div
      className={cn(
        'flex flex-col gap-4 rounded-lg',
        dragging && 'outline-2 outline-offset-4 outline-brand-400 outline-dashed',
      )}
      onDragOver={(e) => {
        if (!canWrite || ![...e.dataTransfer.types].includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDragging(false);
      }}
      onDrop={onDrop}
    >
      <div className="flex flex-wrap items-end gap-3">
        <TextField
          label="Search images"
          hideLabel
          type="search"
          placeholder="Search by name"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="min-w-48 flex-1"
          maxLength={100}
        />
        {canWrite && (
          <>
            <input
              ref={fileInput}
              type="file"
              accept={IMAGE_INPUT_TYPES.join(',')}
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                void uploadFiles(files);
              }}
            />
            <Button onClick={() => fileInput.current?.click()} loading={busy !== null}>
              Upload images
            </Button>
            <Button variant="secondary" onClick={() => setImporting((v) => !v)}>
              Import from address
            </Button>
          </>
        )}
      </div>

      {importing && canWrite && (
        <ImportForm
          onDone={(image) => {
            setImporting(false);
            onSelect(image);
          }}
        />
      )}
      {storage && <StorageMeter storage={storage} />}
      {busy && (
        <p role="status" className="flex items-center gap-2 text-sm text-ink-600">
          <Spinner className="size-4" /> {busy}
        </p>
      )}
      {messages.length > 0 && (
        <Alert tone="warning">
          <ul className="flex flex-col gap-1">
            {messages.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </Alert>
      )}

      {images.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading images" />
        </div>
      )}
      {images.isError && <Alert tone="danger">{images.error.message}</Alert>}
      {images.isSuccess && items.length === 0 && (
        <div className="rounded-lg border border-dashed border-ink-300 px-6 py-12 text-center">
          <p className="text-sm font-medium text-ink-900">
            {term ? `No images match “${term}”.` : 'No images yet'}
          </p>
          {!term && canWrite && (
            <p className="mt-1 text-sm text-ink-500">
              Upload JPEG, PNG, GIF or WebP files up to 10 MB, or drop them here. Large images are
              resized to 1200 px wide, and camera and location details are removed.
            </p>
          )}
        </div>
      )}

      {items.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {items.map((image) => (
            <li key={image.id}>
              <button
                type="button"
                onClick={() => onSelect(image)}
                aria-label={`${selectLabel} ${image.name}`}
                className="group flex w-full flex-col overflow-hidden rounded-md border border-ink-200 bg-white text-left shadow-xs hover:border-brand-400 focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:outline-none"
              >
                <span className="flex aspect-[4/3] items-center justify-center bg-[repeating-conic-gradient(var(--color-ink-100)_0_25%,white_0_50%)] bg-[length:16px_16px]">
                  <img
                    src={image.url}
                    alt=""
                    loading="lazy"
                    className="max-h-full max-w-full object-contain"
                  />
                </span>
                <span className="border-t border-ink-100 px-2 py-1.5">
                  <span className="block truncate text-xs font-medium text-ink-900">
                    {image.name}
                  </span>
                  <span className="block truncate text-xs text-ink-500">
                    {image.width}×{image.height} · {formatBytes(image.bytes)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {images.hasNextPage && (
        <div className="flex justify-center">
          <Button
            variant="secondary"
            loading={images.isFetchingNextPage}
            onClick={() => void images.fetchNextPage()}
          >
            Show more
          </Button>
        </div>
      )}
    </div>
  );
}

export function StorageMeter({ storage }: { storage: ImageStorageUsage }) {
  const { usedBytes, limitBytes } = storage;
  const share = limitBytes ? Math.min(usedBytes / limitBytes, 1) : null;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-xs text-ink-600">
        {limitBytes === null
          ? `${formatBytes(usedBytes)} of image storage used`
          : `${formatBytes(usedBytes)} of ${formatBytes(limitBytes)} image storage used`}
      </p>
      {share !== null && (
        <div
          role="meter"
          aria-label="Image storage"
          aria-valuemin={0}
          aria-valuemax={limitBytes!}
          aria-valuenow={usedBytes}
          className="h-1.5 overflow-hidden rounded-full bg-ink-100"
        >
          <div
            className={cn('h-full', share >= 0.9 ? 'bg-danger-500' : 'bg-brand-500')}
            style={{ width: `${share * 100}%` }}
          />
        </div>
      )}
    </div>
  );
}

function ImportForm({ onDone }: { onDone: (image: ImageSummary) => void }) {
  const importImage = useImportImage();
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const id = useId();
  return (
    <form
      aria-labelledby={id}
      className="flex flex-col gap-3 rounded-md border border-ink-200 bg-ink-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        setNotice(null);
        const parsed = imageImportSchema.safeParse({ url });
        if (!parsed.success) {
          setError(parsed.error.issues[0]?.message ?? 'Enter an https:// address');
          return;
        }
        importImage.mutate(parsed.data, {
          onSuccess: ({ image, duplicate }) => {
            if (duplicate) setNotice(`Already in the library as “${image.name}”.`);
            setUrl('');
            onDone(image);
          },
          onError: (err) => setError(err.message),
        });
      }}
    >
      <p id={id} className="text-sm font-medium text-ink-900">
        Import from address
      </p>
      <div className="flex flex-wrap items-start gap-2">
        <TextField
          label="Image address"
          hideLabel
          type="url"
          inputMode="url"
          placeholder="https://example.com/logo.png"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          error={error ?? undefined}
          className="min-w-64 flex-1"
          maxLength={2000}
        />
        <Button type="submit" loading={importImage.isPending}>
          Import
        </Button>
      </div>
      <p className="text-xs text-ink-500">
        Mailora downloads the image and keeps its own copy, so the email still shows it if the
        original moves. Public https:// addresses only.
      </p>
      {notice && <p className="text-xs text-ink-700">{notice}</p>}
    </form>
  );
}

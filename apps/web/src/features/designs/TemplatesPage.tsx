/**
 * Template library (brief §10): Mailora's built-in templates and the
 * organisation's own, with search, category filters, visual previews, and
 * "use template", which copies a template into a new email design (applying
 * a brand kit if chosen). Loaded on demand, like the builder whose canvas it
 * uses for thumbnails.
 */
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import {
  TEMPLATE_CATEGORIES,
  applyBrandKit,
  designNameSchema,
  type DesignDetail,
  type DesignSummary,
  type EmailDocument,
  type LibraryTemplate,
  type TemplateCategory,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { Dialog } from '../../components/ui/Dialog';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { api } from '../../lib/api';
import { TabList, tabPanelProps } from '../../components/ui/Tabs';
import { cn } from '../../lib/cn';
import { timeAgo } from '../../lib/time';
import { useCan, useSession } from '../auth/session';
import {
  useBrandKits,
  useCreateDesign,
  useDeleteDesign,
  useDesignDocument,
  useDesigns,
  useDuplicateDesign,
  useTemplateLibrary,
} from './api';
import { PreviewPane } from './builder/PreviewPane';

const DesignThumbnail = lazy(() => import('./builder/Thumbnail'));

const CATEGORY_OPTIONS = [
  { value: '', label: 'All categories' },
  ...Object.entries(TEMPLATE_CATEGORIES).map(([value, label]) => ({ value, label })),
];

/** What "use" and "preview" act on: a built-in template or one of ours. */
type Source =
  { kind: 'library'; template: LibraryTemplate } | { kind: 'own'; template: DesignSummary };

const sourceName = (s: Source) => s.template.name;
const loadDocument = async (s: Source): Promise<EmailDocument> =>
  s.kind === 'library'
    ? s.template.document
    : (await api<DesignDetail>(`/api/designs/${s.template.id}`)).document;

function matches(
  t: { name: string; description: string; category: TemplateCategory | null },
  query: string,
  category: string,
) {
  if (category && t.category !== category) return false;
  const q = query.trim().toLowerCase();
  return !q || `${t.name} ${t.description}`.toLowerCase().includes(q);
}

export default function TemplatesPage() {
  const canWrite = useCan('templates:write');
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'yours' ? 'yours' : 'library';
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [using, setUsing] = useState<Source | null>(null);
  const [previewing, setPreviewing] = useState<Source | null>(null);
  const [error, setError] = useState<string | null>(null);
  const library = useTemplateLibrary();
  const own = useDesigns('template');
  const create = useCreateDesign();
  const navigate = useNavigate();

  const newTemplate = () => {
    setError(null);
    create.mutate(
      { name: 'Untitled template', kind: 'template' },
      {
        onSuccess: ({ id }) => navigate(`/app/designs/${id}/edit`),
        onError: (err) => setError(err.message),
      },
    );
  };

  const libraryItems = (library.data ?? []).filter((t) => matches(t, query, category));
  const ownItems = (own.data ?? []).filter((t) => matches(t, query, category));
  const tabs = [
    { value: 'library', label: 'Mailora templates', count: library.data?.length },
    { value: 'yours', label: 'Your templates', count: own.data?.length },
  ] as const;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Templates"
        description="Start an email from a ready-made design, or from one your team saved."
        actions={
          canWrite && (
            <Button variant="secondary" onClick={newTemplate} loading={create.isPending}>
              New template
            </Button>
          )
        }
      />
      {error && <Alert tone="danger">{error}</Alert>}

      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <TabList
          id="templates"
          label="Template source"
          className="flex gap-1"
          value={tab}
          onChange={(v) => setParams(v === 'yours' ? { tab: 'yours' } : {})}
          tabs={tabs.map((t) => ({
            value: t.value,
            label: (
              <>
                {t.label}
                {t.count !== undefined && <span className="ml-1.5 opacity-70">{t.count}</span>}
              </>
            ),
          }))}
          tabClassName={(selected) =>
            cn(
              'h-9 rounded-md px-3 text-sm font-medium',
              selected
                ? 'bg-ink-900 text-white'
                : 'text-ink-600 hover:bg-ink-100 hover:text-ink-900',
            )
          }
        />
        <div className="flex flex-col gap-2 sm:flex-row">
          <TextField
            label="Search templates"
            hideLabel
            type="search"
            placeholder="Search templates"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="sm:w-60"
          />
          <SelectField
            label="Category"
            hideLabel
            options={CATEGORY_OPTIONS}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="sm:w-52"
          />
        </div>
      </div>

      <div {...tabPanelProps('templates', tab)}>
        {tab === 'library' ? (
          <Gallery
            loading={library.isPending}
            error={library.error?.message}
            empty="No templates match your search."
          >
            {libraryItems.map((t) => (
              <TemplateCard
                key={t.key}
                name={t.name}
                category={t.category}
                description={t.description}
                thumbnail={<DesignThumbnail doc={t.document} />}
                actions={
                  <>
                    {canWrite && (
                      <Button size="sm" onClick={() => setUsing({ kind: 'library', template: t })}>
                        Use template
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={`Preview ${t.name}`}
                      onClick={() => setPreviewing({ kind: 'library', template: t })}
                    >
                      Preview
                    </Button>
                  </>
                }
              />
            ))}
          </Gallery>
        ) : (
          <Gallery
            loading={own.isPending}
            error={own.error?.message}
            empty={
              own.data?.length
                ? 'No templates match your search.'
                : canWrite
                  ? 'No saved templates yet. In the builder, use “Save as template” to keep any email as a starting point.'
                  : 'Templates your team saves will appear here.'
            }
          >
            {ownItems.map((t) => (
              <OwnTemplateCard
                key={t.id}
                template={t}
                canWrite={canWrite}
                onUse={() => setUsing({ kind: 'own', template: t })}
                onPreview={() => setPreviewing({ kind: 'own', template: t })}
                onError={setError}
              />
            ))}
          </Gallery>
        )}
      </div>

      {using && <UseTemplateDialog source={using} onClose={() => setUsing(null)} />}
      {previewing && <PreviewDialog source={previewing} onClose={() => setPreviewing(null)} />}
    </div>
  );
}

function Gallery({
  loading,
  error,
  empty,
  children,
}: {
  loading: boolean;
  error?: string;
  empty: string;
  children: ReactNode[];
}) {
  if (loading) {
    return (
      <div className="flex justify-center py-12 text-ink-500">
        <Spinner className="size-5" label="Loading templates" />
      </div>
    );
  }
  if (error) return <Alert tone="danger">{error}</Alert>;
  if (children.length === 0) {
    return (
      <Card className="px-6 py-12 text-center">
        <p className="text-sm text-ink-500">{empty}</p>
      </Card>
    );
  }
  return <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">{children}</ul>;
}

function TemplateCard({
  name,
  category,
  description,
  thumbnail,
  meta,
  actions,
}: {
  name: ReactNode;
  category: TemplateCategory | null;
  description: string;
  thumbnail: ReactNode;
  meta?: ReactNode;
  actions: ReactNode;
}) {
  return (
    <li>
      <Card className="flex h-full flex-col overflow-hidden">
        <div className="flex h-[300px] justify-center overflow-hidden border-b border-ink-100 bg-ink-50">
          <Suspense fallback={<div className="h-[300px] w-[260px] animate-pulse bg-ink-100" />}>
            {thumbnail}
          </Suspense>
        </div>
        <div className="flex flex-1 flex-col gap-1 p-4">
          {category && (
            <span className="text-xs font-medium text-brand-700">
              {TEMPLATE_CATEGORIES[category]}
            </span>
          )}
          <h2 className="text-sm font-semibold text-ink-900">{name}</h2>
          {description && <p className="text-xs text-ink-500">{description}</p>}
          {meta}
          <div className="mt-auto flex flex-wrap gap-2 pt-3">{actions}</div>
        </div>
      </Card>
    </li>
  );
}

/** Fetches the template's document only once its card is near the viewport. */
function OwnTemplateCard({
  template: t,
  canWrite,
  onUse,
  onPreview,
  onError,
}: {
  template: DesignSummary;
  canWrite: boolean;
  onUse: () => void;
  onPreview: () => void;
  onError: (message: string) => void;
}) {
  const [ref, visible] = useNearViewport<HTMLDivElement>();
  const doc = useDesignDocument(visible ? t.id : null);
  const duplicate = useDuplicateDesign();
  const remove = useDeleteDesign();
  return (
    <TemplateCard
      name={
        <Link to={`/app/designs/${t.id}/edit`} className="hover:text-brand-700">
          {t.name}
        </Link>
      }
      category={t.category}
      description={t.description}
      meta={
        <p className="text-xs text-ink-400">
          Edited {timeAgo(t.updatedAt)}
          {t.updatedBy && ` by ${t.updatedBy.name}`}
        </p>
      }
      thumbnail={
        <div ref={ref} className="h-[300px] w-[260px]">
          {doc.data && <DesignThumbnail doc={doc.data.document} />}
        </div>
      }
      actions={
        <>
          {canWrite && (
            <Button size="sm" onClick={onUse}>
              Use template
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Preview ${t.name}`}
            onClick={onPreview}
          >
            Preview
          </Button>
          {canWrite && (
            <>
              <Button
                size="sm"
                variant="ghost"
                loading={duplicate.isPending}
                aria-label={`Duplicate ${t.name}`}
                onClick={() => duplicate.mutate(t.id, { onError: (err) => onError(err.message) })}
              >
                Duplicate
              </Button>
              <ConfirmButton
                size="sm"
                confirmLabel="Confirm delete"
                aria-label={`Delete ${t.name}`}
                disabled={remove.isPending}
                onConfirm={() => remove.mutate(t.id, { onError: (err) => onError(err.message) })}
              >
                Delete
              </ConfirmButton>
            </>
          )}
        </>
      }
    />
  );
}

function useNearViewport<T extends Element>(): [(el: T | null) => void, boolean] {
  const [el, setEl] = useState<T | null>(null);
  const [seen, setSeen] = useState(false);
  const supported = typeof IntersectionObserver !== 'undefined';
  useEffect(() => {
    if (!el || seen || !supported) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { rootMargin: '300px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, seen, supported]);
  return [setEl, seen || !supported];
}

function UseTemplateDialog({ source, onClose }: { source: Source; onClose: () => void }) {
  const kits = useBrandKits();
  const create = useCreateDesign();
  const navigate = useNavigate();
  const [name, setName] = useState(sourceName(source));
  // Undefined until chosen: the default kit is preselected once kits load.
  const [kitChoice, setKitChoice] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const defaultKit = kits.data?.find((k) => k.isDefault);
  const kitId = kitChoice ?? defaultKit?.id ?? '';
  const nameCheck = designNameSchema.safeParse(name);

  const submit = async () => {
    if (!nameCheck.success) return;
    setBusy(true);
    setError(null);
    try {
      let document = await loadDocument(source);
      const kit = kits.data?.find((k) => k.id === kitId);
      if (kit) document = applyBrandKit(document, kit.id, kit.kit);
      const { id } = await create.mutateAsync({ name: nameCheck.data, document });
      navigate(`/app/designs/${id}/edit`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The email could not be created.');
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Use this template"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="use-template-form"
            loading={busy}
            disabled={!nameCheck.success}
          >
            Create email
          </Button>
        </>
      }
    >
      <form
        id="use-template-form"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="text-sm text-ink-600">
          This makes a new email design from “{sourceName(source)}”. Changing it later never changes
          the template.
        </p>
        <TextField
          label="Email name"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          error={nameCheck.success ? undefined : nameCheck.error.issues[0]?.message}
          autoFocus
        />
        {kits.data && kits.data.length > 0 && (
          <SelectField
            label="Brand kit"
            value={kitId}
            onChange={(e) => setKitChoice(e.target.value)}
            options={[
              { value: '', label: 'Keep the template’s own style' },
              ...kits.data.map((k) => ({
                value: k.id,
                label: k.isDefault ? `${k.name} (default)` : k.name,
              })),
            ]}
          />
        )}
        {error && <Alert tone="danger">{error}</Alert>}
      </form>
    </Dialog>
  );
}

function PreviewDialog({ source, onClose }: { source: Source; onClose: () => void }) {
  const session = useSession();
  const [doc, setDoc] = useState<EmailDocument | null>(
    source.kind === 'library' ? source.template.document : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  useEffect(() => {
    if (source.kind === 'library') return;
    let cancelled = false;
    loadDocument(source)
      .then((d) => !cancelled && setDoc(d))
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load it.');
      });
    return () => {
      cancelled = true;
    };
  }, [source]);

  return (
    <Dialog title={`Preview: ${sourceName(source)}`} onClose={onClose} size="xl">
      <div className="mb-3 flex gap-1" role="radiogroup" aria-label="Device">
        {(['desktop', 'mobile'] as const).map((d) => (
          <button
            key={d}
            type="button"
            role="radio"
            aria-checked={device === d}
            onClick={() => setDevice(d)}
            className={cn(
              'h-8 rounded-md px-3 text-xs font-medium capitalize',
              device === d ? 'bg-ink-900 text-white' : 'text-ink-600 hover:bg-ink-100',
            )}
          >
            {d}
          </button>
        ))}
      </div>
      <div className="h-[65vh] overflow-hidden rounded-md border border-ink-200">
        {error && <Alert tone="danger">{error}</Alert>}
        {doc && (
          <PreviewPane
            doc={doc}
            device={device}
            organisationName={session.activeOrganisation?.name ?? 'Your organisation'}
          />
        )}
      </div>
    </Dialog>
  );
}

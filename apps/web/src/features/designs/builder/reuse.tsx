/**
 * Reuse inside the builder (ADR-0008): brand kits in the email settings,
 * saved sections in the library, and the saved-section panel for a row.
 */
import { useEffect, useRef, useState } from 'react';
import {
  SECTION_CATEGORIES,
  applyBrandKit,
  sectionNameSchema,
  type EmailRow,
  type SavedSection,
  type SavedSectionSummary,
  type SectionCategory,
} from '@mailora/shared';
import { Link } from 'react-router';
import { Button } from '../../../components/ui/Button';
import { ApiError } from '../../../lib/api';
import {
  useBrandKits,
  useCreateSection,
  usePublishSection,
  useSectionLoader,
  useSections,
} from '../api';
import { startDrag } from './Canvas';
import { useBuilder, useStable } from './context';
import { applyDrop, insertionTarget, type DragPayload } from './drop';
import { Section, SelectInput, TextInput } from './fields';
import { replaceWithSavedSection, updateRow } from './model';

const CATEGORY_OPTIONS = (Object.keys(SECTION_CATEGORIES) as SectionCategory[]).map((value) => ({
  value,
  label: SECTION_CATEGORIES[value],
}));

// ---- Brand kits ---------------------------------------------------------------

export function BrandKitSection({ brandKitId }: { brandKitId: string | undefined }) {
  const { dispatch, readOnly } = useStable();
  const kits = useBrandKits();
  const current = kits.data?.find((k) => k.id === brandKitId);
  const [choice, setChoice] = useState<string | undefined>(undefined);
  const selected = choice ?? current?.id ?? kits.data?.find((k) => k.isDefault)?.id ?? '';
  const kit = kits.data?.find((k) => k.id === selected);

  if (kits.isPending) return null;
  if (!kits.data?.length) {
    return (
      <Section title="Brand">
        <p className="text-xs text-ink-500">
          No brand kits yet.{' '}
          <Link to="/app/brand" className="font-medium text-brand-700 hover:underline">
            Create one
          </Link>{' '}
          to style emails in one step and check them against your brand.
        </p>
      </Section>
    );
  }
  return (
    <Section title="Brand">
      {current ? (
        <p className="text-xs text-ink-600">
          Checked against <span className="font-medium">{current.name}</span>. Colours and fonts
          outside the kit are listed under Issues.
        </p>
      ) : brandKitId ? (
        <p className="text-xs text-ink-600">The brand kit this email used was deleted.</p>
      ) : (
        <p className="text-xs text-ink-600">No brand kit applied.</p>
      )}
      {!readOnly && (
        <>
          <SelectInput
            label="Brand kit"
            value={selected}
            options={kits.data.map((k) => ({
              value: k.id,
              label: k.isDefault ? `${k.name} (default)` : k.name,
            }))}
            onChange={setChoice}
          />
          <Button
            size="sm"
            variant="secondary"
            disabled={!kit}
            onClick={() =>
              kit && dispatch({ type: 'edit', apply: (d) => applyBrandKit(d, kit.id, kit.kit) })
            }
          >
            Apply brand kit
          </Button>
          <p className="text-xs text-ink-500">
            Sets the email’s colours and fonts, every button’s style and the brand logo. Undo
            reverses it.
          </p>
        </>
      )}
    </Section>
  );
}

// ---- Saved sections in the library -----------------------------------------------

export function SavedSectionsGroup() {
  const sections = useSections();
  const loader = useSectionLoader();
  const [error, setError] = useState<string | null>(null);
  const { state, dispatch, setDrag, setDropTarget } = useBuilder();
  const selection = useRef(state.selection);
  useEffect(() => {
    selection.current = state.selection;
  }, [state.selection]);
  if (!sections.data?.length) {
    return (
      <p className="px-4 pb-3 text-xs text-ink-500">
        Select a section in the email and choose “Save as reusable section” to reuse it in other
        emails.
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-1.5 px-3 pb-3">
      {error && (
        <li role="alert" className="text-xs text-danger-700">
          {error}
        </li>
      )}
      {sections.data.map((s) => {
        // The row is fetched when the section is about to be used (AUD-126).
        // The row is fetched when the section is about to be used (AUD-126). The
        // copy is labelled with the version fetched, which may be newer than
        // the list's (AUD-429).
        const payloadFor = (section: SavedSection): DragPayload => ({
          kind: 'saved-section',
          sectionId: section.id,
          version: section.version,
          row: section.row,
        });
        return (
          <li key={s.id}>
            <button
              type="button"
              draggable
              onPointerEnter={() => loader.prefetch(s)}
              onFocus={() => loader.prefetch(s)}
              onDragStart={(e) => {
                const cached = loader.cached(s);
                if (!cached) {
                  // Not fetched yet (rare: fetched on hover); try again in a moment.
                  e.preventDefault();
                  loader.prefetch(s);
                  return;
                }
                startDrag(e, payloadFor(cached), setDrag);
              }}
              onDragEnd={() => {
                setDrag(null);
                setDropTarget(null);
              }}
              onClick={() => {
                setError(null);
                loader.load(s).then(
                  (section) => {
                    const payload = payloadFor(section);
                    // Placed against the email as it is now: it may have changed
                    // while the row was fetched.
                    dispatch({
                      type: 'edit',
                      apply: (doc) =>
                        applyDrop(doc, payload, insertionTarget(doc, selection.current, payload)),
                    });
                  },
                  (err: Error) => setError(`Could not add ${s.name}: ${err.message}`),
                );
              }}
              aria-label={`Add ${s.name}`}
              title="Drag onto the email, or click to add after the selection."
              className="flex w-full cursor-grab items-center gap-2.5 rounded-md border border-ink-200 bg-white px-2.5 py-2 text-left shadow-xs hover:border-brand-400 hover:bg-brand-50/40 focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:outline-none"
            >
              <span
                aria-hidden="true"
                className="flex size-7 shrink-0 items-center justify-center rounded bg-brand-50 text-xs font-semibold text-brand-700"
              >
                ★
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-ink-900">{s.name}</span>
                <span className="block truncate text-xs text-ink-500">
                  {SECTION_CATEGORIES[s.category]} · v{s.version}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ---- A row's link to a saved section -------------------------------------------

export function SavedSectionPanel({ row }: { row: EmailRow }) {
  const { readOnly } = useStable();
  const sections = useSections();
  if (readOnly && !row.savedSection) return null;
  if (!row.savedSection) return <SaveAsSection row={row} />;
  if (sections.isPending) return null;
  const section = sections.data?.find((s) => s.id === row.savedSection!.id);
  return <LinkedSection row={row} section={section} />;
}

function SaveAsSection({ row }: { row: EmailRow }) {
  const { dispatch } = useStable();
  const create = useCreateSection();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(row.name ?? '');
  const [category, setCategory] = useState<SectionCategory>('other');
  const [error, setError] = useState<string | null>(null);
  const check = sectionNameSchema.safeParse(name);

  if (!open) {
    return (
      <Section title="Reuse">
        <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
          Save as reusable section
        </Button>
        <p className="text-xs text-ink-500">
          Add it to other emails from the library. Emails keep their own copy.
        </p>
      </Section>
    );
  }
  return (
    <Section title="Save as reusable section">
      <TextInput label="Section name" value={name} onChange={setName} maxLength={60} />
      {!check.success && name !== '' && (
        <p className="text-xs text-danger-700">{check.error.issues[0]?.message}</p>
      )}
      <SelectInput
        label="Category"
        value={category}
        options={CATEGORY_OPTIONS}
        onChange={setCategory}
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          loading={create.isPending}
          disabled={!check.success}
          onClick={() => {
            if (!check.success) return;
            setError(null);
            create.mutate(
              { name: check.data, category, row },
              {
                onSuccess: ({ id, version }) => {
                  setOpen(false);
                  dispatch({
                    type: 'edit',
                    apply: (d) => updateRow(d, row.id, { savedSection: { id, version } }),
                  });
                },
                onError: (err) => setError(err.message),
              },
            );
          }}
        >
          Save section
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      {error && <p className="text-xs text-danger-700">{error}</p>}
    </Section>
  );
}

function LinkedSection({
  row,
  section,
}: {
  row: EmailRow;
  section: SavedSectionSummary | undefined;
}) {
  const { dispatch, readOnly } = useStable();
  const publish = usePublishSection();
  const loader = useSectionLoader();
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const link = row.savedSection!;
  const detach = () =>
    dispatch({ type: 'edit', apply: (d) => updateRow(d, row.id, { savedSection: undefined }) });

  if (!section) {
    return (
      <Section title="Saved section">
        <p className="text-xs text-ink-600">
          This section was copied from a saved section that has since been deleted. The copy here is
          unaffected.
        </p>
        {!readOnly && (
          <Button size="sm" variant="secondary" onClick={detach}>
            Detach
          </Button>
        )}
      </Section>
    );
  }
  const newer = section.version > link.version;
  return (
    <Section title="Saved section">
      <p className="text-xs text-ink-600">
        A copy of <span className="font-medium">{section.name}</span>, version {link.version}.
        Changes here stay in this email until you publish them.
      </p>
      {newer && (
        <p className="rounded-md bg-warning-50 px-2 py-1.5 text-xs text-warning-800">
          Version {section.version} is available.
        </p>
      )}
      {!readOnly && (
        <div className="flex flex-wrap gap-2">
          {newer ? (
            <Button
              size="sm"
              variant="secondary"
              loading={updating}
              onClick={() => {
                setError(null);
                setUpdating(true);
                loader
                  .load(section)
                  .then(
                    (latest) =>
                      dispatch({
                        type: 'edit',
                        apply: (d) =>
                          replaceWithSavedSection(d, row.id, latest.row, {
                            id: latest.id,
                            version: latest.version,
                          }),
                      }),
                    (err: Error) => setError(`Could not update: ${err.message}`),
                  )
                  .finally(() => setUpdating(false));
              }}
            >
              Update to version {section.version}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              loading={publish.isPending}
              onClick={() => {
                setError(null);
                publish.mutate(
                  { id: section.id, basedOn: link.version, row },
                  {
                    onSuccess: ({ version }) =>
                      dispatch({
                        type: 'edit',
                        apply: (d) =>
                          updateRow(d, row.id, { savedSection: { id: section.id, version } }),
                      }),
                    onError: (err) =>
                      setError(
                        err instanceof ApiError && err.code === 'SECTION_VERSION_CONFLICT'
                          ? err.message
                          : `Could not publish: ${err.message}`,
                      ),
                  },
                );
              }}
            >
              Publish changes as version {section.version + 1}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={detach}>
            Detach
          </Button>
        </div>
      )}
      {error && <p className="text-xs text-danger-700">{error}</p>}
    </Section>
  );
}

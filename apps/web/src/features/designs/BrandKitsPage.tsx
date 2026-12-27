/**
 * Brand kits (brief §9.6): the organisation's logo, colours, fonts and button
 * style. The default kit styles new emails; any kit can be applied in the
 * builder, which then warns when a design strays from it.
 */
import { useState } from 'react';
import {
  BRAND_LIMITS,
  EMAIL_FONTS,
  brandKitNameSchema,
  brandKitSchema,
  defaultBrandKit,
  type BrandKit,
  type BrandKitSummary,
  type EmailFont,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { Dialog } from '../../components/ui/Dialog';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { useCan } from '../auth/session';
import { ChooseImageButton } from '../images/ImagePickerDialog';
import {
  useBrandKits,
  useCreateBrandKit,
  useDeleteBrandKit,
  useUnreadableBrandKits,
  useUpdateBrandKit,
} from './api';
import { ColourInput, NumberInput, SelectInput, TextInput, Toggle } from './builder/fields';

const FONT_OPTIONS = (Object.keys(EMAIL_FONTS) as EmailFont[]).map((value) => ({
  value,
  label: EMAIL_FONTS[value].label,
}));
const WEIGHT_OPTIONS = [
  { value: '400', label: 'Regular' },
  { value: '600', label: 'Semibold' },
  { value: '700', label: 'Bold' },
] as const;
const COLOUR_LABELS: Record<keyof BrandKit['colours'], string> = {
  primary: 'Primary',
  secondary: 'Secondary',
  text: 'Text',
  link: 'Links',
  background: 'Email background',
  contentBackground: 'Content background',
};

export default function BrandKitsPage() {
  const canWrite = useCan('templates:write');
  const kits = useBrandKits();
  const unreadable = useUnreadableBrandKits();
  const remove = useDeleteBrandKit();
  const [editing, setEditing] = useState<BrandKitSummary | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const full = (kits.data?.length ?? 0) + (unreadable.data?.length ?? 0) >= BRAND_LIMITS.kits;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Brand kits"
        description="Your logo, colours, fonts and button style. The default kit styles every new email."
        actions={
          canWrite && (
            <Button onClick={() => setEditing('new')} disabled={full}>
              New brand kit
            </Button>
          )
        }
      />
      {full && canWrite && (
        <Alert tone="info">An organisation can have up to {BRAND_LIMITS.kits} brand kits.</Alert>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      {(unreadable.data?.length ?? 0) > 0 && (
        <Alert tone="warning">
          <p>
            These brand kits were saved in a form this version cannot read, so they are not used.
            {canWrite ? ' Delete them to free their places.' : ''}
          </p>
          <ul className="mt-2 flex flex-col gap-2">
            {unreadable.data!.map((k) => (
              <li key={k.id} className="flex items-center gap-3">
                <span className="font-medium">{k.name}</span>
                {canWrite && (
                  <ConfirmButton
                    size="sm"
                    confirmLabel="Confirm delete"
                    aria-label={`Delete ${k.name}`}
                    disabled={remove.isPending}
                    onConfirm={() =>
                      remove.mutate(k.id, { onError: (err) => setError(err.message) })
                    }
                  >
                    Delete
                  </ConfirmButton>
                )}
              </li>
            ))}
          </ul>
        </Alert>
      )}
      {kits.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading brand kits" />
        </div>
      )}
      {kits.isError && <Alert tone="danger">{kits.error.message}</Alert>}
      {kits.data?.length === 0 && (
        <Card className="px-6 py-12 text-center">
          <h2 className="text-base font-semibold text-ink-900">No brand kits yet</h2>
          <p className="mt-1 text-sm text-ink-500">
            {canWrite
              ? 'Save your brand once and every new email starts on-brand.'
              : 'Brand kits your team creates will appear here.'}
          </p>
        </Card>
      )}
      {kits.data && kits.data.length > 0 && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">
          {kits.data.map((k) => (
            <KitCard
              key={k.id}
              kit={k}
              canWrite={canWrite}
              onEdit={() => setEditing(k)}
              onError={setError}
            />
          ))}
        </ul>
      )}
      {editing && (
        <KitEditor existing={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

function KitCard({
  kit: k,
  canWrite,
  onEdit,
  onError,
}: {
  kit: BrandKitSummary;
  canWrite: boolean;
  onEdit: () => void;
  onError: (message: string) => void;
}) {
  const update = useUpdateBrandKit();
  const remove = useDeleteBrandKit();
  return (
    <li>
      <Card className="flex h-full flex-col overflow-hidden">
        <KitPreview kit={k.kit} />
        <div className="flex flex-1 flex-col gap-2 p-4">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-ink-900">{k.name}</h2>
            {k.isDefault && (
              <span className="rounded bg-brand-50 px-1.5 py-0.5 text-xs font-medium text-brand-700">
                Default
              </span>
            )}
          </div>
          <ul className="flex flex-wrap gap-1" aria-label={`${k.name} colours`}>
            {[...Object.values(k.kit.colours), ...k.kit.palette].map((c, i) => (
              <li
                key={`${c}-${i}`}
                title={c}
                className="size-5 rounded-full ring-1 ring-ink-200"
                style={{ backgroundColor: c }}
              />
            ))}
          </ul>
          <p className="text-xs text-ink-500">
            {EMAIL_FONTS[k.kit.fonts.heading].label} headings ·{' '}
            {EMAIL_FONTS[k.kit.fonts.body].label} text
          </p>
          {canWrite && (
            <div className="mt-auto flex flex-wrap gap-2 pt-2">
              <Button size="sm" variant="secondary" onClick={onEdit} aria-label={`Edit ${k.name}`}>
                Edit
              </Button>
              {!k.isDefault && (
                <Button
                  size="sm"
                  variant="ghost"
                  loading={update.isPending}
                  onClick={() =>
                    update.mutate(
                      { id: k.id, isDefault: true },
                      { onError: (err) => onError(err.message) },
                    )
                  }
                >
                  Make default
                </Button>
              )}
              <ConfirmButton
                size="sm"
                confirmLabel="Confirm delete"
                aria-label={`Delete ${k.name}`}
                disabled={remove.isPending}
                onConfirm={() => remove.mutate(k.id, { onError: (err) => onError(err.message) })}
              >
                Delete
              </ConfirmButton>
            </div>
          )}
        </div>
      </Card>
    </li>
  );
}

/** A small sample email in the kit's style. */
function KitPreview({ kit }: { kit: BrandKit }) {
  const font = (f: EmailFont) => EMAIL_FONTS[f].stack;
  return (
    <div
      className="px-6 py-5"
      style={{ backgroundColor: kit.colours.background }}
      aria-hidden="true"
    >
      <div
        className="rounded px-5 py-4"
        style={{
          backgroundColor: kit.colours.contentBackground,
          color: kit.colours.text,
          fontFamily: font(kit.fonts.body),
        }}
      >
        {kit.logo && (
          <img
            src={kit.logo.src}
            alt=""
            referrerPolicy="no-referrer"
            className="mb-2 h-6 w-auto object-contain"
          />
        )}
        <p className="text-lg font-bold" style={{ fontFamily: font(kit.fonts.heading) }}>
          Your headline
        </p>
        <p className="mt-1 text-xs">
          Body text with{' '}
          <span style={{ color: kit.colours.link, textDecoration: 'underline' }}>a link</span>.
        </p>
        <span
          className="mt-3 inline-block px-3 py-1.5 text-xs"
          style={{
            backgroundColor: kit.button.backgroundColor,
            color: kit.button.textColor,
            borderRadius: kit.button.borderRadius,
            fontWeight: kit.button.fontWeight,
          }}
        >
          Call to action
        </span>
      </div>
    </div>
  );
}

function KitEditor({
  existing,
  onClose,
}: {
  existing: BrandKitSummary | null;
  onClose: () => void;
}) {
  const create = useCreateBrandKit();
  const update = useUpdateBrandKit();
  const [name, setName] = useState(existing?.name ?? 'Brand kit');
  const [kit, setKit] = useState<BrandKit>(existing?.kit ?? defaultBrandKit());
  const [isDefault, setIsDefault] = useState(existing?.isDefault ?? false);
  const [error, setError] = useState<string | null>(null);
  const logo = kit.logo ?? { src: '', alt: '', width: 140 };

  const set = <K extends keyof BrandKit>(key: K, value: BrandKit[K]) =>
    setKit((k) => ({ ...k, [key]: value }));
  const setColour = (key: keyof BrandKit['colours'], value: string) =>
    setKit((k) => ({ ...k, colours: { ...k.colours, [key]: value } }));
  const setButton = (patch: Partial<BrandKit['button']>) =>
    setKit((k) => ({ ...k, button: { ...k.button, ...patch } }));
  const setLogo = (patch: Partial<typeof logo>) => {
    const next = { ...logo, ...patch };
    setKit((k) => ({ ...k, logo: next.src === '' && next.alt === '' ? undefined : next }));
  };

  const nameCheck = brandKitNameSchema.safeParse(name);
  const kitCheck = brandKitSchema.safeParse(kit);
  const problems = kitCheck.success
    ? []
    : kitCheck.error.issues.map((i) => `${i.path.join(' ')}: ${i.message}`);

  const save = () => {
    if (!nameCheck.success || !kitCheck.success) return;
    setError(null);
    const done = { onSuccess: onClose, onError: (err: Error) => setError(err.message) };
    if (existing) {
      update.mutate(
        {
          id: existing.id,
          name: nameCheck.data,
          kit: kitCheck.data,
          ...(isDefault && !existing.isDefault ? { isDefault: true as const } : {}),
        },
        done,
      );
    } else {
      create.mutate({ name: nameCheck.data, kit: kitCheck.data, isDefault }, done);
    }
  };

  return (
    <Dialog
      title={existing ? `Edit ${existing.name}` : 'New brand kit'}
      onClose={onClose}
      size="xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={save}
            loading={create.isPending || update.isPending}
            disabled={!nameCheck.success || !kitCheck.success}
          >
            Save brand kit
          </Button>
        </>
      }
    >
      <div className="grid gap-6 md:grid-cols-[1fr_280px]">
        <div className="flex flex-col gap-5">
          <TextInput label="Name" value={name} onChange={setName} maxLength={BRAND_LIMITS.name} />
          {!nameCheck.success && (
            <p className="-mt-4 text-xs text-danger-700">{nameCheck.error.issues[0]?.message}</p>
          )}
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 text-sm font-semibold text-ink-900">Logo</legend>
            <TextInput
              label="Image address"
              value={logo.src}
              onChange={(src) => setLogo({ src: src.trim() })}
              maxLength={2000}
              placeholder="https://…"
              hint="Choose from your image library, or enter a PNG or JPG address starting with https://"
            />
            <ChooseImageButton
              onPick={(image) =>
                setLogo({
                  src: image.url,
                  ...(logo.alt.trim() || !image.alt ? {} : { alt: image.alt }),
                })
              }
            />
            <div className="grid grid-cols-[1fr_120px] gap-3">
              <TextInput
                label="Alt text"
                value={logo.alt}
                onChange={(alt) => setLogo({ alt })}
                maxLength={300}
                placeholder="Your company name"
              />
              <NumberInput
                label="Width"
                unit="px"
                value={logo.width}
                min={16}
                max={600}
                onChange={(width) => setLogo({ width: width ?? 140 })}
              />
            </div>
          </fieldset>
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 text-sm font-semibold text-ink-900">Colours</legend>
            <div className="grid grid-cols-2 gap-3">
              {(Object.keys(COLOUR_LABELS) as Array<keyof BrandKit['colours']>).map((key) => (
                <ColourInput
                  key={key}
                  label={COLOUR_LABELS[key]}
                  value={kit.colours[key]}
                  onChange={(v) => v && setColour(key, v)}
                />
              ))}
            </div>
            <div className="flex flex-col gap-2">
              <p className="text-xs font-medium text-ink-700">
                Other approved colours ({kit.palette.length} of {BRAND_LIMITS.palette})
              </p>
              <div className="grid grid-cols-2 gap-3">
                {kit.palette.map((c, i) => (
                  <div key={i} className="flex items-end gap-1">
                    <div className="flex-1">
                      <ColourInput
                        label={`Colour ${i + 1}`}
                        value={c}
                        onChange={(v) =>
                          v &&
                          set(
                            'palette',
                            kit.palette.map((p, j) => (j === i ? v : p)),
                          )
                        }
                      />
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove colour ${i + 1}`}
                      onClick={() =>
                        set(
                          'palette',
                          kit.palette.filter((_, j) => j !== i),
                        )
                      }
                    >
                      ✕
                    </Button>
                  </div>
                ))}
              </div>
              {kit.palette.length < BRAND_LIMITS.palette && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="self-start"
                  onClick={() => set('palette', [...kit.palette, '#868e96'])}
                >
                  Add a colour
                </Button>
              )}
            </div>
          </fieldset>
          <fieldset className="grid grid-cols-2 gap-3">
            <legend className="mb-2 text-sm font-semibold text-ink-900">Fonts</legend>
            <SelectInput
              label="Headings"
              value={kit.fonts.heading}
              options={FONT_OPTIONS}
              onChange={(heading) => set('fonts', { ...kit.fonts, heading })}
            />
            <SelectInput
              label="Text"
              value={kit.fonts.body}
              options={FONT_OPTIONS}
              onChange={(body) => set('fonts', { ...kit.fonts, body })}
            />
          </fieldset>
          <fieldset className="grid grid-cols-2 gap-3">
            <legend className="mb-2 text-sm font-semibold text-ink-900">Buttons</legend>
            <ColourInput
              label="Button colour"
              value={kit.button.backgroundColor}
              onChange={(v) => v && setButton({ backgroundColor: v })}
            />
            <ColourInput
              label="Button text"
              value={kit.button.textColor}
              onChange={(v) => v && setButton({ textColor: v })}
            />
            <NumberInput
              label="Corner radius"
              unit="px"
              value={kit.button.borderRadius}
              min={0}
              max={100}
              onChange={(v) => setButton({ borderRadius: v ?? 0 })}
            />
            <SelectInput
              label="Weight"
              value={String(kit.button.fontWeight) as '400' | '600' | '700'}
              options={WEIGHT_OPTIONS}
              onChange={(v) => setButton({ fontWeight: Number(v) as 400 | 600 | 700 })}
            />
          </fieldset>
          {!existing?.isDefault && (
            <Toggle
              label="Use for new emails (default kit)"
              checked={isDefault}
              onChange={setIsDefault}
            />
          )}
        </div>
        <div className="flex flex-col gap-3">
          <p className="text-xs font-medium text-ink-700">Preview</p>
          <div className="overflow-hidden rounded-md border border-ink-200">
            <KitPreview kit={kit} />
          </div>
          {problems.length > 0 && (
            <Alert tone="danger">
              <ul className="list-disc pl-4 text-xs">
                {problems.slice(0, 5).map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </Alert>
          )}
          {error && <Alert tone="danger">{error}</Alert>}
        </div>
      </div>
    </Dialog>
  );
}

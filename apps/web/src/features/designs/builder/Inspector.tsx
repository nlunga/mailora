import { useState } from 'react';
import { ShowToSection } from './ShowToSection';
import {
  EMAIL_FONTS,
  EMAIL_LIMITS,
  SOCIAL_NETWORKS,
  type EmailBlock,
  type EmailColumn,
  type EmailFont,
  type EmailRow,
  type EmailSettings,
  type ImageSummary,
  type SocialNetwork,
} from '@mailora/shared';
import { Button } from '../../../components/ui/Button';
import { ImagePickerDialog } from '../../images/ImagePickerDialog';
import { cn } from '../../../lib/cn';
import { BLOCK_LABELS, LAYOUTS } from './blocks';
import { useBuilder, useStable } from './context';
import {
  ALIGN_OPTIONS,
  BoxInput,
  ColourInput,
  LinkInput,
  NumberInput,
  Section,
  Segmented,
  SelectInput,
  TextArea,
  TextInput,
  Toggle,
} from './fields';
import {
  blockById,
  columnById,
  parentsOf,
  rowIndex,
  setRowLayout,
  updateBlock,
  updateColumn,
  updateRow,
  updateSettings,
} from './model';
import { BrandKitSection, SavedSectionPanel } from './reuse';

const FONT_OPTIONS = (Object.keys(EMAIL_FONTS) as EmailFont[]).map((k) => ({
  value: k,
  label: EMAIL_FONTS[k].label,
}));
const NETWORK_LABELS: Record<SocialNetwork, string> = {
  facebook: 'Facebook',
  x: 'X',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  youtube: 'YouTube',
  pinterest: 'Pinterest',
  github: 'GitHub',
  web: 'Website',
};

export function Inspector() {
  const { state, dispatch, issuesById } = useBuilder();
  const { selection, doc } = state;

  let title = 'Email settings';
  let body = <SettingsPanel settings={doc.settings} />;
  let crumbs: Array<{ label: string; onClick: () => void }> = [];

  if (selection?.kind === 'block') {
    const block = blockById(doc, selection.id);
    if (block) {
      title = BLOCK_LABELS[block.type];
      body = <BlockPanel key={block.id} block={block} />;
      const p = parentsOf(doc, block.id);
      crumbs = [
        {
          label: 'Section',
          onClick: () => dispatch({ type: 'select', selection: { kind: 'row', id: p.rowId } }),
        },
        {
          label: 'Column',
          onClick: () =>
            dispatch({ type: 'select', selection: { kind: 'column', id: p.columnId! } }),
        },
      ];
    }
  } else if (selection?.kind === 'column') {
    const column = columnById(doc, selection.id);
    if (column) {
      title = 'Column';
      body = <ColumnPanel key={column.id} column={column} />;
      const p = parentsOf(doc, column.id);
      crumbs = [
        {
          label: 'Section',
          onClick: () => dispatch({ type: 'select', selection: { kind: 'row', id: p.rowId } }),
        },
      ];
    }
  } else if (selection?.kind === 'row') {
    const at = rowIndex(doc, selection.id);
    const row = doc.rows[at];
    if (row) {
      title = row.name || `Section ${at + 1}`;
      body = <RowPanel key={row.id} row={row} />;
    }
  }
  const issues = selection ? (issuesById.get(selection.id) ?? []) : [];

  return (
    <div className="flex flex-col">
      <div className="border-b border-ink-200 px-4 py-3">
        {selection && (
          <nav
            aria-label="Selection"
            className="mb-1 flex flex-wrap items-center gap-1 text-xs text-ink-500"
          >
            <button
              type="button"
              className="hover:text-brand-700 hover:underline"
              onClick={() => dispatch({ type: 'select', selection: null })}
            >
              Email
            </button>
            {crumbs.map((c) => (
              <span key={c.label} className="flex items-center gap-1">
                <span aria-hidden="true">/</span>
                <button
                  type="button"
                  className="hover:text-brand-700 hover:underline"
                  onClick={c.onClick}
                >
                  {c.label}
                </button>
              </span>
            ))}
          </nav>
        )}
        <h2 className="text-sm font-semibold text-ink-900">{title}</h2>
      </div>
      {issues.length > 0 && (
        <ul className="mx-4 mt-3 flex flex-col gap-1 rounded-md border border-warning-600/20 bg-warning-50 px-3 py-2 text-xs text-warning-700">
          {issues.map((i, n) => (
            <li key={n}>{i.message}</li>
          ))}
        </ul>
      )}
      {body}
    </div>
  );
}

function useEdit() {
  const { dispatch } = useBuilder();
  return {
    block: (id: string, patch: Partial<EmailBlock>, field: string) =>
      dispatch({ type: 'edit', apply: (d) => updateBlock(d, id, patch), group: `${field}:${id}` }),
    column: (id: string, patch: Partial<EmailColumn>, field: string) =>
      dispatch({ type: 'edit', apply: (d) => updateColumn(d, id, patch), group: `${field}:${id}` }),
    row: (id: string, patch: Partial<EmailRow>, field: string) =>
      dispatch({ type: 'edit', apply: (d) => updateRow(d, id, patch), group: `${field}:${id}` }),
    settings: (patch: Partial<EmailSettings>, field: string) =>
      dispatch({
        type: 'edit',
        apply: (d) => updateSettings(d, patch),
        group: `settings:${field}`,
      }),
  };
}

function SettingsPanel({ settings: s }: { settings: EmailSettings }) {
  const edit = useEdit();
  return (
    <>
      <BrandKitSection brandKitId={s.brandKitId} />
      <Section title="Inbox">
        <TextInput
          label="Preview text"
          value={s.preheader}
          maxLength={200}
          onChange={(preheader) => edit.settings({ preheader }, 'preheader')}
          hint="Shown after the subject in most inboxes."
        />
      </Section>
      <Section title="Layout">
        <NumberInput
          label="Content width"
          unit="px"
          value={s.width}
          min={480}
          max={800}
          onChange={(width) => width !== undefined && edit.settings({ width }, 'width')}
        />
        <ColourInput
          label="Background"
          value={s.backgroundColor}
          onChange={(v) => v && edit.settings({ backgroundColor: v }, 'bg')}
        />
        <ColourInput
          label="Content background"
          value={s.contentBackgroundColor}
          onChange={(v) => v && edit.settings({ contentBackgroundColor: v }, 'cbg')}
        />
      </Section>
      <Section title="Text">
        <SelectInput
          label="Font"
          value={s.fontFamily}
          options={FONT_OPTIONS}
          onChange={(fontFamily) => edit.settings({ fontFamily }, 'font')}
        />
        <SelectInput
          label="Heading font"
          value={s.headingFontFamily ?? ('' as EmailFont)}
          options={[{ value: '' as EmailFont, label: 'Same as text' }, ...FONT_OPTIONS]}
          onChange={(v) => edit.settings({ headingFontFamily: v || undefined }, 'hfont')}
        />
        <div className="grid grid-cols-2 gap-2">
          <NumberInput
            label="Size"
            unit="px"
            value={s.fontSize}
            min={12}
            max={24}
            onChange={(fontSize) => fontSize !== undefined && edit.settings({ fontSize }, 'size')}
          />
          <NumberInput
            label="Line height"
            value={s.lineHeight}
            min={1}
            max={3}
            step={0.1}
            integer={false}
            onChange={(lineHeight) =>
              lineHeight !== undefined && edit.settings({ lineHeight }, 'lh')
            }
          />
        </div>
        <ColourInput
          label="Text colour"
          value={s.textColor}
          onChange={(v) => v && edit.settings({ textColor: v }, 'color')}
        />
        <ColourInput
          label="Link colour"
          value={s.linkColor}
          onChange={(v) => v && edit.settings({ linkColor: v }, 'link')}
        />
      </Section>
    </>
  );
}

function TextStyle({ block }: { block: Extract<EmailBlock, { type: 'heading' | 'text' }> }) {
  const edit = useEdit();
  const id = block.id;
  return (
    <Section title="Style">
      <Segmented
        label="Alignment"
        value={block.align}
        options={ALIGN_OPTIONS}
        onChange={(align) => edit.block(id, { align }, 'align')}
      />
      <SelectInput
        label="Font"
        value={block.fontFamily ?? ('' as EmailFont)}
        options={[{ value: '' as EmailFont, label: 'Email default' }, ...FONT_OPTIONS]}
        onChange={(v) => edit.block(id, { fontFamily: v || undefined }, 'font')}
      />
      <div className="grid grid-cols-2 gap-2">
        <NumberInput
          label="Size"
          unit="px"
          optional
          placeholder="Default"
          value={block.fontSize}
          min={10}
          max={72}
          onChange={(fontSize) => edit.block(id, { fontSize }, 'size')}
        />
        <NumberInput
          label="Line height"
          optional
          placeholder="Default"
          value={block.lineHeight}
          min={1}
          max={3}
          step={0.1}
          integer={false}
          onChange={(lineHeight) => edit.block(id, { lineHeight }, 'lh')}
        />
        <NumberInput
          label="Letter spacing"
          unit="px"
          optional
          placeholder="0"
          value={block.letterSpacing}
          min={-2}
          max={10}
          step={0.5}
          integer={false}
          onChange={(letterSpacing) => edit.block(id, { letterSpacing }, 'ls')}
        />
      </div>
      <ColourInput
        label="Colour"
        optional
        placeholder="Email default"
        value={block.color}
        onChange={(color) => edit.block(id, { color }, 'color')}
      />
    </Section>
  );
}

function BlockPanel({ block }: { block: EmailBlock }) {
  const edit = useEdit();
  const id = block.id;
  let content: React.ReactNode = null;

  switch (block.type) {
    case 'heading':
      content = (
        <>
          <Section title="Heading">
            <Segmented
              label="Level"
              value={block.level}
              options={[
                { value: 1, label: 'H1' },
                { value: 2, label: 'H2' },
                { value: 3, label: 'H3' },
              ]}
              onChange={(level) => edit.block(id, { level }, 'level')}
            />
            <Segmented
              label="Weight"
              value={block.fontWeight ?? 700}
              options={[
                { value: 400, label: 'Regular' },
                { value: 600, label: 'Semibold' },
                { value: 700, label: 'Bold' },
                { value: 800, label: 'Heavy' },
              ]}
              onChange={(fontWeight) => edit.block(id, { fontWeight }, 'weight')}
            />
            <p className="text-xs text-ink-500">Edit the text directly on the canvas.</p>
          </Section>
          <TextStyle block={block} />
        </>
      );
      break;
    case 'text':
      content = (
        <>
          <Section title="Text">
            <p className="text-xs text-ink-500">
              Click the text on the canvas to edit it. Select words to make them bold, italic or a
              link, or to start a list.
            </p>
          </Section>
          <TextStyle block={block} />
        </>
      );
      break;
    case 'image':
      content = (
        <Section title="Image">
          <ImageAddress
            label="Image address"
            value={block.src}
            onChange={(src) => edit.block(id, { src }, 'src')}
            onPick={(image) =>
              // The library's alt text fills an empty one; a written one is kept.
              edit.block(
                id,
                block.alt.trim() || !image.alt
                  ? { src: image.url }
                  : { src: image.url, alt: image.alt },
                'src',
              )
            }
          />
          <TextInput
            label="Alternative text"
            value={block.alt}
            maxLength={300}
            onChange={(alt) => edit.block(id, { alt }, 'alt')}
            hint="Describes the image for screen readers and when images are blocked."
          />
          <LinkInput
            label="Link (optional)"
            value={block.href ?? ''}
            onChange={(href) => edit.block(id, { href: href || undefined }, 'href')}
          />
          <NumberInput
            label="Width"
            unit="px"
            optional
            placeholder="Full width"
            value={block.width}
            min={16}
            max={800}
            onChange={(width) => edit.block(id, { width }, 'width')}
          />
          <Segmented
            label="Alignment"
            value={block.align}
            options={ALIGN_OPTIONS}
            onChange={(align) => edit.block(id, { align }, 'align')}
          />
          <NumberInput
            label="Corner radius"
            unit="px"
            value={block.borderRadius}
            min={0}
            max={100}
            onChange={(borderRadius) =>
              borderRadius !== undefined && edit.block(id, { borderRadius }, 'radius')
            }
          />
          <Toggle
            label="This is the brand logo"
            checked={block.brandLogo ?? false}
            onChange={(brandLogo) =>
              edit.block(id, { brandLogo: brandLogo || undefined }, 'brandLogo')
            }
            hint="Applying a brand kit replaces it with the kit’s logo."
          />
        </Section>
      );
      break;
    case 'video':
      content = (
        <Section title="Video">
          <p className="text-xs text-ink-500">
            Email apps cannot play video. A thumbnail links to the video instead.
          </p>
          <LinkInput
            label="Video link"
            required
            value={block.href}
            onChange={(href) => edit.block(id, { href }, 'href')}
          />
          <ImageAddress
            label="Thumbnail address"
            value={block.thumbnailSrc}
            onChange={(thumbnailSrc) => edit.block(id, { thumbnailSrc }, 'src')}
          />
          <TextInput
            label="Alternative text"
            value={block.alt}
            maxLength={300}
            onChange={(alt) => edit.block(id, { alt }, 'alt')}
          />
          <NumberInput
            label="Width"
            unit="px"
            optional
            placeholder="Full width"
            value={block.width}
            min={16}
            max={800}
            onChange={(width) => edit.block(id, { width }, 'width')}
          />
          <Segmented
            label="Alignment"
            value={block.align}
            options={ALIGN_OPTIONS}
            onChange={(align) => edit.block(id, { align }, 'align')}
          />
        </Section>
      );
      break;
    case 'button':
      content = (
        <>
          <Section title="Button">
            <TextInput
              label="Label"
              value={block.label}
              maxLength={100}
              onChange={(label) => edit.block(id, { label }, 'label')}
            />
            <LinkInput
              label="Link"
              required
              value={block.href}
              onChange={(href) => edit.block(id, { href }, 'href')}
            />
          </Section>
          <Section title="Style">
            <Segmented
              label="Alignment"
              value={block.align}
              options={ALIGN_OPTIONS}
              onChange={(align) => edit.block(id, { align }, 'align')}
            />
            <Toggle
              label="Full width"
              checked={block.fullWidth}
              onChange={(fullWidth) => edit.block(id, { fullWidth }, 'full')}
            />
            <ColourInput
              label="Background"
              value={block.backgroundColor}
              onChange={(v) => v && edit.block(id, { backgroundColor: v }, 'bg')}
            />
            <ColourInput
              label="Text colour"
              value={block.textColor}
              onChange={(v) => v && edit.block(id, { textColor: v }, 'color')}
            />
            <div className="grid grid-cols-2 gap-2">
              <NumberInput
                label="Font size"
                unit="px"
                value={block.fontSize}
                min={10}
                max={36}
                onChange={(fontSize) =>
                  fontSize !== undefined && edit.block(id, { fontSize }, 'size')
                }
              />
              <NumberInput
                label="Corner radius"
                unit="px"
                value={block.borderRadius}
                min={0}
                max={100}
                onChange={(borderRadius) =>
                  borderRadius !== undefined && edit.block(id, { borderRadius }, 'radius')
                }
              />
              <NumberInput
                label="Inner width"
                unit="px"
                value={block.paddingX}
                min={4}
                max={80}
                onChange={(paddingX) =>
                  paddingX !== undefined && edit.block(id, { paddingX }, 'px')
                }
              />
              <NumberInput
                label="Inner height"
                unit="px"
                value={block.paddingY}
                min={4}
                max={40}
                onChange={(paddingY) =>
                  paddingY !== undefined && edit.block(id, { paddingY }, 'py')
                }
              />
            </div>
            <Segmented
              label="Weight"
              value={block.fontWeight}
              options={[
                { value: 400, label: 'Regular' },
                { value: 600, label: 'Semibold' },
                { value: 700, label: 'Bold' },
              ]}
              onChange={(fontWeight) => edit.block(id, { fontWeight }, 'weight')}
            />
          </Section>
        </>
      );
      break;
    case 'divider':
      content = (
        <Section title="Divider">
          <ColourInput
            label="Colour"
            value={block.color}
            onChange={(v) => v && edit.block(id, { color: v }, 'color')}
          />
          <div className="grid grid-cols-2 gap-2">
            <NumberInput
              label="Thickness"
              unit="px"
              value={block.thickness}
              min={1}
              max={10}
              onChange={(thickness) =>
                thickness !== undefined && edit.block(id, { thickness }, 'thick')
              }
            />
            <NumberInput
              label="Width"
              unit="%"
              value={block.width}
              min={10}
              max={100}
              onChange={(width) => width !== undefined && edit.block(id, { width }, 'width')}
            />
          </div>
          <Segmented
            label="Line"
            value={block.style}
            options={[
              { value: 'solid', label: 'Solid' },
              { value: 'dashed', label: 'Dashed' },
              { value: 'dotted', label: 'Dotted' },
            ]}
            onChange={(style) => edit.block(id, { style }, 'style')}
          />
          <Segmented
            label="Alignment"
            value={block.align}
            options={ALIGN_OPTIONS}
            onChange={(align) => edit.block(id, { align }, 'align')}
          />
        </Section>
      );
      break;
    case 'spacer':
      content = (
        <Section title="Spacer">
          <NumberInput
            label="Height"
            unit="px"
            value={block.height}
            min={4}
            max={200}
            onChange={(height) => height !== undefined && edit.block(id, { height }, 'height')}
          />
        </Section>
      );
      break;
    case 'social':
      content = (
        <Section title="Social links">
          {block.items.map((item, i) => (
            <div key={i} className="flex flex-col gap-2 rounded-md border border-ink-200 p-2">
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <SelectInput
                    label={`Network ${i + 1}`}
                    value={item.network}
                    options={SOCIAL_NETWORKS.map((n) => ({ value: n, label: NETWORK_LABELS[n] }))}
                    onChange={(network) =>
                      edit.block(
                        id,
                        { items: block.items.map((it, j) => (j === i ? { ...it, network } : it)) },
                        `net${i}`,
                      )
                    }
                  />
                </div>
                <RemoveButton
                  label={`Remove ${NETWORK_LABELS[item.network]}`}
                  onClick={() =>
                    edit.block(id, { items: block.items.filter((_, j) => j !== i) }, 'remove')
                  }
                />
              </div>
              <LinkInput
                label="Profile link"
                required
                value={item.href}
                onChange={(href) =>
                  edit.block(
                    id,
                    { items: block.items.map((it, j) => (j === i ? { ...it, href } : it)) },
                    `href${i}`,
                  )
                }
              />
            </div>
          ))}
          {block.items.length < EMAIL_LIMITS.socialItems && (
            <AddButton
              onClick={() =>
                edit.block(id, { items: [...block.items, { network: 'web', href: '' }] }, 'add')
              }
            >
              Add link
            </AddButton>
          )}
          <NumberInput
            label="Icon size"
            unit="px"
            value={block.iconSize}
            min={16}
            max={48}
            onChange={(iconSize) => iconSize !== undefined && edit.block(id, { iconSize }, 'icon')}
          />
          <Segmented
            label="Alignment"
            value={block.align}
            options={ALIGN_OPTIONS}
            onChange={(align) => edit.block(id, { align }, 'align')}
          />
        </Section>
      );
      break;
    case 'menu':
      content = (
        <Section title="Navigation">
          {block.items.map((item, i) => (
            <div key={i} className="flex flex-col gap-2 rounded-md border border-ink-200 p-2">
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <TextInput
                    label={`Link ${i + 1} label`}
                    value={item.label}
                    maxLength={60}
                    onChange={(label) =>
                      edit.block(
                        id,
                        { items: block.items.map((it, j) => (j === i ? { ...it, label } : it)) },
                        `label${i}`,
                      )
                    }
                  />
                </div>
                <RemoveButton
                  label={`Remove ${item.label || 'link'}`}
                  onClick={() =>
                    edit.block(id, { items: block.items.filter((_, j) => j !== i) }, 'remove')
                  }
                />
              </div>
              <LinkInput
                label="Address"
                required
                value={item.href}
                onChange={(href) =>
                  edit.block(
                    id,
                    { items: block.items.map((it, j) => (j === i ? { ...it, href } : it)) },
                    `href${i}`,
                  )
                }
              />
            </div>
          ))}
          {block.items.length < EMAIL_LIMITS.menuItems && (
            <AddButton
              onClick={() =>
                edit.block(id, { items: [...block.items, { label: 'Link', href: '' }] }, 'add')
              }
            >
              Add link
            </AddButton>
          )}
          <Segmented
            label="Alignment"
            value={block.align}
            options={ALIGN_OPTIONS}
            onChange={(align) => edit.block(id, { align }, 'align')}
          />
          <ColourInput
            label="Colour"
            optional
            placeholder="Link colour"
            value={block.color}
            onChange={(color) => edit.block(id, { color }, 'color')}
          />
          <NumberInput
            label="Font size"
            unit="px"
            optional
            placeholder="14"
            value={block.fontSize}
            min={10}
            max={24}
            onChange={(fontSize) => edit.block(id, { fontSize }, 'size')}
          />
        </Section>
      );
      break;
    case 'rss':
      content = (
        <Section title="RSS posts">
          <Toggle
            label="Show the first lines of each post"
            checked={block.showSummary}
            onChange={(showSummary) => edit.block(id, { showSummary }, 'summary')}
          />
          <TextInput
            label="Button label"
            value={block.buttonLabel}
            maxLength={40}
            hint="Leave empty for no button: the title links to the post."
            onChange={(buttonLabel) => edit.block(id, { buttonLabel }, 'label')}
          />
          <ColourInput
            label="Button colour"
            value={block.buttonColor}
            onChange={(v) => v && edit.block(id, { buttonColor: v }, 'color')}
          />
          <ColourInput
            label="Button text colour"
            value={block.buttonTextColor}
            onChange={(v) => v && edit.block(id, { buttonTextColor: v }, 'textcolor')}
          />
          <p className="text-xs text-ink-500">
            How many posts, and how often, are set on the campaign.
          </p>
        </Section>
      );
      break;
    case 'html':
      content = (
        <Section title="HTML">
          <TextArea
            label="Markup"
            value={block.html}
            maxLength={EMAIL_LIMITS.htmlLength}
            rows={12}
            onChange={(html) => edit.block(id, { html }, 'html')}
          />
          <p className="text-xs text-ink-500">
            Scripts, forms, event handlers and unsupported styles are removed when the email is
            rendered. Check the preview to see the result.
          </p>
        </Section>
      );
      break;
  }

  return (
    <>
      {content}
      <Section title="Spacing">
        <BoxInput
          label="Padding"
          value={block.padding}
          onChange={(padding) => edit.block(id, { padding }, 'padding')}
        />
      </Section>
    </>
  );
}

/** Image addresses: http(s) only (the schema's rule), with a clear message. */
function ImageAddress({
  label,
  value,
  onChange,
  onPick,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  /** An image chosen from the library; defaults to using its address. */
  onPick?: (image: ImageSummary) => void;
}) {
  const { readOnly } = useStable();
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }
  const trimmed = draft.trim();
  const valid =
    trimmed === '' ||
    (/^https?:\/\//i.test(trimmed) && !/[\s"'<>`\\]/.test(trimmed) && trimmed.length <= 2000);
  return (
    <div className="flex flex-col gap-1">
      <label className="text-xs font-medium text-ink-700">
        {label}
        <input
          className={cn(
            'mt-1 h-8 w-full rounded-md border bg-white px-2 text-sm font-normal shadow-xs focus:ring-2 focus:ring-brand-100 focus:outline-none',
            valid ? 'border-ink-200 focus:border-brand-500' : 'border-danger-600',
          )}
          value={draft}
          inputMode="url"
          placeholder="https://"
          aria-invalid={!valid || undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            const v = e.target.value.trim();
            if (v === '' || (/^https?:\/\//i.test(v) && !/[\s"'<>`\\]/.test(v) && v.length <= 2000))
              onChange(v);
          }}
          onBlur={() => setDraft(value)}
        />
      </label>
      {valid ? (
        <p className="text-xs text-ink-500">
          Choose from your image library, or enter a public https:// address.
        </p>
      ) : (
        <p className="text-xs text-danger-700">Use an image address starting with https://</p>
      )}
      {!readOnly && (
        <Button size="sm" variant="secondary" onClick={() => setPicking(true)}>
          Choose from library
        </Button>
      )}
      {picking && (
        <ImagePickerDialog
          onClose={() => setPicking(false)}
          onPick={(image) => (onPick ? onPick(image) : onChange(image.url))}
        />
      )}
    </div>
  );
}

function AddButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="h-8 rounded-md border border-dashed border-ink-300 text-sm font-medium text-ink-700 hover:border-brand-400 hover:text-brand-700"
    >
      + {children}
    </button>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex size-8 items-center justify-center rounded-md text-ink-500 hover:bg-danger-50 hover:text-danger-700"
    >
      ✕
    </button>
  );
}

function ColumnPanel({ column }: { column: EmailColumn }) {
  const edit = useEdit();
  const id = column.id;
  return (
    <>
      <Section title="Column">
        <ColourInput
          label="Background"
          optional
          placeholder="None"
          value={column.backgroundColor}
          onChange={(backgroundColor) => edit.column(id, { backgroundColor }, 'bg')}
        />
        <Segmented
          label="Vertical alignment"
          value={column.verticalAlign}
          options={[
            { value: 'top', label: 'Top' },
            { value: 'middle', label: 'Middle' },
            { value: 'bottom', label: 'Bottom' },
          ]}
          onChange={(verticalAlign) => edit.column(id, { verticalAlign }, 'valign')}
        />
      </Section>
      <Section title="Spacing">
        <BoxInput
          label="Padding"
          value={column.padding}
          onChange={(padding) => edit.column(id, { padding }, 'padding')}
        />
      </Section>
    </>
  );
}

function RowPanel({ row }: { row: EmailRow }) {
  const { dispatch } = useBuilder();
  const edit = useEdit();
  const id = row.id;
  const layout = (widths: number[] | number) =>
    dispatch({
      type: 'edit',
      apply: (d) => {
        const next = setRowLayout(d, id, widths);
        return next === d &&
          (typeof widths === 'number' ? widths : widths.length) < row.columns.length
          ? { refused: 'The remaining column has no room for the blocks of the removed columns.' }
          : next;
      },
    });
  return (
    <>
      <SavedSectionPanel row={row} />
      <Section title="Section">
        <TextInput
          label="Name"
          value={row.name ?? ''}
          maxLength={60}
          placeholder="e.g. Header"
          onChange={(name) => edit.row(id, { name: name || undefined }, 'name')}
        />
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-ink-700">Columns</span>
          <div className="grid grid-cols-3 gap-1.5">
            {LAYOUTS.map((l) => (
              <button
                key={l.key}
                type="button"
                title={l.label}
                aria-label={l.label}
                onClick={() => layout(l.widths)}
                className="flex h-8 items-stretch gap-0.5 rounded border border-ink-200 p-1 hover:border-brand-400"
              >
                {(typeof l.widths === 'number'
                  ? Array<number>(l.widths).fill(100 / l.widths)
                  : l.widths
                ).map((w, i) => (
                  <span key={i} className="rounded-sm bg-ink-300" style={{ flex: w }} />
                ))}
              </button>
            ))}
          </div>
        </div>
        {row.columns.length > 1 && <ColumnWidths row={row} onApply={layout} />}
      </Section>
      <Section title="Style">
        <ColourInput
          label="Background"
          optional
          placeholder="Content background"
          value={row.backgroundColor}
          onChange={(backgroundColor) => edit.row(id, { backgroundColor }, 'bg')}
        />
        <Toggle
          label="Background spans the full email width"
          checked={row.fullWidth}
          onChange={(fullWidth) => edit.row(id, { fullWidth }, 'full')}
        />
        <BoxInput
          label="Padding"
          value={row.padding}
          onChange={(padding) => edit.row(id, { padding }, 'padding')}
        />
      </Section>
      <Section title="Responsive">
        <Toggle
          label="Stack columns on mobile"
          checked={row.stackOnMobile}
          onChange={(stackOnMobile) => edit.row(id, { stackOnMobile }, 'stack')}
          hint="Recommended for readable text on narrow screens."
        />
        <SelectInput
          label="Show on"
          value={row.visibility}
          options={[
            { value: 'all', label: 'All devices' },
            { value: 'desktop', label: 'Desktop only' },
            { value: 'mobile', label: 'Mobile only' },
          ]}
          onChange={(visibility) => edit.row(id, { visibility }, 'visibility')}
        />
        {row.visibility !== 'all' && (
          <p className="text-xs text-ink-500">
            Some email apps (notably Outlook on Windows) ignore this and show the section
            everywhere.
          </p>
        )}
      </Section>
      <ShowToSection row={row} onChange={(showIf, group) => edit.row(id, { showIf }, group)} />
    </>
  );
}

function ColumnWidths({
  row,
  onApply,
}: {
  row: EmailRow;
  onApply: (widths: number[] | number) => void;
}) {
  const current = row.columns.map((c) => c.width ?? Math.round(100 / row.columns.length));
  const [draft, setDraft] = useState(current.map(String));
  const [seen, setSeen] = useState(current.join(','));
  if (seen !== current.join(',')) {
    setSeen(current.join(','));
    setDraft(current.map(String));
  }
  const numbers = draft.map(Number);
  const valid = numbers.every((n) => Number.isInteger(n) && n >= 10 && n <= 100);
  const sum = numbers.reduce((a, b) => a + b, 0);
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-xs font-medium text-ink-700">Column widths (%)</legend>
      <div className="flex gap-1.5">
        {draft.map((w, i) => (
          <input
            key={i}
            type="number"
            min={10}
            max={100}
            aria-label={`Column ${i + 1} width`}
            className="h-8 w-full min-w-0 rounded-md border border-ink-200 px-1 text-center text-sm"
            value={w}
            onChange={(e) => {
              const next = draft.map((d, j) => (j === i ? e.target.value : d));
              setDraft(next);
              const ns = next.map(Number);
              if (
                ns.every((n) => Number.isInteger(n) && n >= 10 && n <= 100) &&
                ns.reduce((a, b) => a + b, 0) === 100
              )
                onApply(ns);
            }}
          />
        ))}
      </div>
      <p className={cn('text-xs', valid && sum === 100 ? 'text-ink-500' : 'text-danger-700')}>
        {valid
          ? sum === 100
            ? 'Widths add up to 100%.'
            : `Widths add up to ${sum}%; they must add up to 100%.`
          : 'Each column needs 10–100%.'}
      </p>
      <button
        type="button"
        className="self-start text-xs font-medium text-brand-700 hover:underline"
        onClick={() => onApply(row.columns.length)}
      >
        Make columns equal
      </button>
    </fieldset>
  );
}

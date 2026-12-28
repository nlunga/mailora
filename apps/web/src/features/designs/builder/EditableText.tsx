import {
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { isSafeHref, type Inline, type TextNode } from '@mailora/shared';
import { cn } from '../../../lib/cn';
import { FormatBar } from './FloatingBar';
import { ContentView, InlinesView, domToContent, domToInlines, domToPlain } from './rich-text';

type Props = {
  label: string;
  style?: CSSProperties;
  className?: string;
  linkColor?: string;
  readOnly?: boolean;
  mergeTags?: string[];
  /** Ctrl/Cmd+Z inside the editor: the builder's history, not the browser's. */
  onHistory?: (kind: 'undo' | 'redo') => void;
  onEscape?: () => void;
} & (
  | { mode: 'rich'; value: TextNode[]; onChange: (v: TextNode[]) => void }
  | { mode: 'inline'; value: Inline[]; onChange: (v: Inline[]) => void }
  | { mode: 'plain'; value: string; maxLength: number; onChange: (v: string) => void }
);

/**
 * Inline editing on the canvas. While focused, React keeps rendering the
 * content as it was at focus time, so the browser owns the DOM and the caret
 * is never disturbed; each input is read back into the model. On blur the
 * element is rebuilt from the model, which also normalises it.
 */
export function EditableText(props: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const [frozen, setFrozen] = useState<Props['value']>(props.value);
  const [focused, setFocused] = useState(false);
  const [generation, setGeneration] = useState(0);
  const shown = focused ? frozen : props.value;

  /** Read the DOM back into the model; unchanged content is not an edit. */
  const read = () => {
    const el = ref.current;
    if (!el) return;
    const same = (v: unknown) => JSON.stringify(v) === JSON.stringify(props.value);
    if (props.mode === 'rich') {
      const v = domToContent(el);
      if (!same(v)) props.onChange(v);
    } else if (props.mode === 'inline') {
      const v = domToInlines(el);
      if (!same(v)) props.onChange(v);
    } else {
      const v = domToPlain(el, props.maxLength);
      if (v !== props.value) props.onChange(v);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      read();
      ref.current?.blur();
      props.onHistory?.(e.shiftKey ? 'redo' : 'undo');
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      read();
      ref.current?.blur();
      props.onHistory?.('redo');
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      ref.current?.blur();
      props.onEscape?.();
      return;
    }
    if (e.key === 'Enter' && props.mode !== 'rich') e.preventDefault();
  };

  let content: ReactNode;
  if (props.mode === 'rich') {
    const v = shown as TextNode[];
    content =
      v.length === 0 ? (
        <p>
          <br />
        </p>
      ) : (
        <ContentView content={v} linkColor={props.linkColor} />
      );
  } else if (props.mode === 'inline') {
    content = <InlinesView inlines={shown as Inline[]} linkColor={props.linkColor} />;
  } else {
    content = shown as string;
  }

  if (props.readOnly) {
    return (
      <div className={props.className} style={props.style}>
        {content}
      </div>
    );
  }

  return (
    <div
      ref={wrapper}
      className="relative"
      onBlur={(e) => {
        // Focus moving between the editor and its toolbar keeps editing open.
        // The toolbar can sit elsewhere on the page, in the block's bar.
        const to = e.relatedTarget as Element | null;
        if (wrapper.current?.contains(to)) return;
        if (to?.closest('[data-block-bar] [role="toolbar"]')) return;
        read();
        setFocused(false);
        setGeneration((g) => g + 1);
      }}
    >
      {focused && props.mode === 'rich' && (
        <FormatToolbar editor={ref} mergeTags={props.mergeTags ?? []} onApplied={read} />
      )}
      {focused && props.mode === 'inline' && (
        <FormatToolbar editor={ref} mergeTags={props.mergeTags ?? []} onApplied={read} compact />
      )}
      <div
        key={generation}
        ref={ref}
        role="textbox"
        aria-label={props.label}
        aria-multiline={props.mode === 'rich'}
        contentEditable
        suppressContentEditableWarning
        spellCheck
        className={cn('cursor-text outline-none', props.className)}
        style={props.style}
        onFocus={() => {
          // Back from the toolbar: the browser still owns the text. Rendering
          // the new value over what it changed would crash.
          if (focused) return;
          setFrozen(props.value);
          setFocused(true);
        }}
        onInput={read}
        onKeyDown={onKeyDown}
        onPaste={(e) => {
          // Only plain text is pasted: formatting from other apps is not kept.
          e.preventDefault();
          const text = e.clipboardData.getData('text/plain');
          document.execCommand(
            'insertText',
            false,
            props.mode === 'rich' ? text : text.replace(/\s+/g, ' '),
          );
        }}
        onDrop={(e) => e.preventDefault()}
      >
        {content}
      </div>
    </div>
  );
}

function ToolButton({
  label,
  onPress,
  children,
}: {
  label: string;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="flex h-7 min-w-7 items-center justify-center rounded px-1 text-sm text-ink-700 hover:bg-ink-100"
      // Keep the text selection in the editor.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPress}
    >
      {children}
    </button>
  );
}

/**
 * Formatting for inline editing. Uses the browser's editing commands (still
 * the only way to format a contentEditable selection natively); the result is
 * read back through the same converter, so only supported marks survive.
 */
function FormatToolbar({
  editor,
  mergeTags,
  onApplied,
  compact,
}: {
  editor: React.RefObject<HTMLDivElement | null>;
  mergeTags: string[];
  onApplied: () => void;
  compact?: boolean;
}) {
  const [linking, setLinking] = useState(false);
  const [href, setHref] = useState('https://');
  const [error, setError] = useState<string | null>(null);
  const saved = useRef<Range | null>(null);
  const inputId = useId();

  const run = (command: string, value?: string) => {
    document.execCommand(command, false, value);
    onApplied();
  };
  const restore = () => {
    editor.current?.focus();
    const sel = window.getSelection();
    if (saved.current && sel) {
      sel.removeAllRanges();
      sel.addRange(saved.current);
    }
  };

  return (
    <FormatBar>
      <ToolButton label="Bold" onPress={() => run('bold')}>
        <strong>B</strong>
      </ToolButton>
      <ToolButton label="Italic" onPress={() => run('italic')}>
        <em>I</em>
      </ToolButton>
      <ToolButton label="Underline" onPress={() => run('underline')}>
        <u>U</u>
      </ToolButton>
      <ToolButton label="Strikethrough" onPress={() => run('strikeThrough')}>
        <s>S</s>
      </ToolButton>
      {!compact && (
        <>
          <ToolButton label="Bulleted list" onPress={() => run('insertUnorderedList')}>
            •≡
          </ToolButton>
          <ToolButton label="Numbered list" onPress={() => run('insertOrderedList')}>
            1≡
          </ToolButton>
        </>
      )}
      <ToolButton
        label="Link"
        onPress={() => {
          const sel = window.getSelection();
          saved.current = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null;
          setError(null);
          setLinking((v) => !v);
        }}
      >
        <span className="text-xs underline">Link</span>
      </ToolButton>
      <ToolButton label="Remove link" onPress={() => run('unlink')}>
        <span className="text-xs line-through">Link</span>
      </ToolButton>
      {mergeTags.length > 0 && (
        <select
          aria-label="Insert merge tag"
          className="h-7 w-28 grow rounded border border-ink-200 bg-white px-1 text-xs text-ink-700"
          value=""
          onMouseDown={() => {
            const sel = window.getSelection();
            saved.current = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null;
          }}
          onChange={(e) => {
            const tag = e.target.value;
            if (!tag) return;
            restore();
            run('insertText', `{{${tag}}}`);
          }}
        >
          <option value="">Merge tag…</option>
          {mergeTags.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      )}
      {linking && (
        <form
          // As wide as the buttons above it, never wider.
          className="flex w-0 min-w-full flex-wrap items-center gap-1 pt-1"
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            setLinking(false);
            restore();
          }}
          onSubmit={(e) => {
            e.preventDefault();
            const value = href.trim();
            if (value === '' || !isSafeHref(value)) {
              setError('Use https://…, mailto:, tel: or a merge tag');
              return;
            }
            restore();
            run('createLink', value);
            setLinking(false);
          }}
        >
          <label htmlFor={inputId} className="sr-only">
            Link address
          </label>
          <input
            id={inputId}
            autoFocus
            value={href}
            onChange={(e) => setHref(e.target.value)}
            aria-invalid={error ? true : undefined}
            className="h-7 min-w-0 flex-1 rounded border border-ink-200 px-2 text-xs"
          />
          <button
            type="submit"
            className="h-7 rounded bg-brand-600 px-2 text-xs font-medium text-white"
          >
            Apply
          </button>
          {error && <span className="w-full text-xs text-danger-700">{error}</span>}
        </form>
      )}
    </FormatBar>
  );
}

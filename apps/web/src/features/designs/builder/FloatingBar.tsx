import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../../../lib/cn';
import { useBuilder } from './context';

/** Space kept between the bar, its block and the edges of the canvas. */
const GAP = 6;

type Rect = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width'>;

/**
 * Where the bar goes, relative to its block's top left corner. Above the
 * block; below it when there is no room above; and at the top of the canvas
 * when the block is taller than the canvas. Never past the canvas's sides.
 */
export function placeBar(
  block: Rect,
  canvas: Rect,
  bar: { width: number; height: number },
  align: 'left' | 'right',
) {
  const wanted = align === 'left' ? block.left : block.right - bar.width;
  const furthest = canvas.right - GAP - bar.width;
  const x = Math.max(canvas.left + GAP, Math.min(wanted, furthest));
  let y = block.top - GAP - bar.height;
  if (y < canvas.top) {
    const below = block.bottom + GAP;
    y = below + bar.height <= canvas.bottom ? below : canvas.top + GAP;
  }
  return { x: x - block.left, y: y - block.top };
}

/**
 * Where the text being edited puts its formatting buttons. `undefined` outside
 * a block; `null` until the block's bar is on the page.
 */
const FormatSlot = createContext<HTMLElement | null | undefined>(undefined);

/**
 * Gives a block one bar for everything that can be done to it, so that its own
 * actions and the formatting of its text never lie on top of each other.
 */
export function BarHost({
  bar,
  align,
  children,
}: {
  /** The block's own actions, or false when it has no bar. */
  bar: ReactNode | false;
  align: 'left' | 'right';
  children: ReactNode;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <FormatSlot value={slot}>
      {bar && (
        <FloatingBar align={align} slotRef={setSlot}>
          {bar}
        </FloatingBar>
      )}
      {children}
    </FormatSlot>
  );
}

function FloatingBar({
  align,
  slotRef,
  children,
}: {
  align: 'left' | 'right';
  slotRef: (el: HTMLElement | null) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useBuilder(); // Any change to the email can move the block.

  const place = useCallback(() => {
    const el = ref.current;
    const block = el?.parentElement;
    const canvas = el?.closest('[data-canvas]');
    if (!el || !block || !canvas) return;
    const area = canvas.getBoundingClientRect();
    el.style.maxWidth = `${area.width - 2 * GAP}px`;
    const { x, y } = placeBar(
      block.getBoundingClientRect(),
      area,
      { width: el.offsetWidth, height: el.offsetHeight },
      align,
    );
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  }, [align]);

  useLayoutEffect(place);
  useEffect(() => {
    const el = ref.current;
    const canvas = el?.closest('[data-canvas]');
    if (!el || !canvas || typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(place);
    for (const target of [el, el.parentElement!, canvas]) sizes.observe(target);
    canvas.addEventListener('scroll', place, { passive: true });
    return () => {
      sizes.disconnect();
      canvas.removeEventListener('scroll', place);
    };
  }, [place]);

  return (
    <div
      ref={ref}
      data-block-bar
      className="absolute z-30 flex w-max flex-wrap items-center overflow-hidden rounded-lg border border-ink-200 bg-white font-sans text-xs shadow-md"
      onClick={(e) => e.stopPropagation()}
    >
      {children}
      <div ref={slotRef} className="grow empty:hidden" />
    </div>
  );
}

/** Formatting buttons: in the block's bar, or above the text where there is no block. */
export function FormatBar({ children }: { children: ReactNode }) {
  const slot = useContext(FormatSlot);
  if (slot === null) return null;
  const tools = (
    <div
      className={cn(
        'flex flex-wrap items-center gap-0.5 p-1 font-sans',
        slot === undefined &&
          'absolute bottom-full left-0 z-20 mb-1 rounded-lg border border-ink-200 bg-white shadow-md',
      )}
      role="toolbar"
      aria-label="Text formatting"
    >
      {children}
    </div>
  );
  return slot ? createPortal(tools, slot) : tools;
}

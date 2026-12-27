import { useEffect, useRef, type KeyboardEvent } from 'react';

/**
 * Keyboard of the WAI-ARIA menu button pattern (AUD-134): opening focuses the first
 * item; arrow keys, Home and End move between enabled items; Escape closes and returns
 * focus to the button; Tab closes and moves on as usual. Items are taken out
 * of the tab order (roving focus), so Tab leaves the menu for what follows it
 * instead of stepping through items that are about to disappear.
 */
export function useMenuKeyboard(open: boolean, close: () => void) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const items = () =>
    Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [],
    );
  useEffect(() => {
    if (!open) return;
    menuRef.current
      ?.querySelectorAll<HTMLElement>('[role="menuitem"]')
      .forEach((el) => (el.tabIndex = -1));
    items()[0]?.focus();
  }, [open]);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    let next: number | null = null;
    if (e.key === 'ArrowDown') next = at < 0 || at === all.length - 1 ? 0 : at + 1;
    else if (e.key === 'ArrowUp') next = at <= 0 ? all.length - 1 : at - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = all.length - 1;
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      triggerRef.current?.focus();
      return;
    } else if (e.key === 'Tab') {
      close();
      return;
    }
    if (next === null || all.length === 0) return;
    e.preventDefault();
    all[next]!.focus();
  };
  return { triggerRef, menuRef, onKeyDown };
}

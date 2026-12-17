import { useEffect, useRef, useState } from 'react';
import { Button, type ButtonProps } from './Button';

/**
 * Two-step button for destructive actions: the first press arms it (label
 * changes to `confirmLabel`), the second performs the action. Disarms after a
 * few seconds or when focus leaves.
 */
export function ConfirmButton({
  confirmLabel,
  onConfirm,
  children,
  ...rest
}: Omit<ButtonProps, 'onClick'> & { confirmLabel: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <Button
      {...rest}
      variant={armed ? 'danger' : (rest.variant ?? 'ghost')}
      aria-live="polite"
      onBlur={() => setArmed(false)}
      onClick={() => {
        if (armed) {
          clearTimeout(timer.current);
          setArmed(false);
          onConfirm();
          return;
        }
        setArmed(true);
        timer.current = setTimeout(() => setArmed(false), 4000);
      }}
    >
      {armed ? confirmLabel : children}
    </Button>
  );
}

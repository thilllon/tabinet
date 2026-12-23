import { useEffect, useState } from 'react';

/** What ends a press. A context menu can swallow the `pointerup`. */
const PRESS_ENDS = ['pointerup', 'pointercancel', 'contextmenu'] as const;

/**
 * `value` as it was when a press began, until that press is over. For a list whose rows can move
 * while the button is down: the click would miss the row that was pressed.
 */
export function useHeldWhilePressed<T>(value: T): { shown: T; onPointerDown(): void } {
  const [held, setHeld] = useState<{ value: T } | undefined>(undefined);
  useEffect(() => {
    if (held === undefined) {
      return;
    }
    // A timeout: the click comes right after `pointerup`.
    const release = () => {
      setTimeout(() => setHeld(undefined));
    };
    for (const end of PRESS_ENDS) {
      window.addEventListener(end, release);
    }
    return () => {
      for (const end of PRESS_ENDS) {
        window.removeEventListener(end, release);
      }
    };
  }, [held]);
  return {
    shown: held === undefined ? value : held.value,
    onPointerDown: () => setHeld({ value }),
  };
}

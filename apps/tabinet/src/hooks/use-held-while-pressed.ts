import { useEffect, useState } from 'react';

/** What ends a press. A context menu can swallow the `pointerup`. */
const PRESS_ENDS = ['pointerup', 'pointercancel', 'contextmenu'] as const;
/** The click of a press comes after its `pointerup`, that of a tap some milliseconds later. */
const CLICK_WAIT_MS = 50;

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
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setHeld(undefined), CLICK_WAIT_MS);
    };
    for (const end of PRESS_ENDS) {
      window.addEventListener(end, release);
    }
    return () => {
      clearTimeout(timer);
      for (const end of PRESS_ENDS) {
        window.removeEventListener(end, release);
      }
    };
  }, [held]);
  return {
    shown: held === undefined ? value : held.value,
    // A second press before the first is let go of: what is on the screen stays there.
    onPointerDown: () =>
      setHeld((current) => ({ value: current === undefined ? value : current.value })),
  };
}

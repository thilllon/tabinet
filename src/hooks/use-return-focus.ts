import { useRef } from 'react';

/**
 * For a dialog without a Radix Trigger: focus goes back to what had it when the dialog opened. When
 * that is gone by then (Delete cloud data takes its own button away), to the dialog around it.
 */
export function useReturnFocus() {
  const opener = useRef<Element | null>(null);
  const around = useRef<Element | null>(null);
  return {
    onOpenAutoFocus: () => {
      opener.current = document.activeElement;
      around.current = opener.current?.closest('[role="dialog"]') ?? null;
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      const back = opener.current?.isConnected === true ? opener.current : around.current;
      if (back instanceof HTMLElement) {
        back.focus();
      }
    },
  };
}

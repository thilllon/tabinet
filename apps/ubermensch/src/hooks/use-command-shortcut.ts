import { useEffect, useState } from 'react';

import { commandShortcut } from '@/lib/shortcuts';

/**
 * The keys Chrome reports for one command: `undefined` while reading, `null` when none is set.
 * Read again when the page comes back into view, as after choosing keys on Chrome's page.
 */
export function useCommandShortcut(name: string): string | null | undefined {
  const [shortcut, setShortcut] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const read = (): void => {
      void chrome.commands
        .getAll()
        .then((commands) => {
          if (live) {
            setShortcut(commandShortcut(commands, name) ?? null);
          }
        })
        .catch(() => {
          if (live) {
            setShortcut(null);
          }
        });
    };
    read();
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') {
        read();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [name]);
  return shortcut;
}

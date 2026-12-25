import { useEffect, useState } from 'react';

import { listTokens, msUntilNextExpiry, touchesTokens } from '@/lib/token-store';
import type { StoredToken } from '@/types';

/** The accounts signed in on this device (live tokens only), re-read when one changes or expires. */
export function useSignedInAccounts(): StoredToken[] {
  const [accounts, setAccounts] = useState<StoredToken[]>([]);

  useEffect(() => {
    let alive = true;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const read = (): void => {
      void listTokens(Date.now()).then((tokens) => {
        if (!alive) {
          return;
        }
        setAccounts(tokens);
        clearTimeout(expiry);
        const ms = msUntilNextExpiry(tokens, Date.now());
        expiry = ms === undefined ? undefined : setTimeout(read, ms);
      });
    };
    const onChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ): void => {
      if (area === 'session' && touchesTokens(changes)) {
        read();
      }
    };
    read();
    chrome.storage.onChanged.addListener(onChange);
    return () => {
      alive = false;
      clearTimeout(expiry);
      chrome.storage.onChanged.removeListener(onChange);
    };
  }, []);

  return accounts;
}

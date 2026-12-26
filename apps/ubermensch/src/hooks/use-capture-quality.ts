import { useCallback, useEffect, useState } from 'react';

import {
  CAPTURE_QUALITY_KEY,
  loadCaptureQuality,
  parseCaptureQuality,
  saveCaptureQuality,
} from '@/lib/capture-quality';
import type { CaptureQuality } from '@/types';

/** The stored default quality, following changes from other pages; `undefined` until read. */
export function useCaptureQuality(): {
  quality: CaptureQuality | undefined;
  setQuality: (choice: CaptureQuality) => Promise<boolean>;
} {
  const [quality, setLocal] = useState<CaptureQuality | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void loadCaptureQuality()
      .catch(() => parseCaptureQuality(undefined))
      .then((stored) => {
        if (live) {
          setLocal(stored);
        }
      });
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const change = changes[CAPTURE_QUALITY_KEY];
      if (area === 'sync' && change !== undefined) {
        setLocal(parseCaptureQuality(change.newValue));
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => {
      live = false;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, []);

  const setQuality = useCallback(async (choice: CaptureQuality) => {
    try {
      await saveCaptureQuality(choice);
      setLocal(choice); // not before: what is shown is what the next screenshot opens in
      return true;
    } catch {
      return false;
    }
  }, []);

  return { quality, setQuality };
}

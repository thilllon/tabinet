import { useEffect, useState } from 'react';

import { deleteCapture, getCapture } from '@/lib/capture-store';
import type { CaptureRecord } from '@/types';

/**
 * The capture this preview shows: `undefined` while reading, `null` when it is gone. The stored
 * copy is deleted when the tab is closed, reloaded or navigated away (`pagehide`); what this page
 * already read stays usable until then.
 */
export function useCaptureRecord(id: string): CaptureRecord | null | undefined {
  const [record, setRecord] = useState<CaptureRecord | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void getCapture(id)
      .catch(() => undefined)
      .then((found) => {
        if (live) {
          setRecord(found ?? null);
        }
      });
    const onHide = (): void => {
      void deleteCapture(id).catch(() => undefined);
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      live = false;
      window.removeEventListener('pagehide', onHide);
    };
  }, [id]);
  return record;
}

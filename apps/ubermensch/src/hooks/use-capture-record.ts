import { useEffect, useState } from 'react';

import { takeCapture } from '@/lib/capture-store';
import type { CaptureRecord } from '@/types';

/**
 * One take per capture id and page: the worker hands a capture over once, so a second read
 * (React's development double effect, a remount) must reuse the first rather than find nothing.
 */
const taken = new Map<string, Promise<CaptureRecord | undefined>>();

function takeOnce(id: string): Promise<CaptureRecord | undefined> {
  let pending = taken.get(id);
  if (pending === undefined) {
    pending = takeCapture(id).catch(() => undefined);
    taken.set(id, pending);
  }
  return pending;
}

/**
 * The capture this preview shows: `undefined` while reading, `null` when it is gone. The worker
 * forgets it as it hands it over, so it lives in this page's memory only: a reload, a navigation
 * away or closing the tab leaves nothing behind, and a reload shows that it is gone.
 */
export function useCaptureRecord(id: string): CaptureRecord | null | undefined {
  const [record, setRecord] = useState<CaptureRecord | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void takeOnce(id).then((found) => {
      if (live) {
        setRecord(found ?? null);
      }
    });
    return () => {
      live = false;
    };
  }, [id]);
  return record;
}

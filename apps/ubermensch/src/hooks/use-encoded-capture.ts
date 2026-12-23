import { useEffect, useRef, useState } from 'react';

import { encodeCapture } from '@/lib/capture-encode';
import type { CaptureQuality, CaptureRecord } from '@/types';

export interface EncodedCapture {
  /** Every image in the chosen quality, once converted. */
  files: Blob[] | undefined;
  converting: boolean;
  failed: boolean;
}

/**
 * The capture's images in `quality`, converted from the stored PNGs on first use and kept per
 * quality, so going back to an earlier choice is instant.
 */
export function useEncodedCapture(
  record: CaptureRecord | null | undefined,
  quality: CaptureQuality | undefined,
): EncodedCapture {
  const cache = useRef(new Map<CaptureQuality, Blob[]>());
  const [state, setState] = useState<EncodedCapture>({
    files: undefined,
    converting: false,
    failed: false,
  });

  useEffect(() => {
    if (record === null || record === undefined || quality === undefined) {
      setState({ files: undefined, converting: false, failed: false });
      return undefined;
    }
    const cached = cache.current.get(quality);
    if (cached !== undefined) {
      setState({ files: cached, converting: false, failed: false });
      return undefined;
    }
    let live = true;
    setState({ files: undefined, converting: true, failed: false });
    void (async () => {
      try {
        const files: Blob[] = [];
        for (const part of record.parts) {
          files.push(await encodeCapture(part, quality));
        }
        cache.current.set(quality, files);
        if (live) {
          setState({ files, converting: false, failed: false });
        }
      } catch (err) {
        console.error('Übermensch: converting the screenshot failed', err);
        if (live) {
          setState({ files: undefined, converting: false, failed: true });
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [record, quality]);

  return state;
}

import { useEffect, useRef, useState } from 'react';

import { encodeCapture } from '@/lib/capture-encode';
import type { CaptureQuality, CaptureRecord } from '@/types';

const NOTHING = { files: undefined, converting: false, failed: false };
const CONVERTING = { files: undefined, converting: true, failed: false };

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
  const [state, setState] = useState<EncodedCapture & { quality?: CaptureQuality }>(NOTHING);

  useEffect(() => {
    if (record === null || record === undefined || quality === undefined) {
      return undefined;
    }
    const cached = cache.current.get(quality);
    if (cached !== undefined) {
      setState({ quality, files: cached, converting: false, failed: false });
      return undefined;
    }
    let live = true;
    setState({ quality, ...CONVERTING });
    void (async () => {
      try {
        const files: Blob[] = [];
        for (const part of record.parts) {
          files.push(await encodeCapture(part, quality));
        }
        cache.current.set(quality, files);
        if (live) {
          setState({ quality, files, converting: false, failed: false });
        }
      } catch (err) {
        console.error('Übermensch: converting the screenshot failed', err);
        if (live) {
          setState({ quality, files: undefined, converting: false, failed: true });
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [record, quality]);

  if (record === null || record === undefined || quality === undefined) {
    return NOTHING;
  }
  // Until the effect has run, the state still holds the images of the quality before.
  return state.quality === quality ? state : CONVERTING;
}

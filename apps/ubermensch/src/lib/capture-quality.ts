import { POLICY } from '@/constants';
import type { MessageKey } from '@/lib/i18n';
import type { CaptureQuality } from '@/types';

/** The choices, in the order the menus show them (best first). */
export const CAPTURE_QUALITIES: readonly CaptureQuality[] = [
  'png',
  'jpeg-high',
  'jpeg-medium',
  'jpeg-low',
];

/** The `chrome.storage.sync` key of the default quality the preview starts with. */
export const CAPTURE_QUALITY_KEY = 'captureQuality';

export interface QualityFormat {
  mime: 'image/png' | 'image/jpeg';
  extension: 'png' | 'jpg';
  /** The JPEG quality, 0 to 1; none for PNG. */
  quality?: number;
}

export function qualityFormat(choice: CaptureQuality): QualityFormat {
  switch (choice) {
    case 'png':
      return { mime: 'image/png', extension: 'png' };
    case 'jpeg-high':
      return { mime: 'image/jpeg', extension: 'jpg', quality: POLICY.capture.jpegQuality.high };
    case 'jpeg-medium':
      return { mime: 'image/jpeg', extension: 'jpg', quality: POLICY.capture.jpegQuality.medium };
    case 'jpeg-low':
      return { mime: 'image/jpeg', extension: 'jpg', quality: POLICY.capture.jpegQuality.low };
  }
}

const LABEL_KEYS: Record<CaptureQuality, MessageKey> = {
  png: 'qualityPng',
  'jpeg-high': 'qualityJpegHigh',
  'jpeg-medium': 'qualityJpegMedium',
  'jpeg-low': 'qualityJpegLow',
};

/** The message that names a choice in the menus. */
export function qualityLabelKey(choice: CaptureQuality): MessageKey {
  return LABEL_KEYS[choice];
}

export function isCaptureQuality(value: unknown): value is CaptureQuality {
  return typeof value === 'string' && (CAPTURE_QUALITIES as readonly string[]).includes(value);
}

/** A stored value read back: anything unknown is the default. */
export function parseCaptureQuality(value: unknown): CaptureQuality {
  return isCaptureQuality(value) ? value : POLICY.capture.defaultQuality;
}

export async function loadCaptureQuality(): Promise<CaptureQuality> {
  const stored = await chrome.storage.sync.get(CAPTURE_QUALITY_KEY);
  return parseCaptureQuality(stored[CAPTURE_QUALITY_KEY]);
}

export async function saveCaptureQuality(choice: CaptureQuality): Promise<void> {
  await chrome.storage.sync.set({ [CAPTURE_QUALITY_KEY]: choice });
}

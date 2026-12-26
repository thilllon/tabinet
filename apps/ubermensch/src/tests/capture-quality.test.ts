import { describe, expect, it } from 'vitest';

import {
  CAPTURE_QUALITIES,
  CAPTURE_QUALITY_KEY,
  loadCaptureQuality,
  parseCaptureQuality,
  qualityFormat,
  qualityLabelKey,
  saveCaptureQuality,
} from '@/lib/capture-quality';
import { t } from '@/lib/i18n';

import { getChromeFake } from './setup';

describe('capture qualities', () => {
  it('offers PNG first, then JPEG from high to low', () => {
    expect(CAPTURE_QUALITIES).toEqual(['png', 'jpeg-high', 'jpeg-medium', 'jpeg-low']);
    expect(CAPTURE_QUALITIES.map((choice) => t(qualityLabelKey(choice)))).toEqual([
      'PNG (lossless)',
      'JPEG, high quality',
      'JPEG, medium quality',
      'JPEG, low quality',
    ]);
  });

  it('maps each choice to a format, JPEG qualities falling', () => {
    expect(qualityFormat('png')).toEqual({ mime: 'image/png', extension: 'png' });
    const jpeg = (['jpeg-high', 'jpeg-medium', 'jpeg-low'] as const).map(qualityFormat);
    expect(jpeg.every((format) => format.mime === 'image/jpeg' && format.extension === 'jpg')).toBe(
      true,
    );
    expect(jpeg.map((format) => format.quality)).toEqual([0.92, 0.8, 0.6]);
  });

  it('reads anything unknown as PNG', () => {
    expect(parseCaptureQuality('jpeg-low')).toBe('jpeg-low');
    expect(parseCaptureQuality('webp')).toBe('png');
    expect(parseCaptureQuality(undefined)).toBe('png');
    expect(parseCaptureQuality(3)).toBe('png');
  });

  it('keeps the default in sync storage', async () => {
    expect(await loadCaptureQuality()).toBe('png');
    await saveCaptureQuality('jpeg-medium');
    expect(getChromeFake().state.sync.get(CAPTURE_QUALITY_KEY)).toBe('jpeg-medium');
    expect(await loadCaptureQuality()).toBe('jpeg-medium');
  });
});

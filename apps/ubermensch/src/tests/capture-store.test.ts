import { describe, expect, it } from 'vitest';

import { dataUrlToBlob } from '@/lib/capture-stitch';
import { isCaptureRecord, isExpiredCapture } from '@/lib/capture-store';

const RECORD = {
  id: 'a',
  title: 'T',
  url: 'https://example.com/',
  capturedAt: 1,
  width: 100,
  parts: [new Blob(['x'])],
  heights: [50],
  truncated: false,
};

describe('stored captures', () => {
  it('accepts a whole record and nothing less', () => {
    expect(isCaptureRecord(RECORD)).toBe(true);
    expect(isCaptureRecord({ ...RECORD, parts: [] })).toBe(false);
    expect(isCaptureRecord({ ...RECORD, heights: [50, 60] })).toBe(false);
    expect(isCaptureRecord({ ...RECORD, parts: ['x'] })).toBe(false);
    expect(isCaptureRecord({ ...RECORD, id: 1 })).toBe(false);
    expect(isCaptureRecord(null)).toBe(false);
  });

  it('expires what is older than the cutoff, or has no valid time', () => {
    expect(isExpiredCapture(99, 100)).toBe(true);
    expect(isExpiredCapture(100, 100)).toBe(false);
    expect(isExpiredCapture(Number.NaN, 100)).toBe(true);
  });
});

describe('dataUrlToBlob', () => {
  it('decodes base64 and plain data URLs with their type', async () => {
    const png = dataUrlToBlob('data:image/png;base64,iVBORw0KGgo=');
    expect(png.type).toBe('image/png');
    expect([...new Uint8Array(await png.arrayBuffer())]).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    expect(await dataUrlToBlob('data:text/plain,a%20b').text()).toBe('a b');
  });

  it('refuses anything else', () => {
    expect(() => dataUrlToBlob('https://example.com/x.png')).toThrow();
  });
});

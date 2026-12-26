import { describe, expect, it, vi } from 'vitest';

import { dataUrlToBlob } from '@/lib/capture-stitch';
import {
  dropCapture,
  dropWhenClosed,
  handOverCapture,
  holdCapture,
  isCaptureRecord,
  takeCapture,
} from '@/lib/capture-store';
import { isCaptureRequest } from '@/lib/messages';

import { getChromeFake } from './setup';

const RECORD = {
  id: 'a',
  title: 'T',
  url: 'https://example.com/',
  capturedAt: 1,
  width: 100,
  parts: [new Blob(['x'])],
  heights: [50],
  isCut: false,
};

/** The worker's side of the question, as src/service-worker.ts answers it. */
function answerAsWorker(): void {
  getChromeFake().state.answer = (message) =>
    isCaptureRequest(message) && handOverCapture(message.id);
}

describe('handing a capture over', () => {
  it('gives the images to the preview that asks, once, and keeps nothing', async () => {
    answerAsWorker();
    holdCapture({ ...RECORD, id: 'first', parts: [new Blob(['image'], { type: 'image/png' })] });
    const taken = await takeCapture('first');
    expect(taken).toMatchObject({ id: 'first', title: 'T', heights: [50] });
    expect(await taken?.parts[0]?.text()).toBe('image');
    // A reload asks again.
    expect(await takeCapture('first')).toBeUndefined();
  });

  it('answers at once that a capture is gone: another id, or one no preview was opened for', async () => {
    answerAsWorker();
    holdCapture({ ...RECORD, id: 'second' });
    expect(await takeCapture('other')).toBeUndefined();
    dropCapture('second');
    expect(await takeCapture('second')).toBeUndefined();
  });
});

describe('a preview that is closed before it asked', () => {
  const PREVIEW = 1001;
  const openPreview = (): void => {
    getChromeFake().state.tabs = [{ id: PREVIEW, url: 'chrome-extension://test/capture.html' }];
  };

  it('leaves nothing held, and another closed tab changes nothing', async () => {
    answerAsWorker();
    openPreview();
    holdCapture({ ...RECORD, id: 'third' });
    await dropWhenClosed('third', PREVIEW);
    getChromeFake().fire.tabRemoved(5);
    expect(await takeCapture('third')).toMatchObject({ id: 'third' });

    holdCapture({ ...RECORD, id: 'fourth' });
    await dropWhenClosed('fourth', PREVIEW);
    getChromeFake().fire.tabRemoved(PREVIEW);
    expect(await takeCapture('fourth')).toBeUndefined();
  });

  it('is noticed too when it was closed right away', async () => {
    answerAsWorker();
    holdCapture({ ...RECORD, id: 'fifth' });
    await dropWhenClosed('fifth', PREVIEW);
    expect(await takeCapture('fifth')).toBeUndefined();
  });

  it('is not listened for any longer than that', async () => {
    answerAsWorker();
    openPreview();
    const { onRemoved } = getChromeFake().chrome.tabs;
    const added = vi.spyOn(onRemoved, 'addListener');
    const removed = vi.spyOn(onRemoved, 'removeListener');
    holdCapture({ ...RECORD, id: 'sixth' });
    await dropWhenClosed('sixth', PREVIEW);
    await takeCapture('sixth');
    expect(removed.mock.calls).toEqual(added.mock.calls);
    // It asked before the tab was even known.
    await dropWhenClosed('sixth', PREVIEW);
    expect(added).toHaveBeenCalledOnce();
  });
});

describe('isCaptureRecord', () => {
  it('accepts a whole record and nothing less', () => {
    expect(isCaptureRecord(RECORD)).toBe(true);
    expect(isCaptureRecord({ ...RECORD, parts: [] })).toBe(false);
    expect(isCaptureRecord({ ...RECORD, heights: [50, 60] })).toBe(false);
    expect(isCaptureRecord({ ...RECORD, parts: ['x'] })).toBe(false);
    expect(isCaptureRecord({ ...RECORD, id: 1 })).toBe(false);
    expect(isCaptureRecord({ ...RECORD, isCut: true })).toBe(true);
    expect(isCaptureRecord({ ...RECORD, isCut: undefined })).toBe(false);
    expect(isCaptureRecord(null)).toBe(false);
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

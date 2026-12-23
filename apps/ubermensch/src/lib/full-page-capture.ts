import { showCaptureProgress } from '@/lib/capture-badge';
import { capturePageStep, type PageStep } from '@/lib/capture-page';
import { CaptureError, runCapture } from '@/lib/capture-run';
import { createCanvasStitcher, decodeScreenshot } from '@/lib/capture-stitch';
import { deleteCapture, putCapture } from '@/lib/capture-store';
import type { CaptureRecord } from '@/types';

/** The preview page of one capture. */
export function previewUrl(id: string): string {
  return chrome.runtime.getURL(`capture.html#${encodeURIComponent(id)}`);
}

/**
 * Captures the whole page of `tab` (the tab a command or menu click came from, which `activeTab`
 * opens to us), keeps it in IndexedDB and opens the preview in a new tab next to it. Throws a
 * `CaptureError` with the reason the person is shown.
 */
export async function captureFullPage(tab: chrome.tabs.Tab): Promise<void> {
  const tabId = tab.id;
  const windowId = tab.windowId;
  if (tabId === undefined) {
    throw new CaptureError('failed', 'no tab id');
  }

  const result = await runCapture<ImageBitmap>({
    inPage: async (step: PageStep, arg = 0) => {
      const [first] = await chrome.scripting.executeScript({
        target: { tabId },
        func: capturePageStep,
        args: [step, arg],
      });
      if (first === undefined) {
        throw new Error('no result from the page');
      }
      return first.result;
    },
    stillVisible: async () => {
      try {
        const now = await chrome.tabs.get(tabId);
        return now.active && now.windowId === windowId;
      } catch {
        return false;
      }
    },
    screenshot: () => chrome.tabs.captureVisibleTab(windowId, { format: 'png' }),
    decode: decodeScreenshot,
    release: (image) => {
      image.close();
    },
    stitcher: createCanvasStitcher,
    wait: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
    now: () => performance.now(),
    progress: (done, total) => {
      void showCaptureProgress(tabId, done, total).catch(() => undefined);
    },
  });

  const id = crypto.randomUUID();
  const record: CaptureRecord = {
    id,
    title: tab.title ?? result.title,
    url: tab.url ?? result.url,
    capturedAt: Date.now(),
    width: result.width,
    parts: result.parts,
    heights: result.heights,
    truncated: result.truncated,
  };
  await putCapture(record);
  // The headless check (scripts/qa-capture.ts) measures the images here, since the preview takes
  // the stored copy away as it opens. Only a `vite build --mode e2e` build keeps this.
  if (import.meta.env.MODE === 'e2e') {
    Reflect.set(globalThis, '__ubermenschE2eLast', record);
  }
  try {
    await chrome.tabs.create({
      url: previewUrl(id),
      windowId,
      index: tab.index + 1,
      openerTabId: tabId,
      active: true,
    });
  } catch (err) {
    // No preview will ever take this capture (the window closed, say), so it goes now rather than
    // waiting for the next sweep.
    await deleteCapture(id).catch(() => undefined);
    throw err;
  }
}

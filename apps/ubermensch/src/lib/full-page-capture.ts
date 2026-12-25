import { POLICY } from '@/constants';
import { showCaptureProgress } from '@/lib/capture-badge';
import { capturePageStep } from '@/lib/capture-page';
import { CaptureError, runCapture } from '@/lib/capture-run';
import { createCanvasStitcher, decodeScreenshot } from '@/lib/capture-stitch';
import { dropCapture, holdCapture } from '@/lib/capture-store';
import type { CaptureRecord } from '@/types';

/** The preview page of one capture. */
export function previewUrl(id: string): string {
  return chrome.runtime.getURL(`capture.html#${encodeURIComponent(id)}`);
}

/**
 * Captures the whole page of `tab` (the tab a command or menu click came from, which `activeTab`
 * opens to us) and opens the preview, which takes the images, in a new tab next to it. Throws a
 * `CaptureError` with the reason the person is shown.
 */
export async function captureFullPage(tab: chrome.tabs.Tab): Promise<void> {
  const tabId = tab.id;
  const windowId = tab.windowId;
  if (tabId === undefined) {
    throw new CaptureError('failed', 'no tab id');
  }

  const { lateMs, abandonedMs } = POLICY.capture;
  const result = await runCapture<ImageBitmap>({
    inPage: async (step, target = { screen: 0, top: 0, seam: 0 }) => {
      const [first] = await chrome.scripting.executeScript({
        target: { tabId },
        // Without waiting for a page that is still loading, perhaps for ever.
        injectImmediately: true,
        func: capturePageStep,
        args: [step, target, { lateMs, abandonedMs }],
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
    cutAfter: result.cutAfter,
  };
  holdCapture(record);
  // The headless check (scripts/qa-capture.ts) measures the images here, since the preview takes
  // them away as it opens. Only a `vite build --mode e2e` build keeps this.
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
  } catch {
    try {
      // The tab was closed, or its window, while the last image was made: Chrome then refuses a
      // tab next to it, but the capture is whole.
      await chrome.tabs.create({ url: previewUrl(id), active: true });
    } catch (err) {
      dropCapture(id); // no preview will ever ask for it
      throw err;
    }
  }
}

import { CAPTURE_STEP_KEY, POLICY, WHOLE_WINDOW } from '@/constants';
import { showCaptureProgress } from '@/lib/capture-badge';
import type { PageStep, PageTarget } from '@/lib/capture-page';
import { CaptureError, runCapture } from '@/lib/capture-run';
import { createCanvasStitcher, decodeScreenshot } from '@/lib/capture-stitch';
import { dropCapture, dropWhenClosed, holdCapture } from '@/lib/capture-store';
import type { CaptureRecord } from '@/types';

// Vite rewrites this into the built file's path, a self-contained script (see capture-script.ts).
import captureScriptFile from '../capture-script.ts?iife';

/** Calls what src/capture-script.ts left in the page. Serialized into it, so self-contained. */
function callPageStep(key: string, step: PageStep, target: PageTarget): unknown {
  const run: unknown = Reflect.get(globalThis, key);
  if (typeof run !== 'function') {
    throw new Error('another document'); // Chrome hands this over as an empty result
  }
  return run(step, target);
}

type Claims = chrome.scripting.InjectionResult<unknown>[];

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** The frame with the most to scroll, the page itself unless another has more: see `PageStep`. */
function frameOf(claims: Claims): number {
  let largest = 0;
  let found = 0;
  for (const { frameId, result } of claims) {
    if (typeof result === 'number' && result > largest) {
      largest = result;
      found = frameId;
    }
  }
  return found;
}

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

  type Frames = { allFrames: true } | { frameIds: number[] };
  /** Runs a step in every frame the extension may look into, or in one of them. */
  const runStep = (step: PageStep, target: PageTarget, frames: Frames): Promise<Claims> =>
    chrome.scripting.executeScript({
      target: { tabId, ...frames },
      injectImmediately: true,
      func: callPageStep,
      args: [CAPTURE_STEP_KEY, step, target],
    });
  /** Puts the script into these frames, and asks what they have to scroll. */
  const claimsOf = async (target: PageTarget, frames: Frames): Promise<Claims> => {
    await chrome.scripting.executeScript({
      target: { tabId, ...frames },
      // Without waiting for a page that is still loading, perhaps for ever.
      injectImmediately: true,
      files: [captureScriptFile],
    });
    return runStep('claim', target, frames);
  };
  /**
   * The page itself as a rule. Its frames are asked only when it has nothing to scroll, and not for
   * long: Chrome answers once all of them have, and one may never get its content.
   */
  const findFrame = async (target: PageTarget): Promise<number> => {
    const own = await claimsOf(target, { frameIds: [0] });
    if (own[0]?.result === WHOLE_WINDOW) {
      return 0;
    }
    const all = claimsOf(target, { allFrames: true });
    return frameOf(await Promise.race([all, wait(POLICY.capture.lateMs).then(() => own)]));
  };
  let frameId = 0;

  const result = await runCapture<ImageBitmap>({
    inPage: async (step, target = { screen: 0, top: 0, seam: 0 }) => {
      if (step === 'prepare') {
        frameId = await findFrame(target);
      }
      const [first] = await runStep(step, target, { frameIds: [frameId] });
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
    wait,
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
    isCut: result.isCut,
  };
  holdCapture(record);
  // The headless check (scripts/qa-capture.ts) measures the images here, since the preview takes
  // them away as it opens. Only a `vite build --mode e2e` build keeps this.
  if (import.meta.env.MODE === 'e2e') {
    Reflect.set(globalThis, '__ubermenschE2eLast', record);
  }
  const url = previewUrl(id);
  try {
    const preview = await chrome.tabs
      .create({ url, windowId, index: tab.index + 1, openerTabId: tabId, active: true })
      // The tab was closed, or its window, while the last image was made: Chrome then refuses a
      // tab next to it, but the capture is whole.
      .catch(() => chrome.tabs.create({ url, active: true }));
    if (preview.id !== undefined) {
      await dropWhenClosed(id, preview.id);
    }
  } catch (err) {
    dropCapture(id); // no preview will ever ask for it
    throw err;
  }
}

import { POLICY } from '@/constants';
import type { PageStep, PrepareResult } from '@/lib/capture-page';
import {
  type CapturePlan,
  type DeviceLayout,
  deviceLayout,
  frameSlices,
  lastPartOf,
  planFrames,
  type Slice,
} from '@/lib/capture-plan';
import type { CaptureFailure } from '@/types';

/** A screenshot decoded far enough to read its size and draw it. */
export interface Frame {
  width: number;
  height: number;
}

/** Puts screenshots together into the output images, which `finish` returns as PNGs. */
export interface Stitcher<F extends Frame> {
  draw(frame: F, slices: Slice[]): void;
  /** Every image up to `part` is complete and can be encoded and let go. */
  complete(part: number): Promise<void>;
  finish(): Promise<Blob[]>;
}

/** Everything a capture touches outside itself, so the order of the steps can be tested. */
export interface CaptureDeps<F extends Frame> {
  inPage(step: PageStep, arg?: number): Promise<unknown>;
  /** Whether the captured tab is still the visible one in its window. */
  stillVisible(): Promise<boolean>;
  /** `chrome.tabs.captureVisibleTab` of the window, as a PNG data URL. */
  screenshot(): Promise<string>;
  decode(dataUrl: string): Promise<F>;
  release(frame: F): void;
  stitcher(layout: DeviceLayout): Stitcher<F>;
  wait(ms: number): Promise<void>;
  now(): number;
  progress(done: number, total: number): void;
}

export interface CaptureResult {
  parts: Blob[];
  width: number;
  heights: number[];
  truncated: boolean;
  /** The page's address and title as the page itself reported them. */
  url: string;
  title: string;
}

/** A failure the person is told about, with its reason. */
export class CaptureError extends Error {
  readonly reason: CaptureFailure;
  constructor(reason: CaptureFailure, message: string = reason) {
    super(message);
    this.name = 'CaptureError';
    this.reason = reason;
  }
}

function isMetrics(value: unknown): value is PrepareResult {
  return (
    typeof value === 'object' && value !== null && typeof Reflect.get(value, 'ok') === 'boolean'
  );
}

/** Chrome's wording when screenshots come faster than it allows. */
function isRateLimited(err: unknown): boolean {
  return err instanceof Error && err.message.includes('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND');
}

/**
 * Captures the whole page: measure, then viewport by viewport from the top, hiding fixed and
 * sticky elements after the first, each screenshot at least `POLICY.capture.frameIntervalMs`
 * after the one before. The page is always restored (styles and scroll position), also when a
 * step fails.
 */
export async function runCapture<F extends Frame>(deps: CaptureDeps<F>): Promise<CaptureResult> {
  let measured: unknown;
  try {
    // A capture a crash cut short may have left its changes: put them back first.
    await deps.inPage('restore');
    measured = await deps.inPage('prepare');
  } catch (err) {
    // Chrome refused the script: an error page, or a page closed to extensions.
    throw new CaptureError('restricted', err instanceof Error ? err.message : 'no access');
  }
  if (!isMetrics(measured)) {
    throw new CaptureError('failed', 'the page did not answer');
  }
  if (!measured.ok) {
    throw new CaptureError(measured.reason);
  }

  let stitcher: Stitcher<F> | undefined;
  let layout: DeviceLayout | undefined;
  const plan: CapturePlan = planFrames(
    measured.scrollHeight,
    measured.viewHeight,
    POLICY.capture.maxFrames,
  );
  let lastShot = Number.NEGATIVE_INFINITY;
  try {
    const view = {
      left: measured.viewLeft,
      top: measured.viewTop,
      width: measured.viewWidth,
      height: measured.viewHeight,
    };
    for (const [index, frame] of plan.frames.entries()) {
      if (index === 1) {
        await deps.inPage('hide');
      }
      const scrolled = await deps.inPage('scroll', frame.scrollTop);
      const scrolledTo = typeof scrolled === 'number' ? scrolled : frame.scrollTop;

      const gap = lastShot + POLICY.capture.frameIntervalMs - deps.now();
      if (gap > 0) {
        await deps.wait(gap);
      }
      if (!(await deps.stillVisible())) {
        throw new CaptureError('interrupted', 'the tab is no longer visible');
      }
      let dataUrl: string;
      try {
        lastShot = deps.now();
        dataUrl = await deps.screenshot();
      } catch (err) {
        if (!isRateLimited(err)) {
          throw err;
        }
        await deps.wait(POLICY.capture.frameIntervalMs * 2);
        lastShot = deps.now();
        dataUrl = await deps.screenshot();
      }

      const image = await deps.decode(dataUrl);
      try {
        if (layout === undefined) {
          // The real scale, from the screenshot itself: the ratio Chrome reports can be rounded.
          const scale = image.width / Math.max(1, measured.innerWidth);
          layout = deviceLayout(plan, view, scale, {
            maxSide: POLICY.capture.maxCanvasSide,
            maxArea: POLICY.capture.maxCanvasArea,
          });
          stitcher = deps.stitcher(layout);
        }
        stitcher?.draw(image, frameSlices(frame, scrolledTo, layout, image.height));
      } finally {
        deps.release(image);
      }
      await stitcher?.complete(lastPartOf(frame, layout) - 1);
      deps.progress(index + 1, plan.frames.length);
    }
  } finally {
    try {
      await deps.inPage('restore');
    } catch (err) {
      // The tab was closed or navigated: nothing is left to restore.
      console.error(
        'Übermensch: restoring the page failed',
        err instanceof Error ? err.message : err,
      );
    }
  }

  if (stitcher === undefined || layout === undefined) {
    throw new CaptureError('failed', 'nothing was captured');
  }
  const parts = await stitcher.finish();
  return {
    parts,
    width: layout.width,
    heights: layout.parts.map((part) => part.height),
    truncated: plan.truncated,
    url: typeof measured.url === 'string' ? measured.url : '',
    title: typeof measured.title === 'string' ? measured.title : '',
  };
}

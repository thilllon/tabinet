import { POLICY } from '@/constants';
import type {
  PageMetrics,
  PageStep,
  PageTarget,
  PageView,
  PrepareResult,
} from '@/lib/capture-page';
import {
  type DeviceLayout,
  deviceLayout,
  type FramePlan,
  frameSlices,
  lastPartOf,
  nextFrame,
  partHeights,
  scaleOf,
  shownFrame,
  type Slice,
  toDevice,
} from '@/lib/capture-plan';
import type { CaptureFailure } from '@/types';

/** A screenshot decoded far enough to read its size and draw it. */
export interface Frame {
  width: number;
  height: number;
}

/** Puts screenshots together into the output images, which `finish` returns as PNGs. */
export interface Stitcher<F extends Frame> {
  /** `rows` is how tall the whole output will be, as far as the page tells by now. */
  draw(frame: F, slices: Slice[], rows: number): void;
  /** Every image up to `part` is complete and can be encoded and let go. */
  complete(part: number): Promise<void>;
  /** The images of an output that turned out `rows` tall. */
  finish(rows: number): Promise<Blob[]>;
}

/** Everything a capture touches outside itself, so the order of the steps can be tested. */
export interface CaptureDeps<F extends Frame> {
  inPage(step: PageStep, target?: PageTarget): Promise<unknown>;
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
  /** Set when the page goes on below: how many screens of it were captured. */
  cutAfter: number | undefined;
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

function fieldType(value: unknown, field: string): string {
  return typeof value === 'object' && value !== null ? typeof Reflect.get(value, field) : 'none';
}

function isPrepareResult(value: unknown): value is PrepareResult {
  return fieldType(value, 'ok') === 'boolean';
}

/** Chrome turns an error inside an injected function into an empty result, not into an error. */
function isView(value: unknown): value is PageView {
  return fieldType(value, 'scrollTop') === 'number' && fieldType(value, 'windowState') === 'string';
}

/** Chrome's wording when screenshots come faster than it allows. */
function isRateLimited(err: unknown): boolean {
  return err instanceof Error && err.message.includes('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND');
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function preparePage(deps: Pick<CaptureDeps<Frame>, 'inPage'>): Promise<PageMetrics> {
  let measured: unknown;
  try {
    // A capture that was cut short may have left its changes: put them back first.
    await deps.inPage('restore');
    measured = await deps.inPage('prepare');
  } catch (err) {
    // Chrome refused the script: an error page, or a page closed to extensions.
    throw new CaptureError('restricted', messageOf(err));
  }
  if (!isPrepareResult(measured)) {
    throw new CaptureError('failed', 'the page did not answer');
  }
  if (!measured.ok) {
    throw new CaptureError(measured.reason);
  }
  return measured;
}

interface Shots<F extends Frame> {
  stitcher: Stitcher<F>;
  layout: DeviceLayout;
  /** How tall the output is, in device pixels. */
  rows: number;
  cutAfter: number | undefined;
}

/** Screen by screen from the top, each planned from what the one before showed. */
async function shootPage<F extends Frame>(
  deps: CaptureDeps<F>,
  page: PageMetrics,
): Promise<Shots<F>> {
  const { frameIntervalMs, settleMs, maxFrames, maxGrowths } = POLICY.capture;
  let { view } = page;
  let output: Pick<Shots<F>, 'stitcher' | 'layout'> | undefined;
  let size: Frame | undefined;
  let lastShot = Number.NEGATIVE_INFINITY;

  /** A step that fails or brings no answer now means that the prepared page is gone. */
  const stepInPage = async (step: PageStep, target: PageTarget): Promise<PageView> => {
    const seen = await deps.inPage(step, target).catch((err: unknown) => {
      throw new CaptureError('interrupted', messageOf(err));
    });
    if (!isView(seen)) {
      throw new CaptureError('interrupted', 'another page is in the tab');
    }
    if (seen.windowState !== page.view.windowState) {
      throw new CaptureError('interrupted', 'the window or its zoom changed');
    }
    return seen;
  };
  const requireVisible = async (): Promise<void> => {
    if (!(await deps.stillVisible())) {
      throw new CaptureError('interrupted', 'the tab is no longer visible');
    }
  };
  const screenshot = async (): Promise<string> => {
    for (let retried = false; ; retried = true) {
      await requireVisible();
      lastShot = deps.now();
      try {
        const dataUrl = await deps.screenshot();
        await requireVisible(); // else it may show the tab that was switched to meanwhile
        return dataUrl;
      } catch (err) {
        await requireVisible(); // the reason, when Chrome refused another tab
        if (retried || !isRateLimited(err)) {
          throw err;
        }
      }
      await deps.wait(frameIntervalMs * 2);
    }
  };

  /** The page's rows above this one are in the output, where they are `offset` rows higher. */
  let captured = 0;
  let offset = 0;
  let rows = 0;
  let growths = 0;
  let cutAfter: number | undefined;
  for (let screen = 0; ; screen += 1) {
    const planned: FramePlan | undefined = nextFrame(captured, view.scrollHeight, view.height);
    if (planned === undefined) {
      break;
    }
    if (screen === maxFrames || growths > maxGrowths) {
      cutAfter = screen;
      break;
    }
    const target = { screen, top: planned.scrollTop, seam: captured };
    await stepInPage('scroll', target);
    await deps.wait(Math.max(settleMs, lastShot + frameIntervalMs - deps.now()));
    const seen = await stepInPage('ready', target);

    captured += seen.moved;
    offset += seen.moved;
    const frame = shownFrame(captured, seen);
    // A feed brings new elements once its end is near, often before that is in the window. Pictures
    // that make the page taller when they get their size are there from the start.
    const end = view.scrollHeight + seen.moved;
    const isNear = end < seen.scrollTop + seen.height * 2;
    if (isNear && seen.scrollHeight > end + 1 && seen.elements > view.elements) {
      growths += 1;
    }
    view = seen;
    if (frame === undefined) {
      // Shorter than it was, so all of it is taken; or it does not let itself be scrolled on.
      cutAfter = captured < view.scrollHeight ? screen : undefined;
      break;
    }

    const image = await deps.decode(await screenshot());
    try {
      size ??= { width: image.width, height: image.height };
      if (image.width !== size.width || image.height !== size.height) {
        throw new CaptureError('interrupted', 'the window changed its size');
      }
      if (output === undefined) {
        const scale = scaleOf(image.width, page.innerWidth, page.devicePixelRatio);
        const layout = deviceLayout(view, scale, image.width, {
          maxSide: POLICY.capture.maxCanvasSide,
          maxArea: POLICY.capture.maxCanvasArea,
        });
        output = { layout, stitcher: deps.stitcher(layout) };
      }
      const { layout, stitcher } = output;
      const slices = frameSlices(frame, view, offset, layout, image.height);
      stitcher.draw(image, slices, toDevice(view.scrollHeight - offset, layout.scale));
      const last = slices.at(-1);
      if (last !== undefined) {
        rows = last.part * layout.partHeight + last.destY + last.height;
      }
    } finally {
      deps.release(image);
    }
    captured = frame.end;
    const { layout, stitcher } = output;
    await stitcher.complete(lastPartOf(rows, layout) - 1);
    deps.progress(captured - offset, view.scrollHeight - offset);
  }

  if (output === undefined) {
    throw new CaptureError('failed', 'nothing was captured');
  }
  return { ...output, rows, cutAfter };
}

/**
 * Captures the whole page: measure, then screen by screen from the top. Each screen is scrolled
 * to, given time to load and fade in what it shows, and scrolled to once more right before its
 * screenshot, at least `POLICY.capture.frameIntervalMs` after the one before. The page is always
 * put back (styles and scroll position), also when a step fails.
 */
export async function runCapture<F extends Frame>(deps: CaptureDeps<F>): Promise<CaptureResult> {
  const page = await preparePage(deps);
  let shots: Shots<F> | undefined;
  let failure: unknown;
  try {
    shots = await shootPage(deps, page);
  } catch (err) {
    failure = err;
  }
  const restored = await deps.inPage('restore').catch((err: unknown) => {
    // The tab was closed or shows another site: nothing is left to restore.
    console.error('Übermensch: restoring the page failed', messageOf(err));
    return false;
  });
  if (shots === undefined) {
    throw failure;
  }
  if (restored !== true) {
    // Another document took the page's place, perhaps already in the last screenshots.
    throw new CaptureError('interrupted', 'the page was replaced');
  }
  const { stitcher, layout, rows, cutAfter } = shots;
  return {
    parts: await stitcher.finish(rows),
    width: layout.width,
    heights: partHeights(rows, layout),
    cutAfter,
    url: page.url,
    title: page.title,
  };
}

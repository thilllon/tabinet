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
  hasGrown,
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
  progress(done: number, total: number): void;
}

export interface CaptureResult {
  parts: Blob[];
  width: number;
  heights: number[];
  /** The page goes on below, or did when it was last seen whole. */
  isCut: boolean;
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
  isCut: boolean;
}

/** One screen: what the page said about it, and the screenshot that agrees with that. */
interface Shot {
  seen: PageView;
  taken: { frame: FramePlan; dataUrl: string } | undefined;
}

/** Screen by screen from the top, each planned from what the one before showed. */
async function shootPage<F extends Frame>(
  deps: CaptureDeps<F>,
  page: PageMetrics,
): Promise<Shots<F>> {
  const { frameIntervalMs, settleMs, maxFrames, maxGrowths, maxTries } = POLICY.capture;
  let { view } = page;
  let output: Pick<Shots<F>, 'stitcher' | 'layout'> | undefined;
  let size: Frame | undefined;

  /** A step that fails or brings no answer now means that the prepared page is gone. */
  const stepInPage = async (
    step: 'scroll' | 'ready' | 'check',
    target: PageTarget,
  ): Promise<PageView> => {
    const seen = await deps.inPage(step, target).catch((err: unknown) => {
      throw new CaptureError('interrupted', messageOf(err));
    });
    if (!isView(seen)) {
      throw new CaptureError('interrupted', 'the page is gone, or out of sight');
    }
    if (seen.windowState !== page.view.windowState) {
      throw new CaptureError('interrupted', 'the window or its zoom changed');
    }
    if (seen.replaced) {
      throw new CaptureError('interrupted', 'the app shows another page');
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

  /**
   * Whether the page got shorter than what is captured of it, or than its window, while more than a
   * window was still to come: a dialog that opened locks it, or an app draws its list anew.
   */
  const hasCollapsed = (seen: PageView): boolean =>
    view.scrollHeight - captured > seen.height &&
    (captured + seen.moved > seen.scrollHeight + 1 ||
      (captured > 0 && seen.scrollHeight <= seen.height + 1));

  /**
   * Takes the screen once it has settled, and again as long as the page is not where it should be,
   * or was moved under the screenshot: the person scrolls, or a script does. One that has collapsed
   * gets as long to come back. Nothing is taken when it never held still, or when it has ended by
   * now, so that all of it is there already.
   */
  const shoot = async (target: PageTarget): Promise<Shot> => {
    for (let tries = 1; ; tries += 1) {
      await deps.wait(tries === 1 ? settleMs : frameIntervalMs);
      const seen = await stepInPage('ready', target);
      const frame = shownFrame(captured + seen.moved, seen);
      const isCollapsed = hasCollapsed(seen);
      if (frame !== undefined && (!isCollapsed || tries === maxTries)) {
        const dataUrl = await screenshot();
        const after = await stepInPage('check', target);
        const isInPlace = after.scrollTop === seen.scrollTop;
        // The last one of the page by then, but more has come below it since.
        const isOutgrown = frame.last && after.scrollHeight > seen.scrollHeight + 1;
        const hasMoved = after.moved !== seen.moved || after.movedBelow !== 0 || isOutgrown;
        // Content that moves all the time is taken as it comes in the end.
        if (isInPlace && (!hasMoved || tries === maxTries)) {
          return { seen, taken: { frame, dataUrl } };
        }
      }
      const isOver = captured + seen.moved >= seen.scrollHeight && !isCollapsed;
      if (tries === maxTries || isOver) {
        return { seen, taken: undefined };
      }
    }
  };

  let rows = 0;
  let growths = 0;
  let isCut = false;
  for (let screen = 0; ; screen += 1) {
    const planned: FramePlan | undefined = nextFrame(captured, view.scrollHeight, view.height);
    if (planned === undefined) {
      break;
    }
    if (screen === maxFrames || growths > maxGrowths) {
      isCut = true;
      break;
    }
    const target = { screen, top: planned.scrollTop, seam: captured };
    await stepInPage('scroll', target);
    const { seen, taken } = await shoot(target);
    isCut ||= hasCollapsed(seen);
    captured += seen.moved;
    offset += seen.moved;
    growths += hasGrown(view, seen) ? 1 : 0;
    view = seen;
    if (taken === undefined) {
      isCut ||= captured < view.scrollHeight;
      break;
    }

    const { frame } = taken;
    const image = await deps.decode(taken.dataUrl);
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
    throw isCut
      ? new CaptureError('interrupted', 'the page did not hold still')
      : new CaptureError('failed', 'nothing was captured');
  }
  return { ...output, rows, isCut };
}

/**
 * Captures the whole page: measure, then screen by screen from the top. Each screen is scrolled
 * to, given time to load and fade in what it shows, scrolled to once more right before its
 * screenshot and looked at right after it. The page is always put back (styles and scroll
 * position), also when a step fails.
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
  const { stitcher, layout, rows, isCut } = shots;
  return {
    parts: await stitcher.finish(rows),
    width: layout.width,
    heights: partHeights(rows, layout),
    isCut,
    url: page.url,
    title: page.title,
  };
}

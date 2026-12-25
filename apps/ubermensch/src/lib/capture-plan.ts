import type { PageView } from '@/lib/capture-page';

/**
 * Pure planning of a full-page screenshot: where to scroll next, which rows of each screenshot go
 * where in the output, and how the output is split into images a canvas can hold. Page
 * coordinates are CSS pixels; output and screenshot rows are device pixels.
 */

/** One screen to capture: the page is at `scrollTop`, keep its rows [start, end). */
export interface FramePlan {
  scrollTop: number;
  start: number;
  end: number;
}

/**
 * CSS pixels a frame keeps clear of the screenshot's top and bottom edge. At a fractional scale
 * (125 %, say) a viewport is not a whole number of device rows, so the rows a frame keeps can
 * round to one more than the screenshot has; with this margin the frame is cut from rows the
 * screenshot really shows, and the next one starts exactly where it ended.
 */
const EDGE_MARGIN = 2;

/** The height a screen counts with, and the margin: one too small for it to matter goes without. */
function measure(viewHeight: number): { view: number; margin: number } {
  const view = Math.max(1, Math.floor(viewHeight));
  return { view, margin: view > EDGE_MARGIN * 4 ? EDGE_MARGIN : 0 };
}

/**
 * The next screen of a page `scrollHeight` tall whose rows above `captured` are taken already;
 * `undefined` when none is left. The first scrolls to 0, the others to the margin above their own
 * start, and the last to the bottom (it cannot scroll further), each keeping only the rows below
 * the one before, so the overlap is cropped rather than repeated. Planned one at a time, because
 * a page grows and shrinks while it is scrolled.
 */
export function nextFrame(
  captured: number,
  scrollHeight: number,
  viewHeight: number,
): FramePlan | undefined {
  const height = Math.floor(scrollHeight);
  if (captured >= height) {
    return undefined;
  }
  const { view, margin } = measure(viewHeight);
  return {
    scrollTop: Math.max(0, Math.min(captured - margin, height - view)),
    start: captured,
    end: height <= view ? height : Math.min(captured + view - margin * 2, height),
  };
}

/**
 * That screen as the page shows it now. One that grew at its end since it was planned shows less
 * than it could, and the rest is left to the next screen. `undefined` when nothing new is on it.
 */
export function shownFrame(
  captured: number,
  seen: Pick<PageView, 'scrollTop' | 'scrollHeight' | 'height'>,
): FramePlan | undefined {
  const frame = nextFrame(captured, seen.scrollHeight, seen.height);
  if (frame === undefined) {
    return undefined;
  }
  const { view, margin } = measure(seen.height);
  const bottom = seen.scrollTop + view;
  // A page's height is a whole number, its scroll position need not be: allow for the difference.
  const end = frame.end <= bottom + 1 ? frame.end : bottom - margin;
  return end > captured ? { scrollTop: seen.scrollTop, start: captured, end } : undefined;
}

export interface DeviceLayout {
  /** Device pixels per CSS pixel, measured from the first screenshot. */
  scale: number;
  /** Output width, and the first screenshot column it is cut from. */
  width: number;
  sourceX: number;
  /** How tall one output image may get; the page's rows go into as many as they need. */
  partHeight: number;
}

export interface CanvasLimits {
  maxSide: number;
  maxArea: number;
}

/** Chrome reports positions as 32-bit numbers: 2986.3999 for 2986.4, which is row 3733 at 125 %. */
const IMPRECISION = 0.02;

/**
 * The row (or column) a CSS coordinate lands on in device pixels: rounded down, as Chrome sizes a
 * screenshot (a 614 px viewport at 125 % is 767 rows, not 768).
 */
export function toDevice(css: number, scale: number): number {
  return Math.floor(css * scale + IMPRECISION);
}

/**
 * The output geometry once the first screenshot told the real scale. Each image is at most
 * `maxSide` tall and `maxArea` in pixels; the width is the scrolling area's, scrollbar excluded.
 */
export function deviceLayout(
  view: Pick<PageView, 'left' | 'width'>,
  scale: number,
  limits: CanvasLimits,
): DeviceLayout {
  const width = Math.max(1, Math.min(limits.maxSide, toDevice(view.width, scale)));
  return {
    scale,
    width,
    sourceX: toDevice(view.left, scale),
    partHeight: Math.max(1, Math.min(limits.maxSide, Math.floor(limits.maxArea / width))),
  };
}

/** The height of each output image when the whole output is `rows` tall. */
export function partHeights(rows: number, layout: DeviceLayout): number[] {
  const heights: number[] = [];
  for (let top = 0; top < rows; top += layout.partHeight) {
    heights.push(Math.min(layout.partHeight, rows - top));
  }
  return heights;
}

/** Copy `height` rows from screenshot row `sourceY` to row `destY` of image `part`. */
export interface Slice {
  part: number;
  sourceY: number;
  destY: number;
  height: number;
}

/** Rounding can push a frame a row or two past the visible area; up to this much is shifted back. */
const ROUNDING_SLACK = 2;

/**
 * The copies that put one screenshot in place. `offset` is how much further down a row is on the
 * page than in the output: content that moved while it was captured goes where it was seen first.
 * Rows the screenshot does not show are left out (a gap) rather than filled with wrong content.
 */
export function frameSlices(
  frame: FramePlan,
  view: Pick<PageView, 'top' | 'height'>,
  offset: number,
  layout: DeviceLayout,
  imageHeight: number,
): Slice[] {
  const { scale, partHeight } = layout;
  const visibleTop = toDevice(view.top, scale);
  // Rounded up: an area that ends within a row (a scaled app) shows its last row there.
  const visibleBottom = Math.min(
    imageHeight,
    Math.ceil((view.top + view.height) * scale - IMPRECISION),
  );
  let outStart = toDevice(frame.start - offset, scale);
  let outEnd = toDevice(frame.end - offset, scale);
  let sourceY = visibleTop + toDevice(frame.start, scale) - toDevice(frame.scrollTop, scale);

  const over = sourceY + (outEnd - outStart) - visibleBottom;
  if (over > 0 && over <= ROUNDING_SLACK && sourceY - over >= visibleTop) {
    sourceY -= over;
  }
  const under = visibleTop - sourceY;
  if (
    under > 0 &&
    under <= ROUNDING_SLACK &&
    sourceY + under + (outEnd - outStart) <= visibleBottom
  ) {
    sourceY += under;
  }
  if (sourceY < visibleTop) {
    outStart += visibleTop - sourceY;
    sourceY = visibleTop;
  }
  if (sourceY + (outEnd - outStart) > visibleBottom) {
    outEnd = outStart + Math.max(0, visibleBottom - sourceY);
  }

  const slices: Slice[] = [];
  let from = outStart;
  while (from < outEnd) {
    const part = Math.floor(from / partHeight);
    const to = Math.min(outEnd, (part + 1) * partHeight);
    slices.push({
      part,
      sourceY: sourceY + (from - outStart),
      destY: from - part * partHeight,
      height: to - from,
    });
    from = to;
  }
  return slices;
}

/** The output image that row `rows` - 1 is in, so every image before it is complete. */
export function lastPartOf(rows: number, layout: DeviceLayout): number {
  return Math.floor(Math.max(0, rows - 1) / layout.partHeight);
}

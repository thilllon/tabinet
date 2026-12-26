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
  /** Its window is at the bottom of the page, so everything it shows below `start` is kept. */
  last: boolean;
}

/**
 * CSS pixels a frame keeps clear of the screenshot's top and bottom edge. Page coordinates are
 * rounded, so without it a frame could want a row or two more than its screenshot has. A row and a
 * half at 25 %, the smallest zoom Chrome has, which is as much as the rounding can add up to.
 */
const EDGE_MARGIN = 6;

/** CSS pixels by which a page's height can miss its real end: Chrome gives it in whole ones. */
const ROUNDING = 1.5;

/** One screen's margin: a window too small for it to matter goes without. */
function marginOf(viewHeight: number): number {
  return viewHeight > EDGE_MARGIN * 4 ? EDGE_MARGIN : 0;
}

/**
 * The next screen of a page `scrollHeight` tall whose rows above `captured` are taken already;
 * `undefined` when none is left. The first scrolls to 0, the others to the margin above their own
 * start, and the last to the bottom, each keeping only the rows below the one before, so the
 * overlap is cropped rather than repeated. All but the last leave the lower quarter of the window
 * to the next one: many a page fades a block in only once it is some way into the window. Planned
 * one at a time, because a page grows and shrinks while it is scrolled.
 */
export function nextFrame(
  captured: number,
  scrollHeight: number,
  viewHeight: number,
): FramePlan | undefined {
  if (captured >= scrollHeight) {
    return undefined;
  }
  const view = Math.max(1, viewHeight);
  const margin = marginOf(view);
  const bottom = Math.max(0, scrollHeight - view);
  const scrollTop = Math.max(0, captured - margin);
  if (scrollTop < bottom) {
    const kept = view - margin * 2 - Math.floor(view / 4);
    return { scrollTop, start: captured, end: captured + kept, last: false };
  }
  // A pixel further than the bottom: Chrome stops at the real one, which rounded heights can miss.
  return {
    scrollTop: bottom === 0 ? 0 : bottom + 1,
    start: captured,
    end: scrollHeight,
    last: true,
  };
}

/**
 * That screen as the page shows it now. One that grew at its end since it was planned shows less
 * than it could, and the rest is left to the next screen. `undefined` when nothing new is on it,
 * or when the page is further down, so that rows would be missing above it.
 */
export function shownFrame(
  captured: number,
  seen: Pick<PageView, 'scrollTop' | 'scrollHeight' | 'height'>,
): FramePlan | undefined {
  const planned = nextFrame(captured, seen.scrollHeight, seen.height);
  if (planned === undefined || seen.scrollTop > captured + ROUNDING) {
    return undefined;
  }
  const bottom = seen.scrollTop + seen.height;
  const last = planned.last && planned.end <= bottom + ROUNDING;
  const end = last ? planned.end : Math.min(planned.end, bottom - marginOf(seen.height));
  return end > captured ? { scrollTop: seen.scrollTop, start: captured, end, last } : undefined;
}

/**
 * Whether the page got longer at its end since it was `before`: a feed that loads more as its end
 * comes near, often before that is in the window. It brings new elements, or grows by more than its
 * pictures do when it takes out the old ones as it goes. Pictures that make the page taller when
 * they get their size are there from the start.
 */
export function hasGrown(
  before: Pick<PageView, 'scrollHeight' | 'elements' | 'pictures'>,
  seen: Pick<PageView, 'scrollTop' | 'scrollHeight' | 'height' | 'moved' | 'elements' | 'pictures'>,
): boolean {
  const end = before.scrollHeight + seen.moved;
  const grown = seen.scrollHeight - end;
  if (grown <= 1 || end >= seen.scrollTop + seen.height * 2) {
    return false;
  }
  const byPictures = Math.max(0, seen.pictures - before.pictures);
  return seen.elements > before.elements || grown - byPictures >= seen.height;
}

export interface DeviceLayout {
  /** Device pixels per CSS pixel. */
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

/** The device row a CSS coordinate of the page (or of the output) is in. */
export function toDevice(css: number, scale: number): number {
  return Math.floor(css * scale);
}

/**
 * Where in a screenshot Chrome draws the edge of a box: at the nearest device pixel. It lays out in
 * 64ths of one, but tells the page 32-bit numbers, so that 33.5 comes back as 33.49999.
 */
function toEdge(css: number, scale: number): number {
  return Math.round(css * scale + 1 / 128);
}

/**
 * Device pixels per CSS pixel: what the page says, as long as the screenshot agrees. Its width over
 * the window's is only nearly that, because the window's is rounded (667 for 666.7 at 150 %), and
 * on a long page "nearly" costs a row at every other seam.
 */
export function scaleOf(imageWidth: number, innerWidth: number, devicePixelRatio: number): number {
  return Math.abs(imageWidth / devicePixelRatio - innerWidth) <= 1
    ? devicePixelRatio
    : imageWidth / Math.max(1, innerWidth);
}

/**
 * The output geometry, once there is a screenshot. Each image is at most `maxSide` tall and
 * `maxArea` in pixels; the width is the scrolling area's, scrollbar excluded.
 */
export function deviceLayout(
  view: Pick<PageView, 'left' | 'width'>,
  scale: number,
  imageWidth: number,
  limits: CanvasLimits,
): DeviceLayout {
  const sourceX = toEdge(view.left, scale);
  const right = Math.min(imageWidth, toEdge(view.left + view.width, scale));
  const width = Math.max(1, Math.min(limits.maxSide, right - sourceX));
  return {
    scale,
    width,
    sourceX,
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
  const visibleTop = toEdge(view.top, scale);
  const visibleBottom = Math.min(imageHeight, toEdge(view.top + view.height, scale));
  // How much further down a row is in the screenshot than in the output. Rounded this once: Chrome
  // scrolls by whole device pixels, and only an app that is drawn smaller is between two.
  const down = visibleTop - Math.round((frame.scrollTop - offset) * scale);
  const start = Math.max(toDevice(frame.start - offset, scale), visibleTop - down);
  const end = Math.min(
    frame.last ? Infinity : toDevice(frame.end - offset, scale),
    visibleBottom - down,
  );

  const slices: Slice[] = [];
  let from = start;
  while (from < end) {
    const part = Math.floor(from / partHeight);
    const to = Math.min(end, (part + 1) * partHeight);
    slices.push({
      part,
      sourceY: from + down,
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

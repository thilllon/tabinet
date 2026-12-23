/**
 * Pure planning of a full-page screenshot: which scroll positions to capture, which rows of each
 * captured viewport go where in the output, and how the output is split into images a canvas can
 * hold. Page coordinates are CSS pixels; output and screenshot rows are device pixels.
 */

/** One viewport to capture: scroll there, keep page rows [start, end). */
export interface FramePlan {
  scrollTop: number;
  start: number;
  end: number;
}

export interface CapturePlan {
  frames: FramePlan[];
  /** The captured height of the page, in CSS pixels. */
  height: number;
  /** True when the page is taller than `maxFrames` viewports and only its top was planned. */
  truncated: boolean;
}

/**
 * Viewport by viewport from the top. Every frame but the last scrolls to its own start; the last
 * scrolls to the bottom (it cannot scroll further) and keeps only the rows below the previous
 * frame, so the overlap is cropped rather than repeated.
 */
export function planFrames(
  scrollHeight: number,
  viewHeight: number,
  maxFrames: number,
): CapturePlan {
  const view = Math.max(1, Math.floor(viewHeight));
  const full = Math.max(0, Math.floor(scrollHeight));
  const height = Math.min(full, view * Math.max(1, Math.floor(maxFrames)));
  if (height <= view) {
    return { frames: [{ scrollTop: 0, start: 0, end: height }], height, truncated: false };
  }
  const maxScroll = height - view;
  const frames: FramePlan[] = [];
  for (let start = 0; start < height; start += view) {
    frames.push({
      scrollTop: Math.min(start, maxScroll),
      start,
      end: Math.min(start + view, height),
    });
  }
  return { frames, height, truncated: full > height };
}

/** Where the scrolling area sits in the viewport, in CSS pixels (its scrollbar left out). */
export interface ViewRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** One output image: rows [top, top + height) of the whole stitched page. */
export interface PartPlan {
  top: number;
  height: number;
}

export interface DeviceLayout {
  /** Device pixels per CSS pixel, measured from the first screenshot. */
  scale: number;
  /** Output width, and the first screenshot column it is cut from. */
  width: number;
  sourceX: number;
  /** The rows of each screenshot that show the scrolling area. */
  viewTop: number;
  viewBottom: number;
  /** The whole stitched height, and the images it is split into. */
  height: number;
  parts: PartPlan[];
}

export interface CanvasLimits {
  maxSide: number;
  maxArea: number;
}

/** The row (or column) a CSS coordinate lands on in device pixels. */
export function toDevice(css: number, scale: number): number {
  return Math.round(css * scale);
}

/**
 * The output geometry once the first screenshot told the real scale. Each image is at most
 * `maxSide` tall and `maxArea` in pixels; the width is the scrolling area's, scrollbar excluded.
 */
export function deviceLayout(
  plan: CapturePlan,
  view: ViewRect,
  scale: number,
  limits: CanvasLimits,
): DeviceLayout {
  const width = Math.max(1, Math.min(limits.maxSide, toDevice(view.width, scale)));
  const height = toDevice(plan.height, scale);
  const partHeight = Math.max(1, Math.min(limits.maxSide, Math.floor(limits.maxArea / width)));
  const parts: PartPlan[] = [];
  for (let top = 0; top < height; top += partHeight) {
    parts.push({ top, height: Math.min(partHeight, height - top) });
  }
  return {
    scale,
    width,
    sourceX: toDevice(view.left, scale),
    viewTop: toDevice(view.top, scale),
    viewBottom: toDevice(view.top + view.height, scale),
    height,
    parts,
  };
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
 * The copies that put one screenshot in place. `scrolledTo` is where the page really scrolled,
 * which a page may round or refuse; rows the screenshot does not show are left out (a gap) rather
 * than filled with the wrong content.
 */
export function frameSlices(
  frame: FramePlan,
  scrolledTo: number,
  layout: DeviceLayout,
  imageHeight: number,
): Slice[] {
  let outStart = toDevice(frame.start, layout.scale);
  let outEnd = toDevice(frame.end, layout.scale);
  let sourceY = layout.viewTop + outStart - toDevice(scrolledTo, layout.scale);
  const visibleTop = layout.viewTop;
  const visibleBottom = Math.min(imageHeight, layout.viewBottom);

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
  layout.parts.forEach((part, index) => {
    const from = Math.max(outStart, part.top);
    const to = Math.min(outEnd, part.top + part.height);
    if (to > from) {
      slices.push({
        part: index,
        sourceY: sourceY + (from - outStart),
        destY: from - part.top,
        height: to - from,
      });
    }
  });
  return slices;
}

/** The last output image a frame writes to, so every image before it is complete. */
export function lastPartOf(frame: FramePlan, layout: DeviceLayout): number {
  const end = toDevice(frame.end, layout.scale);
  const index = layout.parts.findIndex((part) => part.top + part.height >= end);
  return index === -1 ? layout.parts.length - 1 : index;
}

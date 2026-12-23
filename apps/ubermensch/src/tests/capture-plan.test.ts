import { describe, expect, it } from 'vitest';

import {
  type CapturePlan,
  deviceLayout,
  frameSlices,
  lastPartOf,
  planFrames,
  type ViewRect,
} from '@/lib/capture-plan';

const LIMITS = { maxSide: 16384, maxArea: 8192 * 8192 };
const VIEW: ViewRect = { left: 0, top: 0, width: 1000, height: 600 };

/** Every output row is written exactly once, in order, across all frames. */
function coverage(plan: CapturePlan, view: ViewRect, scale: number, imageHeight: number) {
  const layout = deviceLayout(plan, view, scale, LIMITS);
  const rows = Array.from({ length: layout.height }, () => 0);
  for (const frame of plan.frames) {
    for (const slice of frameSlices(frame, frame.scrollTop, layout, imageHeight)) {
      const top = layout.parts[slice.part]?.top ?? 0;
      for (let row = 0; row < slice.height; row += 1) {
        rows[top + slice.destY + row] = (rows[top + slice.destY + row] ?? 0) + 1;
      }
      expect(slice.sourceY).toBeGreaterThanOrEqual(0);
      expect(slice.sourceY + slice.height).toBeLessThanOrEqual(imageHeight);
    }
  }
  return { layout, rows };
}

describe('planFrames', () => {
  it('a page shorter than the viewport is one frame of its own height', () => {
    expect(planFrames(300, 600, 100)).toEqual({
      frames: [{ scrollTop: 0, start: 0, end: 300 }],
      height: 300,
      truncated: false,
    });
  });

  it('a page of exactly one viewport is one frame', () => {
    expect(planFrames(600, 600, 100).frames).toEqual([{ scrollTop: 0, start: 0, end: 600 }]);
  });

  it('a page one row taller takes a second frame scrolled to the bottom, keeping one row', () => {
    expect(planFrames(601, 600, 100).frames).toEqual([
      { scrollTop: 0, start: 0, end: 600 },
      { scrollTop: 1, start: 600, end: 601 },
    ]);
  });

  it('a height that is not a multiple of the viewport ends on a bottom-aligned partial frame', () => {
    const plan = planFrames(1500, 600, 100);
    expect(plan.frames).toEqual([
      { scrollTop: 0, start: 0, end: 600 },
      { scrollTop: 600, start: 600, end: 1200 },
      { scrollTop: 900, start: 1200, end: 1500 },
    ]);
    expect(plan.height).toBe(1500);
  });

  it('an exact multiple needs no overlap', () => {
    expect(planFrames(1800, 600, 100).frames.map((frame) => frame.scrollTop)).toEqual([
      0, 600, 1200,
    ]);
  });

  it('stops at maxFrames viewports and says so', () => {
    const plan = planFrames(100_000, 600, 3);
    expect(plan.height).toBe(1800);
    expect(plan.truncated).toBe(true);
    expect(plan.frames).toHaveLength(3);
    expect(plan.frames.at(-1)).toEqual({ scrollTop: 1200, start: 1200, end: 1800 });
  });

  it('survives nonsense sizes', () => {
    expect(planFrames(0, 600, 100).frames).toEqual([{ scrollTop: 0, start: 0, end: 0 }]);
    expect(planFrames(10, 0, 100).frames.length).toBe(10);
  });
});

describe('deviceLayout and frameSlices', () => {
  for (const scale of [1, 2, 1.25, 1.5, 3]) {
    it(`covers every row exactly once at scale ${scale}`, () => {
      for (const height of [1, 599, 600, 601, 1234, 2999, 5000]) {
        const plan = planFrames(height, VIEW.height, 100);
        const imageHeight = Math.round(VIEW.height * scale);
        const { layout, rows } = coverage(plan, VIEW, scale, imageHeight);
        expect(layout.height).toBe(Math.round(height * scale));
        expect(rows.every((count) => count === 1)).toBe(true);
      }
    });
  }

  it('keeps the scrollbar out: the width is the scrolling area, from its left edge', () => {
    const layout = deviceLayout(planFrames(1000, 600, 100), { ...VIEW, width: 985 }, 2, LIMITS);
    expect(layout.width).toBe(1970);
    expect(layout.sourceX).toBe(0);
  });

  it('cuts an inner scrolling area out of the viewport', () => {
    const view = { left: 200, top: 64, width: 700, height: 500 };
    const plan = planFrames(1200, 500, 100);
    const layout = deviceLayout(plan, view, 1, LIMITS);
    expect(layout.sourceX).toBe(200);
    expect(frameSlices(plan.frames[0]!, 0, layout, 800)).toEqual([
      { part: 0, sourceY: 64, destY: 0, height: 500 },
    ]);
    // The last frame keeps its lower 200 rows, from 64 + 300 down.
    expect(frameSlices(plan.frames[2]!, 700, layout, 800)).toEqual([
      { part: 0, sourceY: 364, destY: 1000, height: 200 },
    ]);
  });

  it('splits at maxSide, a frame on the boundary writing into both images', () => {
    const limits = { maxSide: 1000, maxArea: 10_000_000 };
    const plan = planFrames(2500, 600, 100);
    const layout = deviceLayout(plan, VIEW, 1, limits);
    expect(layout.parts).toEqual([
      { top: 0, height: 1000 },
      { top: 1000, height: 1000 },
      { top: 2000, height: 500 },
    ]);
    expect(frameSlices(plan.frames[1]!, 600, layout, 600)).toEqual([
      { part: 0, sourceY: 0, destY: 600, height: 400 },
      { part: 1, sourceY: 400, destY: 0, height: 200 },
    ]);
    expect(lastPartOf(plan.frames[0]!, layout)).toBe(0);
    expect(lastPartOf(plan.frames[1]!, layout)).toBe(1);
    expect(lastPartOf(plan.frames[4]!, layout)).toBe(2);
  });

  it('splits by area for a wide page', () => {
    const layout = deviceLayout(planFrames(5000, 600, 100), { ...VIEW, width: 2000 }, 2, {
      maxSide: 16384,
      maxArea: 4000 * 2000,
    });
    expect(layout.width).toBe(4000);
    expect(layout.parts.map((part) => part.height)).toEqual([2000, 2000, 2000, 2000, 2000]);
  });

  it('an image boundary exactly at a frame end leaves nothing for the next image', () => {
    const layout = deviceLayout(planFrames(1200, 600, 100), VIEW, 1, {
      maxSide: 600,
      maxArea: 10_000_000,
    });
    const plan = planFrames(1200, 600, 100);
    expect(frameSlices(plan.frames[0]!, 0, layout, 600)).toEqual([
      { part: 0, sourceY: 0, destY: 0, height: 600 },
    ]);
    expect(lastPartOf(plan.frames[0]!, layout)).toBe(0);
  });

  it('covers every row when the screenshot is a row taller than the rounded viewport', () => {
    const plan = planFrames(1201, 601, 100);
    const { layout, rows } = coverage(plan, { ...VIEW, height: 601 }, 1.25, 752);
    expect(rows.length).toBe(layout.height);
    expect(rows.every((count) => count === 1)).toBe(true);
  });

  it('never reads past a screenshot a row shorter than the rounded viewport', () => {
    const plan = planFrames(1201, 601, 100);
    const layout = deviceLayout(plan, { ...VIEW, height: 601 }, 1.25, LIMITS);
    const imageHeight = Math.round(601 * 1.25) - 1;
    for (const frame of plan.frames) {
      for (const slice of frameSlices(frame, frame.scrollTop, layout, imageHeight)) {
        expect(slice.sourceY + slice.height).toBeLessThanOrEqual(imageHeight);
      }
    }
    const rows = plan.frames.flatMap((frame) =>
      frameSlices(frame, frame.scrollTop, layout, imageHeight),
    );
    // At most the one row the screenshot lacks is missing.
    expect(rows.reduce((sum, slice) => sum + slice.height, 0)).toBeGreaterThanOrEqual(
      layout.height - 1,
    );
  });

  it('leaves a gap rather than wrong rows when the page did not scroll as asked', () => {
    const plan = planFrames(1500, 600, 100);
    const layout = deviceLayout(plan, VIEW, 1, LIMITS);
    // Asked for 600, stayed at 0: rows 600..1199 are not on screen.
    expect(frameSlices(plan.frames[1]!, 0, layout, 600)).toEqual([]);
    // Stopped at 500: rows 600..1099 are, the rest is not.
    expect(frameSlices(plan.frames[1]!, 500, layout, 600)).toEqual([
      { part: 0, sourceY: 100, destY: 600, height: 500 },
    ]);
  });
});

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

  it('a page one row taller takes a second frame scrolled to the bottom', () => {
    expect(planFrames(601, 600, 100).frames).toEqual([
      { scrollTop: 0, start: 0, end: 596 },
      { scrollTop: 1, start: 596, end: 601 },
    ]);
  });

  it('keeps 2 px clear of both screenshot edges, the last frame aligned to the bottom', () => {
    const plan = planFrames(1500, 600, 100);
    expect(plan.frames).toEqual([
      { scrollTop: 0, start: 0, end: 596 },
      { scrollTop: 594, start: 596, end: 1192 },
      { scrollTop: 900, start: 1192, end: 1500 },
    ]);
    expect(plan.height).toBe(1500);
    for (const frame of plan.frames.slice(1, -1)) {
      expect(frame.start - frame.scrollTop).toBe(2);
      expect(frame.scrollTop + 600 - frame.end).toBe(2);
    }
  });

  it('frames meet without a gap or an overlap', () => {
    for (const height of [601, 1192, 1193, 4040, 99_999]) {
      const { frames } = planFrames(height, 614, 1000);
      expect(frames[0]?.start).toBe(0);
      expect(frames.at(-1)?.end).toBe(height);
      for (let index = 1; index < frames.length; index += 1) {
        expect(frames[index]?.start).toBe(frames[index - 1]?.end);
      }
    }
  });

  it('stops at maxFrames frames and says so', () => {
    const plan = planFrames(100_000, 600, 3);
    expect(plan.height).toBe(1788);
    expect(plan.truncated).toBe(true);
    expect(plan.frames).toHaveLength(3);
    expect(plan.frames.at(-1)).toEqual({ scrollTop: 1188, start: 1192, end: 1788 });
  });

  it('a tiny viewport goes without the margin', () => {
    expect(planFrames(20, 8, 100).frames.map((frame) => frame.scrollTop)).toEqual([0, 8, 12]);
  });

  it('survives nonsense sizes', () => {
    expect(planFrames(0, 600, 100).frames).toEqual([{ scrollTop: 0, start: 0, end: 0 }]);
    expect(planFrames(10, 0, 100).frames.length).toBe(10);
  });
});

describe('deviceLayout and frameSlices', () => {
  for (const scale of [1, 2, 1.25, 1.5, 3, 0.9, 1.1]) {
    it(`writes every row exactly once at scale ${scale}, from screenshots as tall as Chrome makes them`, () => {
      for (const view of [600, 614, 601, 700]) {
        for (const height of [1, 599, view, view + 1, 1234, 2999, 4040, 5000]) {
          const plan = planFrames(height, view, 100);
          // Chrome rounds a screenshot down: 614 CSS px at 125 % are 767 rows.
          const imageHeight = Math.floor(view * scale);
          const { layout, rows } = coverage(plan, { ...VIEW, height: view }, scale, imageHeight);
          expect(layout.height).toBe(Math.floor(height * scale + 1e-6));
          expect(rows.every((count) => count === 1)).toBe(true);
        }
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
      { part: 0, sourceY: 64, destY: 0, height: 496 },
    ]);
    // The last frame keeps its lower 208 rows, from 64 + 292 down.
    expect(frameSlices(plan.frames[2]!, 700, layout, 800)).toEqual([
      { part: 0, sourceY: 356, destY: 992, height: 208 },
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
    expect(frameSlices(plan.frames[1]!, 594, layout, 600)).toEqual([
      { part: 0, sourceY: 2, destY: 596, height: 404 },
      { part: 1, sourceY: 406, destY: 0, height: 192 },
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
    const plan = planFrames(1192, 600, 100);
    const layout = deviceLayout(plan, VIEW, 1, { maxSide: 596, maxArea: 10_000_000 });
    expect(frameSlices(plan.frames[0]!, 0, layout, 600)).toEqual([
      { part: 0, sourceY: 0, destY: 0, height: 596 },
    ]);
    expect(lastPartOf(plan.frames[0]!, layout)).toBe(0);
  });

  it('leaves no blank seam at 125 % with a 614 px viewport (767.5 device rows)', () => {
    const plan = planFrames(3080, 614, 100);
    const { layout, rows } = coverage(plan, { ...VIEW, height: 614 }, 1.25, 767);
    expect(layout.height).toBe(3850);
    expect(rows.every((count) => count === 1)).toBe(true);
  });

  it('still writes every row from a screenshot a row shorter than expected', () => {
    const plan = planFrames(1201, 601, 100);
    const imageHeight = Math.floor(601 * 1.25) - 1;
    const { layout, rows } = coverage(plan, { ...VIEW, height: 601 }, 1.25, imageHeight);
    expect(rows.length).toBe(layout.height);
    expect(rows.every((count) => count === 1)).toBe(true);
  });

  it('leaves a gap rather than wrong rows when the page did not scroll as asked', () => {
    const plan = planFrames(1500, 600, 100);
    const layout = deviceLayout(plan, VIEW, 1, LIMITS);
    // Asked for 594, stayed at 0: of rows 596..1191 only 596..599 are on screen.
    expect(frameSlices(plan.frames[1]!, 0, layout, 600)).toEqual([
      { part: 0, sourceY: 596, destY: 596, height: 4 },
    ]);
    // Stopped at 500: rows 596..1099 are, the rest is not.
    expect(frameSlices(plan.frames[1]!, 500, layout, 600)).toEqual([
      { part: 0, sourceY: 96, destY: 596, height: 504 },
    ]);
    // Did not move at all from a page further down: nothing of these rows is on screen.
    expect(frameSlices(plan.frames[1]!, 1200, layout, 600)).toEqual([]);
  });
});

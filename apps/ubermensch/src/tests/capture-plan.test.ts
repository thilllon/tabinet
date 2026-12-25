import { describe, expect, it } from 'vitest';

import {
  type DeviceLayout,
  deviceLayout,
  type FramePlan,
  frameSlices,
  lastPartOf,
  nextFrame,
  partHeights,
  shownFrame,
  toDevice,
} from '@/lib/capture-plan';

const LIMITS = { maxSide: 16384, maxArea: 8192 * 8192 };
const VIEW = { left: 0, top: 0, width: 1000, height: 600 };

/** The screens of a page that keeps its height and scrolls exactly as asked. */
function planAll(height: number, view: number): FramePlan[] {
  const frames: FramePlan[] = [];
  for (;;) {
    const frame = nextFrame(frames.at(-1)?.end ?? 0, height, view);
    if (frame === undefined) {
      return frames;
    }
    frames.push(frame);
  }
}

/** How often each output row is written, across all screens. */
function coverage(frames: FramePlan[], view: typeof VIEW, layout: DeviceLayout, image: number) {
  const rows = Array.from({ length: toDevice(frames.at(-1)?.end ?? 0, layout.scale) }, () => 0);
  for (const frame of frames) {
    for (const slice of frameSlices(frame, view, 0, layout, image)) {
      const top = slice.part * layout.partHeight + slice.destY;
      for (let row = 0; row < slice.height; row += 1) {
        rows[top + row] = (rows[top + row] ?? 0) + 1;
      }
      expect(slice.sourceY).toBeGreaterThanOrEqual(0);
      expect(slice.sourceY + slice.height).toBeLessThanOrEqual(image);
    }
  }
  return rows;
}

describe('nextFrame', () => {
  it('a page shorter than the window is one screen of its own height', () => {
    expect(planAll(300, 600)).toEqual([{ scrollTop: 0, start: 0, end: 300 }]);
    expect(planAll(600, 600)).toEqual([{ scrollTop: 0, start: 0, end: 600 }]);
  });

  it('a page one row taller takes a second screen scrolled to the bottom', () => {
    expect(planAll(601, 600)).toEqual([
      { scrollTop: 0, start: 0, end: 596 },
      { scrollTop: 1, start: 596, end: 601 },
    ]);
  });

  it('keeps 2 px clear of both screenshot edges, the last screen aligned to the bottom', () => {
    const frames = planAll(1500, 600);
    expect(frames).toEqual([
      { scrollTop: 0, start: 0, end: 596 },
      { scrollTop: 594, start: 596, end: 1192 },
      { scrollTop: 900, start: 1192, end: 1500 },
    ]);
    for (const frame of frames.slice(1, -1)) {
      expect(frame.start - frame.scrollTop).toBe(2);
      expect(frame.scrollTop + 600 - frame.end).toBe(2);
    }
  });

  it('screens meet without a gap or an overlap', () => {
    for (const height of [601, 1192, 1193, 4040, 99_999]) {
      const frames = planAll(height, 614);
      expect(frames[0]?.start).toBe(0);
      expect(frames.at(-1)?.end).toBe(height);
      for (let index = 1; index < frames.length; index += 1) {
        expect(frames[index]?.start).toBe(frames[index - 1]?.end);
      }
    }
  });

  it('a tiny window goes without the margin, and nonsense sizes end', () => {
    expect(planAll(20, 8).map((frame) => frame.scrollTop)).toEqual([0, 8, 12]);
    expect(planAll(0, 600)).toEqual([]);
    expect(planAll(10, 0)).toHaveLength(10);
  });
});

describe('shownFrame', () => {
  const seen = (scrollTop: number, scrollHeight: number) => ({
    scrollTop,
    scrollHeight,
    height: 600,
  });

  it('is the planned screen on a page that stayed as it was', () => {
    expect(shownFrame(596, seen(594, 1500))).toEqual({ scrollTop: 594, start: 596, end: 1192 });
    expect(shownFrame(1192, seen(900, 1500))).toEqual({ scrollTop: 900, start: 1192, end: 1500 });
  });

  it('leaves to the next screen what a page has grown by below the window', () => {
    // Planned as the last one of 1500 rows: 2 px clear of the edge now that the page goes on.
    expect(shownFrame(1192, seen(900, 3000))).toEqual({ scrollTop: 900, start: 1192, end: 1498 });
  });

  it('ends where a page that got shorter ends', () => {
    expect(shownFrame(1192, seen(700, 1300))).toEqual({ scrollTop: 700, start: 1192, end: 1300 });
    expect(shownFrame(1192, seen(400, 1000))).toBeUndefined();
  });

  it('allows for a scroll position that is no whole number', () => {
    expect(shownFrame(1192, seen(900.6, 1501))?.end).toBe(1501);
    expect(shownFrame(596, seen(593.6, 1500))?.end).toBe(1192);
  });

  it('is nothing when the page did not scroll to anything new', () => {
    expect(shownFrame(598, seen(0, 1500))).toBeUndefined();
  });
});

describe('deviceLayout and frameSlices', () => {
  for (const scale of [1, 2, 1.25, 1.5, 3, 0.9, 1.1]) {
    it(`writes every row exactly once at scale ${scale}, from screenshots as tall as Chrome makes them`, () => {
      for (const view of [600, 614, 601, 700]) {
        for (const height of [1, 599, view, view + 1, 1234, 2999, 4040, 5000]) {
          const rect = { ...VIEW, height: view };
          // Chrome rounds a screenshot down: 614 CSS px at 125 % are 767 rows.
          const imageHeight = Math.floor(view * scale);
          const layout = deviceLayout(rect, scale, LIMITS);
          const rows = coverage(planAll(height, view), rect, layout, imageHeight);
          expect(rows).toHaveLength(Math.floor(height * scale + 1e-6));
          expect(rows.every((count) => count === 1)).toBe(true);
        }
      }
    });
  }

  it('keeps the scrollbar out: the width is the scrolling area, from its left edge', () => {
    const layout = deviceLayout({ ...VIEW, width: 985 }, 2, LIMITS);
    expect(layout.width).toBe(1970);
    expect(layout.sourceX).toBe(0);
  });

  it('cuts an inner scrolling area out of the window', () => {
    const view = { left: 200, top: 64, width: 700, height: 500 };
    const frames = planAll(1200, 500);
    const layout = deviceLayout(view, 1, LIMITS);
    expect(layout.sourceX).toBe(200);
    expect(frameSlices(frames[0]!, view, 0, layout, 800)).toEqual([
      { part: 0, sourceY: 64, destY: 0, height: 496 },
    ]);
    // The last screen keeps its lower 208 rows, from 64 + 292 down.
    expect(frameSlices(frames[2]!, view, 0, layout, 800)).toEqual([
      { part: 0, sourceY: 356, destY: 992, height: 208 },
    ]);
  });

  it('knows the row of a scroll position that Chrome reports as a 32-bit number', () => {
    const position = Math.fround(2986.4);
    expect(position).toBeLessThan(2986.4);
    expect(toDevice(position, 1.25)).toBe(3733);
    const layout = deviceLayout(VIEW, 1.25, LIMITS);
    const frame = { scrollTop: position, start: 3008, end: 3580 };
    expect(frameSlices(frame, VIEW, 0, layout, 750)[0]?.sourceY).toBe(3760 - 3733);
  });

  it('takes the last row of an area that ends within one, and shifts nothing for it', () => {
    // An app drawn at 80 %: the area is 612.8 px tall and stops at 987.2 of 1600 - 612.8.
    const view = { left: 0, top: 0, width: 1000, height: 612.8 };
    const layout = deviceLayout(view, 1, LIMITS);
    const frame = { scrollTop: 987.2, start: 1216, end: 1600 };
    expect(frameSlices(frame, view, 0, layout, 613)).toEqual([
      { part: 0, sourceY: 229, destY: 1216, height: 384 },
    ]);
  });

  it('puts content that moved on the page where it was seen first', () => {
    const layout = deviceLayout(VIEW, 1.25, LIMITS);
    // Everything moved up by 100: row 496 of the page continues at output row 596.
    const frame = { scrollTop: 494, start: 496, end: 1092 };
    expect(frameSlices(frame, VIEW, -100, layout, 750)).toEqual([
      { part: 0, sourceY: 3, destY: 745, height: 745 },
    ]);
  });

  it('splits at maxSide, a screen on the boundary writing into both images', () => {
    const layout = deviceLayout(VIEW, 1, { maxSide: 1000, maxArea: 10_000_000 });
    expect(partHeights(2500, layout)).toEqual([1000, 1000, 500]);
    const frames = planAll(2500, 600);
    expect(frameSlices(frames[1]!, VIEW, 0, layout, 600)).toEqual([
      { part: 0, sourceY: 2, destY: 596, height: 404 },
      { part: 1, sourceY: 406, destY: 0, height: 192 },
    ]);
    expect(lastPartOf(596, layout)).toBe(0);
    expect(lastPartOf(1000, layout)).toBe(0);
    expect(lastPartOf(1001, layout)).toBe(1);
    expect(lastPartOf(2500, layout)).toBe(2);
  });

  it('splits by area for a wide page', () => {
    const layout = deviceLayout({ ...VIEW, width: 2000 }, 2, {
      maxSide: 16384,
      maxArea: 4000 * 2000,
    });
    expect(layout.width).toBe(4000);
    expect(partHeights(10_000, layout)).toEqual([2000, 2000, 2000, 2000, 2000]);
    expect(partHeights(0, layout)).toEqual([]);
  });

  it('leaves no blank seam at 125 % with a 614 px window (767.5 device rows)', () => {
    const view = { ...VIEW, height: 614 };
    const rows = coverage(planAll(3080, 614), view, deviceLayout(view, 1.25, LIMITS), 767);
    expect(rows).toHaveLength(3850);
    expect(rows.every((count) => count === 1)).toBe(true);
  });

  it('still writes every row from a screenshot a row shorter than expected', () => {
    const view = { ...VIEW, height: 601 };
    const image = Math.floor(601 * 1.25) - 1;
    const rows = coverage(planAll(1201, 601), view, deviceLayout(view, 1.25, LIMITS), image);
    expect(rows.every((count) => count === 1)).toBe(true);
  });

  it('leaves a gap rather than wrong rows when the page is not where it was asked to be', () => {
    const layout = deviceLayout(VIEW, 1, LIMITS);
    const at = (scrollTop: number) =>
      frameSlices({ scrollTop, start: 596, end: 1192 }, VIEW, 0, layout, 600);
    // Asked for 594, stayed at 0: of rows 596..1191 only 596..599 are on screen.
    expect(at(0)).toEqual([{ part: 0, sourceY: 596, destY: 596, height: 4 }]);
    // Stopped at 500: rows 596..1099 are, the rest is not.
    expect(at(500)).toEqual([{ part: 0, sourceY: 96, destY: 596, height: 504 }]);
    // Further down: the rows above the window are left out.
    expect(at(700)).toEqual([{ part: 0, sourceY: 0, destY: 700, height: 492 }]);
    expect(at(1200)).toEqual([]);
  });
});

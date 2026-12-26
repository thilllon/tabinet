import { describe, expect, it } from 'vitest';

import {
  deviceLayout,
  type FramePlan,
  frameSlices,
  hasGrown,
  lastPartOf,
  nextFrame,
  partHeights,
  scaleOf,
  shownFrame,
} from '@/lib/capture-plan';

const LIMITS = { maxSide: 16384, maxArea: 8192 * 8192 };
const VIEW = { left: 0, top: 0, width: 1000, height: 600 };

/** The screens of a page that keeps its height, in a browser that stops at its bottom. */
function planAll(height: number, view: number): FramePlan[] {
  const frames: FramePlan[] = [];
  for (;;) {
    const frame = nextFrame(frames.at(-1)?.end ?? 0, height, view);
    if (frame === undefined) {
      return frames;
    }
    frames.push({ ...frame, scrollTop: Math.min(frame.scrollTop, Math.max(0, height - view)) });
  }
}

/** The whole CSS pixels Chrome gives as the size of a window, a box or a page: seen, not specified. */
function wholePixels(device: number, zoom: number): number {
  return Math.floor((zoom > 1 ? device + 0.5 : device) / zoom + 0.01);
}

/**
 * Captures a page the way Chrome shows it: windows, boxes and scroll positions are whole device
 * pixels, and what the page can ask for is rounded CSS pixels. Says where the output first shows
 * another row than its own; empty when every row of the page is in its place.
 */
function wrongRow(options: {
  zoom: number;
  window: readonly [width: number, height: number];
  /** How tall the content is, in device pixels. */
  content: number;
  /** An inner area's edges in the window, in device pixels too, which Chrome divides into 64ths. */
  area?: [top: number, bottom: number];
  snap?: (position: number) => number;
}): string {
  const { zoom, content, area, snap = Math.round } = options;
  const [width, height] = options.window;
  const [top, bottom] = area ?? [0, height];
  const from = Math.round(top);
  const to = Math.round(bottom);
  const seen = {
    left: 0,
    top: Math.fround(top / zoom),
    width: Math.fround(width / zoom),
    height: Math.fround(bottom / zoom) - Math.fround(top / zoom),
    scrollHeight: wholePixels(content, zoom),
  };
  if (area !== undefined) {
    seen.scrollHeight += seen.height - wholePixels(to - from, zoom);
  }
  const scale = scaleOf(width, wholePixels(width, zoom), Math.fround(zoom));
  const layout = deviceLayout(seen, scale, width, LIMITS);
  if (layout.width !== width) {
    return `${layout.width} columns of ${width}`;
  }
  let captured = 0;
  let rows = 0;
  for (;;) {
    const planned = nextFrame(captured, seen.scrollHeight, seen.height);
    const position = Math.min(
      snap((planned?.scrollTop ?? 0) * zoom),
      Math.max(0, content - (to - from)),
    );
    const frame = shownFrame(captured, { ...seen, scrollTop: Math.fround(position / zoom) });
    if (planned === undefined || frame === undefined) {
      return rows === content && planned === undefined ? '' : `${rows} rows of ${content}`;
    }
    for (const slice of frameSlices(frame, seen, 0, layout, height)) {
      const row = slice.part * layout.partHeight + slice.destY;
      const shows = position + slice.sourceY - from;
      if (row !== rows || shows !== row || slice.sourceY + slice.height > to) {
        return `after ${rows} rows, row ${row} shows ${shows}`;
      }
      rows += slice.height;
    }
    captured = frame.end;
  }
}

/** Every step of Chrome's zoom menu, and those on a screen with twice the pixels. */
const ZOOMS = [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

describe('every row of the output is that row of the page', () => {
  for (const zoom of [...ZOOMS, 1.8, 2.2, 3.5]) {
    it(`at ${Math.round(zoom * 100)} %, in windows of any size`, () => {
      for (const window of [
        [1000, 700],
        [1001, 613],
        [1366, 657],
        [1728, 1079],
      ] as const) {
        const more = Math.ceil(zoom * 2);
        for (const content of [window[1], window[1] + more, 2999, 9001, 40_000]) {
          for (const snap of [Math.round, Math.floor]) {
            const options = { zoom, window, content, snap };
            expect(wrongRow(options), JSON.stringify(options)).toBe('');
          }
        }
      }
    });

    it(`at ${Math.round(zoom * 100)} %, in an area of an app that begins and ends anywhere`, () => {
      for (const top of [0, 33.5, 45 + 31 / 64, 62 + 33 / 64]) {
        for (const below of [0, 33.5, 20 + 31 / 64, 20 + 33 / 64]) {
          const area: [number, number] = [top, 900 - below];
          const options = { zoom, window: [1201, 900] as const, content: 9001, area };
          expect(wrongRow(options), JSON.stringify(options)).toBe('');
        }
      }
    });
  }
});

describe('nextFrame', () => {
  it('a page shorter than the window is one screen of its own height', () => {
    expect(planAll(300, 600)).toEqual([{ scrollTop: 0, start: 0, end: 300, last: true }]);
    expect(planAll(600, 600)).toEqual([{ scrollTop: 0, start: 0, end: 600, last: true }]);
  });

  it('a page one row taller takes a second screen scrolled to the bottom', () => {
    expect(planAll(601, 600)).toEqual([
      { scrollTop: 0, start: 0, end: 438, last: false },
      { scrollTop: 1, start: 438, end: 601, last: true },
    ]);
  });

  it('keeps clear of the upper edge and the lower quarter, and ends at the bottom', () => {
    const frames = planAll(1500, 600);
    expect(frames).toEqual([
      { scrollTop: 0, start: 0, end: 438, last: false },
      { scrollTop: 432, start: 438, end: 876, last: false },
      { scrollTop: 870, start: 876, end: 1314, last: false },
      { scrollTop: 900, start: 1314, end: 1500, last: true },
    ]);
  });

  it('asks for a little more than the bottom, which Chrome has a fraction further down', () => {
    expect(nextFrame(1176, 1500, 600)?.scrollTop).toBe(901);
  });

  it('takes all of the rest once the window shows the bottom', () => {
    expect(nextFrame(588, 1182, 600)).toEqual({
      scrollTop: 583,
      start: 588,
      end: 1182,
      last: true,
    });
    expect(nextFrame(588, 1183, 600)).toMatchObject({ scrollTop: 582, end: 1026, last: false });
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
    expect(planAll(20, 8).map((frame) => frame.scrollTop)).toEqual([0, 6, 12]);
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
    expect(shownFrame(588, seen(582, 1500))).toMatchObject({ start: 588, end: 1026, last: false });
    expect(shownFrame(1176, seen(900, 1500))).toMatchObject({ start: 1176, end: 1500, last: true });
  });

  it('leaves to the next screen what a page has grown by below the window', () => {
    // Planned as the last one of 1500 rows: clear of the edge now that the page goes on.
    expect(shownFrame(1176, seen(900, 3000))).toMatchObject({ end: 1494, last: false });
    expect(shownFrame(1176, seen(900, 1510))).toMatchObject({ end: 1494, last: false });
  });

  it('ends where a page that got shorter ends', () => {
    expect(shownFrame(1192, seen(700, 1300))).toMatchObject({ end: 1300, last: true });
    expect(shownFrame(1192, seen(400, 1000))).toBeUndefined();
  });

  it('allows for heights and a position that are each rounded', () => {
    expect(shownFrame(1176, seen(899.6, 1501))).toMatchObject({ end: 1501, last: true });
  });

  it('is nothing when the page did not scroll to anything new', () => {
    expect(shownFrame(598, seen(0, 1500))).toBeUndefined();
  });

  it('is nothing when the page is further down, so that rows would be missing', () => {
    expect(shownFrame(545, seen(626, 6000))).toBeUndefined();
    expect(shownFrame(545, seen(547, 6000))).toBeUndefined();
    expect(shownFrame(545, seen(546, 6000))).toMatchObject({ start: 545 }); // rounded
  });
});

describe('hasGrown', () => {
  const before = { scrollHeight: 3000, elements: 500, pictures: 900 };
  const seen = (now: Partial<Parameters<typeof hasGrown>[1]>) => ({
    ...before,
    scrollTop: 2000,
    height: 600,
    moved: 0,
    ...now,
  });

  it('is a page that got longer near its end with new elements', () => {
    expect(hasGrown(before, seen({ scrollHeight: 3300, elements: 520 }))).toBe(true);
    expect(hasGrown(before, seen({ elements: 520 }))).toBe(false);
    // The end was far below the window: something opened in the middle.
    expect(hasGrown(before, seen({ scrollTop: 900, scrollHeight: 3300, elements: 520 }))).toBe(
      false,
    );
  });

  it('is one that got longer without them, by more than its pictures', () => {
    expect(hasGrown(before, seen({ scrollHeight: 6000 }))).toBe(true);
    expect(hasGrown(before, seen({ scrollHeight: 6000, pictures: 400 }))).toBe(true);
    expect(hasGrown(before, seen({ scrollHeight: 6000, pictures: 3900 }))).toBe(false);
    // A text that opens is no feed.
    expect(hasGrown(before, seen({ scrollHeight: 3400 }))).toBe(false);
  });

  it('is none that only moved down', () => {
    expect(hasGrown(before, seen({ scrollHeight: 3700, moved: 700, elements: 520 }))).toBe(false);
  });
});

describe('scaleOf', () => {
  it('is what the page says: the width of the window is rounded', () => {
    expect(scaleOf(1000, 667, 1.5)).toBe(1.5);
    expect(scaleOf(3456, 1571, 2.2)).toBe(2.2);
  });

  it('is what the screenshot shows when the two do not agree', () => {
    // A phone imitated by the developer tools says 3, and is drawn at the size of the screen.
    expect(scaleOf(780, 390, 3)).toBe(2);
    expect(scaleOf(780, 390, 0)).toBe(2);
  });
});

describe('deviceLayout and frameSlices', () => {
  it('keeps the scrollbar out: the width is the scrolling area, from its left edge', () => {
    const layout = deviceLayout({ ...VIEW, width: 985 }, 2, 2000, LIMITS);
    expect(layout.width).toBe(1970);
    expect(layout.sourceX).toBe(0);
  });

  it('cuts an inner scrolling area out of the window', () => {
    const view = { left: 200, top: 64, width: 700, height: 500 };
    const frames = planAll(1200, 500);
    const layout = deviceLayout(view, 1, 1000, LIMITS);
    expect(layout).toMatchObject({ sourceX: 200, width: 700 });
    expect(frameSlices(frames[0]!, view, 0, layout, 800)).toEqual([
      { part: 0, sourceY: 64, destY: 0, height: 363 },
    ]);
    // The last screen keeps its lower 474 rows, from 64 + 26 down.
    expect(frameSlices(frames[2]!, view, 0, layout, 800)).toEqual([
      { part: 0, sourceY: 90, destY: 726, height: 474 },
    ]);
  });

  it('draws the edges of an area where Chrome does: at the nearest pixel', () => {
    // Below a header of 50 px at 125 %, which ends at 62.5 and is drawn to row 63.
    const view = { left: 100.4, top: 50, width: 600.2, height: 500 };
    const layout = deviceLayout(view, 1.25, 1250, LIMITS);
    expect(layout).toMatchObject({ sourceX: 126, width: 876 - 126 });
    const frame = { scrollTop: 0, start: 0, end: 488, last: false };
    expect(frameSlices(frame, view, 0, layout, 875)).toEqual([
      { part: 0, sourceY: 63, destY: 0, height: 610 },
    ]);
  });

  it('knows the row of a scroll position that Chrome reports as a 32-bit number', () => {
    const position = Math.fround(2986.4);
    expect(position).toBeLessThan(2986.4);
    const layout = deviceLayout(VIEW, 1.25, 1250, LIMITS);
    const frame = { scrollTop: position, start: 3008, end: 3580, last: false };
    expect(frameSlices(frame, VIEW, 0, layout, 750)[0]?.sourceY).toBe(3760 - 3733);
  });

  it('takes the last row of an area that ends within one', () => {
    // An app drawn at 80 %: the area is 612.8 px tall and stops at 987.2 of 1600 - 612.8.
    const view = { left: 0, top: 0, width: 1000, height: 612.8 };
    const layout = deviceLayout(view, 1, 1000, LIMITS);
    const frame = { scrollTop: 987.2, start: 1216, end: 1600, last: true };
    expect(frameSlices(frame, view, 0, layout, 613)).toEqual([
      { part: 0, sourceY: 229, destY: 1216, height: 384 },
    ]);
  });

  it('puts content that moved on the page where it was seen first', () => {
    const layout = deviceLayout(VIEW, 1.25, 1250, LIMITS);
    // Everything moved up by 100: row 496 of the page continues at output row 596.
    const frame = { scrollTop: 490.4, start: 496, end: 1084, last: false };
    expect(frameSlices(frame, VIEW, -100, layout, 750)).toEqual([
      { part: 0, sourceY: 620 - 613, destY: 745, height: 735 },
    ]);
  });

  it('splits at maxSide, a screen on the boundary writing into both images', () => {
    const layout = deviceLayout(VIEW, 1, 1000, { maxSide: 1000, maxArea: 10_000_000 });
    expect(partHeights(2500, layout)).toEqual([1000, 1000, 500]);
    const frames = planAll(2500, 600);
    expect(frameSlices(frames[2]!, VIEW, 0, layout, 600)).toEqual([
      { part: 0, sourceY: 6, destY: 876, height: 124 },
      { part: 1, sourceY: 130, destY: 0, height: 314 },
    ]);
    expect(lastPartOf(588, layout)).toBe(0);
    expect(lastPartOf(1000, layout)).toBe(0);
    expect(lastPartOf(1001, layout)).toBe(1);
    expect(lastPartOf(2500, layout)).toBe(2);
  });

  it('splits by area for a wide page', () => {
    const layout = deviceLayout({ ...VIEW, width: 2000 }, 2, 4000, {
      maxSide: 16384,
      maxArea: 4000 * 2000,
    });
    expect(layout.width).toBe(4000);
    expect(partHeights(10_000, layout)).toEqual([2000, 2000, 2000, 2000, 2000]);
    expect(partHeights(0, layout)).toEqual([]);
  });

  it('leaves a gap rather than wrong rows when the page is not where it was asked to be', () => {
    const layout = deviceLayout(VIEW, 1, 1000, LIMITS);
    const at = (scrollTop: number) =>
      frameSlices({ scrollTop, start: 596, end: 1192, last: false }, VIEW, 0, layout, 600);
    // Asked for 594, stayed at 0: of rows 596..1191 only 596..599 are on screen.
    expect(at(0)).toEqual([{ part: 0, sourceY: 596, destY: 596, height: 4 }]);
    // Stopped at 500: rows 596..1099 are, the rest is not.
    expect(at(500)).toEqual([{ part: 0, sourceY: 96, destY: 596, height: 504 }]);
    // Further down: the rows above the window are left out.
    expect(at(700)).toEqual([{ part: 0, sourceY: 0, destY: 700, height: 492 }]);
    expect(at(1200)).toEqual([]);
  });
});

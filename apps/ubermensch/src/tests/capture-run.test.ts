import { describe, expect, it, vi } from 'vitest';

import { POLICY } from '@/constants';
import type { PageStep, PageTarget, PageView } from '@/lib/capture-page';
import type { DeviceLayout } from '@/lib/capture-plan';
import { CaptureError, type CaptureDeps, type Frame, runCapture } from '@/lib/capture-run';

const VIEW = 600;
/** What a screen keeps clear of each edge of its screenshot, unless the page ends there. */
const MARGIN = 6;
/** The rows of every screen but the last: the lower quarter is left to the next one. */
const KEPT = VIEW - 2 * MARGIN - VIEW / 4;
const { frameIntervalMs, settleMs, maxFrames, maxGrowths, maxTries } = POLICY.capture;

/** A screenshot at scale 1: the page row each of its rows shows. */
interface FakeFrame extends Frame {
  shown: number[];
}

/** A page of numbered rows in a window 600 tall. */
class FakePage {
  scrollTop = 0;
  /** How much further down than asked the page ends up: a flick of the wheel goes on. */
  drift = 0;
  /** What else the page reports: see `PageView`. */
  moved = 0;
  movedBelow = 0;
  windowState = '800 600 1 1';
  elements = 100;
  pictures = 0;
  replaced = false;
  rows: number[];

  constructor(height: number) {
    this.rows = Array.from({ length: height }, (_unused, row) => row);
  }

  scrollTo(top: number): PageView {
    this.scrollTop = Math.max(0, Math.min(top + this.drift, this.rows.length - VIEW));
    return this.view();
  }

  view(): PageView {
    return {
      left: 0,
      top: 0,
      width: 785,
      height: VIEW,
      scrollTop: this.scrollTop,
      scrollHeight: Math.max(VIEW, this.rows.length),
      moved: this.moved,
      movedBelow: this.movedBelow,
      elements: this.elements,
      pictures: this.pictures,
      windowState: this.windowState,
      replaced: this.replaced,
    };
  }
}

interface Options {
  height?: number;
  /** What the page does by itself while it is captured, before it answers a step. */
  change?: (page: FakePage, step: PageStep, target: PageTarget) => void;
  /** Answers a step instead of the page. */
  answer?: (step: PageStep, call: number) => unknown;
  /** Answers a screenshot instead of the page: an Error, or another size. */
  shot?: (shot: number, attempt: number) => Error | Frame | undefined;
  /** Whether the tab is visible at the nth look. */
  visible?: (look: number) => boolean;
}

function fakeRun(options: Options = {}) {
  const page = new FakePage(options.height ?? 1500);
  const log: string[] = [];
  const shotTimes: number[] = [];
  /** Those Chrome refused included. */
  const attemptTimes: number[] = [];
  const scrollTimes: number[] = [];
  const layouts: DeviceLayout[] = [];
  const progress: [number, number][] = [];
  /** Which page row ended up in each output row; one written twice fails the test at once. */
  const output: number[] = [];
  let expectedRows = 0;
  let released = 0;
  let clock = 0;
  let screen = 0;
  let calls = 0;
  let shots = 0;
  let attempts = 0;
  let looks = 0;
  let prepared = false;

  const deps: CaptureDeps<FakeFrame> = {
    inPage: async (step, target) => {
      log.push(target === undefined ? step : `${step} ${target.top}`);
      clock += 20;
      calls += 1;
      const answer = options.answer?.(step, calls);
      if (answer instanceof Error) {
        throw answer;
      }
      if (answer !== undefined) {
        return answer;
      }
      if (step === 'restore') {
        return prepared;
      }
      if (step === 'prepare' || target === undefined) {
        prepared = true;
        const view = page.view();
        const window = { innerWidth: 800, devicePixelRatio: 1 };
        return { ok: true, view, ...window, url: 'https://example.com/long', title: 'Long' };
      }
      if (target.screen !== screen) {
        screen = target.screen;
        page.moved = 0;
      }
      options.change?.(page, step, target);
      if (step === 'check') {
        return page.view();
      }
      if (step === 'scroll') {
        scrollTimes.push(clock);
      }
      return page.scrollTo(target.top + page.moved);
    },
    stillVisible: async () => {
      looks += 1;
      return options.visible?.(looks) ?? true;
    },
    screenshot: async () => {
      attempts += 1;
      attemptTimes.push(clock);
      const instead = options.shot?.(shots, attempts);
      if (instead instanceof Error) {
        throw instead;
      }
      shotTimes.push(clock);
      log.push(`shot ${shots}`);
      shots += 1;
      const shown = page.rows.slice(page.scrollTop, page.scrollTop + VIEW);
      return JSON.stringify({ width: 800, height: VIEW, ...instead, shown });
    },
    decode: async (dataUrl) => JSON.parse(dataUrl) as FakeFrame,
    release: () => {
      released += 1;
    },
    stitcher: (layout) => {
      layouts.push(layout);
      return {
        draw: (frame, slices, rows) => {
          expectedRows = rows;
          for (const { part, sourceY, destY, height } of slices) {
            for (let row = 0; row < height; row += 1) {
              const at = part * layout.partHeight + destY + row;
              expect(output[at]).toBeUndefined();
              output[at] = frame.shown[sourceY + row] ?? -1;
            }
          }
        },
        complete: async (part) => {
          if (part >= 0) {
            log.push(`complete ${part}`);
          }
        },
        finish: async (rows) => {
          log.push(`finish ${rows}`);
          return [new Blob(['png'], { type: 'image/png' })];
        },
      };
    },
    wait: async (ms) => {
      clock += ms;
    },
    progress: (done, total) => {
      progress.push([done, total]);
    },
  };
  return {
    deps,
    page,
    log,
    shotTimes,
    attemptTimes,
    scrollTimes,
    layouts,
    progress,
    output,
    released: () => released,
    expectedRows: () => expectedRows,
  };
}

async function reasonOf(run: ReturnType<typeof fakeRun>): Promise<string> {
  const err = await runCapture(run.deps).catch((failure: unknown) => failure);
  return err instanceof CaptureError ? err.reason : `not a CaptureError: ${String(err)}`;
}

const sequence = (height: number): number[] =>
  Array.from({ length: height }, (_unused, row) => row);

describe('runCapture', () => {
  it('measures, takes each screen between two looks at the page, and puts back', async () => {
    const run = fakeRun();
    const result = await runCapture(run.deps);
    const screen = (top: number, shot: number): string[] => [
      `scroll ${top}`,
      `ready ${top}`,
      `shot ${shot}`,
      `check ${top}`,
    ];
    expect(run.log).toEqual([
      'prepare',
      ...screen(0, 0),
      ...screen(432, 1),
      ...screen(870, 2),
      ...screen(901, 3),
      'restore',
      'finish 1500',
    ]);
    expect(run.output).toEqual(sequence(1500));
    expect(result).toMatchObject({
      width: 785,
      heights: [1500],
      isCut: false,
      url: 'https://example.com/long',
      title: 'Long',
    });
    expect(run.released()).toBe(4);
    expect(run.progress).toEqual([
      [438, 1500],
      [876, 1500],
      [1314, 1500],
      [1500, 1500],
    ]);
  });

  it('takes the scale from the screenshot itself', async () => {
    const run = fakeRun({ height: 600, shot: () => ({ width: 1600, height: 1200 }) });
    const result = await runCapture(run.deps);
    expect(run.layouts[0]?.scale).toBe(2);
    expect(result.width).toBe(1570);
    expect(result.heights).toEqual([1200]);
  });

  it('gives every screen time to settle', async () => {
    const run = fakeRun();
    await runCapture(run.deps);
    expect(run.scrollTimes).toHaveLength(run.shotTimes.length);
    for (const [index, time] of run.shotTimes.entries()) {
      expect(time - (run.scrollTimes[index] ?? 0)).toBeGreaterThanOrEqual(settleMs);
    }
  });

  it('waits and tries once more when Chrome says screenshots came too fast', async () => {
    const tooFast = new Error('exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.');
    const run = fakeRun({ shot: (_shot, attempt) => (attempt === 2 ? tooFast : undefined) });
    await runCapture(run.deps);
    expect(run.output).toEqual(sequence(1500));
    const [, refused = 0, again = 0] = run.attemptTimes;
    expect(again - refused).toBeGreaterThanOrEqual(2 * frameIntervalMs);
    const always = fakeRun({ shot: () => tooFast });
    await expect(runCapture(always.deps)).rejects.toThrow('quota');
  });

  it('puts the page back when a screenshot fails, and reports that failure', async () => {
    const run = fakeRun({ shot: (shot) => (shot === 1 ? new Error('capture failed') : undefined) });
    await expect(runCapture(run.deps)).rejects.toThrow('capture failed');
    expect(run.log.at(-1)).toBe('restore');
  });

  it('refuses a PDF, a page zoomed with a pinch, and one Chrome will not script', async () => {
    for (const reason of ['pdf', 'zoomed']) {
      const refused = fakeRun({
        answer: (step) => (step === 'prepare' ? { ok: false, reason } : undefined),
      });
      expect(await reasonOf(refused)).toBe(reason);
    }
    const closed = fakeRun({ answer: () => new Error('Cannot access a chrome:// URL') });
    expect(await reasonOf(closed)).toBe('restricted');
    const silent = fakeRun({ answer: (step) => (step === 'prepare' ? null : undefined) });
    expect(await reasonOf(silent)).toBe('failed');
  });
});

describe('a page that changes while it is captured', () => {
  it('follows one that grows in the middle: pictures without a size below the window', async () => {
    const run = fakeRun({
      height: 3000,
      change: (page, step, { screen }) => {
        if (step === 'ready' && screen === 1) {
          page.rows = sequence(4000);
        }
      },
    });
    const result = await runCapture(run.deps);
    expect(run.output).toEqual(sequence(4000));
    expect(run.expectedRows()).toBe(4000);
    expect(result).toMatchObject({ heights: [4000], isCut: false });
  });

  it('follows one that grows at its end, and one that gets shorter', async () => {
    const grown = fakeRun({
      change: (page, step, { screen }) => {
        if (step === 'ready' && screen === 2) {
          page.rows = sequence(1900);
        }
      },
    });
    expect((await runCapture(grown.deps)).isCut).toBe(false);
    expect(grown.output).toEqual(sequence(1900));

    const shorter = fakeRun({
      height: 3000,
      change: (page, step, { screen }) => {
        if (step === 'ready' && screen === 1) {
          page.rows = sequence(1300);
        }
      },
    });
    expect((await runCapture(shorter.deps)).heights).toEqual([1300]);
    expect(shorter.output).toEqual(sequence(1300));
  });

  it('waits for a page that collapses in the middle, and says so when it stays short', async () => {
    const collapsedFor = (steps: number): ReturnType<typeof fakeRun> => {
      let left = steps;
      return fakeRun({
        height: 3000,
        change: (page, _step, { screen }) => {
          if (screen === 2) {
            page.rows = sequence(left > 0 ? 700 : 3000);
            left -= 1;
          }
        },
      });
    };
    // An app that draws its list anew: the rest is there again a moment later.
    const redrawn = collapsedFor(4);
    expect(await runCapture(redrawn.deps)).toMatchObject({ heights: [3000], isCut: false });
    expect(redrawn.output).toEqual(sequence(3000));
    // A dialog that opens and locks the page.
    const locked = collapsedFor(Infinity);
    expect(await runCapture(locked.deps)).toMatchObject({ heights: [2 * KEPT], isCut: true });
    expect(locked.log.filter((line) => line.startsWith('ready'))).toHaveLength(2 + maxTries);
  });

  it('says so when a page is locked at one window, however little of it is taken by then', async () => {
    // As tall as the window, with what is on screen still in it: an ordinary last screen it seems.
    const run = fakeRun({
      height: 3000,
      change: (page, _step, { screen }) => {
        if (screen === 1) {
          page.rows = sequence(VIEW);
        }
      },
    });
    expect(await runCapture(run.deps)).toMatchObject({ heights: [VIEW], isCut: true });
    // By taking it out of the flow, which moves what is in it up as well.
    const fixed = fakeRun({
      height: 3000,
      change: (page, _step, { screen }) => {
        if (screen === 3) {
          page.rows = sequence(3000).slice(3 * KEPT - MARGIN, 3 * KEPT - MARGIN + VIEW);
          page.moved = MARGIN - 3 * KEPT;
        }
      },
    });
    expect(await runCapture(fixed.deps)).toMatchObject({ isCut: true });
    expect(fixed.output).toEqual(sequence(3 * KEPT - MARGIN + VIEW));
  });

  it('ends in silence when only the last bit of a page goes away', async () => {
    const run = fakeRun({
      height: 1400,
      change: (page, _step, { screen }) => {
        if (screen === 2) {
          page.rows = sequence(800);
        }
      },
    });
    // Shorter than what is captured already: nothing is left to take.
    expect(await runCapture(run.deps)).toMatchObject({ heights: [2 * KEPT], isCut: false });
    expect(run.output).toEqual(sequence(2 * KEPT));
    expect(run.log.filter((line) => line.startsWith('ready'))).toHaveLength(3);
  });

  /** A page that gets taller once its end is `ahead` rows below the window. */
  const growing = (ahead: number, { elements = 0, pictures = 0 }): ReturnType<typeof fakeRun> => {
    let growths = 0;
    return fakeRun({
      change: (page, step) => {
        if (step === 'ready' && page.scrollTop + VIEW + ahead >= page.rows.length && growths < 9) {
          growths += 1;
          page.rows = sequence(page.rows.length + 1500);
          page.elements += elements;
          page.pictures += pictures;
        }
      },
    });
  };

  it('ends an endless feed after it has grown a few times, and says so', async () => {
    const run = growing(0, { elements: 10 });
    const { isCut, heights } = await runCapture(run.deps);
    expect(isCut).toBe(true);
    expect(run.shotTimes.length).toBeLessThan(20);
    // The page as it was, and what each growth but the last one brought, less the margin that
    // every screenshot keeps at its edge when the page goes on below. The last screen asks for a
    // pixel more than the bottom, and gets it from a page that has just grown.
    const rows = 1500 + maxGrowths * 1500 + 1 - MARGIN;
    expect(heights).toEqual([rows]);
    expect(run.output).toEqual(sequence(rows));
  });

  it('knows a feed that loads more before its end is in the window', async () => {
    const run = growing(400, { elements: 10 });
    expect((await runCapture(run.deps)).isCut).toBe(true);
    expect(run.shotTimes.length).toBeLessThan(20);
    expect(run.output.length).toBeGreaterThan(1500 + maxGrowths * 1500 - 2 * VIEW);
  });

  it('knows a feed that takes out the old elements as new ones come', async () => {
    const run = growing(0, {});
    expect((await runCapture(run.deps)).isCut).toBe(true);
    expect(run.shotTimes.length).toBeLessThan(20);
  });

  it('goes on to the end of a page whose pictures get their size late', async () => {
    const run = growing(0, { pictures: 1500 });
    expect((await runCapture(run.deps)).isCut).toBe(false);
    expect(run.output).toEqual(sequence(1500 + 9 * 1500));
  });

  it('stops after maxFrames screens and encodes images as soon as they are complete', async () => {
    const run = fakeRun({ height: 200_000 });
    const result = await runCapture(run.deps);
    expect(result.isCut).toBe(true);
    expect(run.shotTimes).toHaveLength(maxFrames);
    const rows = maxFrames * KEPT;
    expect(run.output).toHaveLength(rows);
    expect(run.output).toEqual(sequence(rows));
    expect(result.heights.reduce((sum, height) => sum + height, 0)).toBe(rows);
    expect(result.heights.length).toBeGreaterThan(1);
    expect(run.log).toContain('complete 0');
  });

  it('loses nothing when a header leaves its place and the rest moves up', async () => {
    const run = fakeRun({
      height: 3000,
      change: (page, step, { screen }) => {
        if (step === 'scroll' && screen === 1) {
          page.rows = page.rows.slice(100);
          page.moved = -100;
        }
      },
    });
    const result = await runCapture(run.deps);
    expect(run.output).toEqual(sequence(3000));
    expect(result.heights).toEqual([3000]);
    expect(run.progress.at(-1)).toEqual([3000, 3000]);
  });

  it('repeats nothing when something appears further up and the rest moves down', async () => {
    const banner = Array.from({ length: 80 }, () => -7);
    const run = fakeRun({
      height: 3000,
      change: (page, step, { screen }) => {
        if (step === 'ready' && screen === 2) {
          page.rows = [...banner, ...page.rows];
          page.moved = 80;
        }
      },
    });
    await runCapture(run.deps);
    expect(run.output).toEqual(sequence(3000));
  });

  it('ends with what it has when the page does not let itself be scrolled', async () => {
    const run = fakeRun({
      change: (page) => {
        page.scrollTo = () => ({
          ...new FakePage(1500).scrollTo(0),
          scrollTop: 0,
        });
      },
    });
    const result = await runCapture(run.deps);
    expect(run.output).toEqual(sequence(VIEW - MARGIN));
    expect(result).toMatchObject({ heights: [VIEW - MARGIN], isCut: true });
  });
});

describe('a page that is moved under the screenshot', () => {
  /** Calls `move` at the first `times` steps of this kind on the second screen. */
  const movedAt = (
    kind: PageStep,
    times: number,
    move: (page: FakePage, isMoved: boolean) => void,
  ): ReturnType<typeof fakeRun> => {
    let left = times;
    return fakeRun({
      change: (page, step, { screen }) => {
        if (screen === 1 && step === kind) {
          move(page, left > 0);
          left -= 1;
        }
      },
    });
  };
  const shotsOf = (run: ReturnType<typeof fakeRun>): number =>
    run.log.filter((line) => line.startsWith('shot')).length;

  it('takes the screen again when it stands elsewhere after the screenshot', async () => {
    const run = movedAt('check', 2, (page, isMoved) => {
      page.scrollTop += isMoved ? 40 : 0;
    });
    expect((await runCapture(run.deps)).isCut).toBe(false);
    expect(run.output).toEqual(sequence(1500));
    expect(shotsOf(run)).toBe(4 + 2);
    for (const [index, time] of run.shotTimes.entries()) {
      const before = run.shotTimes[index - 1] ?? -Infinity;
      expect(time - before).toBeGreaterThanOrEqual(frameIntervalMs);
    }
  });

  it('takes nothing as long as it is further down than asked, with rows missing above', async () => {
    const run = movedAt('ready', 2, (page, isMoved) => {
      page.drift = isMoved ? 87 : 0;
    });
    await runCapture(run.deps);
    expect(run.output).toEqual(sequence(1500));
    expect(shotsOf(run)).toBe(4);
  });

  it('takes the screen again when a picture further up comes just then', async () => {
    const run = movedAt('check', 1, (page, isMoved) => {
      if (isMoved) {
        page.rows = [...Array.from({ length: 80 }, () => -7), ...page.rows];
        page.moved = 80;
      }
    });
    await runCapture(run.deps);
    expect(run.output).toEqual(sequence(1500));
    expect(shotsOf(run)).toBe(4 + 1);
  });

  it('takes the screen again when only what comes after it was moved by then', async () => {
    // An advertisement in the middle of the window: all above it stays where it is.
    const run = movedAt('check', 1, (page, isMoved) => {
      page.movedBelow = isMoved ? 100 : 0;
    });
    expect((await runCapture(run.deps)).isCut).toBe(false);
    expect(run.output).toEqual(sequence(1500));
    expect(shotsOf(run)).toBe(4 + 1);
  });

  it('goes on when a feed loads more under the last screenshot', async () => {
    let checks = 0;
    const run = fakeRun({
      height: 700,
      change: (page, step) => {
        checks += step === 'check' ? 1 : 0;
        if (step === 'check' && checks === 2) {
          page.rows = Array.from({ length: 1500 }, (_unused, row) => row);
        }
      },
    });
    expect((await runCapture(run.deps)).isCut).toBe(false);
    expect(run.output).toEqual(sequence(1500));
  });

  it('takes content that moves all the time as it comes in the end', async () => {
    const run = movedAt('check', Infinity, (page) => {
      page.moved = 1;
    });
    const settled = run.deps.inPage;
    run.deps.inPage = async (step, target) => {
      run.page.moved = 0;
      return settled(step, target);
    };
    expect((await runCapture(run.deps)).isCut).toBe(false);
    expect(shotsOf(run)).toBe(3 + maxTries);
  });

  it('ends above a screen that never holds still, and gives no image without any', async () => {
    const run = movedAt('check', Infinity, (page) => {
      page.scrollTop += 40;
    });
    expect(await runCapture(run.deps)).toMatchObject({ heights: [KEPT], isCut: true });
    expect(shotsOf(run)).toBe(1 + maxTries);
    const never = fakeRun({
      change: (page, step) => {
        page.scrollTop += step === 'check' ? 40 : 0;
      },
    });
    expect(await reasonOf(never)).toBe('interrupted');
    expect(never.log.at(-1)).toBe('restore');
  });
});

describe('a capture that cannot go on', () => {
  it('stops when the tab is no longer the visible one, also when it is only seen after', async () => {
    const before = fakeRun({ visible: (look) => look < 3 });
    expect(await reasonOf(before)).toBe('interrupted');
    expect(before.log.at(-1)).toBe('restore');
    expect(before.log).not.toContain('shot 1');
    // Switched between the look and the screenshot, which then shows the other tab.
    const after = fakeRun({ visible: (look) => look < 4 });
    expect(await reasonOf(after)).toBe('interrupted');
    expect(after.log).toContain('shot 1');
    // Or Chrome refuses the other tab.
    const refused = fakeRun({
      visible: (look) => look < 4,
      shot: (shot) => (shot === 1 ? new Error("'activeTab' permission is required") : undefined),
    });
    expect(await reasonOf(refused)).toBe('interrupted');
  });

  it('stops when a step fails or brings nothing: the page is gone, or out of sight', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const reloaded = fakeRun({ answer: (step, call) => (call > 5 ? null : undefined) });
    expect(await reasonOf(reloaded)).toBe('interrupted');
    const left = fakeRun({
      answer: (_step, call) =>
        call > 5 ? new Error('Cannot access contents of the page') : undefined,
    });
    expect(await reasonOf(left)).toBe('interrupted');
  });

  it('gives no image when the page was replaced right before its last screenshot', async () => {
    const run = fakeRun({
      answer: (step) => (step === 'restore' ? false : undefined),
    });
    expect(await reasonOf(run)).toBe('interrupted');
    expect(run.log).not.toContain('finish 1500');
  });

  it('stops when the app shows another page', async () => {
    for (const kind of ['scroll', 'ready', 'check'] as const) {
      const run = fakeRun({
        change: (page, step, { screen }) => {
          page.replaced = screen === 1 && step === kind;
        },
      });
      expect(await reasonOf(run), kind).toBe('interrupted');
      expect(run.log.at(-1)).toBe('restore');
    }
  });

  it('stops when the window or its zoom changes', async () => {
    const zoomed = fakeRun({
      change: (page, step, { screen }) => {
        page.windowState = screen === 1 && step === 'ready' ? '640 480 1.25 1' : '800 600 1 1';
      },
    });
    expect(await reasonOf(zoomed)).toBe('interrupted');
    // Between that look and the screenshot: the screenshot has another size.
    const resized = fakeRun({
      shot: (shot) => (shot === 1 ? { width: 900, height: 600 } : undefined),
    });
    expect(await reasonOf(resized)).toBe('interrupted');
    expect(resized.released()).toBe(2);
  });
});

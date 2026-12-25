import { describe, expect, it, vi } from 'vitest';

import { POLICY } from '@/constants';
import type { PageStep, PageTarget, PageView } from '@/lib/capture-page';
import type { DeviceLayout } from '@/lib/capture-plan';
import { CaptureError, type CaptureDeps, type Frame, runCapture } from '@/lib/capture-run';

const VIEW = 600;
/** What a screen keeps clear of each edge of its screenshot, unless the page ends there. */
const MARGIN = 6;
const { frameIntervalMs, settleMs, maxFrames, maxGrowths } = POLICY.capture;

/** A screenshot at scale 1: the page row each of its rows shows. */
interface FakeFrame extends Frame {
  shown: number[];
}

/** A page of numbered rows in a window 600 tall. */
class FakePage {
  scrollTop = 0;
  /** What the page function reports: see `PageView.moved`. */
  moved = 0;
  windowState = '800 600 1 1';
  elements = 100;
  rows: number[];

  constructor(height: number) {
    this.rows = Array.from({ length: height }, (_unused, row) => row);
  }

  scrollTo(top: number): PageView {
    this.scrollTop = Math.max(0, Math.min(top, this.rows.length - VIEW));
    return {
      left: 0,
      top: 0,
      width: 785,
      height: VIEW,
      scrollTop: this.scrollTop,
      scrollHeight: Math.max(VIEW, this.rows.length),
      moved: this.moved,
      elements: this.elements,
      windowState: this.windowState,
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
        const view = page.scrollTo(page.scrollTop);
        const window = { innerWidth: 800, devicePixelRatio: 1 };
        return { ok: true, view, ...window, url: 'https://example.com/long', title: 'Long' };
      }
      if (target.screen !== screen) {
        screen = target.screen;
        page.moved = 0;
      }
      options.change?.(page, step, target);
      scrollTimes.push(clock);
      return page.scrollTo(target.top + page.moved);
    },
    stillVisible: async () => {
      looks += 1;
      return options.visible?.(looks) ?? true;
    },
    screenshot: async () => {
      attempts += 1;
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
    now: () => clock,
    progress: (done, total) => {
      progress.push([done, total]);
    },
  };
  return {
    deps,
    page,
    log,
    shotTimes,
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
  it('puts back, measures, takes each screen after a second look, and puts back', async () => {
    const run = fakeRun();
    const result = await runCapture(run.deps);
    expect(run.log).toEqual([
      'restore',
      'prepare',
      'scroll 0',
      'ready 0',
      'shot 0',
      'scroll 582',
      'ready 582',
      'shot 1',
      'scroll 901',
      'ready 901',
      'shot 2',
      'restore',
      'finish 1500',
    ]);
    expect(run.output).toEqual(sequence(1500));
    expect(result).toMatchObject({
      width: 785,
      heights: [1500],
      cutAfter: undefined,
      url: 'https://example.com/long',
      title: 'Long',
    });
    expect(run.released()).toBe(3);
    expect(run.progress).toEqual([
      [588, 1500],
      [1176, 1500],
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

  it('gives every screen time to settle, and Chrome time between two screenshots', async () => {
    const run = fakeRun();
    await runCapture(run.deps);
    for (const [index, time] of run.shotTimes.entries()) {
      // Two steps a screen; the first of them is the scroll.
      expect(time - (run.scrollTimes[index * 2] ?? 0)).toBeGreaterThanOrEqual(settleMs);
      expect(time - (run.shotTimes[index - 1] ?? -Infinity)).toBeGreaterThanOrEqual(
        frameIntervalMs,
      );
    }
  });

  it('waits and tries once more when Chrome says screenshots came too fast', async () => {
    const tooFast = new Error('exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.');
    const run = fakeRun({ shot: (_shot, attempt) => (attempt === 2 ? tooFast : undefined) });
    await runCapture(run.deps);
    expect(run.output).toEqual(sequence(1500));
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
    expect(result).toMatchObject({ heights: [4000], cutAfter: undefined });
  });

  it('follows one that grows at its end, and one that gets shorter', async () => {
    const grown = fakeRun({
      change: (page, step, { screen }) => {
        if (step === 'ready' && screen === 2) {
          page.rows = sequence(1900);
        }
      },
    });
    expect((await runCapture(grown.deps)).cutAfter).toBeUndefined();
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

    // Shorter than what is captured already: nothing is left to take.
    const gone = fakeRun({
      height: 3000,
      change: (page, _step, { screen }) => {
        if (screen === 2) {
          page.rows = sequence(1000);
        }
      },
    });
    expect((await runCapture(gone.deps)).cutAfter).toBeUndefined();
    expect(gone.output).toEqual(sequence(1176));
  });

  /** A page that gets taller once its end is `ahead` rows below the window. */
  const growing = (ahead: number, elements: number): ReturnType<typeof fakeRun> => {
    let growths = 0;
    return fakeRun({
      change: (page, step) => {
        if (step === 'ready' && page.scrollTop + VIEW + ahead >= page.rows.length && growths < 9) {
          growths += 1;
          page.rows = sequence(page.rows.length + 1500);
          page.elements += elements;
        }
      },
    });
  };

  it('ends an endless feed after it has grown a few times, and says how far it got', async () => {
    const run = growing(0, 10);
    const { cutAfter, heights } = await runCapture(run.deps);
    const screens = run.log.filter((line) => line.startsWith('shot')).length;
    expect(cutAfter).toBe(screens);
    expect(screens).toBeLessThan(20);
    // The page as it was, and what each growth but the last one brought, less the margin that
    // every screenshot keeps at its edge when the page goes on below. The last screen asks for a
    // pixel more than the bottom, and gets it from a page that has just grown.
    const rows = 1500 + maxGrowths * 1500 + 1 - MARGIN;
    expect(heights).toEqual([rows]);
    expect(run.output).toEqual(sequence(rows));
  });

  it('knows a feed that loads more before its end is in the window', async () => {
    const run = growing(400, 10);
    const { cutAfter } = await runCapture(run.deps);
    expect(cutAfter).toBeLessThan(20);
    expect(run.output.length).toBeGreaterThan(1500 + maxGrowths * 1500 - VIEW);
  });

  it('goes on to the end of a page whose pictures get their size late', async () => {
    const run = growing(0, 0);
    expect((await runCapture(run.deps)).cutAfter).toBeUndefined();
    expect(run.output).toEqual(sequence(1500 + 9 * 1500));
  });

  it('stops after maxFrames screens and encodes images as soon as they are complete', async () => {
    const run = fakeRun({ height: 200_000 });
    const result = await runCapture(run.deps);
    expect(result.cutAfter).toBe(maxFrames);
    // Each screen keeps the window less a margin at its top and bottom edge.
    const rows = maxFrames * (VIEW - 2 * MARGIN);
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
    expect(result).toMatchObject({ heights: [VIEW - MARGIN], cutAfter: 2 });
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

  it('stops when the page was reloaded or left: a step fails or brings nothing', async () => {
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
      answer: (step, call) => (step === 'restore' && call > 1 ? false : undefined),
    });
    expect(await reasonOf(run)).toBe('interrupted');
    expect(run.log).not.toContain('finish 1500');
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

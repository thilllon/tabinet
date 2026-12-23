import { describe, expect, it } from 'vitest';

import { POLICY } from '@/constants';
import type { PageMetrics, PageStep } from '@/lib/capture-page';
import type { DeviceLayout, Slice } from '@/lib/capture-plan';
import { CaptureError, type CaptureDeps, type Frame, runCapture } from '@/lib/capture-run';

interface FakeFrame extends Frame {
  shot: number;
}

const METRICS: PageMetrics = {
  ok: true,
  scrollHeight: 1500,
  viewLeft: 0,
  viewTop: 0,
  viewWidth: 785,
  viewHeight: 600,
  innerWidth: 800,
  innerHeight: 600,
  devicePixelRatio: 2,
  documentScrolls: true,
  url: 'https://example.com/long',
  title: 'Long page',
};

interface Run {
  deps: CaptureDeps<FakeFrame>;
  log: string[];
  shotTimes: number[];
  drawn: { shot: number; slices: Slice[] }[];
  layouts: DeviceLayout[];
  released: number[];
  progress: [number, number][];
}

/** Fake deps on a fake clock: every wait moves the clock, every step is logged. */
function fakeRun(
  options: {
    metrics?: unknown;
    failStep?: PageStep;
    failShot?: number;
    rateLimitShot?: number;
    hiddenAtShot?: number;
  } = {},
): Run {
  let clock = 0;
  let shots = 0;
  const run: Run = {
    log: [],
    shotTimes: [],
    drawn: [],
    layouts: [],
    released: [],
    progress: [],
    deps: {} as CaptureDeps<FakeFrame>,
  };
  run.deps = {
    inPage: async (step, arg) => {
      run.log.push(arg === undefined ? step : `${step} ${arg}`);
      clock += 20;
      if (step === options.failStep) {
        throw new Error(`${step} failed`);
      }
      if (step === 'prepare') {
        return options.metrics ?? METRICS;
      }
      return step === 'scroll' ? arg : true;
    },
    stillVisible: async () => options.hiddenAtShot !== shots,
    screenshot: async () => {
      if (shots === options.rateLimitShot && !run.log.includes('rate limited')) {
        run.log.push('rate limited');
        throw new Error('This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.');
      }
      if (shots === options.failShot) {
        throw new Error('capture failed');
      }
      run.shotTimes.push(clock);
      run.log.push(`shot ${shots}`);
      shots += 1;
      return `data:image/png;base64,${shots}`;
    },
    decode: async (dataUrl) => ({ width: 1600, height: 1200, shot: Number(dataUrl.split(',')[1]) }),
    release: (frame) => {
      run.released.push(frame.shot);
    },
    stitcher: (layout) => {
      run.layouts.push(layout);
      return {
        draw: (frame, slices) => {
          run.drawn.push({ shot: frame.shot, slices });
        },
        complete: async (part) => {
          if (part >= 0) {
            run.log.push(`complete ${part}`);
          }
        },
        finish: async () => layout.parts.map(() => new Blob(['png'], { type: 'image/png' })),
      };
    },
    wait: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    progress: (done, total) => {
      run.progress.push([done, total]);
    },
  };
  return run;
}

describe('runCapture', () => {
  it('restores, measures, captures top to bottom and hides fixed elements after the first', async () => {
    const run = fakeRun();
    const result = await runCapture(run.deps);
    expect(run.log).toEqual([
      'restore',
      'prepare',
      'scroll 0',
      'shot 0',
      'hide',
      'scroll 594',
      'shot 1',
      'scroll 900',
      'shot 2',
      'restore',
    ]);
    expect(result.width).toBe(1570);
    expect(result.heights).toEqual([3000]);
    expect(result.parts).toHaveLength(1);
    expect(result.truncated).toBe(false);
    expect(result.url).toBe('https://example.com/long');
    expect(result.title).toBe('Long page');
    expect(run.released).toEqual([1, 2, 3]);
    expect(run.progress).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it('takes the scale from the screenshot, not from devicePixelRatio', async () => {
    const run = fakeRun({ metrics: { ...METRICS, devicePixelRatio: 1 } });
    await runCapture(run.deps);
    expect(run.layouts[0]?.scale).toBe(2);
  });

  it('spaces screenshots by the frame interval', async () => {
    const run = fakeRun();
    await runCapture(run.deps);
    for (let index = 1; index < run.shotTimes.length; index += 1) {
      const gap = (run.shotTimes[index] ?? 0) - (run.shotTimes[index - 1] ?? 0);
      expect(gap).toBeGreaterThanOrEqual(POLICY.capture.frameIntervalMs);
    }
  });

  it('waits and tries once more when Chrome says screenshots came too fast', async () => {
    const run = fakeRun({ rateLimitShot: 1 });
    await runCapture(run.deps);
    expect(run.log.filter((line) => line.startsWith('shot'))).toEqual([
      'shot 0',
      'shot 1',
      'shot 2',
    ]);
  });

  it('restores the page when a screenshot fails', async () => {
    const run = fakeRun({ failShot: 1 });
    await expect(runCapture(run.deps)).rejects.toThrow('capture failed');
    expect(run.log.at(-1)).toBe('restore');
    expect(run.log).toContain('hide');
  });

  it('restores the page when scrolling fails, and still reports the first error', async () => {
    const run = fakeRun({ failStep: 'scroll' });
    await expect(runCapture(run.deps)).rejects.toThrow('scroll failed');
    expect(run.log.at(-1)).toBe('restore');
  });

  it('stops as interrupted when the tab is no longer the visible one', async () => {
    const run = fakeRun({ hiddenAtShot: 1 });
    const error = await runCapture(run.deps).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(CaptureError);
    expect(error instanceof CaptureError && error.reason).toBe('interrupted');
    expect(run.log.at(-1)).toBe('restore');
  });

  it('refuses a PDF and a page Chrome will not script', async () => {
    const pdf = await runCapture(fakeRun({ metrics: { ok: false, reason: 'pdf' } }).deps).catch(
      (err: unknown) => err,
    );
    expect(pdf instanceof CaptureError && pdf.reason).toBe('pdf');
    const closed = await runCapture(fakeRun({ failStep: 'prepare' }).deps).catch(
      (err: unknown) => err,
    );
    expect(closed instanceof CaptureError && closed.reason).toBe('restricted');
  });

  it('marks a page longer than maxFrames viewports as truncated', async () => {
    const run = fakeRun({ metrics: { ...METRICS, scrollHeight: 1_000_000 } });
    const result = await runCapture(run.deps);
    expect(result.truncated).toBe(true);
    expect(run.drawn).toHaveLength(POLICY.capture.maxFrames);
    expect(result.heights.reduce((sum, height) => sum + height, 0)).toBe(
      // Each frame keeps the viewport less a 2 px margin at its top and bottom edge.
      POLICY.capture.maxFrames * 596 * 2,
    );
    // Images are encoded as soon as the frames have passed them.
    expect(run.log).toContain('complete 0');
  });
});

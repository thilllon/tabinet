import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CAPTURE_STEP_KEY, POLICY, WHOLE_WINDOW } from '@/constants';
import type { CaptureDeps, CaptureResult } from '@/lib/capture-run';

import { getChromeFake } from './setup';

const store = vi.hoisted(() => ({
  hold: vi.fn<(record: { id: string }) => void>(),
  drop: vi.fn<(id: string) => void>(),
  dropWhenClosed: vi.fn<(id: string, previewTabId: number) => Promise<void>>(),
}));
const run = vi.hoisted(() => ({
  capture: vi.fn<(deps: CaptureDeps<ImageBitmap>) => Promise<CaptureResult>>(),
}));

vi.mock('@/lib/capture-store', () => ({
  holdCapture: store.hold,
  dropCapture: store.drop,
  dropWhenClosed: store.dropWhenClosed,
}));
vi.mock('@/lib/capture-run', async (original) => ({
  ...(await original<typeof import('@/lib/capture-run')>()),
  runCapture: run.capture,
}));

const TAB = { id: 7, index: 2, windowId: 1, url: 'https://example.com/' } as chrome.tabs.Tab;
const CLOSED = new Error('No window with id: 1.');

beforeEach(() => {
  store.hold.mockReset();
  store.drop.mockReset();
  store.dropWhenClosed.mockReset().mockResolvedValue();
  run.capture.mockReset().mockResolvedValue({
    title: 'Page',
    url: 'https://example.com/',
    width: 10,
    parts: [],
    heights: [],
    isCut: false,
  });
  const { runtime } = getChromeFake().chrome;
  Reflect.set(runtime, 'getURL', (path: string) => `chrome-extension://test/${path}`);
});

describe('what a capture asks Chrome for', () => {
  async function depsOfCapture(): Promise<CaptureDeps<ImageBitmap>> {
    const { captureFullPage } = await import('@/lib/full-page-capture');
    await captureFullPage(TAB);
    const [deps] = run.capture.mock.calls[0] ?? [];
    if (deps === undefined) {
      throw new Error('nothing was captured');
    }
    return deps;
  }

  it('is whether the tab is still the one on screen, in its window', async () => {
    const { stillVisible } = await depsOfCapture();
    const get = vi.fn<() => Promise<{ active: boolean; windowId: number }>>();
    Reflect.set(getChromeFake().chrome.tabs, 'get', get);
    get.mockResolvedValueOnce({ active: true, windowId: 1 });
    expect(await stillVisible()).toBe(true);
    get.mockResolvedValueOnce({ active: false, windowId: 1 });
    expect(await stillVisible()).toBe(false);
    get.mockResolvedValueOnce({ active: true, windowId: 2 });
    expect(await stillVisible()).toBe(false);
    get.mockRejectedValueOnce(new Error('No tab with id: 7.'));
    expect(await stillVisible()).toBe(false);
  });

  type Injected = { target: chrome.scripting.InjectionTarget; files?: string[]; args?: unknown[] };
  const start = { screen: 0, top: 0, seam: 0 };

  type Answer = { frameId: number; result?: unknown }[];

  it('is to put its script into the page once, then to run a step of it', async () => {
    const { inPage } = await depsOfCapture();
    const execute = vi.fn<(injection: Injected) => Promise<Answer>>();
    Reflect.set(getChromeFake().chrome.scripting, 'executeScript', execute);
    execute.mockImplementation(async ({ args }) => [
      { frameId: 0, result: args?.[1] === 'claim' ? WHOLE_WINDOW : 'an answer' },
    ]);
    expect(await inPage('prepare')).toBe('an answer');
    const target = { screen: 1, top: 432, seam: 438 };
    expect(await inPage('scroll', target)).toBe('an answer');
    expect(execute.mock.calls.map(([{ files, args }]) => files ?? args)).toEqual([
      ['assets/capture-script.js'],
      [CAPTURE_STEP_KEY, 'claim', start],
      [CAPTURE_STEP_KEY, 'prepare', start],
      [CAPTURE_STEP_KEY, 'scroll', target],
    ]);
    execute.mockResolvedValue([]);
    await expect(inPage('ready', target)).rejects.toThrow('no result');
  });

  /** Where the steps ran, in frames that have so many rows to scroll. */
  async function framesAsked(
    claims: unknown[],
    answerOfAll?: Promise<Answer>,
  ): Promise<chrome.scripting.InjectionTarget[]> {
    const { inPage } = await depsOfCapture();
    const execute = vi.fn<(injection: Injected) => Promise<Answer>>();
    Reflect.set(getChromeFake().chrome.scripting, 'executeScript', execute);
    execute.mockImplementation(async ({ target }) =>
      target.allFrames === true
        ? (answerOfAll ?? claims.map((result, index) => ({ frameId: index, result })))
        : [{ frameId: target.frameIds?.[0] ?? -1, result: claims[target.frameIds?.[0] ?? -1] }],
    );
    await inPage('prepare');
    await inPage('scroll', start);
    return execute.mock.calls.map(([{ target }]) => target);
  }
  const own = { tabId: 7, frameIds: [0] };
  const all = { tabId: 7, allFrames: true };

  it('is to go on in the page itself when that scrolls, without a look at its frames', async () => {
    expect(await framesAsked([WHOLE_WINDOW, 9000])).toEqual([own, own, own, own]);
  });

  it.each([
    ['the frame with the most to scroll', [0, 200, 3000, 0], 2],
    ['a frame rather than the few pixels around it', [4, 3000], 1],
    ['the page itself when nothing scrolls', [0, 0, 0], 0],
    ['the page itself when a frame says nothing', [0, undefined], 0],
  ])('is to go on in one frame otherwise: %s', async (_name, claims, frameId) => {
    const found = { tabId: 7, frameIds: [frameId] };
    expect(await framesAsked(claims)).toEqual([own, own, all, all, found, found]);
  });

  it('is not to wait for a frame that never gets its content', async () => {
    vi.useFakeTimers();
    try {
      const asked = framesAsked([0], new Promise(() => undefined));
      await vi.advanceTimersByTimeAsync(POLICY.capture.lateMs);
      expect(await asked).toEqual([own, own, all, own, own]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the preview tab of a capture', () => {
  it('opens next to the captured one', async () => {
    const { captureFullPage } = await import('@/lib/full-page-capture');
    await captureFullPage(TAB);
    const id = store.hold.mock.calls[0]?.[0].id ?? '';
    expect(getChromeFake().state.createdTabs).toEqual([
      {
        url: `chrome-extension://test/capture.html#${id}`,
        windowId: 1,
        index: 3,
        openerTabId: 7,
        active: true,
      },
    ]);
    expect(store.dropWhenClosed).toHaveBeenCalledWith(id, 1001);
    expect(store.drop).not.toHaveBeenCalled();
  });

  it('opens on its own when the captured tab is gone by then', async () => {
    const create = vi.spyOn(getChromeFake().chrome.tabs, 'create');
    create.mockRejectedValueOnce(CLOSED);
    const { captureFullPage } = await import('@/lib/full-page-capture');
    await captureFullPage(TAB);
    const id = store.hold.mock.calls[0]?.[0].id ?? '';
    expect(create).toHaveBeenLastCalledWith({
      url: `chrome-extension://test/capture.html#${id}`,
      active: true,
    });
    expect(store.dropWhenClosed).toHaveBeenCalledOnce();
    expect(store.drop).not.toHaveBeenCalled();
  });

  it('that cannot be opened at all leaves nothing held', async () => {
    const create = vi.spyOn(getChromeFake().chrome.tabs, 'create');
    create.mockRejectedValue(CLOSED);
    const { captureFullPage } = await import('@/lib/full-page-capture');
    await expect(captureFullPage(TAB)).rejects.toThrow('No window');
    expect(create).toHaveBeenCalledTimes(2);
    expect(store.drop).toHaveBeenCalledWith(store.hold.mock.calls[0]?.[0].id);
  });
});

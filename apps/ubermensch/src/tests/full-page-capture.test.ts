import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getChromeFake } from './setup';

const store = vi.hoisted(() => ({
  hold: vi.fn<(record: { id: string }) => void>(),
  drop: vi.fn<(id: string) => void>(),
}));

vi.mock('@/lib/capture-store', () => ({ holdCapture: store.hold, dropCapture: store.drop }));
vi.mock('@/lib/capture-run', async (original) => ({
  ...(await original<typeof import('@/lib/capture-run')>()),
  runCapture: async () => ({
    title: 'Page',
    url: 'https://example.com/',
    width: 10,
    parts: [],
    heights: [],
    cutAfter: undefined,
  }),
}));

const TAB = { id: 7, index: 2, windowId: 1, url: 'https://example.com/' } as chrome.tabs.Tab;
const CLOSED = new Error('No window with id: 1.');

describe('the preview tab of a capture', () => {
  beforeEach(() => {
    store.hold.mockReset();
    store.drop.mockReset();
    const { runtime } = getChromeFake().chrome;
    Reflect.set(runtime, 'getURL', (path: string) => `chrome-extension://test/${path}`);
  });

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

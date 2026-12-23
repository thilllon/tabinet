import { describe, expect, it, vi } from 'vitest';

import { getChromeFake } from './setup';

const store = vi.hoisted(() => ({
  put: vi.fn<(record: { id: string }) => Promise<void>>(),
  remove: vi.fn<(id: string) => Promise<void>>(),
}));

vi.mock('@/lib/capture-store', () => ({ putCapture: store.put, deleteCapture: store.remove }));
vi.mock('@/lib/capture-run', async (original) => ({
  ...(await original<typeof import('@/lib/capture-run')>()),
  runCapture: async () => ({
    title: 'Page',
    url: 'https://example.com/',
    width: 10,
    parts: [],
    heights: [],
    truncated: false,
  }),
}));

describe('captureFullPage', () => {
  it('deletes the stored capture when its preview tab cannot be opened', async () => {
    store.put.mockReset().mockResolvedValue(undefined);
    store.remove.mockReset().mockResolvedValue(undefined);
    const fake = getChromeFake();
    Reflect.set(fake.chrome.runtime, 'getURL', (path: string) => `chrome-extension://test/${path}`);
    vi.spyOn(fake.chrome.tabs, 'create').mockRejectedValueOnce(new Error('No window with id: 1.'));
    const { captureFullPage } = await import('@/lib/full-page-capture');
    const tab = { id: 7, index: 0, windowId: 1, url: 'https://example.com/' } as chrome.tabs.Tab;
    await expect(captureFullPage(tab)).rejects.toThrow('No window');
    const stored = store.put.mock.calls[0]?.[0];
    expect(stored).toBeDefined();
    expect(store.remove).toHaveBeenCalledWith(stored?.id);
  });
});

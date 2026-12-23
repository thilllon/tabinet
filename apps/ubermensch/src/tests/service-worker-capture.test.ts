import { afterEach, describe, expect, it, vi } from 'vitest';

import { POLICY } from '@/constants';

import { getChromeFake } from './setup';

vi.mock('../content-script.ts?iife', () => ({ default: 'assets/content-script.js' }));

const capture = vi.hoisted(() => ({
  run: vi.fn<(tab: chrome.tabs.Tab) => Promise<void>>(),
  swept: vi.fn<(cutoff: number) => Promise<number>>(),
}));

vi.mock('@/lib/full-page-capture', () => ({ captureFullPage: capture.run }));
vi.mock('@/lib/capture-store', () => ({ sweepCaptures: capture.swept }));

async function loadWorker(): Promise<void> {
  vi.resetModules();
  capture.run.mockReset().mockResolvedValue(undefined);
  capture.swept.mockReset().mockResolvedValue(0);
  await import('@/service-worker');
}

function tab(url: string | undefined, id = 7): chrome.tabs.Tab {
  return { id, url, index: 0, windowId: 1, title: 'Page' } as chrome.tabs.Tab;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the full-page capture wiring', () => {
  it('adds "Capture full page" to the icon menu on install and startup, once', async () => {
    await loadWorker();
    const fake = getChromeFake();
    fake.fire.installed();
    await vi.waitFor(() => {
      expect(fake.state.menus).toEqual([
        { id: 'capture-full-page', title: 'Capture full page', contexts: ['action'] },
      ]);
    });
    fake.fire.startup();
    await vi.waitFor(() => {
      expect(capture.swept).toHaveBeenCalledTimes(2);
    });
    expect(fake.state.menus).toHaveLength(1);
  });

  it('deletes every stored capture when Chrome starts, whatever its age', async () => {
    await loadWorker();
    getChromeFake().fire.startup();
    await vi.waitFor(() => {
      expect(capture.swept).toHaveBeenCalledTimes(1);
    });
    expect(capture.swept.mock.calls[0]?.[0]).toBe(Number.POSITIVE_INFINITY);
  });

  it('deletes captures older than the keep time before each capture', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(10 * POLICY.capture.keepMs);
    await loadWorker();
    getChromeFake().fire.command('capture-full-page', tab('https://example.com/'));
    await vi.waitFor(() => {
      expect(capture.run).toHaveBeenCalledTimes(1);
    });
    expect(capture.swept).toHaveBeenCalledTimes(1);
    expect(capture.swept.mock.invocationCallOrder[0]).toBeLessThan(
      capture.run.mock.invocationCallOrder[0] ?? 0,
    );
    const cutoff = capture.swept.mock.calls[0]?.[0] ?? 0;
    expect(cutoff).toBe(9 * POLICY.capture.keepMs);
  });

  it('still captures when the sweep fails', async () => {
    await loadWorker();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    capture.swept.mockRejectedValueOnce(new Error('no IndexedDB'));
    getChromeFake().fire.command('capture-full-page', tab('https://example.com/'));
    await vi.waitFor(() => {
      expect(capture.run).toHaveBeenCalledTimes(1);
    });
  });

  it('tries the page itself when the event tab carries no url', async () => {
    await loadWorker();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fake = getChromeFake();
    fake.fire.command('capture-full-page', tab(undefined, 8));
    await vi.waitFor(() => {
      expect(capture.run).toHaveBeenCalledTimes(1);
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('without its url'));
    expect(fake.state.badges.get(8)?.text ?? '').toBe('');
  });

  it('captures from the command and from the menu item', async () => {
    await loadWorker();
    const fake = getChromeFake();
    fake.fire.command('capture-full-page', tab('https://example.com/'));
    await vi.waitFor(() => {
      expect(capture.run).toHaveBeenCalledTimes(1);
    });
    fake.fire.menuClicked('capture-full-page', tab('https://example.com/b'));
    await vi.waitFor(() => {
      expect(capture.run).toHaveBeenCalledTimes(2);
    });
    expect(capture.run.mock.calls[1]?.[0].url).toBe('https://example.com/b');
    fake.fire.command('something-else', tab('https://example.com/'));
    fake.fire.menuClicked('something-else', tab('https://example.com/'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(capture.run).toHaveBeenCalledTimes(2);
  });

  it('ignores a second trigger while a capture runs', async () => {
    await loadWorker();
    let finish = (): void => undefined;
    capture.run.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const fake = getChromeFake();
    fake.fire.command('capture-full-page', tab('https://example.com/'));
    await vi.waitFor(() => {
      expect(capture.run).toHaveBeenCalledTimes(1);
    });
    fake.fire.command('capture-full-page', tab('https://example.com/'));
    fake.fire.menuClicked('capture-full-page', tab('https://example.com/'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(capture.run).toHaveBeenCalledTimes(1);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 10));
    fake.fire.command('capture-full-page', tab('https://example.com/'));
    await vi.waitFor(() => {
      expect(capture.run).toHaveBeenCalledTimes(2);
    });
  });

  it('refuses a restricted page with the ! badge and the reason, then clears it', async () => {
    await loadWorker();
    vi.useFakeTimers();
    const fake = getChromeFake();
    fake.fire.command('capture-full-page', tab('chrome://settings/', 3));
    await vi.waitFor(() => {
      expect(fake.state.badges.get(3)?.text).toBe('!');
    });
    expect(fake.state.badges.get(3)?.title).toBe(
      'Übermensch: Chrome does not let extensions capture this page.',
    );
    expect(capture.run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(POLICY.capture.errorBadgeMs);
    expect(fake.state.badges.get(3)).toMatchObject({
      text: '',
      title: 'Übermensch: open settings',
    });
  });

  it('asks for file access before capturing a local file', async () => {
    await loadWorker();
    const fake = getChromeFake();
    fake.fire.command('capture-full-page', tab('file:///page.html', 4));
    await vi.waitFor(() => {
      expect(fake.state.badges.get(4)?.title).toContain('Allow access to file URLs');
    });
    fake.state.fileAccess = true;
    fake.fire.command('capture-full-page', tab('file:///page.html', 4));
    await vi.waitFor(() => {
      expect(capture.run).toHaveBeenCalledTimes(1);
    });
  });

  it('shows the reason a capture failed, and a plain failure for an unknown error', async () => {
    await loadWorker();
    const { CaptureError } = await import('@/lib/capture-run');
    const fake = getChromeFake();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    capture.run.mockRejectedValueOnce(new CaptureError('pdf'));
    fake.fire.command('capture-full-page', tab('https://example.com/x.pdf', 5));
    await vi.waitFor(() => {
      expect(fake.state.badges.get(5)?.title).toBe(
        'Übermensch: A PDF cannot be captured as a full page.',
      );
    });
    capture.run.mockRejectedValueOnce(new Error('boom'));
    fake.fire.command('capture-full-page', tab('https://example.com/', 6));
    await vi.waitFor(() => {
      expect(fake.state.badges.get(6)?.title).toBe('Übermensch: The page could not be captured.');
    });
  });

  it('refuses an incognito tab, so nothing of it is stored outside incognito', async () => {
    await loadWorker();
    const fake = getChromeFake();
    fake.fire.command('capture-full-page', { ...tab('https://example.com/', 8), incognito: true });
    await vi.waitFor(() => {
      expect(fake.state.badges.get(8)?.title).toBe(
        "Übermensch: You can't capture an incognito tab: the screenshot would be kept outside incognito.",
      );
    });
    expect(capture.run).not.toHaveBeenCalled();
  });

  it('does nothing without a tab', async () => {
    await loadWorker();
    getChromeFake().fire.command('capture-full-page');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(capture.run).not.toHaveBeenCalled();
  });
});

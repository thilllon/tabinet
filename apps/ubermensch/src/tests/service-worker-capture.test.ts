import { afterEach, describe, expect, it, vi } from 'vitest';

import { POLICY } from '@/constants';

import { FAKE_EXTENSION_ID } from './chrome-fake';
import { getChromeFake } from './setup';

const capture = vi.hoisted(() => ({
  run: vi.fn<(tab: chrome.tabs.Tab) => Promise<void>>(),
}));

vi.mock('@/lib/full-page-capture', () => ({ captureFullPage: capture.run }));

async function loadWorker(): Promise<void> {
  vi.resetModules();
  capture.run.mockReset().mockResolvedValue(undefined);
  await import('@/service-worker');
}

function tab(url: string | undefined, id = 7): chrome.tabs.Tab {
  return { id, url, index: 0, windowId: 1, title: 'Page' } as chrome.tabs.Tab;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the icon during and after a capture', () => {
  it('shows the progress, and nothing any more once the image is there', async () => {
    await loadWorker();
    const { showCaptureProgress } = await import('@/lib/capture-badge');
    const fake = getChromeFake();
    const during: unknown[] = [];
    capture.run.mockImplementation(async () => {
      await showCaptureProgress(7, 1, 2);
      during.push(fake.state.badges.get(7)?.text, fake.state.session.get('capturing'));
    });
    fake.fire.command('capture-full-page', tab('https://example.com/'));
    await vi.waitFor(() => {
      expect(fake.state.badges.get(7)).toMatchObject({
        text: '',
        title: 'Übermensch: open settings',
      });
    });
    expect(during).toEqual(['50%', 7]);
    await vi.waitFor(() => {
      expect(fake.state.session.has('capturing')).toBe(false);
    });
  });

  it('says that it failed when the worker was stopped half way', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = getChromeFake();
    fake.state.session.set('capturing', 9);
    await loadWorker();
    await vi.waitFor(() => {
      expect(fake.state.badges.get(9)).toMatchObject({
        text: '!',
        title: 'Übermensch: The page could not be captured.',
      });
    });
    expect(fake.state.session.has('capturing')).toBe(false);
  });

  it('says so too when what wakes the new worker is a capture in another tab', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = getChromeFake();
    fake.state.session.set('capturing', 9);
    fake.state.badges.set(9, { text: '40%' });
    // As in Chrome, the event is there before the storage has answered.
    const { session } = fake.chrome.storage;
    const read = session.get.bind(session) as (keys: string) => Promise<Record<string, unknown>>;
    Reflect.set(session, 'get', async (keys: string) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return read(keys);
    });
    await loadWorker();
    fake.fire.command('capture-full-page', tab('https://example.com/'));
    await vi.waitFor(() => {
      expect(capture.run).toHaveBeenCalledTimes(1);
      expect(fake.state.badges.get(7)?.text).toBe('');
    });
    expect(fake.state.badges.get(9)?.text).toBe('!');
    await vi.waitFor(() => {
      expect(fake.state.session.has('capturing')).toBe(false);
    });
  });

  it('tells the person in the tab they went to that the capture has ended', async () => {
    await loadWorker();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { CaptureError } = await import('@/lib/capture-run');
    const fake = getChromeFake();
    fake.state.tabs = [
      { id: 7, url: 'https://example.com/' },
      { id: 8, url: 'https://example.com/b', active: true },
      { id: 9, url: 'https://example.com/c' },
    ];
    capture.run.mockRejectedValueOnce(new CaptureError('interrupted'));
    fake.fire.command('capture-full-page', tab('https://example.com/'));
    const why = 'Übermensch: The capture stopped because the page, its tab or its window changed.';
    await vi.waitFor(() => {
      expect(fake.state.badges.get(7)?.text).toBe('!');
      expect(fake.state.badges.get(8)).toMatchObject({ text: '!' });
    });
    expect(fake.state.badges.get(8)?.title).toContain(why);
    expect(fake.state.badges.has(9)).toBe(false);
    // What is wrong with the page itself is said there only.
    capture.run.mockRejectedValueOnce(new CaptureError('pdf'));
    fake.state.badges.clear();
    fake.fire.command('capture-full-page', tab('https://example.com/'));
    await vi.waitFor(() => {
      expect(fake.state.badges.get(7)?.text).toBe('!');
    });
    expect(fake.state.badges.has(8)).toBe(false);
  });

  it('keeps what was said last, for as long as it is meant to stay', async () => {
    vi.useFakeTimers();
    const { showCaptureFailure, showCaptureProgress } = await import('@/lib/capture-badge');
    const { badges } = getChromeFake().state;
    const { errorBadgeMs } = POLICY.capture;
    await showCaptureFailure(7, 'zoomed');
    await vi.advanceTimersByTimeAsync(errorBadgeMs - 1000);
    await showCaptureProgress(7, 1, 2);
    await vi.advanceTimersByTimeAsync(errorBadgeMs);
    expect(badges.get(7)?.text).toBe('50%');
    await showCaptureFailure(7, 'zoomed');
    await vi.advanceTimersByTimeAsync(errorBadgeMs - 1000);
    await showCaptureFailure(7, 'failed');
    await vi.advanceTimersByTimeAsync(errorBadgeMs - 1000);
    expect(badges.get(7)?.text).toBe('!');
    await vi.advanceTimersByTimeAsync(1000);
    expect(badges.get(7)?.text).toBe('');
  });
});

describe('the full-page capture wiring', () => {
  it('adds one item to the icon menu on install, and again in the language at startup', async () => {
    await loadWorker();
    const failed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = getChromeFake();
    fake.fire.installed();
    await vi.waitFor(() => {
      expect(fake.state.menus).toEqual([
        { id: 'capture-full-page', title: 'Capture full page', contexts: ['action'] },
      ]);
    });
    fake.state.language = 'es';
    fake.fire.startup();
    await vi.waitFor(() => {
      expect(fake.state.menus.map(({ title }) => title)).toEqual(['Capturar la página completa']);
    });
    expect(failed).not.toHaveBeenCalled();
  });

  it('hands a capture over to its own preview page only, and only once', async () => {
    await loadWorker();
    const { holdCapture } = await import('@/lib/capture-store');
    const { fire } = getChromeFake();
    const request = { type: 'ubermensch:take-capture', id: 'x' };
    const preview = {
      id: FAKE_EXTENSION_ID,
      url: `chrome-extension://${FAKE_EXTENSION_ID}/capture.html#x`,
    };
    expect(await fire.message(request, preview)).toBe(false); // nothing held
    holdCapture({
      id: 'x',
      title: 'T',
      url: 'https://example.com/',
      capturedAt: 1,
      width: 1,
      parts: [new Blob(['png'])],
      heights: [1],
      isCut: false,
    });
    const page = { id: FAKE_EXTENSION_ID, url: 'https://docs.google.com/document/d/x/edit' };
    expect(await fire.message(request, page)).toBe(false);
    expect(await fire.message(request, preview)).toBe(true);
    expect(await fire.message(request, preview)).toBe(false);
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

  it('refuses an incognito tab, so nothing of it is kept outside incognito', async () => {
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

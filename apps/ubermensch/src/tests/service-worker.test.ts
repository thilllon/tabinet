import { beforeEach, describe, expect, it, vi } from 'vitest';

import { STOP_MESSAGE } from '@/lib/messages';
import { saveToken } from '@/lib/token-store';

import { FAKE_EXTENSION_ID } from './chrome-fake';
import { createFakeDrive, type FakeDrive } from './drive-fetch';
import { getChromeFake } from './setup';

vi.mock('../content-script.ts?iife', () => ({ default: 'assets/content-script.js' }));
// IndexedDB is not there under Node; the capture wiring has its own test.
vi.mock('@/lib/capture-store', () => ({ sweepCaptures: async () => 0 }));

/** A fresh worker on this test's fake; the OAuth client is set on the same fresh module graph. */
async function loadWorker(clientId = ''): Promise<void> {
  vi.resetModules();
  const oauth = await import('@/lib/google-oauth');
  oauth.overrideOAuthConfig(() => ({ clientId, scopes: ['s'] }));
  await import('@/service-worker');
}

const DOCS_SENDER = {
  id: 'abcdefghijklmnopabcdefghijklmnop',
  url: 'https://docs.google.com/document/d/x/edit',
};
const REQUEST = {
  type: 'ubermensch:get-path',
  doc: { kind: 'document', fileId: '1AbCdEfGhIjKlMnOp' },
  account: {},
};

const DOCS_ACCESS = { origins: ['https://docs.google.com/*'] };

describe('the service worker', () => {
  it('registers the content script on install only when access is granted', async () => {
    await loadWorker();
    const fake = getChromeFake();
    fake.fire.installed();
    await vi.waitFor(() => {
      expect(fake.state.registered.size).toBe(0);
    });
    await chrome.permissions.request(DOCS_ACCESS);
    await vi.waitFor(() => {
      expect(fake.state.registered.get('drive-path')?.js).toEqual(['assets/content-script.js']);
    });
    await chrome.permissions.remove(DOCS_ACCESS);
    await vi.waitFor(() => {
      expect(fake.state.registered.size).toBe(0);
    });
  });

  it('tells every open tab to stop when access is switched off', async () => {
    await loadWorker();
    const { state } = getChromeFake();
    await chrome.permissions.request(DOCS_ACCESS);
    state.tabs = [
      { id: 1, url: 'https://example.com/' },
      { id: 2, url: 'https://docs.google.com/document/d/abc/edit', script: 'frozen' },
      { id: 3, url: 'https://docs.google.com/document/d/def/edit', script: 'running' },
    ];
    await chrome.permissions.remove(DOCS_ACCESS);
    // Neither the tab without a script nor the one that never answers holds up the last.
    await vi.waitFor(() => {
      expect(state.tabMessages).toEqual(
        [1, 2, 3].map((tabId) => ({ tabId, message: STOP_MESSAGE })),
      );
    });
  });

  it('ends with what access is now, however fast it was switched off and on', async () => {
    await loadWorker();
    const { state } = getChromeFake();
    await chrome.permissions.request(DOCS_ACCESS);
    await vi.waitFor(() => {
      expect(state.registered.size).toBe(1);
    });
    state.tabs = [
      { id: 1, url: 'https://docs.google.com/document/d/abc/edit', script: 'frozen' },
      { id: 2, url: 'https://docs.google.com/document/d/def/edit', script: 'running' },
    ];
    // Chrome is slow to take the script off the list.
    const { unregisterContentScripts } = chrome.scripting;
    let unregister = (): void => undefined;
    vi.spyOn(chrome.scripting, 'unregisterContentScripts').mockImplementationOnce(
      async (filter?: chrome.scripting.ContentScriptFilter) => {
        await new Promise<void>((resolve) => {
          unregister = resolve;
        });
        await unregisterContentScripts(filter);
      },
    );
    await chrome.permissions.remove(DOCS_ACCESS);
    await vi.waitFor(() => {
      expect(chrome.scripting.unregisterContentScripts).toHaveBeenCalled();
    });
    await chrome.permissions.request(DOCS_ACCESS);
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    unregister();
    await vi.waitFor(() => {
      expect(state.injected).toEqual([{ tabId: 2, files: ['assets/content-script.js'] }]);
    });
    expect(state.registered.size).toBe(1);
    // A frozen tab would hear it only once it is looked at again, and end its copy then.
    expect(state.tabMessages).toEqual([]);
  });

  it('tells no tab to stop once access is back', async () => {
    await loadWorker();
    const { state } = getChromeFake();
    await chrome.permissions.request(DOCS_ACCESS);
    await vi.waitFor(() => {
      expect(state.registered.size).toBe(1);
    });
    state.tabs = [{ id: 1, url: 'https://docs.google.com/document/d/abc/edit', script: 'running' }];
    await Promise.all([
      chrome.permissions.remove(DOCS_ACCESS),
      chrome.permissions.request(DOCS_ACCESS),
    ]);
    await vi.waitFor(() => {
      expect(state.injected).toHaveLength(1);
    });
    expect(state.tabMessages).toEqual([]);
    expect(state.registered.size).toBe(1);
  });

  it('tells the open tabs to stop also when Chrome does not take the script off the list', async () => {
    await loadWorker();
    const { state } = getChromeFake();
    await chrome.permissions.request(DOCS_ACCESS);
    await vi.waitFor(() => {
      expect(state.registered.size).toBe(1);
    });
    state.tabs = [{ id: 1, url: 'https://docs.google.com/document/d/abc/edit', script: 'running' }];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(chrome.scripting, 'unregisterContentScripts').mockRejectedValueOnce(new Error('no'));
    await chrome.permissions.remove(DOCS_ACCESS);
    await vi.waitFor(() => {
      expect(state.tabMessages).toEqual([{ tabId: 1, message: STOP_MESSAGE }]);
    });
    await chrome.permissions.request(DOCS_ACCESS); // one failure does not end the turns
    await vi.waitFor(() => {
      expect(state.injected).toHaveLength(1);
    });
  });

  it('refuses a page that still asks, or signs in, after access was switched off', async () => {
    await loadWorker('client');
    const { state, fire } = getChromeFake();
    expect(await fire.message(REQUEST, DOCS_SENDER)).toEqual(STOP_MESSAGE);
    expect(await fire.message({ ...REQUEST, type: 'ubermensch:sign-in' }, DOCS_SENDER)).toEqual(
      STOP_MESSAGE,
    );
    expect(state.authRequests).toEqual([]);
  });

  describe('when access is switched off before the answer is there', () => {
    const ASKED = { ...REQUEST, account: { email: 'kim@example.com' } };
    const TOKEN = { accessToken: 'token-1', email: 'kim@example.com', expiresAt: Infinity };
    let drive: FakeDrive;

    beforeEach(async () => {
      drive = createFakeDrive(
        [
          { id: REQUEST.doc.fileId, name: 'Plan', parents: ['f1'] },
          { id: 'f1', name: 'Projects', parents: ['root-id'] },
          { id: 'root-id', name: 'My Drive' },
        ],
        { email: TOKEN.email },
      );
      vi.stubGlobal('fetch', drive.fetch);
      await loadWorker('client');
      await chrome.permissions.request(DOCS_ACCESS);
      return () => {
        vi.unstubAllGlobals();
      };
    });

    it('reads no further folder, and keeps nothing of the one it was reading', async () => {
      const { state, fire } = getChromeFake();
      await saveToken(['e.kim@example.com'], TOKEN);
      vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        if (input.includes('/files/f1')) {
          await chrome.permissions.remove(DOCS_ACCESS);
        }
        return drive.fetch(input, init);
      });
      expect(await fire.message(ASKED, DOCS_SENDER)).toEqual({ state: 'error', reason: 'network' });
      expect(drive.requests).toHaveLength(2); // the file, and the folder it was at
      expect([...state.session.keys()]).toEqual(['token:e.kim@example.com']);
    });

    it("does not use, or keep, a sign-in that ends in Google's window after that", async () => {
      const { state, fire } = getChromeFake();
      state.authAnswer = (url) => {
        state.grantedOrigins.clear();
        return `https://${FAKE_EXTENSION_ID}.chromiumapp.org/#access_token=token-1&expires_in=3600&state=${new URL(url).searchParams.get('state') ?? ''}`;
      };
      const signIn = { ...ASKED, type: 'ubermensch:sign-in' };
      expect(await fire.message(signIn, DOCS_SENDER)).toEqual({
        state: 'error',
        reason: 'network',
      });
      expect(state.authRequests).toHaveLength(1);
      expect(drive.requests).toEqual([]);
      expect(state.session.size).toBe(0);
    });
  });

  it('puts the new version into open Docs tabs after an update, and only then', async () => {
    await loadWorker();
    const { state, fire } = getChromeFake();
    state.grantedOrigins.add('https://docs.google.com/*');
    state.tabs = [{ id: 1, url: 'https://docs.google.com/document/d/abc/edit' }];
    fire.installed('install');
    await vi.waitFor(() => {
      expect(state.registered.size).toBe(1);
    });
    expect(state.injected).toEqual([]);
    fire.installed('update');
    await vi.waitFor(() => {
      expect(state.injected).toEqual([{ tabId: 1, files: ['assets/content-script.js'] }]);
    });
  });

  it('opens the options page on an icon click', async () => {
    await loadWorker();
    getChromeFake().fire.actionClicked();
    expect(getChromeFake().state.optionsOpened).toBe(1);
  });

  it('answers its own content script on Docs and ignores everyone else', async () => {
    await loadWorker('');
    const fake = getChromeFake();
    await chrome.permissions.request(DOCS_ACCESS);
    expect(await fake.fire.message(REQUEST, DOCS_SENDER)).toEqual({ state: 'not-configured' });
    expect(
      await fake.fire.message(REQUEST, { ...DOCS_SENDER, url: 'https://example.com/' }),
    ).toBeUndefined();
    expect(await fake.fire.message({ type: 'nope' }, DOCS_SENDER)).toBeUndefined();
  });

  it('asks for a sign-in, and never opens one, for a plain request', async () => {
    await loadWorker('client');
    const fake = getChromeFake();
    await chrome.permissions.request(DOCS_ACCESS);
    expect(await fake.fire.message(REQUEST, DOCS_SENDER)).toEqual({ state: 'needs-sign-in' });
    expect(fake.state.authRequests).toEqual([]);
  });
});

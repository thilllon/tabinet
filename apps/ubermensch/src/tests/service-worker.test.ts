import { describe, expect, it, vi } from 'vitest';

import { STOP_MESSAGE } from '@/lib/messages';

import { getChromeFake } from './setup';

vi.mock('../content-script.ts?iife', () => ({ default: 'assets/content-script.js' }));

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

  it('refuses a page that still asks, or signs in, after access was switched off', async () => {
    await loadWorker('client');
    const { state, fire } = getChromeFake();
    expect(await fire.message(REQUEST, DOCS_SENDER)).toEqual(STOP_MESSAGE);
    expect(await fire.message({ ...REQUEST, type: 'ubermensch:sign-in' }, DOCS_SENDER)).toEqual(
      STOP_MESSAGE,
    );
    expect(state.authRequests).toEqual([]);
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

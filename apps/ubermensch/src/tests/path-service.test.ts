import { describe, expect, it, vi } from 'vitest';

import { POLICY } from '@/constants';
import { overrideOAuthConfig } from '@/lib/google-oauth';
import { answerPath, signInAndAnswer } from '@/lib/path-service';
import { readToken, saveToken } from '@/lib/token-store';
import type { DocRef } from '@/types';

import { FAKE_EXTENSION_ID } from './chrome-fake';
import { createFakeDrive, type FakeDrive } from './drive-fetch';
import { getChromeFake } from './setup';

const DOC: DocRef = { kind: 'document', fileId: 'doc-1234567890' };
const HINT = { email: 'kim@example.com' };

function myDrive(): FakeDrive {
  return createFakeDrive(
    [
      { id: 'doc-1234567890', name: 'Plan', parents: ['f1'] },
      { id: 'f1', name: 'Projects', parents: ['root-id'] },
      { id: 'root-id', name: 'My Drive' },
    ],
    { email: 'kim@example.com' },
  );
}

async function signedIn(drive: FakeDrive): Promise<void> {
  await saveToken(['e.kim@example.com'], {
    accessToken: drive.token,
    email: drive.email,
    expiresAt: 10 * 60 * 60 * 1000,
  });
}

function setup(): {
  drive: FakeDrive;
  clock: { now: number };
  deps: { fetch: FakeDrive['fetch']; now: () => number };
} {
  overrideOAuthConfig(() => ({ clientId: 'client', scopes: ['s'] }));
  const drive = myDrive();
  const clock = { now: 1000 };
  return { drive, clock, deps: { fetch: drive.fetch, now: () => clock.now } };
}

describe('answerPath', () => {
  it('says so when sign-in is not configured, without touching storage or the network', async () => {
    overrideOAuthConfig(() => ({ clientId: '', scopes: [] }));
    const drive = myDrive();
    expect(await answerPath(DOC, HINT, { fetch: drive.fetch, now: () => 0 })).toEqual({
      state: 'not-configured',
    });
    expect(drive.requests).toEqual([]);
  });

  it('asks for a sign-in when the account has no token, and never opens one itself', async () => {
    const { drive, deps } = setup();
    expect(await answerPath(DOC, HINT, deps)).toEqual({ state: 'needs-sign-in' });
    expect(getChromeFake().state.authRequests).toEqual([]);
    expect(drive.requests).toEqual([]);
  });

  it('asks Drive for the open file every time, and for its folders once they expired', async () => {
    const { drive, clock, deps } = setup();
    await signedIn(drive);
    const first = await answerPath(DOC, HINT, deps);
    expect(first).toEqual({
      state: 'ready',
      path: {
        kind: 'path',
        partial: false,
        segments: [
          { id: 'root-id', name: 'My Drive', kind: 'my-drive' },
          { id: 'f1', name: 'Projects', kind: 'folder' },
        ],
      },
    });
    const asked = drive.requests.length;
    expect(
      drive.requests.every((url) => url.startsWith('https://www.googleapis.com/drive/v3/')),
    ).toBe(true);
    expect(drive.requests[0]).toContain(
      'fields=id%2Cname%2Cparents%2CdriveId%2Cowners%28displayName%29%2CmimeType',
    );
    expect(drive.requests[0]).toContain('supportsAllDrives=true');

    expect(await answerPath(DOC, HINT, deps)).toEqual(first);
    expect(drive.requests.length).toBe(asked + 1);

    clock.now += POLICY.cache.folderTtlMs;
    expect(await answerPath(DOC, HINT, deps)).toEqual(first);
    // The file, its folder and the root folder; the root's id is kept longer.
    expect(drive.requests.length).toBe(asked + 4);
  });

  it('shows a move at once', async () => {
    const { drive, deps } = setup();
    await signedIn(drive);
    await answerPath(DOC, HINT, deps);
    drive.files.set('f2', { id: 'f2', name: 'Finance', parents: ['root-id'] });
    drive.files.set(DOC.fileId, { id: DOC.fileId, name: 'Plan', parents: ['f2'] });
    expect(await answerPath(DOC, HINT, deps)).toMatchObject({
      path: { segments: [{ kind: 'my-drive' }, { name: 'Finance' }] },
    });
  });

  it('starts a file of a shared drive at the drive, and never asks for the drive itself', async () => {
    const { drive, deps } = setup();
    await signedIn(drive);
    drive.files.set('doc-1234567890', {
      id: 'doc-1234567890',
      name: 'Budget',
      parents: ['f2'],
      driveId: 'drive1',
    });
    drive.files.set('f2', { id: 'f2', name: 'Finance', parents: ['drive1'], driveId: 'drive1' });
    expect(await answerPath(DOC, HINT, deps)).toEqual({
      state: 'ready',
      path: {
        kind: 'path',
        partial: false,
        segments: [
          { id: 'drive1', name: '', kind: 'shared-drive' },
          { id: 'f2', name: 'Finance', kind: 'folder' },
        ],
      },
    });
    // It answers only to a scope that also opens file contents.
    expect(drive.requests.filter((url) => url.includes('/drives/'))).toEqual([]);
  });

  it('drops a refused token and asks for a sign-in again', async () => {
    const { drive, deps } = setup();
    await signedIn(drive);
    drive.token = 'rotated';
    expect(await answerPath(DOC, HINT, deps)).toEqual({ state: 'needs-sign-in' });
    expect(await readToken('e.kim@example.com', 0)).toBeUndefined();
  });

  it('reports a network failure and caches nothing', async () => {
    const { drive, deps } = setup();
    await signedIn(drive);
    drive.failNetwork = true;
    expect(await answerPath(DOC, HINT, deps)).toEqual({ state: 'error', reason: 'network' });
    drive.failNetwork = false;
    expect((await answerPath(DOC, HINT, deps)).state).toBe('ready');
  });

  it('hides the location of a file the account cannot read', async () => {
    const { drive, deps } = setup();
    await signedIn(drive);
    drive.files.delete('doc-1234567890');
    expect(await answerPath(DOC, HINT, deps)).toEqual({ state: 'ready', path: { kind: 'hidden' } });
  });

  it('takes it for the wrong account when the page did not name one, and offers another', async () => {
    const { drive, deps } = setup();
    await saveToken(['u.0'], { accessToken: drive.token, email: drive.email, expiresAt: 1e9 });
    drive.files.delete('doc-1234567890');
    const page = { index: 0 };
    const wrong = { state: 'error', reason: 'wrong-account' };
    expect(await answerPath(DOC, page, deps)).toEqual(wrong);
    await signInAndAnswer(DOC, page, deps);
    expect(getChromeFake().state.authRequests).toHaveLength(1);
  });

  it('offers to try again when Drive refuses for now, and remembers nothing of it', async () => {
    const { drive, deps } = setup();
    await signedIn(drive);
    // A limit or a policy, not a missing right: Google answers that with a 404.
    for (const id of ['f1', 'doc-1234567890']) {
      drive.forbidden.add(id);
      expect(await answerPath(DOC, HINT, deps)).toEqual({ state: 'error', reason: 'network' });
      drive.forbidden.clear();
      expect(await answerPath(DOC, HINT, deps)).toMatchObject({ path: { kind: 'path' } });
    }
  });

  it("takes an account's names from its own cache, whatever number the page has", async () => {
    const { drive, deps } = setup();
    const token = { accessToken: drive.token, email: drive.email, expiresAt: 1e9 };
    await saveToken(['e.kim@example.com', 'u.0'], token);
    expect(await answerPath(DOC, { index: 0 }, deps)).toMatchObject({
      path: { segments: [{ kind: 'my-drive' }, { name: 'Projects' }] },
    });
    // Lee signs in for the same number. Kim shares that folder with Lee, who cannot see above it.
    const lee = createFakeDrive(
      [
        { id: 'doc-1234567890', name: 'Plan', parents: ['f1'] },
        { id: 'f1', name: 'Projects' },
        { id: 'root-lee', name: 'My Drive' },
      ],
      { email: 'lee@example.com', token: 'token-2', rootId: 'root-lee' },
    );
    await saveToken(['e.lee@example.com', 'u.0'], {
      ...token,
      accessToken: 'token-2',
      email: 'lee@example.com',
    });
    expect(await answerPath(DOC, { index: 0 }, { ...deps, fetch: lee.fetch })).toEqual({
      state: 'ready',
      path: {
        kind: 'path',
        partial: true,
        segments: [{ id: 'f1', name: 'Projects', kind: 'folder' }],
      },
    });
  });

  it("does not answer with the account that had the page's number before", async () => {
    const { drive, deps } = setup();
    await saveToken(['e.kim@example.com', 'u.0'], {
      accessToken: drive.token,
      email: drive.email,
      expiresAt: 10 * 60 * 60 * 1000,
    });
    expect(await answerPath(DOC, { index: 0 }, deps)).toMatchObject({ state: 'ready' });
    // The first account of the browser is Lee's now, as a page with an address says.
    expect(await answerPath(DOC, { index: 0, email: 'lee@example.com' }, deps)).toEqual({
      state: 'needs-sign-in',
    });
    expect(await answerPath(DOC, { index: 0 }, deps)).toEqual({ state: 'needs-sign-in' });
    expect(await answerPath(DOC, HINT, deps)).toMatchObject({ state: 'ready' });
  });

  it("leaves the page's number to the account that has it", async () => {
    const { drive, deps } = setup();
    await saveToken(['e.kim@example.com', 'u.0'], {
      accessToken: drive.token,
      email: 'Kim@example.com',
      expiresAt: 10 * 60 * 60 * 1000,
    });
    // An address without a number is the first account's, as in Google's own addresses.
    expect(await answerPath(DOC, HINT, deps)).toMatchObject({ state: 'ready' });
    expect(await answerPath(DOC, {}, deps)).toMatchObject({ state: 'ready' });
    expect(await answerPath(DOC, { index: 1, email: 'lee@example.com' }, deps)).toEqual({
      state: 'needs-sign-in',
    });
    expect(await answerPath(DOC, { index: 0 }, deps)).toMatchObject({ state: 'ready' });
  });

  it('keeps what one account sees apart from another', async () => {
    const { drive, deps } = setup();
    await signedIn(drive);
    await answerPath(DOC, HINT, deps);
    expect(await answerPath(DOC, { email: 'lee@example.com' }, deps)).toEqual({
      state: 'needs-sign-in',
    });
  });
});

describe('signInAndAnswer', () => {
  it('signs in for the page account, then answers', async () => {
    const { deps } = setup();
    getChromeFake().state.authAnswer = (url) =>
      `https://${FAKE_EXTENSION_ID}.chromiumapp.org/#access_token=token-1&expires_in=3600&state=${new URL(url).searchParams.get('state') ?? ''}`;
    const answer = await signInAndAnswer(DOC, HINT, { ...deps, now: () => 1000 });
    expect(answer.state).toBe('ready');
    expect(
      new URL(getChromeFake().state.authRequests[0] ?? '').searchParams.get('login_hint'),
    ).toBe('kim@example.com');
  });

  it('answers for the account that signed in, also when another one takes its number', async () => {
    const { drive, clock, deps } = setup();
    getChromeFake().state.authAnswer = (url) =>
      `https://${FAKE_EXTENSION_ID}.chromiumapp.org/#access_token=${drive.token}&expires_in=3600&state=${new URL(url).searchParams.get('state') ?? ''}`;
    const { set } = chrome.storage.session;
    vi.spyOn(chrome.storage.session, 'set').mockImplementationOnce(async (items: object) => {
      await set(items);
      await set({
        'token:u.0': {
          accessToken: 'token-2',
          email: 'lee@example.com',
          expiresAt: clock.now * 9e6,
        },
      });
    });
    expect(await signInAndAnswer(DOC, { index: 0 }, deps)).toMatchObject({ state: 'ready' });
  });

  it('opens no window when another tab has signed in already', async () => {
    const { drive, deps } = setup();
    await signedIn(drive);
    expect((await signInAndAnswer(DOC, HINT, deps)).state).toBe('ready');
    expect(getChromeFake().state.authRequests).toEqual([]);
  });

  it('opens no window for an account that is signed in when only Drive fails', async () => {
    const { drive, deps } = setup();
    await signedIn(drive);
    const failure = { state: 'error', reason: 'network' };
    drive.failNetwork = true;
    expect(await signInAndAnswer(DOC, HINT, deps)).toEqual(failure);
    drive.failNetwork = false;
    drive.forbidden.add('doc-1234567890');
    expect(await signInAndAnswer(DOC, HINT, deps)).toEqual(failure);
    expect(getChromeFake().state.authRequests).toEqual([]);
  });

  it('opens one when Drive refuses the stored sign-in', async () => {
    const { drive, deps } = setup();
    await signedIn(drive);
    drive.token = 'rotated';
    await signInAndAnswer(DOC, HINT, deps);
    expect(getChromeFake().state.authRequests).toHaveLength(1);
  });

  it('says so when the sign-in page cannot be reached', async () => {
    const { deps } = setup();
    getChromeFake().state.authAnswer = new Error('Authorization page could not be loaded.');
    expect(await signInAndAnswer(DOC, HINT, deps)).toEqual({ state: 'error', reason: 'network' });
  });

  it('reports a cancelled window, and a sign-in to another account', async () => {
    const { deps } = setup();
    expect(await signInAndAnswer(DOC, HINT, deps)).toEqual({ state: 'error', reason: 'cancelled' });
    getChromeFake().state.authAnswer = `https://${FAKE_EXTENSION_ID}.chromiumapp.org/#error=access_denied`;
    expect(await signInAndAnswer(DOC, HINT, deps)).toEqual({ state: 'error', reason: 'cancelled' });
    getChromeFake().state.authAnswer = (url) =>
      `https://${FAKE_EXTENSION_ID}.chromiumapp.org/#access_token=token-1&expires_in=3600&state=${new URL(url).searchParams.get('state') ?? ''}`;
    expect(await signInAndAnswer(DOC, { email: 'someone-else@example.com' }, deps)).toEqual({
      state: 'error',
      reason: 'wrong-account',
    });
  });

  it('does nothing without a client id', async () => {
    overrideOAuthConfig(() => ({ clientId: '', scopes: [] }));
    expect(await signInAndAnswer(DOC, HINT, { fetch: myDrive().fetch, now: () => 0 })).toEqual({
      state: 'not-configured',
    });
    expect(getChromeFake().state.authRequests).toEqual([]);
  });
});

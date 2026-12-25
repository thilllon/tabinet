import { describe, expect, it, vi } from 'vitest';

import { signOut } from '@/lib/account-actions';
import { overrideOAuthConfig } from '@/lib/google-oauth';
import { answerPath } from '@/lib/path-service';
import { writeCache } from '@/lib/session-cache';
import { listTokens, saveToken } from '@/lib/token-store';
import type { DocRef, StoredToken } from '@/types';

import { createFakeDrive } from './drive-fetch';
import { getChromeFake } from './setup';

const DOC: DocRef = { kind: 'document', fileId: 'doc-1234567890' };
const KIM: StoredToken = { accessToken: 'token-1', email: 'Kim@example.com', expiresAt: 1e9 };
const LEE: StoredToken = { accessToken: 'token-2', email: 'lee@example.com', expiresAt: 1e9 };

function kimsDrive(): ReturnType<typeof createFakeDrive> {
  overrideOAuthConfig(() => ({ clientId: 'client', scopes: ['s'] }));
  return createFakeDrive([
    { id: 'doc-1234567890', name: 'Plan', parents: ['f1'] },
    { id: 'f1', name: 'Projects', parents: ['root-id'] },
    { id: 'root-id', name: 'My Drive' },
  ]);
}

const stored = (): string[] => [...getChromeFake().state.session.keys()].sort();

describe('signOut', () => {
  it('leaves nothing of the account, also when another one has its number now', async () => {
    const drive = kimsDrive();
    await saveToken(['e.kim@example.com', 'u.0'], KIM);
    // A page that shows no address: only the number says whose it is.
    const answer = await answerPath(DOC, { index: 0 }, { fetch: drive.fetch, now: () => 0 });
    expect(answer.state).toBe('ready');
    await saveToken(['e.lee@example.com', 'u.0'], LEE);
    await signOut(KIM);
    expect(stored()).toEqual(['token:e.lee@example.com', 'token:u.0']);
  });

  it('forgets every sign-in of the account', async () => {
    await saveToken(['e.kim@example.com'], KIM);
    await saveToken(['u.1'], { ...KIM, accessToken: 'token-3' });
    await signOut(KIM);
    expect(stored()).toEqual([]);
  });

  it('leaves the account on the list when the page was closed half way', async () => {
    const drive = kimsDrive();
    await saveToken(['e.kim@example.com'], KIM);
    await answerPath(DOC, { email: KIM.email }, { fetch: drive.fetch, now: () => 0 });
    const { remove } = chrome.storage.session;
    vi.spyOn(chrome.storage.session, 'remove')
      .mockImplementationOnce(remove)
      .mockRejectedValueOnce(new Error('the page went'));
    await expect(signOut(KIM)).rejects.toThrow();
    expect(await listTokens(0)).toEqual([KIM]);
    await signOut(KIM);
    expect(stored()).toEqual([]);
  });

  it('leaves no name that was stored just before the token went', async () => {
    await saveToken(['e.kim@example.com'], KIM);
    await writeCache('cache:folder:e.kim@example.com:f1', 'Projects', 0);
    const { remove } = chrome.storage.session;
    vi.spyOn(chrome.storage.session, 'remove').mockImplementationOnce(async (keys) => {
      await remove(keys);
      await writeCache('cache:folder:e.kim@example.com:f2', 'Finance', 0);
    });
    await signOut(KIM);
    expect(stored()).toEqual([]);
  });

  it('leaves nothing either while a path is being read', async () => {
    const drive = kimsDrive();
    await saveToken(['e.kim@example.com', 'u.0'], KIM);
    const { set } = chrome.storage.session;
    let writes = 0;
    vi.spyOn(chrome.storage.session, 'set').mockImplementation(async (items: object) => {
      writes += 1;
      if (writes === 2) {
        await signOut(KIM); // at the last moment before a folder's name is stored
      }
      await set(items);
    });
    await answerPath(DOC, { email: KIM.email }, { fetch: drive.fetch, now: () => 0 });
    expect(writes).toBeGreaterThan(2);
    expect(stored()).toEqual([]);
  });
});

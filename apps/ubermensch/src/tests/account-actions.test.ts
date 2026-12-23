import { describe, expect, it } from 'vitest';

import { signOut } from '@/lib/account-actions';
import { overrideOAuthConfig } from '@/lib/google-oauth';
import { answerPath } from '@/lib/path-service';
import { saveToken } from '@/lib/token-store';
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
});

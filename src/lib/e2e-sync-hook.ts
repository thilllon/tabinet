/**
 * The app page's hook for the two-profile sync check (`scripts/e2e/sync.ts`). It is loaded only by
 * the `e2e-sync` build (`src/pages/index.tsx` imports it behind a `MODE` test Vite folds away), so
 * no other build carries it.
 *
 * An unpacked build cannot sign in with Google (the OAuth client is bound to the store item id), so
 * `answerGoogleWith()` stands in for `chrome.identity` in this page: `getAuthToken` answers with a
 * fixed test token the harness server's injected verifier knows, and the cache calls do nothing, so
 * no Google endpoint is ever contacted. Everything after that is the real code: the account
 * actions of `cloud-auth.ts`, `syncNow()` and the repositories.
 */
import {
  changePassphrase,
  createPassphrase,
  deleteCloudData,
  refreshMe,
  signIn,
  unlockWithPassphrase,
} from '@/lib/cloud-auth';
import { syncNow } from '@/lib/cloud-sync';
import { memoRepo } from '@/lib/memo-repo';
import { notesRepo } from '@/lib/notes-repo';
import { sessionRepo } from '@/lib/session-repo';

/** Makes `chrome.identity` in this page answer with `token`, and touch nothing else. */
function answerGoogleWith(token: string): void {
  const identity = chrome.identity as unknown as Record<string, unknown>;
  identity.getAuthToken = async () => ({ token, grantedScopes: [] });
  identity.removeCachedAuthToken = async () => undefined;
  identity.clearAllCachedAuthTokens = async () => undefined;
}

export function installE2eSyncHook(): void {
  Object.assign(globalThis, {
    __tabinetE2eSync: {
      answerGoogleWith,
      signIn,
      createPassphrase,
      unlockWithPassphrase,
      changePassphrase,
      deleteCloudData,
      refreshMe,
      syncNow,
      sessionRepo,
      memoRepo,
      notesRepo,
    },
  });
}

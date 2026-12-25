import { POLICY } from '@/constants';
import {
  DriveApiError,
  DriveNetworkError,
  type FetchLike,
  getFile,
  isDriveFile,
} from '@/lib/drive-api';
import { resolvePath } from '@/lib/drive-path';
import { AuthError, isSignInConfigured, signIn } from '@/lib/google-oauth';
import { cacheKey, clearCache, readCache, writeCache } from '@/lib/session-cache';
import { accountKey, dropTokens, readToken, releaseNumber } from '@/lib/token-store';
import type { AccountHint, DocRef, DriveFile, DrivePath, PathAnswer, StoredToken } from '@/types';

/**
 * The worker's side of the feature: answer "where is this file?" for one account. The file itself is
 * read from Drive every time, so a move shows at once; the folders above it come from the cache while
 * they are fresh. Never signs in by itself; `signInAndAnswer` is only called for a click.
 */

export interface ServiceDeps {
  fetch: FetchLike;
  now: () => number;
}

/** Thrown inside a walk when the token was refused, to end it and drop the token. */
class TokenRefused extends Error {}

/** Thrown inside a walk when the open file is out of reach and the page did not name its account. */
class AccountUnclear extends Error {}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/** A missing file is cached too, as `{ missing: true }`, so a hidden parent is not asked again. */
type CachedFile = DriveFile | { missing: true };

function isCachedFile(value: unknown): value is CachedFile {
  return (
    isDriveFile(value) ||
    (typeof value === 'object' && value !== null && Reflect.get(value, 'missing') === true)
  );
}

async function walk(
  doc: DocRef,
  hint: AccountHint,
  { accessToken: token, email }: StoredToken,
  deps: ServiceDeps,
): Promise<DrivePath> {
  // The names are the token's account's: another one may have had the page's number before.
  const account = accountKey({ email });

  const guard = async <T>(call: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await call();
    } catch (err) {
      if (err instanceof DriveApiError && err.status === 401) {
        throw new TokenRefused();
      }
      if (err instanceof DriveApiError && err.status === 404) {
        return undefined;
      }
      throw err;
    }
  };

  const remember = async <T>(key: string, value: T): Promise<void> => {
    await writeCache(key, value, deps.now());
    // Signed out meanwhile? Asked after the write, so that no sign-out falls between the two.
    if ((await readToken(accountKey(hint), deps.now()))?.accessToken !== token) {
      await clearCache(account);
    }
  };

  return resolvePath(doc.fileId, {
    getFile: async (id) => {
      if (id === doc.fileId) {
        const file = await guard(() => getFile(token, id, deps.fetch));
        if (file === undefined && hint.email === undefined) {
          throw new AccountUnclear();
        }
        return file;
      }
      const key = cacheKey('folder', account, id);
      const cached = await readCache(key, POLICY.cache.folderTtlMs, deps.now(), isCachedFile);
      if (cached !== undefined) {
        return 'missing' in cached ? undefined : cached;
      }
      const file = await guard(() => getFile(token, id, deps.fetch));
      await remember<CachedFile>(key, file ?? { missing: true });
      return file;
    },
    getRootId: async () => {
      const key = cacheKey('root', account, 'root');
      const cached = await readCache(key, POLICY.cache.rootTtlMs, deps.now(), isString);
      if (cached !== undefined) {
        return cached;
      }
      const root = await guard(() => getFile(token, 'root', deps.fetch));
      if (root !== undefined) {
        await remember(key, root.id);
      }
      return root?.id;
    },
  });
}

async function answerWith(
  token: StoredToken,
  doc: DocRef,
  hint: AccountHint,
  deps: ServiceDeps,
): Promise<PathAnswer> {
  try {
    return { state: 'ready', path: await walk(doc, hint, token, deps) };
  } catch (err) {
    if (err instanceof TokenRefused) {
      await dropTokens((stored) => stored.accessToken === token.accessToken);
      return { state: 'needs-sign-in' };
    }
    if (err instanceof AccountUnclear) {
      return { state: 'error', reason: 'wrong-account' };
    }
    if (err instanceof DriveNetworkError || err instanceof DriveApiError) {
      return { state: 'error', reason: 'network' };
    }
    return { state: 'error', reason: 'unknown' };
  }
}

/** Where `doc` lives for the account in `hint`, without ever opening a sign-in window. */
export async function answerPath(
  doc: DocRef,
  hint: AccountHint,
  deps: ServiceDeps,
): Promise<PathAnswer> {
  if (!isSignInConfigured()) {
    return { state: 'not-configured' };
  }
  await releaseNumber(hint);
  const token = await readToken(accountKey(hint), deps.now());
  return token === undefined ? { state: 'needs-sign-in' } : answerWith(token, doc, hint, deps);
}

/** For a click on "Show folder": sign in for the page's account, then answer. */
export async function signInAndAnswer(
  doc: DocRef,
  hint: AccountHint,
  deps: ServiceDeps,
): Promise<PathAnswer> {
  if (!isSignInConfigured()) {
    return { state: 'not-configured' };
  }
  // Google's window helps only when the sign-in is missing, refused or another account's: not when
  // another tab has signed in since the button was drawn, nor when it is Drive that fails.
  const known = await answerPath(doc, hint, deps);
  if (
    known.state !== 'needs-sign-in' &&
    !(known.state === 'error' && known.reason === 'wrong-account')
  ) {
    return known;
  }
  try {
    const { outcome, token } = await signIn(hint, deps.fetch, deps.now);
    // With this token, not the one stored for the page: another tab may have signed in by now.
    return outcome === 'wrong-account'
      ? { state: 'error', reason: 'wrong-account' }
      : await answerWith(token, doc, hint, deps);
  } catch (err) {
    if (err instanceof AuthError && err.reason === 'unreachable') {
      return { state: 'error', reason: 'network' };
    }
    if (err instanceof AuthError) {
      return {
        state: 'error',
        reason: err.reason === 'cancelled' || err.reason === 'denied' ? 'cancelled' : 'unknown',
      };
    }
    if (err instanceof DriveNetworkError || err instanceof DriveApiError) {
      return { state: 'error', reason: 'network' };
    }
    return { state: 'error', reason: 'unknown' };
  }
}

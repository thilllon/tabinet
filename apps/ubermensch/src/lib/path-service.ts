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
import { cacheKey, readCache, writeCache } from '@/lib/session-cache';
import { accountKey, dropToken, readToken } from '@/lib/token-store';
import type { AccountHint, DocRef, DriveFile, DrivePath, PathAnswer } from '@/types';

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
  account: string,
  token: string,
  deps: ServiceDeps,
): Promise<DrivePath> {
  const guard = async <T>(call: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await call();
    } catch (err) {
      if (err instanceof DriveApiError && err.status === 401) {
        throw new TokenRefused();
      }
      if (err instanceof DriveApiError && (err.status === 403 || err.status === 404)) {
        return undefined;
      }
      throw err;
    }
  };

  return resolvePath(doc.fileId, {
    getFile: async (id) => {
      if (id === doc.fileId) {
        return guard(() => getFile(token, id, deps.fetch));
      }
      const key = cacheKey('folder', account, id);
      const cached = await readCache(key, POLICY.cache.folderTtlMs, deps.now(), isCachedFile);
      if (cached !== undefined) {
        return 'missing' in cached ? undefined : cached;
      }
      const file = await guard(() => getFile(token, id, deps.fetch));
      await writeCache<CachedFile>(key, file ?? { missing: true }, deps.now());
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
        await writeCache(key, root.id, deps.now());
      }
      return root?.id;
    },
  });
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
  const token = await readToken(accountKey(hint), deps.now());
  if (token === undefined) {
    return { state: 'needs-sign-in' };
  }
  // The names are the token's account's: another one may have had the page's number before.
  const account = accountKey({ email: token.email });
  try {
    return { state: 'ready', path: await walk(doc, account, token.accessToken, deps) };
  } catch (err) {
    if (err instanceof TokenRefused) {
      await dropToken(token.accessToken);
      return { state: 'needs-sign-in' };
    }
    if (err instanceof DriveNetworkError || err instanceof DriveApiError) {
      return { state: 'error', reason: 'network' };
    }
    return { state: 'error', reason: 'unknown' };
  }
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
  try {
    const result = await signIn(hint, deps.fetch, deps.now);
    if (result.outcome === 'wrong-account') {
      return { state: 'error', reason: 'wrong-account' };
    }
  } catch (err) {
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
  return answerPath(doc, hint, deps);
}

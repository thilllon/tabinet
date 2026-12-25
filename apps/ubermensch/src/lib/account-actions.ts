import { clearCache } from '@/lib/session-cache';
import { accountKey, dropTokens } from '@/lib/token-store';
import type { StoredToken } from '@/types';

/**
 * Forgets one account on this device: its tokens and everything cached for it. Google is not
 * contacted; the token would expire within the hour anyway, and nothing here keeps it. The token
 * goes last but one: until then the settings list the account, to sign out again should the page be
 * closed half way.
 */
export async function signOut(token: StoredToken): Promise<void> {
  const account = accountKey(token);
  await clearCache(account);
  await dropTokens((stored) => accountKey(stored) === account);
  await clearCache(account); // what a path being read has written meanwhile
}

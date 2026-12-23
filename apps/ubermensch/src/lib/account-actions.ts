import { clearCache } from '@/lib/session-cache';
import { accountKey, dropTokens } from '@/lib/token-store';
import type { StoredToken } from '@/types';

/**
 * Forgets one account on this device: its tokens and everything cached for it. Google is not
 * contacted; the token would expire within the hour anyway, and nothing here keeps it.
 */
export async function signOut(token: StoredToken): Promise<void> {
  const account = accountKey(token);
  await dropTokens((stored) => accountKey(stored) === account);
  await clearCache(account);
}

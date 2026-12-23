import { clearCache } from '@/lib/session-cache';
import { accountKey, dropToken } from '@/lib/token-store';
import type { StoredToken } from '@/types';

/**
 * Forgets one account on this device: its token and everything cached for it. Google is not
 * contacted; the token would expire within the hour anyway, and nothing here keeps it.
 */
export async function signOut(token: StoredToken): Promise<void> {
  await dropToken(token.accessToken);
  await clearCache(accountKey({ email: token.email }));
}

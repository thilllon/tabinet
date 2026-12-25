import { POLICY } from '@/constants';
import type { AccountHint, StoredToken } from '@/types';

/**
 * Google access tokens, one per account, in `chrome.storage.session` only: in memory, gone when
 * Chrome closes, never synced, and not readable by the content script. Each token is kept under
 * the account's address and, when the page named one, its `/u/<n>/` index as well, so a page that
 * gives only the index still finds it.
 */

const TOKEN_PREFIX = 'token:';

/** Writers in the worker and the options page take turns: a cleanup removes what it has read before. */
const LOCK_NAME = 'ubermensch:tokens';

/**
 * The account a request is for: `e.<address>` when the page showed one, else `u.<index>`
 * (`u.0` for an address without an index). No colon, so it can sit inside a cache key.
 */
export function accountKey(hint: AccountHint): string {
  const email = hint.email?.trim().toLowerCase();
  if (email !== undefined && email !== '') {
    return `e.${email}`;
  }
  return `u.${hint.index ?? 0}`;
}

/** Every key a token for `email`, signed in from a page described by `hint`, is stored under. */
export function tokenKeysFor(email: string, hint: AccountHint): string[] {
  const keys = new Set([accountKey({ email }), accountKey({ index: hint.index })]);
  return [...keys];
}

/** Whether a token may still be used at `now` (not within the safety margin of its expiry). */
export function isTokenLive(token: StoredToken, now: number): boolean {
  return token.expiresAt - POLICY.auth.expiryMarginMs > now;
}

export function isStoredToken(value: unknown): value is StoredToken {
  return (
    typeof value === 'object' &&
    value !== null &&
    'accessToken' in value &&
    typeof value.accessToken === 'string' &&
    value.accessToken !== '' &&
    'expiresAt' in value &&
    typeof value.expiresAt === 'number' &&
    'email' in value &&
    typeof value.email === 'string'
  );
}

/** The live token for `account`, or `undefined`; when it has expired, every expired one is removed. */
export async function readToken(account: string, now: number): Promise<StoredToken | undefined> {
  const key = TOKEN_PREFIX + account;
  const stored = await chrome.storage.session.get(key);
  const token: unknown = stored[key];
  if (!isStoredToken(token)) {
    return undefined;
  }
  if (!isTokenLive(token, now)) {
    await dropTokens((expired) => !isTokenLive(expired, now));
    return undefined;
  }
  return token;
}

export async function saveToken(accounts: string[], token: StoredToken): Promise<void> {
  await navigator.locks.request(LOCK_NAME, () =>
    chrome.storage.session.set(
      Object.fromEntries(accounts.map((account) => [TOKEN_PREFIX + account, token])),
    ),
  );
}

async function dropEntries(isGone: (key: string, token: StoredToken) => boolean): Promise<void> {
  await navigator.locks.request(LOCK_NAME, async () => {
    const all = await chrome.storage.session.get(null);
    const keys = Object.entries(all)
      .filter(
        ([key, value]) =>
          key.startsWith(TOKEN_PREFIX) && isStoredToken(value) && isGone(key, value),
      )
      .map(([key]) => key);
    if (keys.length > 0) {
      await chrome.storage.session.remove(keys);
    }
  });
}

/** Forgets every token `isGone` picks (refused, expired or signed out), under all of its keys. */
export async function dropTokens(isGone: (token: StoredToken) => boolean): Promise<void> {
  await dropEntries((_key, token) => isGone(token));
}

/**
 * A page that shows its address also says whose its `/u/<n>/` number is now. The number may have been
 * another account's a while ago, and the next page that shows none would get that one's folders.
 */
export async function releaseNumber({ email, index }: AccountHint): Promise<void> {
  const owner = accountKey({ email });
  if (owner === accountKey({})) {
    return; // the page shows no address
  }
  const number = TOKEN_PREFIX + accountKey({ index });
  await dropEntries((key, token) => key === number && accountKey({ email: token.email }) !== owner);
}

/** The signed-in accounts, one entry per address, for the options page. */
export async function listTokens(now: number): Promise<StoredToken[]> {
  const all = await chrome.storage.session.get(null);
  const byEmail = new Map<string, StoredToken>();
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith(TOKEN_PREFIX) && isStoredToken(value) && isTokenLive(value, now)) {
      byEmail.set(value.email.toLowerCase(), value);
    }
  }
  return [...byEmail.values()].sort((a, b) => a.email.localeCompare(b.email));
}

/** How long the list stays true: until the first of its tokens is no longer used. */
export function msUntilNextExpiry(tokens: StoredToken[], now: number): number | undefined {
  if (tokens.length === 0) {
    return undefined;
  }
  const first = Math.min(...tokens.map((token) => token.expiresAt));
  return Math.max(0, first - POLICY.auth.expiryMarginMs - now);
}

/** Whether a storage change touched a token (the options page re-reads then). */
export function touchesTokens(changes: Record<string, unknown>): boolean {
  return Object.keys(changes).some((key) => key.startsWith(TOKEN_PREFIX));
}

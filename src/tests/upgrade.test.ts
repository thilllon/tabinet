/**
 * The update to v10 from every released version that may be installed, on what those versions
 * really wrote: `fixtures/upgrade-<tag>.json` are dumps of `chrome.storage.local` and
 * `chrome.storage.sync` taken from each tag's own build after it saved sessions, took snapshots,
 * changed settings and the language, kept YouTube notes with screenshots (from 9.0) and synced
 * with v1's server, ending signed in with changes still waiting; `upgrade-<tag>-signed-out.json`
 * is the same device after it signed out through that build's Settings, which keeps only v1's
 * bookkeeping (`pnpm upgrade:fixtures` regenerates them, see scripts/upgrade-fixtures.ts). Each dump
 * goes into the chrome fake and the worker gets the `onInstalled` event of an update, as Chrome
 * sends it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { toBase64 } from '@/lib/cloud-crypto';
import type { CloudAccountV2, CloudKeyV2 } from '@/types';

import { getChromeFake } from './chrome-fake';
import { fakeSyncServer, type FakeSyncServer } from './cloud-fetch';

const TAGS = ['v8.3.0', 'v8.4.0', 'v9.0.0', 'v9.1.0'] as const;
/** Each tag's dump signed in to v1, and the same device after signing out. */
const DUMPS = TAGS.flatMap((tag) => [
  { tag, signedIn: true, name: `upgrade-${tag}` },
  { tag, signedIn: false, name: `upgrade-${tag}-signed-out` },
]);
const API = 'https://sync.test';
const FIXTURE_EMAIL = 'fixture.person@example.com';
/** The v1 keys; v10 keeps none of them. */
const V1_CLOUD_KEYS = ['cloudAccount', 'cloudSyncKey', 'cloudSyncMeta'];

interface Dump {
  version: string;
  local: Record<string, unknown>;
  sync: Record<string, unknown>;
}

interface StoredSummary {
  id: string;
  kind: string;
  name: string;
  origin: string;
  createdAt: number;
  updatedAt: number;
  windowCount: number;
  tabCount: number;
  protected?: boolean;
}

interface StoredNotes {
  videoId: string;
  entries: { id: string; imageId?: string }[];
}

function readDump(name: string): Dump {
  const file = path.join(import.meta.dirname, 'fixtures', `${name}.json`);
  return JSON.parse(readFileSync(file, 'utf8')) as Dump;
}

function keysWith(local: Record<string, unknown>, prefix: string): string[] {
  return Object.keys(local)
    .filter((key) => key.startsWith(prefix))
    .sort();
}

function snapshotOf(map: Map<string, unknown>): Record<string, unknown> {
  return structuredClone(
    Object.fromEntries([...map.entries()].sort(([a], [b]) => (a < b ? -1 : 1))),
  );
}

const realSetTimeout = globalThis.setTimeout;
async function settle(): Promise<void> {
  for (let turn = 0; turn < 200; turn++) {
    await new Promise((resolve) => realSetTimeout(resolve, 0));
  }
}

let server: FakeSyncServer;

/** The worker as Chrome starts it after an update, with sync configured as in the store build. */
async function loadWorker(): Promise<void> {
  vi.resetModules();
  const config = await import('@/lib/cloud-config');
  config.overrideCloudSyncConfig(() => ({ apiBase: API, googleClientId: 'cid' }));
  await import('@/service-worker');
}

/** Puts `dump` into the fake, loads the worker and sends it the update event. */
async function update(dump: Dump): Promise<void> {
  const { state, fire } = getChromeFake();
  for (const [key, value] of Object.entries(dump.local)) {
    state.local.set(key, structuredClone(value));
  }
  for (const [key, value] of Object.entries(dump.sync)) {
    state.sync.set(key, structuredClone(value));
  }
  await loadWorker();
  fire.installed({ reason: 'update', previousVersion: dump.version });
  await settle();
}

beforeEach(() => {
  server = fakeSyncServer();
  vi.stubGlobal('fetch', server.fetch);
});

afterEach(async () => {
  const config = await import('@/lib/cloud-config');
  config.overrideCloudSyncConfig();
  vi.unstubAllGlobals();
});

describe.each(DUMPS)('an update from $name', ({ tag, signedIn, name }) => {
  const dump = readDump(name);
  const index = (dump.local.sessionIndex as { sessions: StoredSummary[] }).sessions;
  const sessionKeys = keysWith(dump.local, 'session:');
  const notesKeys = keysWith(dump.local, 'notes:');
  const imageKeys = keysWith(dump.local, 'noteImage:');
  const withNotes = tag.startsWith('v9.');

  it(`is a real dump of a used device, ${signedIn ? 'signed in' : 'signed out'}`, () => {
    expect(dump.version).toBe(tag.slice(1));
    expect(index.filter((entry) => entry.kind === 'saved').length).toBeGreaterThanOrEqual(4);
    expect(index.filter((entry) => entry.kind === 'history').length).toBeGreaterThanOrEqual(1);
    expect(index.some((entry) => entry.origin === 'recovered' && entry.protected)).toBe(true);
    expect(dump.sync).toMatchObject({ sortBy: 'title', groupingMode: 'domain', uiLanguage: 'ja' });
    const meta = dump.local.cloudSyncMeta as Record<string, unknown>;
    if (signedIn) {
      expect(dump.local.cloudAccount).toMatchObject({ email: FIXTURE_EMAIL });
      expect(dump.local.cloudSyncKey).toEqual(expect.any(String));
    } else {
      // v1's sign-out forgets the account and the key; only the bookkeeping names who it was.
      expect(dump.local.cloudAccount).toBeUndefined();
      expect(dump.local.cloudSyncKey).toBeUndefined();
      expect(meta.owner).toBe(FIXTURE_EMAIL);
    }
    expect(meta.cursor).toBeGreaterThan(0);
    expect(Object.keys(meta.dirtySessions as object).length).toBeGreaterThan(0);
    expect(Object.keys(meta.deletedSessions as object).length).toBeGreaterThan(0);
    expect(Object.keys(meta.knownVersions as object).length).toBeGreaterThan(0);
    expect(meta.settingsDirty).toBe(true);
    expect(meta.lastError).toEqual(expect.any(String));
    if (withNotes) {
      expect(notesKeys.length).toBe(3);
      expect(imageKeys.length).toBeGreaterThan(100);
      expect(Object.keys(meta.heldImages as object).length).toBeGreaterThan(0);
    } else {
      expect(notesKeys).toEqual([]);
    }
  });

  it('keeps every session, snapshot, setting, note and screenshot as it was', async () => {
    const { state } = getChromeFake();
    await update(dump);

    // Every key the old build wrote, other than v1's cloud keys and the index (compared below,
    // re-derived by reconcile() on every install), is kept as it was.
    const kept = Object.keys(dump.local).filter(
      (key) => !V1_CLOUD_KEYS.includes(key) && key !== 'sessionIndex',
    );
    expect(kept).toEqual(
      expect.arrayContaining(['sessionSettings', 'historyMeta', ...sessionKeys]),
    );
    for (const key of kept) {
      expect(state.local.get(key), key).toEqual(dump.local[key]);
    }
    const after = (state.local.get('sessionIndex') as { sessions: StoredSummary[] }).sessions;
    const fields = (entry: StoredSummary) => ({
      id: entry.id,
      kind: entry.kind,
      name: entry.name,
      origin: entry.origin,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      windowCount: entry.windowCount,
      tabCount: entry.tabCount,
      protected: entry.protected,
    });
    expect(after.map(fields)).toEqual(index.map(fields));
    expect(snapshotOf(state.sync)).toEqual(
      Object.fromEntries(Object.entries(dump.sync).sort(([a], [b]) => (a < b ? -1 : 1))),
    );

    // Every screenshot is still referenced by the note it belongs to.
    const referenced = notesKeys.flatMap((key) =>
      (state.local.get(key) as StoredNotes).entries.flatMap((entry) =>
        entry.imageId === undefined ? [] : [`noteImage:${entry.imageId}`],
      ),
    );
    expect(referenced.sort()).toEqual(imageKeys);
  });

  it('leaves no v1 account, key or bookkeeping that v2 could use', async () => {
    const { state } = getChromeFake();
    await update(dump);
    for (const key of V1_CLOUD_KEYS) {
      expect(state.local.has(key), key).toBe(false);
    }
    // The person is asked to sign in again; only who they were is kept, to say so: from v1's
    // account, or after a v1 sign-out from the bookkeeping's `owner`.
    expect(state.local.get('cloudOwnerV2')).toEqual({
      accountId: null,
      email: FIXTURE_EMAIL,
      legacy: true,
    });
    for (const key of ['cloudAccountV2', 'cloudKeyV2', 'cloudSyncMetaV2']) {
      expect(state.local.has(key), key).toBe(false);
    }
    expect(keysWith(Object.fromEntries(state.local), 'cloudRaw:')).toEqual([]);
    if (signedIn) {
      const rawKey = dump.local.cloudSyncKey as string;
      const token = (dump.local.cloudAccount as { token: string }).token;
      const stored = JSON.stringify([...state.local.entries()]);
      expect(stored).not.toContain(rawKey);
      expect(stored).not.toContain(token);
    }
  });

  it('opens: every repository lists and reads everything', async () => {
    await update(dump);
    const { sessionRepo } = await import('@/lib/session-repo');
    const { notesRepo } = await import('@/lib/notes-repo');
    const { memoRepo } = await import('@/lib/memo-repo');
    const { parseSortSettings } = await import('@/lib/sort-settings');
    const { loadUiLanguage } = await import('@/lib/ui-language');

    const summaries = await sessionRepo.listSummaries();
    expect(summaries.map((summary) => summary.id)).toEqual(index.map((entry) => entry.id));
    expect(summaries.some((summary) => summary.unreadable !== undefined)).toBe(false);
    for (const summary of summaries) {
      expect(await sessionRepo.get(summary.id)).toEqual(dump.local[`session:${summary.id}`]);
    }
    expect(await sessionRepo.getSettings()).toEqual(dump.local.sessionSettings);

    const videos = await notesRepo.listSummaries();
    expect(videos.map((video) => `notes:${video.videoId}`).sort()).toEqual(notesKeys);
    for (const video of videos) {
      const notes = await notesRepo.get(video.videoId);
      expect(notes).toEqual(dump.local[`notes:${video.videoId}`]);
      for (const entry of notes?.entries ?? []) {
        if (entry.imageId !== undefined) {
          expect(await notesRepo.getImage(entry.imageId)).toBe(
            dump.local[`noteImage:${entry.imageId}`],
          );
        }
      }
    }
    expect(await memoRepo.listSummaries()).toEqual([]);

    expect(parseSortSettings(dump.sync)).toMatchObject({
      sortBy: 'title',
      groupingMode: 'domain',
      duplicateTabHandling: 'group',
    });
    expect(await loadUiLanguage()).toBe('ja');
  });

  it('a second update changes nothing', async () => {
    const { state, fire } = getChromeFake();
    await update(dump);
    const local = snapshotOf(state.local);
    const sync = snapshotOf(state.sync);
    fire.installed({ reason: 'update', previousVersion: '10.0.0' });
    await settle();
    expect(snapshotOf(state.local)).toEqual(local);
    expect(snapshotOf(state.sync)).toEqual(sync);
    const { upgradeCloudStorage } = await import('@/lib/cloud-storage');
    expect(await upgradeCloudStorage()).toBe(false);
  });

  it('then syncs with v2: every saved session, the settings, one doc per note, the screenshots', async () => {
    const { state } = getChromeFake();
    await update(dump);
    const { keyIdOf } = await import('@/lib/cloud-crypto');
    const seeded = server.seedAccount({ email: FIXTURE_EMAIL, token: 'fake-v2-token' });
    const dek = toBase64(crypto.getRandomValues(new Uint8Array(32)));
    const keyId = await keyIdOf(dek);
    server.seedKey({
      keyId,
      generation: 1,
      envelope: {
        v: 2,
        generation: 1,
        keyId,
        salt: toBase64(new Uint8Array(16)),
        iv: toBase64(new Uint8Array(12)),
        wrapped: toBase64(new Uint8Array(48)),
      },
    });
    const account: CloudAccountV2 = {
      accountId: seeded.accountId,
      token: 'fake-v2-token',
      expiresAt: Date.now() + 86_400_000,
      email: FIXTURE_EMAIL,
      uploadConfirmed: true,
    };
    const key: CloudKeyV2 = { accountId: seeded.accountId, keyId, generation: 1, dek };
    state.local.set('cloudAccountV2', account);
    state.local.set('cloudKeyV2', key);
    const { syncNow } = await import('@/lib/cloud-sync');
    const result = await syncNow({ fetch: server.fetch, apiBase: API, inWorker: false });
    expect(result.outcome).toBe('synced');

    const records = [...server.account().records.values()].filter((record) => !record.deleted);
    const count = (kind: string) => records.filter((record) => record.kind === kind).length;
    expect(count('session')).toBe(index.filter((entry) => entry.kind === 'saved').length);
    expect(count('settings')).toBe(1);
    const entries = notesKeys.reduce(
      (total, key) => total + (dump.local[key] as StoredNotes).entries.length,
      0,
    );
    expect(count('doc')).toBe(entries);
    expect(count('image')).toBe(Math.min(imageKeys.length, server.imageLimit));
    // Nothing local was lost or rewritten by the first v2 sync.
    for (const key of [...sessionKeys, ...notesKeys, ...imageKeys]) {
      expect(state.local.get(key), key).toEqual(dump.local[key]);
    }
  });
});

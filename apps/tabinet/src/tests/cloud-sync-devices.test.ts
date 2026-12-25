/**
 * What several devices end up with when something is out of the ordinary: a clock that is days
 * wrong, an item a later version wrote, an upload that does not fit, a setting put back while it
 * is being sent. Each device is a chrome fake of its own with its own clock error, against the
 * fake sync server, whose clock is right.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { overrideCloudSyncConfig } from '@/lib/cloud-config';
import { decryptRecord, docRecordId, encryptRecord, keyIdOf, toBase64 } from '@/lib/cloud-crypto';
import { CLOUD_ACCOUNT_KEY, CLOUD_KEY_KEY } from '@/lib/cloud-storage';
import { handleCloudStorageChange, syncNow, type SyncResult } from '@/lib/cloud-sync';
import { CLOUD_SYNC_META_KEY, type CloudSyncMeta } from '@/lib/cloud-sync-state';
import { loadSyncFacts, type SyncPhase, syncPhase } from '@/lib/cloud-sync-status';
import { memoRepo } from '@/lib/memo-repo';
import { notesRepo } from '@/lib/notes-repo';
import { sessionRepo } from '@/lib/session-repo';
import {
  type CloudAccountV2,
  type CloudKeyV2,
  type RecordKind,
  SESSION_SCHEMA_VERSION,
  type Session,
} from '@/types';

import { createChromeFake } from './chrome-fake';
import { fakeSyncServer, type FakeSyncServer } from './cloud-fetch';

interface Device {
  fake: ReturnType<typeof createChromeFake>;
  pending: Promise<unknown>[];
  /** How far this device's clock is off. */
  offset: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The right time; `on()` adds the device's own error to it. */
let time: number;
let server: FakeSyncServer;
let account: CloudAccountV2;
let key: CloudKeyV2;

function pass(ms: number): void {
  time += ms;
  vi.setSystemTime(time);
}

function device(): Device {
  const made: Device = { fake: createChromeFake(), pending: [], offset: 0 };
  made.fake.state.local.set(CLOUD_ACCOUNT_KEY, account);
  made.fake.state.local.set(CLOUD_KEY_KEY, key);
  made.fake.chrome.storage.onChanged.addListener((changes, area) => {
    made.pending.push(handleCloudStorageChange(changes, area));
  });
  return made;
}

async function on<T>(target: Device, fn: () => Promise<T>): Promise<T> {
  const previous = globalThis.chrome;
  Object.assign(globalThis, { chrome: target.fake.chrome });
  vi.setSystemTime(time + target.offset);
  try {
    const result = await fn();
    while (target.pending.length > 0) {
      await Promise.all(target.pending.splice(0));
    }
    return result;
  } finally {
    vi.setSystemTime(time);
    Object.assign(globalThis, { chrome: previous });
  }
}

const sync = (target: Device, fetchImpl: typeof fetch = server.fetch): Promise<SyncResult> =>
  on(target, () => syncNow({ fetch: fetchImpl, apiBase: 'https://sync.test', inWorker: false }));

/** `server.fetch`, with `change` made around the first push it sees. */
function atFirstPush(change: () => Promise<unknown>, when: 'before' | 'after'): typeof fetch {
  let done = false;
  return async (input, init) => {
    const now = init?.method === 'POST' && !done;
    done ||= now;
    if (now && when === 'before') {
      await change();
    }
    const answer = await server.fetch(input, init);
    if (now && when === 'after') {
      await change();
    }
    return answer;
  };
}

/** The first push reaches the server, but its answer never arrives. */
const answerLost = () =>
  atFirstPush(() => Promise.reject(new TypeError('connection lost')), 'after');

/** Lets `hours` go by with every device syncing each quarter of an hour, in the order given. */
async function syncFor(hours: number, ...devices: Device[]): Promise<void> {
  for (let run = 0; run < hours * 4; run += 1) {
    pass(15 * MINUTE);
    for (const target of devices) {
      await sync(target);
    }
  }
}

const metaOf = (target: Device) =>
  target.fake.state.local.get(CLOUD_SYNC_META_KEY) as CloudSyncMeta;
const phaseOf = (target: Device): Promise<SyncPhase> =>
  on(target, async () => syncPhase(await loadSyncFacts(), Date.now()));
const rawCopies = (target: Device) =>
  [...target.fake.state.local.entries()].filter(
    ([name, value]) => name.startsWith('cloudRaw:') && value !== null,
  );

const put = (target: Device, value: Session) => on(target, () => sessionRepo.put(value));
const rename = (target: Device, id: string, name: string) =>
  on(target, () => sessionRepo.rename(id, name));
const remove = (target: Device, id: string) => on(target, () => sessionRepo.remove(id));
const setTabs = (target: Device, id: string, tabs: number) =>
  on(target, () =>
    sessionRepo.update(id, (value) => ({ ...value, windows: session(id, id, tabs).windows })),
  );
const nameOn = async (target: Device, id: string) =>
  (await on(target, () => sessionRepo.get(id)))?.name;

function session(id: string, name = id, tabs = 1): Session {
  return {
    schemaVersion: SESSION_SCHEMA_VERSION,
    id,
    kind: 'saved',
    name,
    origin: 'manual',
    createdAt: 1,
    updatedAt: 1,
    windows: [
      {
        state: 'normal',
        focused: false,
        groups: [],
        tabs: Array.from({ length: tabs }, (_, index) => ({
          url: `https://${id}.example/${index}/${'x'.repeat(60)}`,
          title: `tab ${index}`,
          pinned: false,
          active: index === 0,
        })),
      },
    ],
  };
}

/** Stores `content` on the server as another device would, stamped with the time now. */
async function upload(
  kind: RecordKind,
  id: string,
  content: unknown,
  { updatedAt = time, deleted = false } = {},
): Promise<void> {
  const meta = { kind, id, updatedAt, deleted };
  server.inject({ ...meta, ...(await encryptRecord(key.dek, meta, content)) });
}

/** What the server holds for a session, decrypted. */
async function storedSession(id: string): Promise<unknown> {
  const row = server.record('session', id)!;
  const { updatedAt, deleted } = row;
  return decryptRecord(key.dek, { kind: 'session', id, updatedAt, deleted }, row);
}

/** A session in a schema this version does not know. */
const laterSession = (id: string) => ({
  ...session(id, 'from a later version'),
  schemaVersion: SESSION_SCHEMA_VERSION + 1,
  updatedAt: time,
});

beforeEach(async () => {
  time = 1_800_000_000_000;
  vi.useFakeTimers({ toFake: ['Date'], now: time });
  overrideCloudSyncConfig(() => ({ apiBase: 'https://sync.test', googleClientId: 'cid' }));
  server = fakeSyncServer();
  server.now = () => time;
  const { accountId } = server.seedAccount({ token: 'tok' });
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
  account = {
    accountId,
    token: 'tok',
    expiresAt: 4_000_000_000_000,
    email: 'person@example.com',
    uploadConfirmed: true,
  };
  key = { accountId, keyId, generation: 1, dek };
});

afterEach(() => {
  overrideCloudSyncConfig();
  vi.useRealTimers();
});

describe('a clock that is days wrong', () => {
  it('three days behind: a rename and a deletion still reach the other device', async () => {
    const [a, b] = [device(), device()];
    await put(a, session('kept'));
    await put(a, session('dropped'));
    await sync(a);
    await sync(b);
    pass(DAY);
    a.offset = -3 * DAY;
    await rename(a, 'kept', 'renamed');
    await remove(a, 'dropped');
    a.offset = 0;
    await syncFor(1, a, b);
    expect(await nameOn(b, 'kept')).toBe('renamed');
    expect(await nameOn(b, 'dropped')).toBeUndefined();
    expect(metaOf(a).sessions).toMatchObject({ dirty: {}, deleted: {} });
  });

  it.each(['rename', 'deletion'])(
    'three days behind: a %s right after an upload whose answer was lost is not undone',
    async (what) => {
      const [a, b] = [device(), device()];
      await put(a, session('s', 'first'));
      await sync(a);
      await sync(b);
      pass(5 * MINUTE);
      a.offset = -3 * DAY;
      await rename(a, 's', 'second');
      await sync(a, answerLost());
      pass(10_000);
      await (what === 'rename' ? rename(a, 's', 'third') : remove(a, 's'));
      await syncFor(1, a, b);
      const expected = what === 'rename' ? 'third' : undefined;
      expect(await nameOn(a, 's')).toBe(expected);
      expect(await nameOn(b, 's')).toBe(expected);
      expect(metaOf(a).sessions).toMatchObject({ dirty: {}, deleted: {} });
    },
  );

  it('does not send an old version again over a newer one from elsewhere', async () => {
    const [a, b, fast] = [device(), device(), device()];
    fast.offset = 23 * HOUR;
    await put(fast, session('s', 'first'));
    await sync(fast);
    a.offset = -3 * HOUR;
    await sync(a);
    await sync(b);
    pass(MINUTE);
    // Stamped just after the fast one's, so more than a day ahead of this clock.
    await rename(a, 's', 'second');
    await sync(a, answerLost());
    pass(5000);
    await sync(b);
    await rename(b, 's', 'third');
    await syncFor(1, a, b);
    expect(await nameOn(a, 's')).toBe('third');
    expect(await nameOn(b, 's')).toBe('third');
  });

  it('three days ahead: a session saved then, renamed once the clock is right, still syncs', async () => {
    const [a, b] = [device(), device()];
    await sync(a);
    a.offset = 3 * DAY;
    await put(a, session('s', 'saved ahead'));
    await sync(a);
    a.offset = 0;
    pass(MINUTE);
    await rename(a, 's', 'renamed once right');
    await syncFor(1, a, b);
    expect(await nameOn(b, 's')).toBe('renamed once right');
    expect(metaOf(a).sessions.dirty).toEqual({});
  });

  it('sends a session the server lost again, also when the loss is seen with a wrong clock', async () => {
    const a = device();
    await put(a, session('s', 'first'));
    await sync(a);
    const { kind, id, updatedAt, deleted, iv, ciphertext } = server.record('session', 's')!;
    pass(MINUTE);
    await rename(a, 's', 'second');
    await sync(a);
    const lost = server.record('session', 's')!.updatedAt;
    // The server went back to an older copy.
    server.inject({ kind, id, updatedAt, deleted, iv, ciphertext });
    a.offset = -3 * DAY;
    await sync(a);
    a.offset = 0;
    await syncFor(1, a);
    expect(server.record('session', 's')!.updatedAt).toBeGreaterThanOrEqual(lost);
    expect(metaOf(a).sessions.dirty).toEqual({});
  });
});

describe('something a later version wrote', () => {
  it('keeps a session in a later schema and sends no edit of the older copy over it', async () => {
    const a = device();
    await put(a, session('s', 'mine'));
    await sync(a);
    pass(MINUTE);
    await upload('session', 's', laterSession('s'));
    await sync(a);
    expect(metaOf(a).blocked['session:s']).toMatchObject({ at: time, reason: 'newer' });
    expect(rawCopies(a)).toHaveLength(1);
    pass(MINUTE);
    await rename(a, 's', 'renamed by the older version');
    await syncFor(1, a);
    expect(await storedSession('s')).toMatchObject({ name: 'from a later version' });
  });

  it('takes a readable version that comes after it, and forgets the kept copy', async () => {
    const a = device();
    await put(a, session('s', 'mine'));
    await sync(a);
    pass(MINUTE);
    await upload('session', 's', laterSession('s'));
    await sync(a);
    pass(MINUTE);
    await upload('session', 's', { ...session('s', 'readable again'), updatedAt: time });
    await sync(a);
    expect(await nameOn(a, 's')).toBe('readable again');
    expect(metaOf(a).blocked).toEqual({});
    expect(rawCopies(a)).toEqual([]);
  });

  it('forgets the kept copy when the session is deleted, also with none of its own', async () => {
    const a = device();
    await sync(a);
    pass(MINUTE);
    await upload('session', 's', laterSession('s'));
    await sync(a);
    expect(rawCopies(a)).toHaveLength(1);
    pass(MINUTE);
    await upload('session', 's', { deleted: true }, { deleted: true });
    await sync(a);
    expect(metaOf(a).blocked).toEqual({});
    expect(rawCopies(a)).toEqual([]);
    expect((await phaseOf(a)).kind).toBe('upToDate');
  });

  it.each(['rename', 'deletion'])(
    'sends a %s made meanwhile once an older readable version has taken its place',
    async (what) => {
      const a = device();
      await put(a, session('s', 'mine'));
      await sync(a);
      pass(MINUTE);
      await upload('session', 's', laterSession('s'));
      await sync(a);
      pass(MINUTE);
      const updatedAt = time;
      pass(MINUTE);
      await (what === 'rename' ? rename(a, 's', 'renamed here') : remove(a, 's'));
      const other = { ...session('s', 'from a third device'), updatedAt };
      await upload('session', 's', other, { updatedAt });
      await syncFor(1, a);
      expect(await storedSession('s')).toMatchObject(
        what === 'rename' ? { name: 'renamed here' } : { deleted: true },
      );
      expect(metaOf(a).blocked).toEqual({});
    },
  );

  it.each([
    ['in a later schema', { schemaVersion: 2, videoId: 'BADbadBAD01', notes: ['later'] }],
    ['that is damaged', { schemaVersion: 1, videoId: 'BADbadBAD01', entries: 'broken' }],
  ])('a notes body %s holds back only the notes of its own video', async (_, unreadable) => {
    const [a, b] = [device(), device()];
    const add = (videoId: string) =>
      on(a, () => notesRepo.addEntry({ videoId, title: 'Title' }, { at: 1, text: 'a note' }));
    await sync(a);
    await sync(b);
    b.fake.state.local.set('notes:BADbadBAD01', unreadable);
    await add('BADbadBAD01');
    await add('OKokOKokOK1');
    await sync(a);
    await sync(b);
    expect((await on(b, () => notesRepo.get('OKokOKokOK1')))?.entries).toHaveLength(1);
    expect(b.fake.state.local.get('notes:BADbadBAD01')).toEqual(unreadable);
    expect(Object.values(metaOf(b).blocked).map((held) => held.reason)).toEqual([
      'localUnreadable',
    ]);
  });

  it('takes a kept note once its own video reads again, whatever another one is like', async () => {
    const [a, b] = [device(), device()];
    await sync(a);
    await sync(b);
    for (const videoId of ['BADbadBAD01', 'BADbadBAD02']) {
      b.fake.state.local.set(`notes:${videoId}`, { schemaVersion: 1, videoId, entries: 'broken' });
    }
    await on(a, () =>
      notesRepo.addEntry({ videoId: 'BADbadBAD01', title: 'Title' }, { at: 1, text: 'a note' }),
    );
    await sync(a);
    await sync(b);
    expect(Object.keys(metaOf(b).blocked)).toHaveLength(1);
    b.fake.state.local.delete('notes:BADbadBAD01');
    await syncFor(1, b);
    expect((await on(b, () => notesRepo.get('BADbadBAD01')))?.entries).toHaveLength(1);
    expect(metaOf(b).blocked).toEqual({});
  });

  it('says so in Settings instead of "up to date", also after an edit that waits for it', async () => {
    const a = device();
    const id = crypto.randomUUID();
    await on(a, () => memoRepo.save({ id, text: 'mine', expected: [null] }));
    await sync(a);
    expect((await phaseOf(a)).kind).toBe('upToDate');
    pass(MINUTE);
    await upload('doc', await docRecordId(key.dek, 'memo', id), {
      type: 'memo',
      version: 2,
      data: { id, body: 'rich text' },
    });
    await syncFor(1, a);
    expect(await phaseOf(a)).toEqual({ kind: 'unreadable', count: 1 });
    await on(a, () => memoRepo.save({ id, text: 'edited here', expected: ['mine'] }));
    await syncFor(1, a);
    expect(await phaseOf(a)).toEqual({ kind: 'unreadable', count: 1 });
  });
});

describe('the storage limit', () => {
  it('sends what did not fit once a smaller item of the same batch made room', async () => {
    const a = device();
    await put(a, session('old', 'old', 200));
    await sync(a);
    server.storageLimit = server.usage().bytes + 200;
    pass(MINUTE);
    await put(a, session('new', 'new', 90));
    await setTabs(a, 'old', 20);
    await sync(a);
    expect(server.record('session', 'new')).toBeDefined();
    expect(metaOf(a).held).toEqual({});
  });

  it('sends what did not fit in the middle of a batch that ended larger than it began', async () => {
    const a = device();
    await put(a, session('grows', 'grows', 10));
    await put(a, session('shrinks', 'shrinks', 200));
    await sync(a);
    const perTab = server.usage().bytes / 210;
    // 290 tabs after the first change and 320 with the new session; 250 and 280 after the last.
    server.storageLimit = Math.round(perTab * 305);
    pass(MINUTE);
    await setTabs(a, 'grows', 90);
    await put(a, session('new', 'new', 30));
    await setTabs(a, 'shrinks', 160);
    const posts = server.posts.length;
    await sync(a);
    expect(server.posts.length - posts).toBe(2);
    expect(server.record('session', 'new')).toBeDefined();
    expect(metaOf(a).held).toEqual({});
  });

  it('asks once more at most for what does not fit', async () => {
    const a = device();
    await put(a, session('s', 's', 10));
    await sync(a);
    server.storageLimit = Math.round(server.usage().bytes * 3);
    pass(MINUTE);
    await put(a, session('fits', 'fits', 5));
    await put(a, session('too-big', 'too-big', 60));
    const posts = server.posts.length;
    await syncFor(24, a);
    expect(server.posts.length - posts).toBe(2);
    expect(Object.keys(metaOf(a).held)).toEqual(['session:too-big']);
  });

  it('stores the usage after the upload, not the one the pull before it reported', async () => {
    const a = device();
    await put(a, session('s'));
    await sync(a);
    expect(server.usage().bytes).toBeGreaterThan(0);
    expect(metaOf(a).usage).toEqual(server.usage());
  });
});

describe('a deletion and an edit with the same stamp', () => {
  it.each([
    ['edit', 'a right clock', 0],
    ['deletion', 'a right clock', 0],
    ['edit', 'a clock three days behind', -3 * DAY],
    ['deletion', 'a clock three days behind', -3 * DAY],
  ])(
    'end the same on both devices, the %s sent first, deleted with %s',
    async (first, _, offset) => {
      const [a, b, fast] = [device(), device(), device()];
      // Saved on a device ten minutes fast, so both changes are stamped just after it.
      fast.offset = 10 * MINUTE;
      await put(fast, session('s', 'made on the fast one'));
      await sync(fast);
      await sync(a);
      await sync(b);
      pass(MINUTE);
      a.offset = offset;
      await remove(a, 's');
      await rename(b, 's', 'renamed');
      expect(metaOf(a).sessions.deleted.s).toBe(metaOf(b).sessions.dirty.s);
      const posts = server.posts.length;
      await syncFor(2, ...(first === 'edit' ? [b, a] : [a, b]));
      expect(await nameOn(a, 's')).toBe(await nameOn(b, 's'));
      expect(metaOf(a).sessions.deleted).toEqual({});
      expect(server.posts.length - posts).toBeLessThan(6);
    },
  );
});

describe('a setting put back to what it was', () => {
  const keepLast = (target: Device, historyMaxSnapshots: number) =>
    on(target, () => sessionRepo.setSettings({ historyMaxSnapshots }));
  const settingsOn = (target: Device) => on(target, () => sessionRepo.getSettings());

  it('is not taken for "nothing changed" when a run in between got no further than the pull', async () => {
    const [a, b] = [device(), device()];
    await put(a, session('s'));
    await sync(a);
    await sync(b);
    const start = (await settingsOn(a)).historyMaxSnapshots;
    pass(MINUTE);
    await on(b, () => sessionRepo.setSettings({ historyEnabled: false }));
    await sync(b);
    pass(MINUTE);
    await keepLast(a, start + 1);
    // Sent before the settings, so this run fails without having reached them.
    await remove(a, 's');
    await sync(a, (input, init) =>
      init?.method === 'POST'
        ? Promise.reject(new TypeError('offline'))
        : server.fetch(input, init),
    );
    pass(5000);
    await keepLast(a, start);
    await syncFor(1, a, b);
    expect(await settingsOn(a)).toEqual(await settingsOn(b));
  });

  it('is sent when it happens between the pull and the push', async () => {
    const [a, b] = [device(), device()];
    await sync(a);
    await sync(b);
    const start = (await settingsOn(a)).historyMaxSnapshots;
    pass(MINUTE);
    await on(b, () => sessionRepo.setSettings({ historyEnabled: false }));
    await sync(b);
    pass(MINUTE);
    await keepLast(a, start + 1);
    await sync(
      a,
      atFirstPush(() => sessionRepo.setSettings({ historyMaxSnapshots: start }), 'before'),
    );
    await syncFor(1, a, b);
    expect((await settingsOn(a)).historyMaxSnapshots).toBe(start);
    expect(await settingsOn(a)).toEqual(await settingsOn(b));
  });

  it.each([
    ['while the push is on its way', undefined],
    ['after a push whose answer was lost', new TypeError('connection lost')],
  ])('stays as chosen when it happens %s', async (_, failure) => {
    const [a, b] = [device(), device()];
    await sync(a);
    await sync(b);
    const start = (await settingsOn(a)).historyMaxSnapshots;
    pass(MINUTE);
    await keepLast(a, start + 1);
    await sync(
      a,
      atFirstPush(async () => {
        await sessionRepo.setSettings({ historyMaxSnapshots: start });
        if (failure !== undefined) {
          throw failure;
        }
      }, 'after'),
    );
    await syncFor(1, a, b);
    expect((await settingsOn(a)).historyMaxSnapshots).toBe(start);
    expect((await settingsOn(b)).historyMaxSnapshots).toBe(start);
  });
});

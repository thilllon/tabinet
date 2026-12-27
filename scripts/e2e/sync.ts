/**
 * Real-Chrome check of cloud sync between profiles (protocol v2): two (then three) separate
 * headless Chromium profiles with the extension loaded, syncing through the real server app on
 * 127.0.0.1.
 *
 *   pnpm e2e:sync
 *
 * The script starts the harness server (`scripts/e2e/sync-server.ts`: `createApp()` over an
 * in-memory PGlite with every migration, a Google verifier that knows two fixed fixture tokens,
 * and a bridge that logs requests and injects faults), then builds the extension with
 * `vite build --mode e2e-sync` into node_modules/.cache/tabinet/e2e-sync/ (never dist/), pointing
 * `CLOUD_SYNC.apiBase` at that server. An unpacked build cannot sign in with Google, so the
 * `e2e-sync` build's app page carries a hook (`src/lib/e2e-sync-hook.ts`) that answers
 * `chrome.identity.getAuthToken` with a fixture token; sign-in, the passphrase, every repository
 * write and Sync now are the extension's own code from there on. Pushes are left to the service
 * worker's real debounce; a profile pulls with Sync now (the page's `syncNow()`), as the person
 * would. Each step checks `chrome.storage.local` in each profile's service worker and the
 * server's own database.
 *
 * Steps run in order and the first failure stops the run (the rest report `SKIP`); the process
 * exits 1 if any step failed. Headless always; `SYNC_TIMEOUT_MS` (default 30000) bounds each wait,
 * `SYNC_QUIET_MS` (default 15000) is the quiet period of the echo and sign-out checks (longer than
 * the 10 s debounce limit; the 30 s soon alarm is checked by reading the armed alarms instead).
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page } from '@playwright/test';

import { POLICY } from '../../src/constants';
import type { CloudKeyV2, CloudSyncMeta, Memo, Session, VideoNotes } from '../../src/types';
import { type ExtensionSession, installNameShim, launchExtension } from './browser';
import {
  type LoggedRequest,
  startSyncServer,
  type SyncHarnessServer,
  TEST_ACCOUNTS,
} from './sync-server';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'node_modules', '.cache', 'tabinet', 'e2e-sync');
const TIMEOUT_MS = Number.parseInt(process.env.SYNC_TIMEOUT_MS ?? '30000', 10);
const QUIET_MS = Number.parseInt(process.env.SYNC_QUIET_MS ?? '15000', 10);
const WATCHDOG_MS = 10 * 60 * 1000;

const PASSPHRASE_ONE = 'fixture passphrase one';
const PASSPHRASE_TWO = 'fixture passphrase two';
/** A 1x1 WebP, the smallest screenshot `isImageDataUrl()` accepts. */
const IMAGE = 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==';
const VIDEO_ID = 'e2eFixture1';
/** More sessions than one streamed batch holds, so a pull has a checkpoint to resume from. */
const MANY_SESSIONS = POLICY.pull.batchRecords + 50;

type Account = (typeof TEST_ACCOUNTS)[keyof typeof TEST_ACCOUNTS];

interface Profile {
  name: string;
  ext: ExtensionSession;
  /** An app page with the e2e hook, signed in to Google with the profile's fixture account. */
  page: Page;
}

interface SyncResult {
  outcome: 'synced' | 'skipped' | 'notReady' | 'failed';
  pulled: number;
  pushed: number;
}

interface Context {
  server?: SyncHarnessServer;
  a?: Profile;
  b?: Profile;
  c?: Profile;
  memoId?: string;
  /** A's fixture memo as first typed. */
  memoText?: string;
}

/* ------------------------------------------------------------------ helpers */

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new Error(`${what} is missing (an earlier step did not set it up)`);
  }
  return value;
}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function assertSame<T>(actual: T, expected: T, what: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`${what}: expected ${e}, got ${a}`);
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(
  what: string,
  read: () => Promise<T>,
  done: (value: T) => boolean,
): Promise<T> {
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    const value = await read();
    if (done(value)) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for ${what}; last ${JSON.stringify(value)?.slice(0, 300)}`,
      );
    }
    await pause(150);
  }
}

/**
 * Calls `name` on the page's hook (`answerGoogleWith`, `signIn`, `sessionRepo.put`, ...) with
 * `args`, and returns what it resolved to.
 */
async function call<T>(profile: Profile, name: string, ...args: unknown[]): Promise<T> {
  return (await profile.page.evaluate(
    async ({ member, values }) => {
      let owner = (globalThis as unknown as Record<string, unknown>).__tabinetE2eSync as Record<
        string,
        unknown
      >;
      const parts = member.split('.');
      for (const part of parts.slice(0, -1)) {
        owner = owner[part] as Record<string, unknown>;
      }
      const fn = owner[parts[parts.length - 1]!] as (...input: unknown[]) => Promise<unknown>;
      return fn.apply(owner, values);
    },
    { member: name, values: args },
  )) as T;
}

/** A value in the profile's `chrome.storage.local`, read in its service worker (`null` is absent). */
async function local<T>(profile: Profile, key: string): Promise<T | undefined> {
  const worker = await profile.ext.worker();
  return worker.evaluate(async (name: string) => {
    const value = (await chrome.storage.local.get(name))[name] as unknown;
    return value === null ? undefined : value;
  }, key) as Promise<T | undefined>;
}

async function localKeys(profile: Profile, prefix: string): Promise<string[]> {
  const worker = await profile.ext.worker();
  return worker.evaluate(async (start: string) => {
    const all = await chrome.storage.local.get(null);
    return Object.keys(all).filter((key) => key.startsWith(start) && all[key] !== null);
  }, prefix);
}

/** The names of the sync alarms armed in the profile (`cloud-sync`, `cloud-sync-soon`). */
async function syncAlarms(profile: Profile): Promise<string[]> {
  const worker = await profile.ext.worker();
  const names = await worker.evaluate(async () =>
    (await chrome.alarms.getAll()).map((alarm) => alarm.name),
  );
  return names.filter((name) => name.startsWith('cloud-sync')).sort();
}

const bearerOf = async (profile: Profile): Promise<string> =>
  (await local<{ token: string }>(profile, 'cloudAccountV2'))?.token ?? '';

/**
 * Waits until the profile has nothing left to send and no run holds the sync lock: every change
 * it made was pushed by its own worker (the real debounce), and accepted.
 */
async function settled(profile: Profile): Promise<CloudSyncMeta> {
  const state = await until(
    `${profile.name} to send everything`,
    async () => {
      const worker = await profile.ext.worker();
      return worker.evaluate(async () => {
        const meta = (await chrome.storage.local.get('cloudSyncMetaV2')).cloudSyncMetaV2 as
          | CloudSyncMeta
          | undefined;
        const locks = await navigator.locks.query();
        const syncing = [...(locks.held ?? []), ...(locks.pending ?? [])].some(
          (lock) => lock.name === 'tabinet:cloud-sync',
        );
        if (meta === undefined || meta === null) {
          return { done: false, syncing, meta: null };
        }
        const waiting =
          Object.keys(meta.sessions.dirty).length +
          Object.keys(meta.sessions.deleted).length +
          Object.keys(meta.images.dirty).length +
          Object.keys(meta.images.deleted).length +
          Object.values(meta.docs).filter((doc) => doc.pending !== null).length +
          (meta.settingsDirty ? 1 : 0);
        return { done: waiting === 0 && !syncing && meta.lastSyncAt !== null, syncing, meta };
      });
    },
    (value) => value.done,
  );
  return state.meta!;
}

/** Sync now in the profile's page; fails unless the run reached the end. */
async function syncNow(profile: Profile): Promise<SyncResult> {
  const result = await call<SyncResult>(profile, 'syncNow');
  assertSame(result.outcome, 'synced', `${profile.name}: Sync now`);
  return result;
}

function recordRequests(server: SyncHarnessServer, bearers: string[], from = 0): LoggedRequest[] {
  return server.log
    .slice(from)
    .filter((entry) => entry.path === '/v2/records' && bearers.includes(entry.bearer));
}

function fixtureSession(id: string, name: string): Session {
  const now = Date.now();
  return {
    schemaVersion: 1,
    id,
    kind: 'saved',
    name,
    origin: 'manual',
    createdAt: now,
    updatedAt: now,
    windows: [
      {
        state: 'normal',
        focused: false,
        groups: [],
        tabs: [
          {
            url: `https://example.com/${id}`,
            title: `Fixture page ${id}`,
            pinned: false,
            active: true,
          },
        ],
      },
    ],
  };
}

async function savedNames(profile: Profile): Promise<Map<string, string>> {
  const summaries = await call<{ id: string; name: string; kind: string }[]>(
    profile,
    'sessionRepo.listSummaries',
  );
  return new Map(
    summaries.filter((entry) => entry.kind === 'saved').map((entry) => [entry.id, entry.name]),
  );
}

async function memos(profile: Profile): Promise<Memo[]> {
  const worker = await profile.ext.worker();
  return worker.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    return Object.entries(all)
      .filter(([key, value]) => key.startsWith('memo:') && value !== null)
      .map(([, value]) => value as Memo);
  });
}

async function serverRow(
  server: SyncHarnessServer,
  kind: string,
  id: string,
): Promise<{ deleted: boolean } | undefined> {
  const rows = await server.query(
    'SELECT deleted FROM account_records WHERE kind = $1 AND id = $2',
    [kind, id],
  );
  return rows[0] as { deleted: boolean } | undefined;
}

/** A new headless profile with the e2e-sync build, its app page open and its Google answer set. */
async function openProfile(
  server: SyncHarnessServer,
  name: string,
  account: Account,
): Promise<Profile> {
  const ext = await launchExtension({ dist: OUT });
  server.allowOrigin(`chrome-extension://${ext.extensionId}`);
  const page = await ext.context.newPage();
  await page.goto(ext.pageUrl('app.html'));
  await page.waitForFunction(() => '__tabinetE2eSync' in globalThis, undefined, {
    timeout: TIMEOUT_MS,
  });
  await installNameShim(page);
  const profile = { name, ext, page };
  await call(profile, 'answerGoogleWith', account.token);
  return profile;
}

/* ------------------------------------------------------------------ steps */

interface Step {
  name: string;
  run(ctx: Context): Promise<string>;
}

const STEPS: Step[] = [
  {
    name: 'start the server, build the e2e-sync extension, open profiles A and B',
    async run(ctx): Promise<string> {
      const server = await startSyncServer();
      ctx.server = server;
      execFileSync('pnpm', ['exec', 'vite', 'build', '--mode', 'e2e-sync', '--outDir', OUT], {
        cwd: ROOT,
        env: { ...process.env, VITE_E2E_SYNC_API_BASE: server.origin },
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      ctx.a = await openProfile(server, 'A', TEST_ACCOUNTS.one);
      ctx.b = await openProfile(server, 'B', TEST_ACCOUNTS.one);
      return `server ${server.origin}, build in ${path.relative(ROOT, OUT)}`;
    },
  },
  {
    name: 'a) A creates the passphrase, B unlocks with it',
    async run(ctx): Promise<string> {
      const server = required(ctx.server, 'server');
      const a = required(ctx.a, 'profile A');
      const b = required(ctx.b, 'profile B');

      const signedA = await call<{ outcome: string; server: unknown }>(a, 'signIn');
      assertSame(signedA, { outcome: 'signedIn', server: null }, 'A signs in to an empty account');
      assertSame(
        await call(a, 'createPassphrase', PASSPHRASE_ONE),
        { outcome: 'created' },
        'A creates the passphrase',
      );
      const keyA = required(await local<CloudKeyV2>(a, 'cloudKeyV2'), 'A key');
      assertSame(keyA.generation, 1, 'A key generation');

      const signedB = await call<{ outcome: string; server: { keyId: string } | null }>(
        b,
        'signIn',
      );
      assertSame(signedB.server?.keyId, keyA.keyId, 'B sees the account key at sign-in');
      assertSame(
        await call(b, 'unlockWithPassphrase', 'not the fixture passphrase'),
        { outcome: 'wrongPassphrase' },
        'B with a wrong passphrase',
      );
      assert((await local(b, 'cloudKeyV2')) === undefined, 'a wrong passphrase stored a key');
      assertSame(
        await call(b, 'unlockWithPassphrase', PASSPHRASE_ONE),
        { outcome: 'unlocked' },
        'B unlocks',
      );
      assertSame(await local(b, 'cloudKeyV2'), keyA, 'B holds the same data key');

      const accounts = await server.query('SELECT key_id, key_generation FROM accounts');
      assertSame(accounts.length, 1, 'accounts on the server');
      assertSame(accounts[0]!.key_id, keyA.keyId, 'the server account key id');

      // Becoming ready syncs at once in each worker.
      await settled(a);
      await settled(b);
      return `key ${keyA.keyId.slice(0, 8)}... on both profiles, first syncs done`;
    },
  },
  {
    name: 'b) a saved session: created in A, renamed in B, deleted in A',
    async run(ctx): Promise<string> {
      const server = required(ctx.server, 'server');
      const a = required(ctx.a, 'profile A');
      const b = required(ctx.b, 'profile B');
      const id = 'e2e-sync-session-1';

      await call(a, 'sessionRepo.put', fixtureSession(id, 'Fixture session'));
      await settled(a);
      assertSame(await serverRow(server, 'session', id), { deleted: false }, 'server row');
      await syncNow(b);
      assertSame((await savedNames(b)).get(id), 'Fixture session', 'B has the session');

      await call(b, 'sessionRepo.rename', id, 'Fixture session renamed');
      await settled(b);
      await syncNow(a);
      assertSame((await savedNames(a)).get(id), 'Fixture session renamed', 'A has the new name');

      await call(a, 'sessionRepo.remove', id);
      await settled(a);
      assertSame(await serverRow(server, 'session', id), { deleted: true }, 'server tombstone');
      await syncNow(b);
      assert(!(await savedNames(b)).has(id), 'B still has the deleted session');
      assert((await local(b, `session:${id}`)) === undefined, 'B still has the body');
      return 'created, renamed and deleted across both profiles';
    },
  },
  {
    name: 'c) a settings change in A arrives in B, with no echo',
    async run(ctx): Promise<string> {
      const server = required(ctx.server, 'server');
      const a = required(ctx.a, 'profile A');
      const b = required(ctx.b, 'profile B');

      // What Settings writes when Sort by changes.
      await a.page.evaluate(async () => {
        await chrome.storage.sync.set({ sortBy: 'title' });
      });
      await settled(a);
      const bearers = [await bearerOf(a), await bearerOf(b)];
      const pulled = await syncNow(b);
      assert(pulled.pulled >= 1, `B pulled ${pulled.pulled} records`);
      assertSame(pulled.pushed, 0, 'B pushed on the sync that applied the settings');
      const sortBy = await (
        await b.ext.worker()
      ).evaluate(async () => (await chrome.storage.sync.get('sortBy')).sortBy as unknown);
      assertSame(sortBy, 'title', 'B sort setting');

      // A reads the feed too, its own settings record included: that must not make it send the
      // settings again either.
      const markA = server.log.length;
      const own = await syncNow(a);
      assertSame(own.pushed, 0, 'A pushed on the sync after its own settings');
      assertSame(
        recordRequests(server, bearers, markA)
          .filter((entry) => entry.method === 'POST')
          .map((entry) => entry.path),
        [],
        'POST /v2/records during A sync',
      );

      const mark = server.log.length;
      await pause(QUIET_MS);
      const after = recordRequests(server, bearers, mark);
      assertSame(
        after.map((entry) => `${entry.method} ${entry.path}`),
        [],
        `record requests in the ${QUIET_MS} ms after the apply`,
      );
      for (const profile of [a, b]) {
        const meta = required(
          await local<CloudSyncMeta>(profile, 'cloudSyncMetaV2'),
          `${profile.name} meta`,
        );
        assert(!meta.settingsDirty, `${profile.name} marked the settings as a change of its own`);
        // An echo past the quiet window would be the soon alarm (30 s), armed by the change; the
        // periodic check stays.
        assertSame(await syncAlarms(profile), ['cloud-sync'], `${profile.name} sync alarms`);
      }
      return `arrived; 0 record requests from either profile in ${QUIET_MS} ms, no soon alarm`;
    },
  },
  {
    name: 'd) a memo typed in A reaches B; concurrent edits with B offline keep both texts',
    async run(ctx): Promise<string> {
      const server = required(ctx.server, 'server');
      const a = required(ctx.a, 'profile A');
      const b = required(ctx.b, 'profile B');

      // Typed into the real editor.
      const editor = await a.ext.context.newPage();
      await editor.goto(a.ext.pageUrl('app.html#memo/new'));
      const box = editor.getByRole('textbox', { name: 'Memo text' });
      await box.waitFor({ timeout: TIMEOUT_MS });
      const typed = 'Fixture memo typed in profile A';
      await box.pressSequentially(typed);
      await editor.waitForURL(
        (url) => /^#memo\/[A-Za-z0-9_-]+$/.test(url.hash) && url.hash !== '#memo/new',
        {
          timeout: TIMEOUT_MS,
        },
      );
      const id = editor.url().split('#memo/')[1]!;
      await until(
        'the memo to be stored',
        () => local<Memo>(a, `memo:${id}`),
        (memo) => memo?.text === typed,
      );
      await editor.close();
      ctx.memoId = id;
      ctx.memoText = typed;
      await settled(a);
      await syncNow(b);
      assertSame((await local<Memo>(b, `memo:${id}`))?.text, typed, 'B memo text');

      // B goes offline; both edit the same memo.
      const bearerB = await bearerOf(b);
      server.offline.add(bearerB);
      const markOffline = server.log.length;
      const textA = 'Fixture memo, edited in profile A';
      const textB = 'Fixture memo, edited in profile B while offline';
      await call(a, 'memoRepo.save', { id, text: textA, expected: [typed] });
      await call(b, 'memoRepo.save', { id, text: textB, expected: [typed] });
      await settled(a);
      // B's own worker tries to send its edit and finds no network.
      await until(
        "B's worker to try while offline",
        async () => server.log.slice(markOffline).filter((entry) => entry.bearer === bearerB),
        (entries) => entries.some((entry) => entry.status === 'dropped'),
      );
      server.offline.delete(bearerB);

      await syncNow(b);
      await settled(b);
      await syncNow(a);
      for (const profile of [a, b]) {
        const all = await memos(profile);
        const original = all.find((memo) => memo.id === id);
        assertSame(original?.text, textA, `${profile.name}: the memo keeps the server's text`);
        const copies = all.filter((memo) => memo.conflictOf === id);
        assertSame(
          copies.map((memo) => memo.text),
          [textB],
          `${profile.name}: the offline text as a copy`,
        );
      }
      const metaB = required(await local<CloudSyncMeta>(b, 'cloudSyncMetaV2'), 'B meta');
      assert(metaB.conflicts >= 1, 'B counted no conflict');
      return `memo ${id.slice(0, 8)}...: both texts kept on both profiles`;
    },
  },
  {
    name: 'e) a YouTube note with a screenshot syncs, and its deletion too',
    async run(ctx): Promise<string> {
      const server = required(ctx.server, 'server');
      const a = required(ctx.a, 'profile A');
      const b = required(ctx.b, 'profile B');
      const video = { videoId: VIDEO_ID, title: 'Fixture video' };

      const entry = await call<{ id: string; imageId?: string }>(a, 'notesRepo.addEntry', video, {
        at: 42,
        text: 'Fixture note with a screenshot',
        image: IMAGE,
      });
      const imageId = required(entry.imageId, 'imageId');
      await settled(a);
      assertSame(await serverRow(server, 'image', imageId), { deleted: false }, 'server image');
      await syncNow(b);
      const notesB = await local<VideoNotes>(b, `notes:${VIDEO_ID}`);
      assertSame(
        notesB?.entries.map((note) => [note.id, note.text, note.imageId]),
        [[entry.id, 'Fixture note with a screenshot', imageId]],
        'B note',
      );
      assertSame(await local(b, `noteImage:${imageId}`), IMAGE, 'B screenshot');

      await call(a, 'notesRepo.removeEntry', VIDEO_ID, entry.id);
      await settled(a);
      assertSame(await serverRow(server, 'image', imageId), { deleted: true }, 'image tombstone');
      await syncNow(b);
      await until(
        'the note and its screenshot to leave B',
        async () => [await local(b, `notes:${VIDEO_ID}`), await local(b, `noteImage:${imageId}`)],
        ([notes, image]) => notes === undefined && image === undefined,
      );
      return 'note and screenshot arrived, then both were removed on B';
    },
  },
  {
    name: 'f) A changes the passphrase: B keeps syncing, a third profile needs the new one',
    async run(ctx): Promise<string> {
      const server = required(ctx.server, 'server');
      const a = required(ctx.a, 'profile A');
      const b = required(ctx.b, 'profile B');

      const keyBefore = required(await local<CloudKeyV2>(b, 'cloudKeyV2'), 'B key');
      assertSame(
        await call(a, 'changePassphrase', PASSPHRASE_TWO),
        { outcome: 'changed', generation: 2 },
        'A changes the passphrase',
      );
      // Only the envelope changed: B keeps its data key, still at the generation it knew.
      assertSame(await local(b, 'cloudKeyV2'), keyBefore, 'B key after the change');

      const id = 'e2e-sync-session-2';
      await call(b, 'sessionRepo.put', fixtureSession(id, 'Fixture session from B'));
      await settled(b);
      await syncNow(a);
      assertSame((await savedNames(a)).get(id), 'Fixture session from B', 'A has B session');

      const fromA = 'e2e-sync-session-3';
      await call(a, 'sessionRepo.put', fixtureSession(fromA, 'Fixture session from A'));
      await settled(a);
      await syncNow(b);
      assertSame((await savedNames(b)).get(fromA), 'Fixture session from A', 'B has A session');

      // Reading the account (what Settings > Account does) raises B's generation, nothing else.
      const accountB = required(await local<unknown>(b, 'cloudAccountV2'), 'B account');
      const me = await call<{ rollback: boolean }>(b, 'refreshMe', accountB);
      assertSame(me.rollback, false, 'B reads the account as a rollback');
      assertSame(await local(b, 'cloudKeyV2'), { ...keyBefore, generation: 2 }, 'B key after me');

      const c = await openProfile(server, 'C', TEST_ACCOUNTS.one);
      ctx.c = c;
      await call(c, 'signIn');
      assertSame(
        await call(c, 'unlockWithPassphrase', PASSPHRASE_ONE),
        { outcome: 'wrongPassphrase' },
        'C with the old passphrase',
      );
      assert((await local(c, 'cloudKeyV2')) === undefined, 'the old passphrase stored a key');
      assertSame(
        await call(c, 'unlockWithPassphrase', PASSPHRASE_TWO),
        { outcome: 'unlocked' },
        'C with the new passphrase',
      );
      const keyC = required(await local<CloudKeyV2>(c, 'cloudKeyV2'), 'C key');
      const keyA = required(await local<CloudKeyV2>(a, 'cloudKeyV2'), 'A key');
      assertSame([keyC.keyId, keyC.dek, keyC.generation], [keyA.keyId, keyA.dek, 2], 'C key');
      await syncNow(c);
      assertSame((await savedNames(c)).get(id), 'Fixture session from B', 'C has B session');
      const memoTexts = (await memos(c)).map((memo) => memo.text).sort();
      assert(memoTexts.length === 2, `C memos: ${JSON.stringify(memoTexts)}`);
      return 'B kept its key, pushed and pulled after the change, took generation 2 from me; C opened only with the new passphrase and pulled';
    },
  },
  {
    name: 'g) a streamed pull cut midway resumes from its cursor',
    async run(ctx): Promise<string> {
      const server = required(ctx.server, 'server');
      const a = required(ctx.a, 'profile A');
      const b = required(ctx.b, 'profile B');

      await a.page.evaluate(async (count: number) => {
        const hook = (globalThis as unknown as Record<string, unknown>).__tabinetE2eSync as {
          sessionRepo: { put(session: unknown): Promise<void> };
        };
        const now = Date.now();
        for (let i = 0; i < count; i += 1) {
          const id = `e2e-sync-bulk-${String(i).padStart(3, '0')}`;
          await hook.sessionRepo.put({
            schemaVersion: 1,
            id,
            kind: 'saved',
            name: `Fixture bulk ${i}`,
            origin: 'manual',
            createdAt: now,
            updatedAt: now,
            windows: [
              {
                state: 'normal',
                focused: false,
                groups: [],
                tabs: [
                  { url: `https://example.com/${id}`, title: id, pinned: false, active: true },
                ],
              },
            ],
          });
        }
      }, MANY_SESSIONS);
      await settled(a);
      const bulk = async () =>
        [...(await savedNames(b)).keys()].filter((id) => id.startsWith('e2e-sync-bulk-')).length;

      const bearerB = await bearerOf(b);
      const cut = server.cutNextPull(bearerB);
      const first = await call<SyncResult>(b, 'syncNow');
      const cutAt = await cut;
      assertSame(first.outcome, 'failed', 'B Sync now over a cut stream');
      assert(cutAt.checkpoint > cutAt.since, `checkpoint ${cutAt.checkpoint} after ${cutAt.since}`);
      assert(cutAt.through > cutAt.checkpoint, 'the cut left nothing to resume');
      const metaB = required(await local<CloudSyncMeta>(b, 'cloudSyncMetaV2'), 'B meta');
      assertSame(metaB.cursor, cutAt.checkpoint, 'B cursor after the cut');
      const partial = await bulk();
      assert(
        partial > 0 && partial < MANY_SESSIONS,
        `B has ${partial} bulk sessions after the cut`,
      );

      const mark = server.log.length;
      await syncNow(b);
      const next = recordRequests(server, [bearerB], mark).find((entry) => entry.method === 'GET');
      assertSame(next?.search, `?since=${cutAt.checkpoint}`, 'the next pull asks from');
      assertSame(await bulk(), MANY_SESSIONS, 'B bulk sessions after resuming');
      return `cut after checkpoint ${cutAt.checkpoint} (from ${cutAt.since}, through ${cutAt.through}), ${partial} applied, resumed to all ${MANY_SESSIONS}`;
    },
  },
  {
    name: 'h) Delete cloud data in A signs both out cleanly',
    async run(ctx): Promise<string> {
      const server = required(ctx.server, 'server');
      const a = required(ctx.a, 'profile A');
      const b = required(ctx.b, 'profile B');
      const c = required(ctx.c, 'profile C');

      // The other fixture account, signed in straight over HTTP: deleting one must not touch it.
      const other = await fetch(`${server.origin}/v2/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessToken: TEST_ACCOUNTS.two.token }),
      });
      assertSame(other.status, 200, 'the second fixture account signs in');

      const sessionsB = (await savedNames(b)).size;
      assertSame(await call(a, 'deleteCloudData'), { outcome: 'deleted' }, 'A deletes cloud data');
      assert((await local(a, 'cloudAccountV2')) === undefined, 'A still has an account');
      assert((await local(a, 'cloudKeyV2')) === undefined, 'A still has the key');
      assert((await local(a, 'cloudSyncMetaV2')) === undefined, 'A still has bookkeeping');
      assertSame(
        await local(a, 'cloudOwnerV2'),
        { accountId: null, email: TEST_ACCOUNTS.one.email },
        'A owner after deletion',
      );
      const left = await server.query(
        'SELECT a.email, (SELECT count(*) FROM account_records r WHERE r.account_id = a.id) AS records FROM accounts a',
      );
      assertSame(
        left.map((row) => [row.email, Number(row.records)]),
        [[TEST_ACCOUNTS.two.email, 0]],
        'accounts left on the server',
      );

      const oldBearers = [await bearerOf(b), await bearerOf(c)];
      const keys = new Map<Profile, CloudKeyV2 | undefined>();
      for (const profile of [b, c]) {
        keys.set(profile, await local<CloudKeyV2>(profile, 'cloudKeyV2'));
      }
      for (const profile of [b, c]) {
        const result = await call<SyncResult>(profile, 'syncNow');
        assertSame(result.outcome, 'failed', `${profile.name}: the first sync after the deletion`);
        assert(
          (await local(profile, 'cloudAccountV2')) === undefined,
          `${profile.name} is still signed in`,
        );
        const mark = server.log.length;
        assertSame(
          (await call<SyncResult>(profile, 'syncNow')).outcome,
          'notReady',
          `${profile.name}: a sync once signed out`,
        );
        assertSame(server.log.length, mark, `${profile.name}: requests once signed out`);
        assert((await localKeys(profile, 'cloudRaw:')).length === 0, 'raw copies left behind');
        // A 401 removes the account only; the data key stays (a sign-in to the same account
        // would use it again), but nothing is armed to sync with it.
        assertSame(
          await local(profile, 'cloudKeyV2'),
          keys.get(profile),
          `${profile.name} key after the 401`,
        );
        assertSame(await syncAlarms(profile), [], `${profile.name} sync alarms once signed out`);
      }
      const mark = server.log.length;
      await pause(QUIET_MS);
      assertSame(
        server.log
          .slice(mark)
          .filter((entry) => oldBearers.includes(entry.bearer))
          .map((entry) => `${entry.method} ${entry.path}`),
        [],
        `requests from B or C in the ${QUIET_MS} ms after the sign-out`,
      );
      for (const profile of [b, c]) {
        assertSame(await syncAlarms(profile), [], `${profile.name} sync alarms after the wait`);
      }
      assertSame((await savedNames(b)).size, sessionsB, 'B local sessions after the sign-out');
      return `A deleted, B and C signed out on their next sync, no alarm and no request in ${QUIET_MS} ms; local data kept`;
    },
  },
];

/* ------------------------------------------------------------------ runner */

async function main(): Promise<void> {
  const watchdog = setTimeout(() => {
    console.error(`\nFAIL  watchdog - the run exceeded ${WATCHDOG_MS} ms`);
    process.exit(1);
  }, WATCHDOG_MS);
  watchdog.unref();

  const ctx: Context = {};
  const started = Date.now();
  let failed = false;
  console.log(`Tabinet - cloud sync between profiles (${STEPS.length} steps)\n`);

  for (const [index, step] of STEPS.entries()) {
    const label = `${String(index + 1).padStart(2, ' ')}/${STEPS.length} ${step.name}`;
    if (failed) {
      console.log(`SKIP  ${label}`);
      continue;
    }
    const stepStarted = Date.now();
    try {
      const detail = await step.run(ctx);
      console.log(`PASS  ${label} (${Date.now() - stepStarted} ms) - ${detail}`);
    } catch (err) {
      failed = true;
      const message = err instanceof Error ? err.message : String(err);
      console.error(`FAIL  ${label} (${Date.now() - stepStarted} ms) - ${message}`);
    }
  }

  for (const profile of [ctx.a, ctx.b, ctx.c]) {
    await profile?.ext.close().catch(() => undefined);
  }
  await ctx.server?.close().catch(() => undefined);

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\n${failed ? 'FAILED' : 'OK'} - ${STEPS.length} steps in ${seconds}s`);
  process.exit(failed ? 1 : 0);
}

main().catch((err: unknown) => {
  console.error('FAIL  sync check crashed - ', err);
  process.exit(1);
});

/**
 * Regenerates the upgrade fixtures `src/tests/fixtures/upgrade-<tag>.json`: what
 * `chrome.storage.local` and `chrome.storage.sync` hold after a person used each released version
 * that may still be installed, written by that version itself.
 *
 *   PW_CHROMIUM=<Chrome for Testing binary> pnpm upgrade:fixtures
 *
 * For each tag in `TAGS` it extracts the tag (`git archive`, the tag itself is never touched) into
 * `<UPGRADE_WORK_DIR>/old-<tag>`, installs it with its own lockfile and builds its own `dist/`.
 * Then it loads that build headless in a fresh Chromium profile and drives it through its own code
 * paths: the worker's menu, command, alarm and startup handlers (dispatched inside the worker),
 * its `sessionRepo` and `notesRepo` (found among the app page's own modules), and its Settings
 * dialog (sort settings, the language menu, the sync passphrase). Cloud sync talks to that tag's
 * own sync server (`server/`, on PGlite in memory, with a fake Google that accepts
 * `google:<sub>:<email>`), reached over HTTPS through a host-resolver rule: nothing leaves the
 * machine, every other host name fails to resolve. At the end it dumps both storage areas into
 * `upgrade-<tag>.json`, then signs out through the build's own Settings and dumps them again into
 * `upgrade-<tag>-signed-out.json` (v1's bookkeeping, naming the account, without the account).
 *
 * Fixture data only: hosts under `.example`, a fixture email, a fixture passphrase. The one token
 * the old server mints and the sync key the old build derived from the fixture passphrase are
 * replaced in the dump by obvious fakes (`FAKE_TOKEN`, `FAKE_SYNC_KEY`: 32 bytes of 0xfa), so no
 * secret-looking value is committed.
 *
 * Environment: `UPGRADE_WORK_DIR` (default `<os tmpdir>/tabinet-upgrade-fixtures`; never under a
 * `node_modules` folder: the tags' Vite config puts every module whose path contains
 * `node_modules` into the vendor chunk, so a tag built there bundles React into its service
 * worker, which then dies on `document is not defined` and registers no listener),
 * `UPGRADE_TAGS` (comma-separated subset of `TAGS`), `KEEP_OLD_BUILDS=1` (keep the checkouts),
 * `PW_CHROMIUM` (see scripts/e2e/browser.ts). Headless only.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { Page } from '@playwright/test';

import { type ExtensionSession, installNameShim, launchExtension } from './e2e/browser';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
/** `git archive` takes only the folder it runs in, and the old tags have no apps/tabinet. */
const REPO_ROOT = path.resolve(ROOT, '..', '..');
const OUT_DIR = path.join(ROOT, 'src', 'tests', 'fixtures');

/** Every released version an update to v10 may start from. */
const TAGS = ['v8.3.0', 'v8.4.0', 'v9.0.0', 'v9.1.0'] as const;
type Tag = (typeof TAGS)[number];

const WORK_DIR = path.resolve(
  process.env.UPGRADE_WORK_DIR ?? path.join(tmpdir(), 'tabinet-upgrade-fixtures'),
);
if (WORK_DIR.split(path.sep).includes('node_modules')) {
  throw new Error(`UPGRADE_WORK_DIR must not be inside node_modules: ${WORK_DIR}`);
}
const SYNC_HOST = 'tabinet-server.vercel.app';
const FIXTURE_EMAIL = 'fixture.person@example.com';
const FIXTURE_PASSPHRASE = 'fixture passphrase';
const FAKE_TOKEN = 'fake-v1-bearer-token';
const FAKE_SYNC_KEY = Buffer.alloc(32, 0xfa).toString('base64');
const TIMEOUT_MS = 60_000;

/** The fixture pages, served for every `*.example` host. */
const FIXTURE_TITLES: Record<string, string> = {
  'mail.fixture.example': 'Fixture mail',
  'docs.fixture.example': 'Fixture docs',
  'wiki.fixture.example': 'Fixture wiki',
  'news.fixture.example': 'Fixture news',
  'shop.fixture.example': 'Fixture shop',
  'video.fixture.example': 'Fixture video',
};

function hasNotes(tag: Tag): boolean {
  return tag === 'v9.0.0' || tag === 'v9.1.0';
}

function log(message: string): void {
  console.log(`[upgrade-fixtures] ${message}`);
}

// ---------------------------------------------------------------------------
// The old build
// ---------------------------------------------------------------------------

function run(command: string, args: string[], cwd: string): void {
  execFileSync(command, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, LEFTHOOK: '0', CI: '1' },
  });
}

/** Extracts `tag` into `dir`, installs it with its own lockfile and builds its own `dist/`. */
function buildOld(tag: Tag, dir: string): string {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const archive = path.join(WORK_DIR, `${tag}.tar`);
  run('git', ['archive', '--format=tar', `--output=${archive}`, tag], REPO_ROOT);
  run('tar', ['-xf', archive, '-C', dir], ROOT);
  rmSync(archive);
  log(`${tag}: installing`);
  run('pnpm', ['install', '--frozen-lockfile'], dir);
  log(`${tag}: building`);
  run('pnpm', ['build'], dir);
  const manifest = JSON.parse(readFileSync(path.join(dir, 'dist', 'manifest.json'), 'utf8')) as {
    version: string;
  };
  if (`v${manifest.version}` !== tag) {
    throw new Error(`${tag} built version ${manifest.version}`);
  }
  return path.join(dir, 'dist');
}

// ---------------------------------------------------------------------------
// The tag's own sync server, over HTTPS on 127.0.0.1
// ---------------------------------------------------------------------------

interface OldServerModules {
  handle(request: Request, deps: unknown): Promise<Response>;
  createTestDb(): Promise<{ store: unknown; db: { close(): Promise<void> } }>;
  createTestDeps(
    store: unknown,
    overrides: Record<string, unknown>,
  ): { deps: Record<string, unknown> };
}

interface SyncServer {
  port: number;
  /** While true every request is answered 503, as an outage would. */
  failing: boolean;
  allowOrigin(origin: string): void;
  /** A request as another device would send it. */
  call(method: string, route: string, token?: string, body?: unknown): Promise<unknown>;
  close(): Promise<void>;
}

function tlsFiles(): { key: Buffer; cert: Buffer } {
  const dir = path.join(WORK_DIR, 'tls');
  mkdirSync(dir, { recursive: true });
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  run(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      `/CN=${SYNC_HOST}`,
    ],
    dir,
  );
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function startSyncServer(dir: string): Promise<SyncServer> {
  const load = async (file: string) =>
    (await import(pathToFileURL(path.join(dir, 'server', file)).href)) as Record<string, unknown>;
  const modules = {
    ...(await load('src/app.ts')),
    ...(await load('tests/helpers.ts')),
  } as unknown as OldServerModules;
  const { store, db } = await modules.createTestDb();
  const allowed: string[] = [];
  const { deps } = modules.createTestDeps(store, {
    now: () => Date.now(),
    allowedOrigins: allowed,
  });
  const server = {
    port: 0,
    failing: false,
    allowOrigin: (origin: string) => {
      allowed.push(origin);
    },
    async call(method: string, route: string, token?: string, body?: unknown) {
      const headers = new Headers();
      if (token !== undefined) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      if (body !== undefined) {
        headers.set('Content-Type', 'application/json');
      }
      const response = await modules.handle(
        new Request(`https://${SYNC_HOST}${route}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        deps,
      );
      const text = await response.text();
      if (!response.ok) {
        throw new Error(`${method} ${route}: HTTP ${response.status} ${text}`);
      }
      return text === '' ? undefined : (JSON.parse(text) as unknown);
    },
    close: async () => undefined,
  };
  const https = createHttpsServer(tlsFiles(), (req, res) => {
    void (async () => {
      const body = await readBody(req);
      if (server.failing) {
        res.writeHead(503, {
          'Access-Control-Allow-Origin': String(req.headers.origin ?? '*'),
          'Content-Type': 'application/json',
        });
        res.end('{"error":"unavailable"}');
        return;
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') {
          headers.set(name, value);
        }
      }
      const response = await modules.handle(
        new Request(`https://${SYNC_HOST}${req.url ?? '/'}`, {
          method: req.method,
          headers,
          body: body.length === 0 || req.method === 'GET' ? undefined : new Uint8Array(body),
        }),
        deps,
      );
      const out: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        out[name] = value;
      });
      res.writeHead(response.status, out);
      res.end(Buffer.from(await response.arrayBuffer()));
    })().catch((err: unknown) => {
      console.error('[upgrade-fixtures] sync server', err);
      res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve) => https.listen(0, '127.0.0.1', resolve));
  server.port = (https.address() as AddressInfo).port;
  server.close = async () => {
    https.closeAllConnections();
    await new Promise<void>((resolve) => https.close(() => resolve()));
    await db.close();
  };
  return server;
}

/** Serves a small titled page for every `*.example` host the fixture windows open. */
async function startFixturePages(): Promise<{ port: number; server: Server }> {
  const server = createHttpServer((req, res) => {
    const host = String(req.headers.host ?? '').split(':')[0];
    const title = FIXTURE_TITLES[host] ?? 'Fixture page';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>${title}</title><h1>${title}</h1>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, server };
}

// ---------------------------------------------------------------------------
// Driving the old build
// ---------------------------------------------------------------------------

async function inWorker<T, A>(
  ext: ExtensionSession,
  fn: (arg: A) => Promise<T>,
  arg: A,
): Promise<T> {
  const worker = await ext.worker();
  // Playwright types the argument as it arrives serialized; these are plain data.
  return worker.evaluate(fn as (arg: unknown) => Promise<T>, arg as unknown);
}

async function readLocal(ext: ExtensionSession, key: string): Promise<unknown> {
  return inWorker(ext, async (name: string) => (await chrome.storage.local.get(name))[name], key);
}

async function until(
  label: string,
  check: () => Promise<boolean>,
  explain?: () => Promise<unknown>,
): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  while (!(await check())) {
    if (Date.now() > deadline) {
      const detail = explain === undefined ? '' : ` (${JSON.stringify(await explain())})`;
      throw new Error(`timed out waiting for ${label}${detail}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

interface IndexEntry {
  id: string;
  kind: string;
  name: string;
  origin: string;
  updatedAt: number;
}

async function sessionsOf(ext: ExtensionSession): Promise<IndexEntry[]> {
  const index = (await readLocal(ext, 'sessionIndex')) as { sessions: IndexEntry[] } | undefined;
  return index?.sessions ?? [];
}

async function countOf(ext: ExtensionSession, kind: string): Promise<number> {
  return (await sessionsOf(ext)).filter((entry) => entry.kind === kind).length;
}

/** Opens the app page and finds the build's own repositories among the modules it loaded. */
async function appPage(ext: ExtensionSession, hash = ''): Promise<Page> {
  const page = await ext.context.newPage();
  await page.goto(ext.pageUrl(`app.html${hash}`));
  await bindRepos(page);
  return page;
}

async function bindRepos(page: Page): Promise<void> {
  await page.waitForLoadState('load');
  await installNameShim(page);
  const found = await page.evaluate(async () => {
    const links = [...document.querySelectorAll('link[rel="modulepreload"]')];
    const repos: Record<string, unknown> = {};
    for (const link of links) {
      const loaded = (await import((link as HTMLLinkElement).href)) as Record<string, unknown>;
      for (const value of Object.values(loaded)) {
        if (typeof value !== 'object' || value === null) {
          continue;
        }
        if ('pruneHistory' in value && 'duplicateAsSaved' in value) {
          repos.sessionRepo = value;
        }
        if ('addEntry' in value && 'startSyncTracking' in value) {
          repos.notesRepo = value;
        }
      }
    }
    Object.assign(globalThis, { fixtureRepos: repos });
    return Object.keys(repos);
  });
  if (!found.includes('sessionRepo')) {
    throw new Error('sessionRepo not found among the app page modules');
  }
}

async function pick(page: Page, trigger: string, option: string): Promise<void> {
  await page.locator(trigger).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

/** Fixture windows: pinned tabs, a titled group, a collapsed group, loose tabs. */
async function openFixtureWindows(ext: ExtensionSession): Promise<void> {
  await inWorker(
    ext,
    async () => {
      const one = await chrome.windows.create({
        url: [
          'http://mail.fixture.example/inbox',
          'http://docs.fixture.example/guide?page=2#intro',
          'http://wiki.fixture.example/Start',
          'http://news.fixture.example/today',
        ],
      });
      const two = await chrome.windows.create({
        url: ['http://shop.fixture.example/cart', 'http://video.fixture.example/watch?id=7'],
      });
      const done = async () =>
        (await chrome.tabs.query({})).every((tab) => tab.status === 'complete');
      for (let turn = 0; turn < 100 && !(await done()); turn++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const oneId = one?.id ?? -1;
      const twoId = two?.id ?? -1;
      const tabsOne = await chrome.tabs.query({ windowId: oneId });
      const tabsTwo = await chrome.tabs.query({ windowId: twoId });
      const id = (tab: chrome.tabs.Tab | undefined) => tab?.id ?? -1;
      await chrome.tabs.update(id(tabsOne[0]), { pinned: true });
      const docs = await chrome.tabs.group({
        tabIds: [id(tabsOne[1]), id(tabsOne[2])],
        createProperties: { windowId: oneId },
      });
      await chrome.tabGroups.update(docs, { title: 'Fixture docs', color: 'blue' });
      const research = await chrome.tabs.group({
        tabIds: [id(tabsTwo[0])],
        createProperties: { windowId: twoId },
      });
      await chrome.tabGroups.update(research, {
        title: 'Fixture research',
        color: 'green',
        collapsed: true,
      });
      await chrome.windows.update(oneId, { focused: true });
    },
    undefined,
  );
}

async function saveThroughMenus(ext: ExtensionSession): Promise<void> {
  const before = await countOf(ext, 'saved');
  await inWorker(
    ext,
    async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const info = { menuItemId: 'save-all', editable: false, pageUrl: tab?.url ?? '' };
      const onClicked = chrome.contextMenus.onClicked as unknown as {
        dispatch(info: unknown, tab: unknown): void;
      };
      onClicked.dispatch(info, tab);
    },
    undefined,
  );
  await until('the menu save', async () => (await countOf(ext, 'saved')) === before + 1);
  await inWorker(
    ext,
    async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const onCommand = chrome.commands.onCommand as unknown as {
        dispatch(command: string, tab: unknown): void;
      };
      onCommand.dispatch('save-session', tab);
    },
    undefined,
  );
  await until('the command save', async () => (await countOf(ext, 'saved')) === before + 2);
}

async function snapshotThroughAlarm(ext: ExtensionSession): Promise<void> {
  const before = await countOf(ext, 'history');
  await inWorker(
    ext,
    async () => {
      const onAlarm = chrome.alarms.onAlarm as unknown as { dispatch(alarm: unknown): void };
      onAlarm.dispatch({ name: 'history-snapshot', scheduledTime: Date.now() });
    },
    undefined,
  );
  await until('a snapshot', async () => (await countOf(ext, 'history')) === before + 1);
}

async function openOneMoreTab(ext: ExtensionSession, url: string): Promise<void> {
  await inWorker(
    ext,
    async (address: string) => {
      const tab = await chrome.tabs.create({ url: address });
      for (let turn = 0; turn < 100; turn++) {
        const now = await chrome.tabs.get(tab.id ?? -1);
        if (now.status === 'complete') {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
    url,
  );
}

interface FixtureRepos {
  sessionRepo: {
    rename(id: string, name: string): Promise<void>;
    remove(id: string): Promise<void>;
    duplicateAsSaved(id: string, name?: string): Promise<{ id: string }>;
    setSettings(patch: Record<string, unknown>): Promise<void>;
  };
  notesRepo: {
    addEntry(
      video: { videoId: string; title: string },
      note: { at: number; text: string; image?: string },
    ): Promise<{ id: string }>;
    updateEntry(videoId: string, entryId: string, edit: { text?: string }): Promise<unknown>;
    removeEntry(videoId: string, entryId: string): Promise<unknown>;
    get(videoId: string): Promise<{ entries: { id: string; imageId?: string }[] } | undefined>;
  };
}

/** 103 notes with a screenshot on one video (three over the server's cap of 100), three without. */
async function addNotes(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const repos = (globalThis as unknown as { fixtureRepos: FixtureRepos }).fixtureRepos;
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 36;
    const context = canvas.getContext('2d');
    for (let index = 0; index < 103; index++) {
      if (context !== null) {
        context.fillStyle = `hsl(${(index * 37) % 360} 70% 50%)`;
        context.fillRect(0, 0, 64, 36);
        context.fillStyle = '#fff';
        context.fillText(String(index), 8, 24);
      }
      await repos.notesRepo.addEntry(
        { videoId: 'fixtureVid1', title: 'Fixture video one' },
        {
          at: index * 7.5,
          text: `Fixture note ${index}\n\n- point **${index}**`,
          image: canvas.toDataURL('image/webp', 0.8),
        },
      );
    }
    for (let index = 0; index < 3; index++) {
      await repos.notesRepo.addEntry(
        { videoId: 'fixture_Vd2', title: 'Fixture video two' },
        { at: 60 * index + 0.25, text: `Fixture plain note ${index}` },
      );
    }
    const two = await repos.notesRepo.get('fixture_Vd2');
    const [first, second] = two?.entries ?? [];
    await repos.notesRepo.updateEntry('fixture_Vd2', first.id, { text: 'Fixture edited note' });
    await repos.notesRepo.removeEntry('fixture_Vd2', second.id);
  }, undefined);
}

// v1 record encryption, as `encryptRecord` in the tags' src/lib/cloud-crypto.ts: AES-GCM with
// `tabinet-record-v1|<kind>|<id>|<updatedAt>|<0 or 1>` as additional data. For the other device.
async function encryptV1(
  rawKey: string,
  meta: { kind: string; id: string; updatedAt: number; deleted: boolean },
  value: unknown,
): Promise<{ iv: string; ciphertext: string }> {
  const key = await crypto.subtle.importKey(
    'raw',
    Buffer.from(rawKey, 'base64'),
    { name: 'AES-GCM' },
    false,
    ['encrypt'],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(
    [
      'tabinet-record-v1',
      meta.kind,
      meta.id,
      String(meta.updatedAt),
      meta.deleted ? '1' : '0',
    ].join('|'),
  );
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData },
    key,
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return {
    iv: Buffer.from(iv).toString('base64'),
    ciphertext: Buffer.from(ciphertext).toString('base64'),
  };
}

interface V1Meta {
  cursor?: number;
  lastSyncAt?: number | null;
  lastError?: string;
}

/** Another device of the same account writes a session (and, from 9.0, a video's notes). */
async function writeFromOtherDevice(tag: Tag, server: SyncServer, token: string, rawKey: string) {
  const now = Date.now();
  const session = {
    schemaVersion: 1,
    id: 'fixture-remote-session',
    kind: 'saved',
    name: 'Fixture session from another device',
    origin: 'manual',
    createdAt: now - 60_000,
    updatedAt: now,
    windows: [
      {
        state: 'maximized',
        focused: false,
        groups: [{ title: 'Remote group', color: 'purple', collapsed: false }],
        tabs: [
          {
            url: 'https://remote.fixture.example/a',
            title: 'Remote A',
            pinned: false,
            active: true,
            groupIndex: 0,
          },
          {
            url: 'https://remote.fixture.example/b',
            title: 'Remote B',
            pinned: false,
            active: false,
          },
        ],
      },
    ],
  };
  const records: unknown[] = [];
  const sessionMeta = { kind: 'session', id: session.id, updatedAt: now, deleted: false };
  records.push({ ...sessionMeta, ...(await encryptV1(rawKey, sessionMeta, session)) });
  if (hasNotes(tag)) {
    const notes = {
      schemaVersion: 1,
      videoId: 'fixtureVid3',
      url: 'https://www.youtube.com/watch?v=fixtureVid3',
      title: 'Fixture video from another device',
      createdAt: now - 30_000,
      updatedAt: now,
      entries: [
        {
          id: 'remote-note-1',
          at: 12,
          text: 'Fixture remote note',
          createdAt: now - 30_000,
          updatedAt: now,
        },
      ],
    };
    const notesMeta = { kind: 'notes', id: notes.videoId, updatedAt: now, deleted: false };
    records.push({ ...notesMeta, ...(await encryptV1(rawKey, notesMeta, notes)) });
  }
  await server.call('POST', '/v1/records', token, { records });
}

async function drive(tag: Tag, ext: ExtensionSession, server: SyncServer): Promise<void> {
  log(`${tag}: windows, saves and snapshots`);
  await openFixtureWindows(ext);
  await saveThroughMenus(ext);
  await snapshotThroughAlarm(ext);
  await openOneMoreTab(ext, 'http://news.fixture.example/later');
  await snapshotThroughAlarm(ext);
  // A browser start: the newest snapshot is promoted to the protected "recovered" one.
  await inWorker(
    ext,
    async () => {
      const onStartup = chrome.runtime.onStartup as unknown as { dispatch(): void };
      onStartup.dispatch();
    },
    undefined,
  );
  await until('the recovered snapshot', async () =>
    (await sessionsOf(ext)).some((entry) => entry.origin === 'recovered'),
  );
  await openOneMoreTab(ext, 'http://shop.fixture.example/later');
  await snapshotThroughAlarm(ext);

  const page = await appPage(ext);
  const saved = (await sessionsOf(ext)).filter((entry) => entry.kind === 'saved');
  const history = (await sessionsOf(ext)).filter((entry) => entry.kind === 'history');
  await page.evaluate(
    async (ids: { saved: string; snapshot: string }) => {
      const repos = (globalThis as unknown as { fixtureRepos: FixtureRepos }).fixtureRepos;
      await repos.sessionRepo.rename(ids.saved, 'Fixture renamed session');
      // Keep: the snapshot becomes a saved session.
      await repos.sessionRepo.duplicateAsSaved(ids.snapshot, 'Fixture kept snapshot');
      await repos.sessionRepo.remove(ids.snapshot);
      await repos.sessionRepo.setSettings({
        historyIntervalMinutes: 45,
        historyMaxSnapshots: 30,
        restoreLazy: 'always',
      });
    },
    { saved: saved[saved.length - 1].id, snapshot: history[history.length - 1].id },
  );
  if (hasNotes(tag)) {
    log(`${tag}: notes with screenshots`);
    await addNotes(page);
  }

  log(`${tag}: sort settings`);
  await page.goto(ext.pageUrl('app.html#settings'));
  await pick(page, '#sort-by', 'Custom');
  await pick(page, '#grouping-mode', 'By domain');
  await pick(page, '#duplicate-tabs', 'Group them');

  log(`${tag}: cloud sync sign-in and passphrase`);
  // What `signIn()` stores after `POST /v1/auth/google`; Chrome's identity API cannot sign an
  // unpacked build in, so the trade is made here against the same server with the fake Google.
  const signedIn = (await server.call('POST', '/v1/auth/google', undefined, {
    accessToken: `google:fixture-sub:${FIXTURE_EMAIL}`,
  })) as { token: string; expiresAt: number; email: string };
  await page.evaluate(
    async (account) => {
      await chrome.storage.local.set({ cloudAccount: account });
    },
    { token: signedIn.token, expiresAt: signedIn.expiresAt, email: signedIn.email },
  );
  await page.reload();
  await page.locator('#cloud-passphrase').fill(FIXTURE_PASSPHRASE);
  await page.locator('#cloud-passphrase-repeat').fill(FIXTURE_PASSPHRASE);
  await page.locator('#cloud-passphrase-repeat').press('Enter');
  await until('the sync key', async () => (await readLocal(ext, 'cloudSyncKey')) !== undefined);
  await until('the first sync', async () => {
    const meta = (await readLocal(ext, 'cloudSyncMeta')) as V1Meta | undefined;
    return typeof meta?.lastSyncAt === 'number' && meta.lastSyncAt > 0;
  });
  const rawKey = (await readLocal(ext, 'cloudSyncKey')) as string;

  log(`${tag}: a change from another device`);
  await writeFromOtherDevice(tag, server, signedIn.token, rawKey);
  await page.goto(ext.pageUrl('app.html'));
  await until('the other device change', async () =>
    (await sessionsOf(ext)).some((entry) => entry.id === 'fixture-remote-session'),
  );
  await until('the run to end', async () => {
    const meta = (await readLocal(ext, 'cloudSyncMeta')) as V1Meta | undefined;
    return meta?.lastError === undefined;
  });
  await new Promise((resolve) => setTimeout(resolve, 3_000));

  log(`${tag}: changes while the server is down`);
  server.failing = true;
  await bindRepos(page);
  const savedNow = (await sessionsOf(ext)).filter((entry) => entry.kind === 'saved');
  await page.evaluate(
    async (ids: { rename: string; remove: string; notes: boolean }) => {
      const repos = (globalThis as unknown as { fixtureRepos: FixtureRepos }).fixtureRepos;
      await repos.sessionRepo.rename(ids.rename, 'Fixture renamed offline');
      await repos.sessionRepo.remove(ids.remove);
      if (ids.notes) {
        const one = await repos.notesRepo.get('fixtureVid1');
        const [first, second] = one?.entries ?? [];
        await repos.notesRepo.updateEntry('fixtureVid1', first.id, {
          text: 'Fixture edited offline',
        });
        await repos.notesRepo.removeEntry('fixtureVid1', second.id);
      }
    },
    {
      rename: savedNow[0].id,
      remove: savedNow[savedNow.length - 1].id,
      notes: hasNotes(tag),
    },
  );
  await saveThroughMenus(ext);
  await page.goto(ext.pageUrl('app.html#settings'));
  await pick(page, '#sort-by', 'By title');
  // The language last: the page reloads into it.
  await pick(page, '[role="combobox"][aria-label="Language"]', '日本語');
  await until(
    'the failed sync',
    async () => {
      const meta = (await readLocal(ext, 'cloudSyncMeta')) as V1Meta | undefined;
      return meta?.lastError !== undefined;
    },
    async () => readLocal(ext, 'cloudSyncMeta'),
  );
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  await page.close();
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

interface Dump {
  local: Record<string, unknown>;
  sync: Record<string, unknown>;
}

async function dumpStorage(ext: ExtensionSession): Promise<Dump> {
  return inWorker(
    ext,
    async () => ({
      local: await chrome.storage.local.get(null),
      sync: await chrome.storage.sync.get(null),
    }),
    undefined,
  );
}

function writeDump(tag: Tag, name: string, dump: Dump): void {
  mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `${name}.json`);
  writeFileSync(
    file,
    `${JSON.stringify({ version: tag.slice(1), generatedBy: 'scripts/upgrade-fixtures.ts', ...dump }, null, 2)}\n`,
  );
  log(`${tag}: wrote ${path.relative(ROOT, file)} (${Object.keys(dump.local).length} local keys)`);
}

/**
 * Sign out through the build's own Settings button (the page is in Japanese by now, so the label
 * is read from the build's own catalog). v1 forgets the account and the key and keeps its
 * bookkeeping, whose `owner` still names the account.
 */
async function signOut(ext: ExtensionSession, dist: string): Promise<void> {
  const catalog = JSON.parse(
    readFileSync(path.join(dist, '_locales', 'ja', 'messages.json'), 'utf8'),
  ) as Record<string, { message: string }>;
  const page = await ext.context.newPage();
  await page.goto(ext.pageUrl('app.html#settings'));
  await page
    .getByRole('button', { name: catalog.settingsAccountSignOut.message, exact: true })
    .first()
    .click();
  await until('the sign-out', async () => {
    const account = await readLocal(ext, 'cloudAccount');
    const key = await readLocal(ext, 'cloudSyncKey');
    return account === undefined && key === undefined;
  });
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  await page.close();
}

async function generate(tag: Tag): Promise<void> {
  const dir = path.join(WORK_DIR, `old-${tag}`);
  const dist = buildOld(tag, dir);
  const server = await startSyncServer(dir);
  const pages = await startFixturePages();
  log(`${tag}: launching`);
  const ext = await launchExtension({
    dist,
    args: [
      `--host-resolver-rules=MAP *.example 127.0.0.1:${pages.port}, MAP ${SYNC_HOST} 127.0.0.1:${server.port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
      '--ignore-certificate-errors',
    ],
  });
  try {
    server.allowOrigin(`chrome-extension://${ext.extensionId}`);
    await drive(tag, ext, server);
    const dump = await dumpStorage(ext);
    const account = dump.local.cloudAccount as { token?: string } | undefined;
    if (account?.token === undefined) {
      throw new Error('the dump has no cloud account');
    }
    const realToken = account.token;
    account.token = FAKE_TOKEN;
    if (typeof dump.local.cloudSyncKey !== 'string') {
      throw new Error('the dump has no sync key');
    }
    const realKey = dump.local.cloudSyncKey;
    dump.local.cloudSyncKey = FAKE_SYNC_KEY;
    writeDump(tag, `upgrade-${tag}`, dump);

    log(`${tag}: signing out`);
    await signOut(ext, dist);
    const signedOut = await dumpStorage(ext);
    const text = JSON.stringify(signedOut);
    if (text.includes(realToken) || text.includes(realKey)) {
      throw new Error('the signed-out dump still holds the token or the sync key');
    }
    if (
      (signedOut.local.cloudSyncMeta as { owner?: unknown } | undefined)?.owner !== FIXTURE_EMAIL
    ) {
      throw new Error('the signed-out dump has no bookkeeping naming the account');
    }
    writeDump(tag, `upgrade-${tag}-signed-out`, signedOut);
  } finally {
    await ext.close();
    await server.close();
    pages.server.close();
    if (process.env.KEEP_OLD_BUILDS !== '1') {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

const only = (process.env.UPGRADE_TAGS ?? '').split(',').filter((tag) => tag !== '');
mkdirSync(WORK_DIR, { recursive: true });
for (const tag of TAGS) {
  if (only.length === 0 || only.includes(tag)) {
    await generate(tag);
  }
}
rmSync(path.join(WORK_DIR, 'tls'), { recursive: true, force: true });

/**
 * Real-Chrome visual and interaction checks of Settings > Account and the memo page, headless.
 *
 *   pnpm e2e:account-ui
 *
 * Builds the extension in the `account-ui` mode into node_modules/.cache (Settings shows Google
 * sign-in as the store build does, and cloud sync talks to a fake server on 127.0.0.1: the
 * in-memory protocol v2 server of the unit tests, `fakeSyncServer()`, served over HTTP). Every
 * account state and every memo state is seeded straight into `chrome.storage`, then shown in each
 * language (en, es, ko, ja), light and dark, 1280 and 420 px wide. Each view is captured into
 * `ACCOUNT_UI_SHOTS` (default: a scratch folder under node_modules/.cache; never committed) and
 * checked automatically:
 *
 *  - no horizontal overflow, no clipped text, no overlapping text or controls, nothing outside
 *    its container;
 *  - every button, switch, link and text box has a `title` (its own, or the wrapper's);
 *  - text contrast against its background at least 4.5:1 (3:1 for large text), computed from the
 *    computed styles; disabled controls are exempt, as in WCAG;
 *  - in dark mode the page is dark (theme tokens apply), and no component of these views spells
 *    out a colour instead of a token;
 *  - where focus lands when a view or dialog opens (each scenario names it), and the Tab order of the Account section in reading order;
 *  - the Sync row does not move what is under it while its status changes (SteadyText);
 *  - typing in the memo box and the passphrase fields commits no React render per keystroke
 *    (counted through React's DevTools hook, installed before the page's scripts);
 *  - Enter (or Ctrl+Enter in a memo) during IME composition neither submits nor saves;
 *  - the account dialogs give focus back to the button that opened them (after Delete cloud data,
 *    which takes that button away, to Settings), stay with their fields when Google's window is
 *    closed, and open again without the error of last time.
 *
 * No real account is ever used: Google's token is answered by a stub in the page, and the server
 * is the fake one. Exits 1 when any check fails. `ACCOUNT_UI_ONLY=<scenario,...>` runs a subset,
 * `ACCOUNT_UI_LANGS=en,ko` a subset of languages.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CDPSession, Locator, Page } from '@playwright/test';

import { POLICY, SUPPORTED_LOCALES, type SupportedLocale } from '../../src/constants';
import { createKey } from '../../src/lib/cloud-crypto';
import { type FakeSyncServer, fakeSyncServer } from '../../src/tests/cloud-fetch';
import { type ExtensionSession, installNameShim, launchExtension } from './browser';
import {
  buildDashboardFixtures,
  buildMemoFixtures,
  buildNotesFixtures,
  seedMemos,
  seedNotes,
  seedSessions,
} from './fixtures';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'node_modules', '.cache', 'tabinet', 'account-ui');
const SHOTS = path.resolve(
  process.env.ACCOUNT_UI_SHOTS ?? path.join(ROOT, 'node_modules', '.cache', 'tabinet', 'shots'),
);
const PORT = Number.parseInt(process.env.ACCOUNT_UI_PORT ?? '48761', 10);
const API = `http://127.0.0.1:${PORT}`;
const UI_TIMEOUT = 10_000;

const ONLY = (process.env.ACCOUNT_UI_ONLY ?? '').split(',').filter((name) => name !== '');
const LANGS: SupportedLocale[] = (process.env.ACCOUNT_UI_LANGS ?? SUPPORTED_LOCALES.join(','))
  .split(',')
  .flatMap((code) => SUPPORTED_LOCALES.filter((locale) => locale === code));

type Theme = 'light' | 'dark';
const THEMES: Theme[] = ['light', 'dark'];
const WIDTHS = [
  { name: 'wide', width: 1280, height: 900 },
  { name: 'narrow', width: 420, height: 860 },
] as const;

/** The fixture identity: never a real person. */
const SUB = 'reader';
const EMAIL = `${SUB}@example.com`;
const OTHER_EMAIL = 'other.reader@example.com';
const PASSPHRASE = 'fixture passphrase one';
const DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Messages, read from the packaged catalogs (finding things by their text in any language)
// ---------------------------------------------------------------------------

type Catalog = Record<string, { message: string }>;
const catalogs = new Map<SupportedLocale, Catalog>();
function msg(lang: SupportedLocale, key: string): string {
  let catalog = catalogs.get(lang);
  if (catalog === undefined) {
    catalog = JSON.parse(
      readFileSync(path.join(ROOT, 'public', '_locales', lang, 'messages.json'), 'utf8'),
    ) as Catalog;
    catalogs.set(lang, catalog);
  }
  const entry = catalog[key];
  if (entry !== undefined) {
    return entry.message;
  }
  if (lang === 'en') {
    throw new Error(`no message ${key}`);
  }
  return msg('en', key);
}

// ---------------------------------------------------------------------------
// The fake sync server over HTTP
// ---------------------------------------------------------------------------

interface ServerState {
  server: FakeSyncServer;
  /** Held back before answering a records request (to see "Syncing"). */
  recordsDelayMs: number;
  inFlight: number;
}

let current: ServerState = { server: fakeSyncServer(), recordsDelayMs: 0, inFlight: 0 };

function startHttpServer(): Promise<http.Server> {
  const httpServer = http.createServer((req, res) => {
    const cors: Record<string, string> = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': String(req.headers['access-control-request-headers'] ?? '*'),
      'Access-Control-Expose-Headers': '*',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    const state = current;
    state.inFlight += 1;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      void (async () => {
        try {
          if ((req.url ?? '').includes('/records') && state.recordsDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, state.recordsDelayMs));
          }
          const headers: Record<string, string> = {};
          for (const [name, value] of Object.entries(req.headers)) {
            if (typeof value === 'string') {
              headers[name] = value;
            }
          }
          const body = Buffer.concat(chunks).toString('utf8');
          const response = await state.server.fetch(`${API}${req.url ?? '/'}`, {
            method: req.method,
            headers,
            ...(body === '' ? {} : { body }),
          });
          const out: Record<string, string> = { ...cors };
          response.headers.forEach((value, name) => {
            out[name] = value;
          });
          res.writeHead(response.status, out);
          if (response.body !== null) {
            const reader = response.body.getReader();
            for (;;) {
              const { done, value } = await reader.read();
              if (done) {
                break;
              }
              res.write(Buffer.from(value));
            }
          }
          res.end();
        } catch (err) {
          // A network failure, as the fake server models it (offline, intercept).
          res.destroy(err instanceof Error ? err : undefined);
        } finally {
          state.inFlight -= 1;
        }
      })();
    });
  });
  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(PORT, '127.0.0.1', () => resolve(httpServer));
  });
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

interface Fixture {
  dek: string;
  keyId: string;
  envelope: Awaited<ReturnType<typeof createKey>>['envelope'];
  other: Awaited<ReturnType<typeof createKey>>;
}

interface SeedContext {
  server: FakeSyncServer;
  fixture: Fixture;
  lang: SupportedLocale;
  /** The signed-in account's storage keys, for a server account seeded here. */
  account(options?: { expired?: boolean; uploadConfirmed?: boolean }): {
    accountId: string;
    entries: Record<string, unknown>;
  };
}

interface ActContext {
  page: Page;
  lang: SupportedLocale;
  ext: ExtensionSession;
  server: FakeSyncServer;
  account: Locator;
}

interface Scenario {
  name: string;
  /** `settings` opens Settings scrolled to Account; `memo:<id>` / `memo:new` a memo. */
  view: 'settings' | `memo:${string}`;
  /** What the storage holds (cloud keys, memos), and how the fake server is set. */
  seed(context: SeedContext): Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Extra seeding through the extension's own fixtures (sessions, notes, memos). */
  seedWorker?(ext: ExtensionSession, lang: SupportedLocale): Promise<void>;
  /** Run once the view is up, before the captures. */
  act?(context: ActContext): Promise<void>;
  /** Run after the first language, once: the interaction checks. */
  probe?(context: ActContext): Promise<void>;
  recordsDelayMs?: number;
  /** Watch the Sync row from the moment Settings is up (the page's first sync) for a layout shift. */
  watchFromLoad?: boolean;
  /** The captured region is the topmost dialog instead of the Account section. */
  dialog?: boolean;
  /**
   * Where focus must be once the view is up and `act` has run: an element, or `body` for none.
   * Default: Settings' language menu (the dialog's first control) for a Settings view, `body`
   * for a memo, which opens to be read.
   */
  focus?: FocusTarget;
}

type FocusTarget = 'body' | ((page: Page, lang: SupportedLocale) => Locator);

const TOP_DIALOG = '[role="dialog"]:last-of-type, [role="alertdialog"]';

/** A button of the topmost dialog, by its visible name. */
function dialogButton(key: string): FocusTarget {
  return (page, lang) =>
    page.locator(TOP_DIALOG).getByRole('button', { name: msg(lang, key), exact: true });
}

function field(selector: string): FocusTarget {
  return (page) => page.locator(selector);
}

function expectedFocus(scenario: Scenario): FocusTarget {
  if (scenario.focus !== undefined) {
    return scenario.focus;
  }
  if (scenario.view === 'settings') {
    return (page, lang) =>
      page.getByLabel(msg(lang, 'settingsLanguage'), { exact: true }).and(page.locator('button'));
  }
  return 'body';
}

/** Whether focus is where the scenario expects it. */
async function focusIsExpected(page: Page, scenario: Scenario, lang: SupportedLocale) {
  const target = expectedFocus(scenario);
  if (target === 'body') {
    return page.evaluate(
      () => document.activeElement === null || document.activeElement === document.body,
    );
  }
  return target(page, lang).evaluateAll((els) => els.some((el) => el === document.activeElement));
}

function keyOf(fixture: Fixture, accountId: string, generation = 1): Record<string, unknown> {
  return { accountId, keyId: fixture.keyId, generation, dek: fixture.dek };
}

function serverKey(context: SeedContext, generation = 1): void {
  context.server.seedKey(
    {
      keyId: context.fixture.keyId,
      generation,
      envelope: { ...context.fixture.envelope, generation },
    },
    SUB,
  );
}

function ready(context: SeedContext, generation = 1): Record<string, unknown> {
  const { accountId, entries } = context.account();
  serverKey(context, generation);
  return {
    ...entries,
    cloudKeyV2: keyOf(context.fixture, accountId, generation),
    cloudOwnerV2: { accountId, email: EMAIL },
  };
}

/** Stubs Google's token in the page: answers `google:<sub>`, or never when `hang`. */
async function stubGoogle(page: Page, hang = false): Promise<void> {
  await page.evaluate(
    ({ sub, never }) => {
      const identity = chrome.identity as unknown as Record<string, unknown>;
      identity.getAuthToken = () =>
        never ? new Promise(() => undefined) : Promise.resolve({ token: `google:${sub}` });
      identity.removeCachedAuthToken = () => Promise.resolve();
    },
    { sub: SUB, never: hang },
  );
}

async function fillCreate(page: Page, first: string, second: string): Promise<void> {
  await page.locator('#cloud-passphrase').fill(first);
  await page.locator('#cloud-passphrase-repeat').fill(second);
  await page.locator('#cloud-passphrase-repeat').press('Enter');
}

async function openChange(page: Page, lang: SupportedLocale): Promise<void> {
  await page
    .getByRole('button', { name: msg(lang, 'settingsAccountChangePassphrase'), exact: true })
    .first()
    .click();
  await page.locator('#change-passphrase').waitFor({ timeout: UI_TIMEOUT });
}

/** Opens the dialog that asks before `key`'s action (Sign out, Delete cloud data). */
async function openConfirm(page: Page, lang: SupportedLocale, key: string): Promise<void> {
  await page
    .getByRole('button', { name: msg(lang, key), exact: true })
    .first()
    .click();
  await page.getByRole('alertdialog').or(page.getByRole('dialog').nth(1)).first().waitFor();
}

const LONG_MEMO = [
  'Quarterly planning notes for the reading group, with a title long enough to wrap onto a second line of the heading and then some more words to be cut',
  '',
  ...Array.from(
    { length: 60 },
    (_, index) =>
      `${index + 1}. A long line of fixture text that goes on past the width of the box to show how wrapping behaves: https://example.com/a/very/long/path/without/any/spaces/${'segment'.repeat(8)}`,
  ),
].join('\n');

const SCENARIOS: Scenario[] = [
  { name: 'signed-out', view: 'settings', seed: () => ({}) },
  {
    name: 'signed-out-upgraded',
    view: 'settings',
    seed: () => ({ cloudOwnerV2: { accountId: null, email: EMAIL, legacy: true } }),
  },
  {
    name: 'expired',
    view: 'settings',
    seed: (context) => {
      const { accountId, entries } = context.account({ expired: true });
      return { ...entries, cloudKeyV2: keyOf(context.fixture, accountId) };
    },
  },
  {
    name: 'needs-create',
    view: 'settings',
    seed: (context) => context.account().entries,
    probe: async ({ page }) => {
      await typingCommits(page, '#cloud-passphrase', 'needs-create: create passphrase field');
      await imeEnter(page, '#cloud-passphrase-repeat', 'needs-create: Enter in composition');
    },
  },
  {
    name: 'create-too-short',
    focus: field('#cloud-passphrase-repeat'),
    view: 'settings',
    seed: (context) => context.account().entries,
    act: async ({ page }) => fillCreate(page, 'short', 'short'),
    probe: async ({ page }) => {
      // With an error showing, the first edit clears it (one render) and the rest render nothing.
      await typingCommits(page, '#cloud-passphrase', 'create-too-short: edit after an error', 1);
    },
  },
  {
    name: 'create-mismatch',
    focus: field('#cloud-passphrase-repeat'),
    view: 'settings',
    seed: (context) => context.account().entries,
    act: async ({ page }) => fillCreate(page, 'fixture passphrase', 'fixture passphrase 2'),
  },
  {
    name: 'needs-unlock',
    view: 'settings',
    seed: (context) => {
      const { entries } = context.account();
      serverKey(context);
      context.server.ballastBytes = Math.round(POLICY.account.storageBytes * 0.3);
      return entries;
    },
    probe: async ({ page }) => {
      await typingCommits(page, '#cloud-passphrase-unlock', 'needs-unlock: passphrase field');
      await imeEnter(page, '#cloud-passphrase-unlock', 'needs-unlock: Enter in composition');
    },
  },
  {
    name: 'unlocking',
    focus: field('#cloud-passphrase-unlock'),
    view: 'settings',
    seed: (context) => {
      const { entries } = context.account();
      serverKey(context);
      return entries;
    },
    act: async ({ page }) => {
      await stubGoogle(page, true);
      await page.locator('#cloud-passphrase-unlock').fill(PASSPHRASE);
      await page.locator('#cloud-passphrase-unlock').press('Enter');
    },
  },
  {
    name: 'unlock-wrong',
    focus: field('#cloud-passphrase-unlock'),
    view: 'settings',
    seed: (context) => {
      const { entries } = context.account();
      serverKey(context);
      return entries;
    },
    act: async ({ page }) => {
      await stubGoogle(page);
      await page.locator('#cloud-passphrase-unlock').fill('not the passphrase');
      await page.locator('#cloud-passphrase-unlock').press('Enter');
      await page.getByRole('alert').waitFor({ timeout: UI_TIMEOUT });
    },
  },
  {
    name: 'ready',
    view: 'settings',
    seed: (context) => ready(context),
    seedWorker: async (ext, lang) => {
      const worker = await ext.worker();
      await seedSessions(worker, buildDashboardFixtures().slice(0, 2));
      await seedMemos(worker, buildMemoFixtures());
      void lang;
    },
    recordsDelayMs: 1500,
    probe: async ({ page, account, lang }) => {
      for (const width of WIDTHS) {
        await page.setViewportSize({ width: width.width, height: width.height });
        await steadySyncRow(page, account, lang, width.name);
      }
      await tabOrder(page, account, 'ready: Account section');
    },
  },
  {
    name: 'first-sync',
    view: 'settings',
    seed: (context) => ready(context),
    seedWorker: async (ext) => {
      const worker = await ext.worker();
      await seedSessions(worker, buildDashboardFixtures().slice(0, 3));
      await seedMemos(worker, buildMemoFixtures());
      await seedNotes(worker, buildNotesFixtures().slice(0, 1));
    },
    recordsDelayMs: 700,
    watchFromLoad: true,
  },
  {
    name: 'ready-near-cap',
    view: 'settings',
    seed: (context) => {
      context.server.ballastBytes = Math.round(POLICY.account.storageBytes * 0.93);
      return ready(context);
    },
  },
  {
    name: 'ready-over-cap',
    view: 'settings',
    watchFromLoad: true,
    seed: (context) => {
      context.server.ballastBytes = Math.round(POLICY.account.storageBytes * 1.02);
      return ready(context);
    },
    seedWorker: async (ext) => {
      await seedSessions(await ext.worker(), buildDashboardFixtures().slice(0, 1));
    },
  },
  {
    name: 'held-screenshots',
    view: 'settings',
    watchFromLoad: true,
    seed: (context) => {
      context.server.imageLimit = 0;
      return ready(context);
    },
    seedWorker: async (ext) => {
      await seedNotes(await ext.worker(), buildNotesFixtures().slice(0, 1));
    },
  },
  {
    name: 'unreadable',
    view: 'settings',
    watchFromLoad: true,
    seed: (context) => {
      const entries = ready(context);
      context.server.inject(
        {
          kind: 'doc',
          id: 'A'.repeat(43),
          updatedAt: Date.now() - DAY,
          deleted: false,
          iv: Buffer.alloc(12, 1).toString('base64'),
          ciphertext: Buffer.alloc(64, 2).toString('base64'),
        },
        SUB,
      );
      return entries;
    },
  },
  {
    name: 'sync-failing',
    view: 'settings',
    watchFromLoad: true,
    seed: (context) => {
      context.server.intercept = (request) =>
        request.url.includes('/records')
          ? new Response(JSON.stringify({ error: 'server_error' }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            })
          : undefined;
      return ready(context);
    },
  },
  {
    name: 'check-failed',
    view: 'settings',
    seed: (context) => {
      context.server.intercept = (request) =>
        request.url.endsWith('/me')
          ? new Response(JSON.stringify({ error: 'server_error' }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            })
          : undefined;
      return context.account().entries;
    },
  },
  {
    name: 'key-mismatch',
    view: 'settings',
    seed: (context) => {
      const { accountId, entries } = context.account();
      context.server.seedKey(
        {
          keyId: context.fixture.other.keyId,
          generation: 1,
          envelope: context.fixture.other.envelope,
        },
        SUB,
      );
      return {
        ...entries,
        cloudKeyV2: keyOf(context.fixture, accountId),
        cloudOwnerV2: { accountId, email: EMAIL },
      };
    },
  },
  {
    name: 'confirm-account',
    focus: (page, lang) =>
      page.getByRole('button', { name: msg(lang, 'settingsAccountKeepHere'), exact: true }),
    view: 'settings',
    seed: (context) => {
      const { entries } = context.account({ uploadConfirmed: false });
      return { ...entries, cloudOwnerV2: { accountId: 'another-account', email: OTHER_EMAIL } };
    },
  },
  {
    name: 'rollback',
    view: 'settings',
    // This device knows generation 3; the server says 2: a restored database.
    seed: (context) => {
      const { accountId, entries } = context.account();
      serverKey(context, 2);
      return {
        ...entries,
        cloudKeyV2: keyOf(context.fixture, accountId, 3),
        cloudOwnerV2: { accountId, email: EMAIL },
      };
    },
  },
  {
    name: 'change-dialog',
    focus: field('#change-passphrase'),
    view: 'settings',
    dialog: true,
    seed: (context) => ready(context),
    act: async ({ page, lang }) => openChange(page, lang),
    probe: async ({ page, lang }) => {
      await typingCommits(page, '#change-passphrase', 'change dialog: new passphrase field');
      await googleClosed(page, 'Enter', 'change dialog: Google closed, sent from a field');
      await googleClosed(page, 'Space', 'change dialog: Google closed, sent with the button');
      await escapeReturnsFocus(page, lang, 'settingsAccountChangePassphrase', 'change dialog');
      await openChange(page, lang);
      // Last: its control leaves the dialog waiting for Google.
      await imeEnter(page, '#change-passphrase-repeat', 'change dialog: Enter in composition');
    },
  },
  {
    name: 'change-dialog-error',
    focus: field('#change-passphrase-repeat'),
    view: 'settings',
    dialog: true,
    seed: (context) => ready(context),
    act: async ({ page, lang }) => {
      await openChange(page, lang);
      await page.locator('#change-passphrase').fill('fixture passphrase');
      await page.locator('#change-passphrase-repeat').fill('fixture passphrase 3');
      await page.locator('#change-passphrase-repeat').press('Enter');
      await page.getByRole('alert').waitFor({ timeout: UI_TIMEOUT });
    },
    probe: async ({ page, lang }) => {
      const where = 'change dialog: opened again after an error';
      await escapeReturnsFocus(page, lang, 'settingsAccountChangePassphrase', where);
      await openChange(page, lang);
      probes += 1;
      const left = await page.getByRole('alert').count();
      if (left > 0) {
        fail(where, 'old error', `${left} error lines from last time`);
      }
    },
  },
  {
    name: 'delete-dialog',
    focus: dialogButton('commonCancel'),
    view: 'settings',
    dialog: true,
    seed: (context) => ready(context),
    act: async ({ page, lang }) => openConfirm(page, lang, 'settingsAccountDelete'),
    probe: async ({ page, lang }) => {
      await escapeReturnsFocus(page, lang, 'settingsAccountDelete', 'delete dialog');
      await openConfirm(page, lang, 'settingsAccountDelete');
      await deletedKeepsFocus(page, lang);
    },
  },
  {
    name: 'sign-out-dialog',
    focus: dialogButton('commonCancel'),
    view: 'settings',
    dialog: true,
    seed: (context) => ready(context),
    act: async ({ page, lang }) => openConfirm(page, lang, 'settingsAccountSignOut'),
    probe: async ({ page, lang }) =>
      escapeReturnsFocus(page, lang, 'settingsAccountSignOut', 'sign-out dialog'),
  },
  {
    name: 'memo-new',
    focus: field('main textarea'),
    view: 'memo:new',
    seed: () => ({}),
    probe: async ({ page }) => {
      await typingCommits(page, 'textarea', 'memo-new: memo box', 0, 25);
      await imeMemo(page);
    },
  },
  {
    name: 'memo-long',
    view: 'memo:fixture-memo-long',
    seed: () => memoEntries([{ id: 'fixture-memo-long', text: LONG_MEMO }]),
    probe: async ({ page }) => {
      await typingCommits(page, 'textarea', 'memo-long: memo box', 0, 25);
    },
  },
  {
    name: 'memo-conflict',
    view: 'memo:fixture-memo-copy',
    seed: (context) => ({
      ...ready(context),
      ...memoEntries([
        { id: 'fixture-memo-original', text: 'Shopping list\n\nBread, milk, coffee.' },
        {
          id: 'fixture-memo-copy',
          text: 'Shopping list\n\nBread, milk, coffee, oranges.',
          conflictOf: 'fixture-memo-original',
        },
      ]),
    }),
    act: async ({ ext }) => {
      // The sync bookkeeping says one copy was kept: the app page says so once.
      const worker = await ext.worker();
      await until(
        () =>
          worker.evaluate(
            async () =>
              (await chrome.storage.local.get('cloudSyncMetaV2')).cloudSyncMetaV2 !== undefined,
          ),
        (found) => found,
      );
      await worker.evaluate(async () => {
        const meta = (await chrome.storage.local.get('cloudSyncMetaV2')).cloudSyncMetaV2 as Record<
          string,
          unknown
        >;
        await chrome.storage.local.set({ cloudSyncMetaV2: { ...meta, conflicts: 1 } });
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
    },
  },
  {
    name: 'memo-unreadable',
    view: 'memo:fixture-memo-newer',
    seed: () => {
      const entries = memoEntries([{ id: 'fixture-memo-newer', text: 'Saved by a newer version' }]);
      entries['memo:fixture-memo-newer'] = {
        ...(entries['memo:fixture-memo-newer'] as Record<string, unknown>),
        schemaVersion: 2,
      };
      return entries;
    },
  },
  {
    name: 'memo-saved',
    focus: field('main textarea'),
    view: 'memo:new',
    seed: () => ({}),
    act: async ({ page }) => {
      await page.locator('textarea').pressSequentially('Weekend errands\n\nPick up the parcel.', {
        delay: 5,
      });
      await page.waitForURL(/#memo\/(?!new)/, { timeout: UI_TIMEOUT });
      await new Promise((resolve) => setTimeout(resolve, 300));
    },
  },
];

function memoEntries(
  memos: { id: string; text: string; conflictOf?: string }[],
): Record<string, unknown> {
  const now = Date.now();
  const entries: Record<string, unknown> = {};
  const summaries = memos.map((memo, index) => {
    const at = now - (index + 1) * 60_000;
    entries[`memo:${memo.id}`] = {
      schemaVersion: 1,
      id: memo.id,
      text: memo.text,
      createdAt: at - DAY,
      updatedAt: at,
      ...(memo.conflictOf === undefined ? {} : { conflictOf: memo.conflictOf }),
    };
    return {
      id: memo.id,
      title: memo.text.split('\n')[0].slice(0, POLICY.memo.titleChars),
      createdAt: at - DAY,
      updatedAt: at,
      conflict: memo.conflictOf !== undefined,
    };
  });
  entries.memoIndex = { schemaVersion: 1, memos: summaries };
  return entries;
}

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

interface Finding {
  where: string;
  check: string;
  detail: string;
}
const failures: Finding[] = [];
const notes: Finding[] = [];
let probes = 0;

function fail(where: string, check: string, detail: string): void {
  failures.push({ where, check, detail });
  console.log(`  FAIL ${check}: ${detail}`);
}
function note(where: string, check: string, detail: string): void {
  notes.push({ where, check, detail });
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + UI_TIMEOUT;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) {
      return value;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// ---------------------------------------------------------------------------
// The checks that run inside the page
// ---------------------------------------------------------------------------

interface PageReport {
  overflowX: string[];
  clipped: string[];
  truncatedWithTitle: string[];
  overlaps: string[];
  outside: string[];
  noTitle: string[];
  inheritedTitle: string[];
  contrast: string[];
  placeholderContrast: string[];
  darkBackground: number | null;
  focused: string;
}

/**
 * Runs in the page: `scopeSelector` names the region under test (the Account section, a dialog,
 * the memo view). Pure DOM, no imports: it is serialized into the page.
 */
function inspectPage(args: { scopeSelector: string; dark: boolean }): PageReport {
  const report: PageReport = {
    overflowX: [],
    clipped: [],
    truncatedWithTitle: [],
    overlaps: [],
    outside: [],
    noTitle: [],
    inheritedTitle: [],
    contrast: [],
    placeholderContrast: [],
    darkBackground: null,
    focused: '',
  };
  const scopes = [...document.querySelectorAll<HTMLElement>(args.scopeSelector)];
  const toasts = [...document.querySelectorAll<HTMLElement>('[role="status"][aria-live] > *')];
  const describe = (el: Element): string => {
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50);
    const label = el.getAttribute('aria-label') ?? el.getAttribute('id') ?? '';
    return `<${el.tagName.toLowerCase()}${label === '' ? '' : ` ${label}`}> "${text}"`;
  };
  const visible = (el: Element): boolean => {
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return false;
    }
    // sr-only
    return !(rect.width <= 1 && rect.height <= 1);
  };

  // Overflow of the page and of each scrolling container on the way.
  const root = document.scrollingElement ?? document.documentElement;
  if (root.scrollWidth > root.clientWidth + 1) {
    report.overflowX.push(`page ${root.scrollWidth} > ${root.clientWidth}`);
  }
  for (const scope of scopes) {
    for (const el of [scope, ...scope.querySelectorAll<HTMLElement>('*')]) {
      if (!visible(el)) {
        continue;
      }
      const style = getComputedStyle(el);
      if (
        (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
        el.scrollWidth > el.clientWidth + 1 &&
        el.tagName !== 'TEXTAREA'
      ) {
        report.overflowX.push(`${describe(el)} ${el.scrollWidth} > ${el.clientWidth}`);
      }
    }
  }

  // Canvas colour resolution: any CSS colour (oklch, color-mix results) to sRGB + alpha.
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = (color: string): [number, number, number, number] => {
    if (ctx === null || color === '' || color === 'transparent') {
      return [0, 0, 0, 0];
    }
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const blend = (
    top: [number, number, number, number],
    under: [number, number, number],
  ): [number, number, number] => [
    top[0] * top[3] + under[0] * (1 - top[3]),
    top[1] * top[3] + under[1] * (1 - top[3]),
    top[2] * top[3] + under[2] * (1 - top[3]),
  ];
  const luminance = ([r, g, b]: [number, number, number]): number => {
    const channel = (value: number) => {
      const s = value / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const ratio = (a: [number, number, number], b: [number, number, number]): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  /** The colour behind `el`: its own and its ancestors' backgrounds, composed over the canvas. */
  const backgroundOf = (el: Element): [number, number, number] => {
    const chain: Element[] = [];
    for (let node: Element | null = el; node !== null; node = node.parentElement) {
      chain.push(node);
    }
    let color: [number, number, number] = args.dark ? [0, 0, 0] : [255, 255, 255];
    const htmlBg = rgba(getComputedStyle(document.documentElement).backgroundColor);
    const bodyBg = rgba(getComputedStyle(document.body).backgroundColor);
    if (htmlBg[3] > 0) {
      color = blend(htmlBg, color);
    } else if (bodyBg[3] > 0) {
      color = blend(bodyBg, color);
    }
    for (const node of chain.reverse()) {
      const bg = rgba(getComputedStyle(node).backgroundColor);
      if (bg[3] > 0) {
        color = blend(bg, color);
      }
    }
    return color;
  };
  const opacityOf = (el: Element): number => {
    let value = 1;
    for (let node: Element | null = el; node !== null; node = node.parentElement) {
      value *= Number.parseFloat(getComputedStyle(node).opacity);
    }
    return value;
  };
  const disabled = (el: Element): boolean =>
    el.closest('[disabled],[aria-disabled="true"],[data-disabled]') !== null;

  // Text: clipped, outside the scope, contrast; boxes for the overlap check.
  interface Box {
    el: Element;
    rect: DOMRect;
    what: string;
    /** 0: the view under test, 1: a toast floating over it. */
    layer: number;
  }
  const boxes: Box[] = [];
  /** `rect` cut to every ancestor that hides its overflow (a line clamp, a scroller); null when nothing shows. */
  const clipped = (el: Element, rect: DOMRect): DOMRect | null => {
    let [left, top, right, bottom] = [rect.left, rect.top, rect.right, rect.bottom];
    for (let node: Element | null = el; node !== null; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') {
        continue;
      }
      const box = node.getBoundingClientRect();
      left = Math.max(left, box.left);
      top = Math.max(top, box.top);
      right = Math.min(right, box.right);
      bottom = Math.min(bottom, box.bottom);
    }
    return right > left && bottom > top ? new DOMRect(left, top, right - left, bottom - top) : null;
  };
  const checked = new Set<Element>();
  for (const scope of [...scopes, ...toasts]) {
    const scopeRect = scope.getBoundingClientRect();
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = (node.textContent ?? '').trim();
      const el = node.parentElement;
      if (text === '' || el === null || !visible(el) || el.closest('[aria-hidden="true"]')) {
        continue;
      }
      if (el.closest('.invisible') !== null) {
        continue;
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const raw of range.getClientRects()) {
        const rect = clipped(el, raw);
        if (rect === null || rect.width < 1 || rect.height < 1) {
          continue;
        }
        boxes.push({
          el,
          rect,
          what: `text "${text.slice(0, 40)}"`,
          layer: scopes.includes(scope) ? 0 : 1,
        });
        if (
          scopes.includes(scope) &&
          (rect.left < scopeRect.left - 1 || rect.right > scopeRect.right + 1)
        ) {
          report.outside.push(
            `text "${text.slice(0, 40)}" ${Math.round(rect.left)}..${Math.round(rect.right)} outside ${Math.round(scopeRect.left)}..${Math.round(scopeRect.right)}`,
          );
        }
      }
      if (checked.has(el)) {
        continue;
      }
      checked.add(el);
      const style = getComputedStyle(el);
      const clipsX = style.overflowX !== 'visible' || style.textOverflow === 'ellipsis';
      const clipsY = style.overflowY !== 'visible' || style.webkitLineClamp !== 'none';
      if (
        (clipsX && el.scrollWidth > el.clientWidth + 1) ||
        (clipsY && el.scrollHeight > el.clientHeight + 1)
      ) {
        if (el.closest('textarea') === null) {
          const titled = el.closest('[title]')?.getAttribute('title') ?? '';
          if (titled.replace(/\s+/g, ' ').includes(text.slice(0, 30))) {
            report.truncatedWithTitle.push(describe(el));
          } else {
            report.clipped.push(
              `${describe(el)} ${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight}`,
            );
          }
        }
      }
      if (disabled(el)) {
        continue;
      }
      const fg = rgba(style.color);
      const bg = backgroundOf(el);
      const alpha = fg[3] * opacityOf(el);
      const shown = blend([fg[0], fg[1], fg[2], alpha], bg);
      const size = Number.parseFloat(style.fontSize);
      const bold = Number.parseInt(style.fontWeight, 10) >= 700;
      const large = size >= 24 || (bold && size >= 18.66);
      const value = ratio(shown, bg);
      if (value < (large ? 3 : 4.5)) {
        report.contrast.push(
          `${describe(el)} ${value.toFixed(2)}:1 (${style.color} on rgb(${bg.map(Math.round).join(',')}))`,
        );
      }
    }
  }

  // Controls: titles, placeholder contrast, boxes.
  const controls = scopes.flatMap((scope) => [
    ...scope.querySelectorAll<HTMLElement>(
      'button, a[href], input:not([type="hidden"]), textarea, select, [role="switch"], [role="combobox"], [role="checkbox"]',
    ),
  ]);
  for (const control of controls) {
    if (!visible(control)) {
      continue;
    }
    boxes.push({
      el: control,
      rect: control.getBoundingClientRect(),
      what: describe(control),
      layer: 0,
    });
    const own = control.getAttribute('title') ?? '';
    if (own.trim() === '') {
      const inherited = control.parentElement?.closest('[title]')?.getAttribute('title') ?? '';
      if (inherited.trim() === '') {
        report.noTitle.push(describe(control));
      } else {
        report.inheritedTitle.push(describe(control));
      }
    }
    if (
      (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) &&
      control.placeholder !== '' &&
      control.value === ''
    ) {
      const color = rgba(getComputedStyle(control, '::placeholder').color);
      const bg = backgroundOf(control);
      const value = ratio(blend(color, bg), bg);
      if (value < 4.5) {
        report.placeholderContrast.push(`${describe(control)} ${value.toFixed(2)}:1`);
      }
    }
  }

  // Overlap: two boxes that intersect, neither inside the other's element.
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      if (a.layer !== b.layer || a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) {
        continue;
      }
      const x = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
      const y = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
      if (x > 2 && y > 2) {
        report.overlaps.push(`${a.what} and ${b.what} (${Math.round(x)}x${Math.round(y)})`);
      }
    }
  }

  if (args.dark) {
    const scope = scopes[0];
    report.darkBackground = scope === undefined ? null : luminance(backgroundOf(scope));
  }
  const active = document.activeElement;
  report.focused = active === null || active === document.body ? '(body)' : describe(active);
  return report;
}

/** Colour utilities that bypass the theme tokens (a token is `bg-card`, `text-destructive`, ...). */
const RAW_COLOR =
  /\b(?:text|bg|border|ring|fill|stroke|outline|divide|from|to|via)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b|#[0-9a-fA-F]{3,8}\b|\brgba?\(|\boklch\(/;

function staticTokenCheck(): void {
  const files = [
    'src/components/account-field.tsx',
    'src/components/change-passphrase-dialog.tsx',
    'src/components/cloud-usage-field.tsx',
    'src/components/confirm-account-field.tsx',
    'src/components/delete-cloud-data-dialog.tsx',
    'src/components/sign-out-dialog.tsx',
    'src/components/steady-text.tsx',
    'src/components/sync-help.tsx',
    'src/components/sync-status-field.tsx',
    'src/components/memo-editor.tsx',
    'src/components/saved-toasts.tsx',
    'src/pages/memo.tsx',
    'src/pages/settings.tsx',
  ];
  for (const file of files) {
    const lines = readFileSync(path.join(ROOT, file), 'utf8').split('\n');
    lines.forEach((line, index) => {
      if (RAW_COLOR.test(line) && !/^(\/\/|\/\*|\*|\{\/\*)/.test(line.trim())) {
        fail(file, 'theme tokens', `line ${index + 1}: ${line.trim()}`);
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Interaction probes
// ---------------------------------------------------------------------------

/** React commits counted by the DevTools hook (installed before the page's scripts). */
const COMMIT_HOOK = `
  (() => {
    if (window.__REACT_DEVTOOLS_GLOBAL_HOOK__ !== undefined) return;
    window.__tabinetCommits = 0;
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      isDisabled: false,
      renderers: new Map(),
      inject() { return 1; },
      checkDCE() {},
      onScheduleFiberRoot() {},
      onCommitFiberRoot() { window.__tabinetCommits += 1; },
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
    };
  })();
`;

async function commits(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { __tabinetCommits?: number }).__tabinetCommits ?? -1,
  );
}

/** Types `count` characters into `selector` and checks React committed at most `allowed` times. */
async function typingCommits(
  page: Page,
  selector: string,
  where: string,
  allowed = 0,
  count = 20,
): Promise<void> {
  probes += 1;
  const field = page.locator(selector).first();
  await field.focus();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const before = await commits(page);
  if (before <= 0) {
    fail(
      where,
      'render per keystroke',
      'React never reported a commit to the DevTools hook (not counting)',
    );
    return;
  }
  const started = Date.now();
  await field.pressSequentially('abcdefghijklmnopqrstuvwxyz'.slice(0, count), { delay: 15 });
  const elapsed = Date.now() - started;
  const after = await commits(page);
  const made = after - before;
  console.log(`  ${where}: ${count} keystrokes in ${elapsed} ms, ${made} React commits`);
  if (made > allowed) {
    fail(
      where,
      'render per keystroke',
      `${made} commits for ${count} keystrokes (at most ${allowed})`,
    );
  }
}

/**
 * Enter in a passphrase field while an IME composes (Chrome's own composition, through CDP):
 * the form must not be submitted, so no error line appears.
 */
async function imeEnter(page: Page, selector: string, where: string): Promise<void> {
  probes += 1;
  // The control below submits: Google's token is a stub that never answers, never a real request.
  await stubGoogle(page, true);
  const field = page.locator(selector).first();
  await field.fill('');
  await field.focus();
  const cdp: CDPSession = await page.context().newCDPSession(page);
  await page.evaluate(() => {
    const w = window as unknown as { __submits: number };
    w.__submits = 0;
    document.addEventListener('submit', () => (w.__submits += 1), { capture: true });
  });
  await cdp.send('Input.imeSetComposition', { text: '한', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 229,
    nativeVirtualKeyCode: 229,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  });
  await cdp.send('Input.insertText', { text: '한' });
  await new Promise((resolve) => setTimeout(resolve, 200));
  // A synthetic composing Enter too (what an IME's keydown looks like to the page).
  await field.evaluate((el) => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    el.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        keyCode: 229,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '한' }));
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const submits = await page.evaluate(() => (window as unknown as { __submits: number }).__submits);
  await cdp.detach();
  console.log(`  ${where}: ${submits} submits`);
  if (submits > 0) {
    fail(where, 'IME composition', `Enter during composition submitted the form (${submits})`);
  }
  // The control: the same field does submit on a plain Enter, so the zero above means something.
  await field.press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const control = await page.evaluate(() => (window as unknown as { __submits: number }).__submits);
  if (control <= submits) {
    fail(where, 'IME composition', 'a plain Enter did not submit either: the check proves nothing');
  }
}

/** Escape closes the dialog over Settings, and focus is on the button that opened it. */
async function escapeReturnsFocus(
  page: Page,
  lang: SupportedLocale,
  opener: string,
  where: string,
): Promise<void> {
  probes += 1;
  await page.keyboard.press('Escape');
  const button = page.getByRole('button', { name: msg(lang, opener), exact: true }).first();
  const back = await until(
    async () =>
      (await page.getByRole('dialog').count()) === 1 &&
      (await button.evaluate((el) => el === document.activeElement)),
    (done) => done,
  );
  if (!back) {
    fail(where, 'focus', 'after Escape focus is not on the button that opened the dialog');
  }
}

/** Whether focus is on or in a dialog (Settings, or one over it). */
async function focusInDialog(page: Page): Promise<boolean> {
  return page.evaluate(() => (document.activeElement?.closest('[role="dialog"]') ?? null) !== null);
}

/** Google's window closed without an answer: the change dialog, its fields and the focus stay. */
async function googleClosed(page: Page, by: 'Enter' | 'Space', where: string): Promise<void> {
  probes += 1;
  await page.evaluate(() => {
    const w = window as unknown as { __google: number };
    w.__google = 0;
    const identity = chrome.identity as unknown as Record<string, unknown>;
    identity.getAuthToken = () => {
      w.__google += 1;
      // Not at once: a button that waits for less than a frame would keep the focus anyway.
      return new Promise((_, reject) => {
        setTimeout(() => reject(new Error('The user did not approve access.')), 300);
      });
    };
  });
  await page.locator('#change-passphrase').fill(PASSPHRASE);
  await page.locator('#change-passphrase-repeat').fill(PASSPHRASE);
  if (by === 'Space') {
    await page.getByRole('dialog').last().locator('button[type="submit"]').focus();
  }
  await page.keyboard.press(by);
  const asked = await until(
    () => page.evaluate(() => (window as unknown as { __google: number }).__google),
    (count) => count > 0,
  );
  // Long enough for a dialog that closes to be gone, its fade included.
  await new Promise((resolve) => setTimeout(resolve, 900));
  const fields = await page
    .locator('#change-passphrase, #change-passphrase-repeat')
    .evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
  if (asked !== 1) {
    fail(where, 'cancelled', `Google was asked ${asked} times: the check proves nothing`);
  }
  if (fields.length !== 2 || fields.some((value) => value !== PASSPHRASE)) {
    fail(where, 'cancelled', `the dialog closed or lost its fields (${fields.length} left)`);
  } else if (!(await focusInDialog(page))) {
    fail(where, 'focus', 'focus left the dialog');
  }
}

/** Delete cloud data, confirmed with the mouse, takes its button away: focus stays in Settings. */
async function deletedKeepsFocus(page: Page, lang: SupportedLocale): Promise<void> {
  probes += 1;
  const where = 'delete dialog: after the deletion';
  await stubGoogle(page);
  await page.evaluate(() => {
    const identity = chrome.identity as unknown as Record<string, unknown>;
    identity.clearAllCachedAuthTokens = () => Promise.resolve();
  });
  await page
    .getByRole('dialog')
    .last()
    .getByRole('button', { name: msg(lang, 'settingsAccountDelete'), exact: true })
    .click();
  const signIn = page.getByRole('button', {
    name: msg(lang, 'settingsAccountSignIn'),
    exact: true,
  });
  await signIn.waitFor({ timeout: UI_TIMEOUT });
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (!(await focusInDialog(page))) {
    fail(where, 'focus', 'focus is behind the open Settings dialog');
  }
}

/** Ctrl or Command+Enter in the memo box while composing must not save (new memo stays new). */
async function imeMemo(page: Page): Promise<void> {
  probes += 1;
  const where = 'memo-new: Ctrl+Enter in composition';
  const box = page.locator('textarea').first();
  await box.fill('');
  await box.focus();
  await box.evaluate((el) => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    (el as HTMLTextAreaElement).value = '메모';
    for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
      el.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          keyCode: 229,
          isComposing: true,
          bubbles: true,
          cancelable: true,
          ...mod,
        }),
      );
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const url = page.url();
  console.log(`  ${where}: address ${url.slice(url.indexOf('#'))}`);
  if (!url.endsWith('#memo/new')) {
    fail(where, 'IME composition', `the memo was saved during composition (${url})`);
  }
  await box.evaluate((el) => {
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '메모' }));
    (el as HTMLTextAreaElement).value = '';
  });
}

/** Starts recording the visible text and height of each Account row, every frame. */
async function watchRows(account: Locator): Promise<void> {
  await account.evaluate(async (section) => {
    await document.fonts.ready;
    const w = window as unknown as { __rows: string[]; __stopRows: boolean };
    w.__rows = [];
    w.__stopRows = false;
    const body = section.lastElementChild;
    const sample = () => {
      const rows = [...(body?.children ?? [])].map(
        (row) =>
          `${(row as HTMLElement).offsetHeight}px "${((row as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 140)}"`,
      );
      const frame = rows.join(' | ');
      if (w.__rows[w.__rows.length - 1] !== frame) {
        w.__rows.push(frame);
      }
      if (!w.__stopRows) {
        requestAnimationFrame(sample);
      }
    };
    requestAnimationFrame(sample);
  });
}

/** The Sync row (the last row) kept one height through everything `watchRows` saw. */
async function checkSyncRowSteady(page: Page, where: string): Promise<void> {
  probes += 1;
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __rows: string[]; __stopRows: boolean };
    w.__stopRows = true;
    return w.__rows;
  });
  const syncRow = (frame: string) => frame.split(' | ').at(-1) ?? '';
  const heights = [...new Set(frames.map((frame) => syncRow(frame).split('px')[0]))];
  console.log(`  ${where}: ${frames.length} states, Sync row heights ${heights.join(' / ')}`);
  if (heights.length > 1) {
    for (const frame of frames) {
      console.log(`    ${syncRow(frame)}`);
    }
    fail(where, 'layout shift', `the Sync row changed height: ${heights.join(' -> ')}`);
  }
}

/** Sync now: the row's height and the Account section's height never change while it runs. */
async function steadySyncRow(
  page: Page,
  account: Locator,
  lang: SupportedLocale,
  width: string,
): Promise<void> {
  probes += 1;
  const where = `ready ${width}: Sync row while syncing`;
  await settle(1500);
  await account.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await account.evaluate((section) => {
    const w = window as unknown as { __frames: string[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const body = section.lastElementChild;
    const sample = () => {
      const rows = [...(body?.children ?? [])].map(
        (row) =>
          `${(row as HTMLElement).offsetHeight}px "${((row as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 140)}"`,
      );
      const frame = rows.join(' | ');
      if (w.__frames[w.__frames.length - 1] !== frame) {
        w.__frames.push(frame);
      }
      if (!w.__stop) {
        requestAnimationFrame(sample);
      }
    };
    requestAnimationFrame(sample);
  });
  const button = account.getByRole('button', {
    name: msg(lang, 'settingsAccountSyncNow'),
    exact: true,
  });
  const requestsBefore = current.server.requests.length;
  await button.click();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await settle(1500);
  const requests = current.server.requests
    .slice(requestsBefore)
    .map((r) => `${r.method} ${new URL(r.url).pathname}`);
  if (requests.length === 0) {
    fail(where, 'layout shift', 'Sync now sent no request');
  }
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __frames: string[]; __stop: boolean };
    w.__stop = true;
    return w.__frames;
  });
  const heightsOf = (frame: string) =>
    frame
      .split(' | ')
      .map((row) => row.split('px')[0])
      .join(',');
  const heights = [...new Set(frames.map(heightsOf))];
  console.log(
    `  ${where}: ${requests.join(', ')}; ${frames.length} states, row heights ${heights.join(' / ')}`,
  );
  if (heights.length > 1) {
    for (const frame of frames) {
      console.log(`    ${frame}`);
    }
    fail(
      where,
      'layout shift',
      `rows of the Account section changed height: ${heights.join(' -> ')}`,
    );
  }
}

/** Tab through the Account section; every stop is visible and follows reading order. */
async function tabOrder(page: Page, account: Locator, where: string): Promise<void> {
  probes += 1;
  const first = account.locator('button, a[href], input, [role="switch"]').first();
  await first.focus();
  const stops: { what: string; top: number; left: number; inside: boolean; shown: boolean }[] = [];
  for (let step = 0; step < 15; step += 1) {
    const stop = await account.evaluate((section) => {
      const el = document.activeElement;
      if (el === null) {
        return null;
      }
      const rect = el.getBoundingClientRect();
      return {
        what: `${el.tagName.toLowerCase()} ${(el.getAttribute('title') ?? el.textContent ?? '').trim().slice(0, 30)}`,
        top: Math.round(rect.top),
        left: Math.round(rect.left),
        inside: section.contains(el),
        shown: rect.width > 1 && rect.height > 1,
      };
    });
    if (stop === null || !stop.inside) {
      break;
    }
    stops.push(stop);
    await page.keyboard.press('Tab');
  }
  note(where, 'tab order', stops.map((stop) => stop.what).join(' > '));
  for (let i = 1; i < stops.length; i += 1) {
    const [a, b] = [stops[i - 1], stops[i]];
    if (!b.shown) {
      fail(where, 'tab order', `focus went to an invisible element: ${b.what}`);
    }
    if (b.top < a.top - 8 || (Math.abs(b.top - a.top) <= 8 && b.left < a.left)) {
      fail(where, 'tab order', `${b.what} comes after ${a.what} but is before it on screen`);
    }
  }
}

// ---------------------------------------------------------------------------
// Running a scenario
// ---------------------------------------------------------------------------

async function seedStorage(
  ext: ExtensionSession,
  entries: Record<string, unknown>,
  lang: SupportedLocale,
): Promise<void> {
  const worker = await ext.worker();
  await worker.evaluate(
    async (payload: { entries: Record<string, unknown>; lang: string }) => {
      await chrome.storage.local.clear();
      await chrome.storage.sync.set({ uiLanguage: payload.lang });
      await chrome.storage.local.set({
        ...payload.entries,
        // Not the subject here: the one-time shortcuts toast would cover the views.
        shortcutPrompted: [
          '_execute_action',
          'assemble-tabs',
          'pause-youtube',
          'save-session',
          'open-dashboard',
          'open-notes',
        ],
      });
    },
    { entries, lang },
  );
}

async function settle(quietMs = 500): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 600));
  const deadline = Date.now() + UI_TIMEOUT;
  let quietSince = Date.now();
  while (Date.now() < deadline) {
    if (current.inFlight > 0) {
      quietSince = Date.now();
    } else if (Date.now() - quietSince > quietMs) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function scopeFor(scenario: Scenario): string {
  if (scenario.view.startsWith('memo')) {
    return 'main section[aria-label]';
  }
  if (scenario.dialog === true) {
    return TOP_DIALOG;
  }
  return '[data-account-ui-scope]';
}

async function runScenario(
  ext: ExtensionSession,
  fixture: Fixture,
  scenario: Scenario,
  lang: SupportedLocale,
  runProbe: boolean,
): Promise<void> {
  current = {
    server: fakeSyncServer(),
    recordsDelayMs: scenario.recordsDelayMs ?? 0,
    inFlight: 0,
  };
  const server = current.server;
  const seedContext: SeedContext = {
    server,
    fixture,
    lang,
    account(options = {}) {
      const token = `fixture-bearer-${scenario.name}-${lang}`;
      const { accountId } = server.seedAccount({ sub: SUB, email: EMAIL, token });
      return {
        accountId,
        entries: {
          cloudAccountV2: {
            accountId,
            token,
            expiresAt: options.expired === true ? Date.now() - DAY : Date.now() + 30 * DAY,
            email: EMAIL,
            uploadConfirmed: options.uploadConfirmed ?? true,
          },
        },
      };
    },
  };
  const entries = await scenario.seed(seedContext);
  await seedStorage(ext, entries, lang);
  if (scenario.seedWorker !== undefined) {
    await scenario.seedWorker(ext, lang);
  }

  const page = await ext.context.newPage();
  await page.setViewportSize({ width: WIDTHS[0].width, height: WIDTHS[0].height });
  await page.emulateMedia({ colorScheme: 'light' });
  const hash = scenario.view === 'settings' ? '#settings' : `#memo/${scenario.view.slice(5)}`;
  await page.goto(ext.pageUrl(`app.html${hash}`));
  await installNameShim(page);

  let account = page.locator('[data-account-ui-scope]');
  if (scenario.view === 'settings') {
    const heading = page.getByRole('heading', {
      name: msg(lang, 'settingsAccountTitle'),
      exact: true,
    });
    await heading.waitFor({ timeout: UI_TIMEOUT });
    await heading.evaluate((el) => {
      const section = el.closest('section');
      section?.setAttribute('data-account-ui-scope', '');
      section?.scrollIntoView({ block: 'start' });
    });
    account = page.locator('[data-account-ui-scope]');
  } else {
    await page.locator('main').waitFor({ timeout: UI_TIMEOUT });
  }
  if (scenario.watchFromLoad === true) {
    await watchRows(account);
  }
  await settle(1500);
  if (scenario.watchFromLoad === true) {
    await checkSyncRowSteady(page, `${scenario.name} ${lang}: Sync row through the first sync`);
  }
  const actContext: ActContext = { page, lang, ext, server, account };
  if (scenario.act !== undefined) {
    await scenario.act(actContext);
    await settle();
  }

  // The dialog fades its colours for 200 ms: on a busy computer the contrast was measured halfway.
  await page.addStyleTag({
    content: '*, *::before, *::after { transition: none !important; }',
  });
  const scope = scopeFor(scenario);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width: width.width, height: width.height });
    for (const theme of THEMES) {
      await page.emulateMedia({ colorScheme: theme });
      await new Promise((resolve) => setTimeout(resolve, 120));
      if (scenario.view === 'settings' && scenario.dialog !== true) {
        await account.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      }
      const where = `${scenario.name} ${lang} ${theme} ${width.name}`;
      const file = path.join(SHOTS, scenario.name, `${lang}-${theme}-${width.name}.png`);
      mkdirSync(path.dirname(file), { recursive: true });
      await page.screenshot({ path: file });
      const report = await page.evaluate(inspectPage, {
        scopeSelector: scope,
        dark: theme === 'dark',
      });
      const problems: [string, string[]][] = [
        ['horizontal overflow', report.overflowX],
        ['clipped text', report.clipped],
        ['overlap', report.overlaps],
        ['outside container', report.outside],
        ['missing title', report.noTitle],
        ['contrast', report.contrast],
      ];
      let any = false;
      for (const [check, list] of problems) {
        for (const item of list) {
          if (!any) {
            console.log(`  ${where}`);
            any = true;
          }
          fail(where, check, item);
        }
      }
      for (const item of report.placeholderContrast) {
        note(where, 'placeholder contrast', item);
      }
      for (const item of report.inheritedTitle) {
        note(where, 'title from wrapper', item);
      }
      for (const item of report.truncatedWithTitle) {
        note(where, 'truncated with tooltip', item);
      }
      if (theme === 'dark' && report.darkBackground !== null && report.darkBackground > 0.2) {
        fail(
          where,
          'dark mode',
          `the view's background is light (luminance ${report.darkBackground.toFixed(2)})`,
        );
      }
      if (theme === 'light' && width.name === 'wide') {
        note(where, 'default focus', report.focused);
        if (!(await focusIsExpected(page, scenario, lang))) {
          if (!any) {
            console.log(`  ${where}`);
            any = true;
          }
          fail(where, 'default focus', `focus is on ${report.focused}`);
        }
      }
    }
  }
  await page.setViewportSize({ width: WIDTHS[0].width, height: WIDTHS[0].height });
  await page.emulateMedia({ colorScheme: 'light' });
  if (runProbe && scenario.probe !== undefined) {
    await scenario.probe(actContext);
  }
  await page.close();
  // The memo editor leaves a draft on pagehide; let the worker take it before the next clear.
  await new Promise((resolve) => setTimeout(resolve, 300));
}

/** One sheet per scenario and width: every language and theme side by side, to look at. */
function contactSheets(names: string[]): string[] {
  const sheets: string[] = [];
  for (const name of names) {
    for (const width of WIDTHS) {
      const cells = LANGS.flatMap((lang) =>
        THEMES.map(
          (theme) =>
            `<figure><img src="${name}/${lang}-${theme}-${width.name}.png"><figcaption>${lang} ${theme}</figcaption></figure>`,
        ),
      ).join('');
      const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#888;font:14px sans-serif}main{display:grid;grid-template-columns:repeat(${width.name === 'wide' ? 2 : 4},1fr);gap:6px;padding:6px}img{width:100%;display:block}figure{margin:0}figcaption{color:#fff}</style><h1 style="margin:6px">${name} ${width.name}</h1><main>${cells}</main>`;
      const file = path.join(SHOTS, `sheet-${name}-${width.name}.html`);
      writeFileSync(file, html);
      sheets.push(file);
    }
  }
  return sheets;
}

async function main(): Promise<void> {
  console.log(`Building the account-ui build into ${path.relative(ROOT, DIST)} ...`);
  execFileSync('pnpm', ['build', '--mode', 'account-ui', '--outDir', DIST], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, VITE_TABINET_ACCOUNT_UI_API: API },
  });
  rmSync(SHOTS, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });
  staticTokenCheck();

  const [mine, other] = await Promise.all([
    createKey(PASSPHRASE),
    createKey('another fixture key'),
  ]);
  const fixture: Fixture = { dek: mine.dek, keyId: mine.keyId, envelope: mine.envelope, other };

  const httpServer = await startHttpServer();
  const ext = await launchExtension({ dist: DIST });
  await ext.context.addInitScript({ content: COMMIT_HOOK });
  const scenarios = SCENARIOS.filter(
    (scenario) => ONLY.length === 0 || ONLY.includes(scenario.name),
  );
  try {
    for (const scenario of scenarios) {
      console.log(`${scenario.name}`);
      for (const [index, lang] of LANGS.entries()) {
        try {
          await runScenario(ext, fixture, scenario, lang, index === 0);
        } catch (err) {
          fail(
            `${scenario.name} ${lang}`,
            'run',
            err instanceof Error ? err.message.split('\n')[0] : String(err),
          );
        }
      }
    }
    // Render the contact sheets with the same browser.
    const sheets = contactSheets(scenarios.map((scenario) => scenario.name));
    const page = await ext.context.newPage();
    await page.setViewportSize({ width: 1400, height: 900 });
    for (const sheet of sheets) {
      await page.goto(`file://${sheet}`);
      await page.waitForLoadState('load');
      await page.screenshot({ path: sheet.replace(/\.html$/, '.png'), fullPage: true });
    }
    await page.close();
  } finally {
    await ext.close();
    httpServer.close();
  }

  writeFileSync(path.join(SHOTS, 'report.json'), JSON.stringify({ failures, notes }, null, 2));
  console.log('');
  console.log(
    `${scenarios.length} scenarios x ${LANGS.length} languages x 2 themes x 2 widths, ${probes} interaction probes`,
  );
  console.log(`Screenshots, contact sheets and report.json in ${SHOTS}`);
  if (failures.length > 0) {
    console.log(`${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('All checks passed');
}

void main();

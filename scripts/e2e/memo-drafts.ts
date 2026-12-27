/**
 * Real-Chrome check that memo text survives the page going away (spec 12.1): the editor leaves a
 * draft synchronously on `pagehide` and the worker adopts it, so closing the tab, reloading it or
 * navigating away within the autosave interval loses nothing; and a language change synced while
 * typing saves the text before the page reloads into the new language. Leaving a memo for another
 * view of the app keeps its text too, leaves no extra memo, and stays where the person went; so
 * does Settings opened over a memo that is still being saved, or deleted meanwhile.
 *
 *   pnpm build && pnpm e2e:memo-drafts
 *
 * Headless by default. `MEMO_RUNS` (default 30) sets the runs per case, `MEMO_INSIDE_RUNS`
 * (default 3) those of leaving inside the app. Results are read back through
 * `chrome.storage.local` in the extension's own service worker.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page } from '@playwright/test';

import { type ExtensionSession, launchExtension } from './browser';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(__dirname, '..', '..', 'dist');
const UI_TIMEOUT = 10_000;
const RUNS = Number.parseInt(process.env.MEMO_RUNS ?? '30', 10);
const INSIDE_RUNS = Number.parseInt(process.env.MEMO_INSIDE_RUNS ?? '3', 10);
/** Long enough for a save that ends after the view was left. */
const SETTLE_MS = 400;
/** A person's press lasts a while: the memo is saved, and its row moves, while the button is down. */
const PRESS = { delay: 80 };

interface StoredMemo {
  id: string;
  text: string;
}

async function storedMemo(ext: ExtensionSession, id: string): Promise<StoredMemo | undefined> {
  const worker = await ext.worker();
  return worker.evaluate(async (key: string) => {
    const value = (await chrome.storage.local.get(key))[key] as StoredMemo | null | undefined;
    return value ?? undefined;
  }, `memo:${id}`);
}

/** Every stored memo's text by id. */
async function storedTexts(ext: ExtensionSession): Promise<Record<string, string>> {
  const worker = await ext.worker();
  return worker.evaluate(async () => {
    const all: Record<string, unknown> = await chrome.storage.local.get(null);
    const memos = Object.entries(all).filter(([key, value]) => key.startsWith('memo:') && value);
    return Object.fromEntries(
      memos.map(([, value]) => [(value as StoredMemo).id, (value as StoredMemo).text]),
    );
  });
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

/** Seeds `texts` (by memo id) straight into storage, through the extension's own page context. */
async function seedMemos(page: Page, texts: Record<string, string>): Promise<void> {
  await page.evaluate(async (memos) => {
    const now = Date.now();
    const times = { createdAt: now, updatedAt: now };
    await chrome.storage.local.set({
      ...Object.fromEntries(
        memos.map(([id, text]) => [`memo:${id}`, { schemaVersion: 1, id, text, ...times }]),
      ),
      memoIndex: {
        schemaVersion: 1,
        memos: memos.map(([id, text]) => ({
          id,
          title: text.slice(0, 20),
          ...times,
          conflict: false,
        })),
      },
    });
  }, Object.entries(texts));
}

const seedMemo = (page: Page, id: string, text: string) => seedMemos(page, { [id]: text });

async function openMemo(ext: ExtensionSession, id: string): Promise<Page> {
  const page = await ext.context.newPage();
  await page.goto(ext.pageUrl(`app.html#memo/${id}`));
  await page.getByRole('textbox', { name: 'Memo text' }).waitFor({ timeout: UI_TIMEOUT });
  return page;
}

type Leave = 'close' | 'reload' | 'navigate';

async function leave(page: Page, how: Leave): Promise<void> {
  if (how === 'close') {
    await page.close({ runBeforeUnload: true });
  } else if (how === 'reload') {
    await page.reload();
  } else {
    await page.goto('about:blank');
  }
}

const MINE = 'e2e-inside';
const OTHER = 'e2e-other';
const sidebarLink = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Sessions' }).getByRole('link', { name }).first();

/** The ways out of a memo that stay inside the app, and the address each leads to. */
const WAYS_OUT: { name: string; go(page: Page): Promise<unknown>; hash: string }[] = [
  { name: 'Open tabs', go: (page) => sidebarLink(page, 'Open tabs').click(PRESS), hash: '#open' },
  {
    name: 'another memo',
    go: (page) => sidebarLink(page, 'the other memo').click(PRESS),
    hash: `#memo/${OTHER}`,
  },
  { name: 'New memo', go: (page) => sidebarLink(page, 'New memo').click(PRESS), hash: '#memo/new' },
  { name: 'Back', go: (page) => page.goBack(), hash: '#open' },
  {
    name: 'a search',
    go: (page) => page.getByRole('textbox', { name: 'Search', exact: true }).fill('memo'),
    hash: '#search/memo',
  },
];

const settingsLink = (page: Page) => page.getByRole('link', { name: 'Settings' }).first();

/** Settings is still open a while later: nothing that ends behind it may close it. */
async function settingsStays(page: Page): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const { hash } = new URL(page.url());
  const dialogs = await page.getByRole('dialog').count();
  if (hash !== '#settings' || dialogs !== 1) {
    throw new Error(`Settings closed by itself: on ${hash}, ${dialogs} dialogs`);
  }
}

const results: { name: string; ok: boolean; detail: string }[] = [];

async function check(name: string, run: () => Promise<string>): Promise<void> {
  try {
    results.push({ name, ok: true, detail: await run() });
  } catch (err) {
    results.push({ name, ok: false, detail: err instanceof Error ? err.message : String(err) });
  }
}

async function main(): Promise<void> {
  const ext = await launchExtension({ dist: DIST });
  try {
    const home = await ext.context.newPage();
    await home.goto(ext.pageUrl('app.html'));
    await home.getByRole('heading', { name: 'Open tabs' }).waitFor({ timeout: UI_TIMEOUT });

    await check('a new memo is stored once it has text, and only then', async () => {
      const page = await ext.context.newPage();
      await page.goto(ext.pageUrl('app.html#memo/new'));
      const box = page.getByRole('textbox', { name: 'Memo text' });
      await box.waitFor({ timeout: UI_TIMEOUT });
      await box.pressSequentially('First line\nsecond');
      await page.waitForURL(
        (url) => /#memo\/[A-Za-z0-9_-]+$/.test(url.hash) && url.hash !== '#memo/new',
        {
          timeout: UI_TIMEOUT,
        },
      );
      const id = page.url().split('#memo/')[1] ?? '';
      const memo = await until(
        () => storedMemo(ext, id),
        (value) => value?.text === 'First line\nsecond',
      );
      if (memo?.text !== 'First line\nsecond') {
        throw new Error(`stored ${JSON.stringify(memo)}`);
      }
      await page.close();
      return `memo ${id}`;
    });

    await check('search finds a memo by its text, Enter opens it, Delete offers Undo', async () => {
      const page = await ext.context.newPage();
      await page.goto(ext.pageUrl('app.html'));
      const search = page.getByRole('textbox', { name: 'Search', exact: true });
      await search.waitFor({ timeout: UI_TIMEOUT });
      await search.fill('second');
      await page.getByRole('heading', { name: 'Memos' }).last().waitFor({ timeout: UI_TIMEOUT });
      await search.press('ArrowDown');
      await search.press('Enter');
      const box = page.getByRole('textbox', { name: 'Memo text' });
      await box.waitFor({ timeout: UI_TIMEOUT });
      const id = page.url().split('#memo/')[1] ?? '';
      await page
        .getByRole('button', { name: 'Delete', exact: true })
        .click({ timeout: UI_TIMEOUT });
      await until(
        () => storedMemo(ext, id),
        (value) => value === undefined,
      );
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      const left = Object.values(await storedTexts(ext));
      if (left.length > 0) {
        throw new Error(`after Delete there is still ${JSON.stringify(left)}`);
      }
      await page.getByRole('button', { name: 'Undo', exact: true }).click({ timeout: UI_TIMEOUT });
      const back = await until(
        () => storedMemo(ext, id),
        (value) => value !== undefined,
      );
      if (back?.text !== 'First line\nsecond') {
        throw new Error(`after Undo: ${JSON.stringify(back)}`);
      }
      await page.close();
      return 'found, opened, deleted and brought back';
    });

    const inside = await ext.context.newPage();
    for (const [label, start, typed] of [
      ['an untouched memo', MINE, ''],
      ['a memo just typed in', MINE, ' and more'],
      ['a new memo just typed in', 'new', 'brand new'],
    ] as const) {
      for (const way of WAYS_OUT.filter(({ hash }) => hash !== `#memo/${start}`)) {
        await check(`leaving ${label} by ${way.name} keeps every text`, async () => {
          for (let run = 0; run < INSIDE_RUNS; run += 1) {
            await inside.goto('about:blank');
            await home.evaluate(async () => {
              const keys = Object.keys(await chrome.storage.local.get(null));
              await chrome.storage.local.remove(keys.filter((key) => key.startsWith('memo')));
            });
            await seedMemos(home, { [MINE]: 'my memo', [OTHER]: 'the other memo' });
            await inside.goto(ext.pageUrl('app.html#open'));
            await sidebarLink(inside, start === MINE ? 'my memo' : 'New memo').click(PRESS);
            const box = inside.getByRole('textbox', { name: 'Memo text' });
            await box.waitFor({ timeout: UI_TIMEOUT });
            await box.press('End');
            await box.pressSequentially(typed);
            await way.go(inside);
            await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
            const stored = Object.values(await storedTexts(ext)).sort();
            const mine = start === MINE ? [`my memo${typed}`] : ['my memo', typed];
            const expected = [...mine, 'the other memo'].sort();
            const { hash } = new URL(inside.url());
            if (JSON.stringify(stored) !== JSON.stringify(expected) || hash !== way.hash) {
              throw new Error(`run ${run}: on ${hash} with ${JSON.stringify(stored)}`);
            }
          }
          return `${INSIDE_RUNS} of ${INSIDE_RUNS}`;
        });
      }
    }
    await inside.close();

    await check('Settings opened over a memo still being saved stays open', async () => {
      const typed = 'typed before Settings';
      const page = await ext.context.newPage();
      await page.goto(ext.pageUrl('app.html#memo/new'));
      const box = page.getByRole('textbox', { name: 'Memo text' });
      await box.waitFor({ timeout: UI_TIMEOUT });
      await box.pressSequentially(typed);
      // No delay, like the tap of a finger: the memo's first save ends after Settings has opened.
      await settingsLink(page).click();
      await settingsStays(page);
      await page.keyboard.press('Escape');
      const hash = await until(
        async () => new URL(page.url()).hash,
        (value) => value.startsWith('#memo/') && value !== '#memo/new',
      );
      const memo = await storedMemo(ext, hash.slice('#memo/'.length));
      if (memo?.text !== typed) {
        throw new Error(`after Settings: on ${hash} with ${JSON.stringify(memo)}`);
      }
      await sidebarLink(page, 'New memo').click(PRESS);
      const next = await until(
        () => box.inputValue(),
        (value) => value === '',
      );
      if (next !== '') {
        throw new Error(`New memo still shows ${JSON.stringify(next)}`);
      }
      await page.close();
      return 'stayed, then showed the stored memo';
    });

    await check('Settings stays open when the memo behind it is deleted elsewhere', async () => {
      const id = 'e2e-gone';
      await seedMemo(home, id, 'going away');
      const page = await openMemo(ext, id);
      await settingsLink(page).click(PRESS);
      await page.getByRole('dialog').waitFor({ timeout: UI_TIMEOUT });
      const other = await openMemo(ext, id);
      await other.getByRole('button', { name: 'Delete', exact: true }).click(PRESS);
      await until(
        () => storedMemo(ext, id),
        (value) => value === undefined,
      );
      await settingsStays(page);
      await page.keyboard.press('Escape');
      const hash = await until(
        async () => new URL(page.url()).hash,
        (value) => value === '#open',
      );
      if (hash !== '#open') {
        throw new Error(`after Settings: on ${hash}`);
      }
      await page.close();
      await other.close();
      return 'stayed, then showed the open tabs';
    });

    await check('closing the tab while the last save still waits keeps the text', async () => {
      const id = 'e2e-late-save';
      const typed = 'typed before the tab closed';
      await seedMemo(home, id, 'before');
      const page = await openMemo(ext, id);
      await page.getByRole('textbox', { name: 'Memo text' }).fill(typed);
      // The lock every write takes last, held for a moment as a sync holds it.
      await home.evaluate(() => {
        void navigator.locks.request(
          'tab-organizer:sessions',
          () => new Promise((resolve) => setTimeout(resolve, 1500)),
        );
      });
      await sidebarLink(page, 'Open tabs').click(PRESS);
      await page.getByRole('heading', { name: 'Open tabs' }).waitFor({ timeout: UI_TIMEOUT });
      await leave(page, 'close');
      const early = await storedMemo(ext, id);
      if (early?.text !== 'before') {
        throw new Error('the save did not wait: the check proves nothing');
      }
      const memo = await until(
        () => storedMemo(ext, id),
        (value) => value?.text === typed,
      );
      if (memo?.text !== typed) {
        throw new Error(`stored ${JSON.stringify(memo?.text)}`);
      }
      return 'left as a draft and adopted';
    });

    for (const how of ['close', 'reload', 'navigate'] as const) {
      for (const [label, size] of [
        ['10 characters', 10],
        ['300 KB', 300 * 1024],
      ] as const) {
        await check(`${how} at ${label} keeps the text, ${RUNS} runs`, async () => {
          for (let run = 0; run < RUNS; run += 1) {
            const id = `e2e-${how}-${size}-${run}`;
            await seedMemo(home, id, 'before');
            const page = await openMemo(ext, id);
            const text = `${run}:`.padEnd(size, 'x');
            // fill() sets the value and fires input: the autosave timer starts, and the page goes
            // before it runs.
            await page.getByRole('textbox', { name: 'Memo text' }).fill(text);
            await leave(page, how);
            const memo = await until(
              () => storedMemo(ext, id),
              (value) => value?.text === text,
            );
            if (memo?.text !== text) {
              throw new Error(`run ${run}: stored ${memo?.text.slice(0, 20) ?? 'nothing'}`);
            }
            if (!page.isClosed()) {
              await page.close();
            }
          }
          return `${RUNS} of ${RUNS} saved`;
        });
      }
    }

    await check('a language change synced while typing saves the text first', async () => {
      const id = 'e2e-language';
      await seedMemo(home, id, 'before');
      const page = await openMemo(ext, id);
      await page.getByRole('textbox', { name: 'Memo text' }).fill('typed before the reload');
      const worker = await ext.worker();
      await worker.evaluate(async () => {
        await chrome.storage.sync.set({ uiLanguage: 'es' });
      });
      await page.waitForEvent('load', { timeout: UI_TIMEOUT });
      const memo = await until(
        () => storedMemo(ext, id),
        (value) => value?.text === 'typed before the reload',
      );
      await worker.evaluate(async () => {
        await chrome.storage.sync.set({ uiLanguage: 'auto' });
      });
      if (memo?.text !== 'typed before the reload') {
        throw new Error(`stored ${JSON.stringify(memo?.text)}`);
      }
      return 'saved, then reloaded';
    });
  } finally {
    await ext.close();
  }

  for (const result of results) {
    console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.name}: ${result.detail}`);
  }
  if (results.some((result) => !result.ok)) {
    process.exitCode = 1;
  }
}

await main();

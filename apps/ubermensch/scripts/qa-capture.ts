/**
 * Headless real-Chrome check of the full-page screenshot. Builds the extension in the `e2e` mode
 * (into node_modules/.cache/ubermensch/e2e, never dist/; that build alone has `<all_urls>` and the
 * `__ubermenschE2e` hook, since a headless browser cannot press an extension shortcut), serves a
 * long fixture page (scripts/fixtures/long-page.html: a fixed header, a sticky bar on the first
 * screen and another far below it, 40 coloured bands, smooth scrolling) on 127.0.0.1, captures it
 * at device scale 1, 2 and 1.25 (a viewport that is not a whole number of device rows), and checks:
 * the image is exactly as tall as the page, no row is left blank, the fixed header and each sticky
 * bar appear once, every band is where it belongs, the page's scroll position and styles are back
 * as they were, and the worker has let go of the images once the preview has them (a reload shows
 * the screenshot gone, and nothing of it was stored).
 * Then the layouts a page can scroll in: no doctype (quirks mode), an app in a fixed frame that
 * scrolls inside, and a body that scrolls instead of the document; a chrome:// page must be
 * refused with the `!` badge; and the pages of scripts/capture-cases-*.ts, compared row by row at
 * device scale 1 and 1.25 and at other steps of Chrome's zoom menu, there with scrollbars that take
 * room; and the captures that must stop half way, one of them in a Chrome without Playwright
 * (scripts/capture-hidden-window.ts). It takes about four minutes, in `BROWSERS` side by side.
 *
 * What this cannot check: the shipped build has no `<all_urls>`, only `activeTab`, which Chrome
 * grants on a real shortcut or menu click. The `captureBare` hook hands the capture a tab without
 * url or title, as such an event could, and the capture must still work (the page names itself).
 * Once per release, on the store build: press Alt+Shift+F on an https page and see the preview.
 *
 *   pnpm --filter ubermensch exec tsx scripts/qa-capture.ts
 *   pnpm --filter ubermensch exec tsx scripts/qa-capture.ts "scroll snapping"   (pages by their name)
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import type { BrowserContext, Page, Worker } from '@playwright/test';

import { buildE2e, type ExtensionBrowser, launchWithExtension } from './browser';
import { bandColor, bands, type CaptureCase, type Column, type Rgb } from './capture-case';
import { AREA_CASES } from './capture-cases-areas';
import { CHANGE_CASES } from './capture-cases-changes';
import { LAYER_CASES } from './capture-cases-layers';
import { MOVE_CASES } from './capture-cases-moves';
import { PART_CASES } from './capture-cases-parts';
import { SCRIPT_CASES } from './capture-cases-scripts';
import { STOPPED_CASES, STOPPED_PAGE, WAITING_PAGE } from './capture-cases-stopped';
import { checkHiddenWindow } from './capture-hidden-window';

const ROOT = path.resolve(import.meta.dirname, '..');
const CASES = [
  ...LAYER_CASES,
  ...PART_CASES,
  ...AREA_CASES,
  ...CHANGE_CASES,
  ...MOVE_CASES,
  ...SCRIPT_CASES,
];
// A whole number of device rows at every scale checked (x 1.25 = 1540), so it can be restored exactly.
const START_SCROLL = 1232;

type Rgba = [number, number, number, number];

/** Steps of Chrome's zoom menu that make the window no whole number of CSS pixels. */
const ZOOMS = [0.67, 1.1, 1.5, 0.9, 1.75];
const SCROLLBAR: Rgb = [1, 2, 3];
/** How many browsers at once: a capture mostly waits, for Chrome allows two screenshots a second. */
const BROWSERS = 8;

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : `: ${detail}`}`);
  if (!ok) {
    failures += 1;
  }
}

/** The pages other than the long page: the same bands in the layouts a page can scroll in. */
const VARIANTS: Record<string, string> = {
  // No doctype: quirks mode, where the html element measures the whole page, not the viewport.
  '/quirks.html': `<html><head><title>Quirks page</title></head><body style="margin:0">${bands(40)}</body></html>`,
  // An app in a fixed frame under a fixed bar, scrolling inside the frame.
  '/fixed-app.html': `<!doctype html><html><head><title>Fixed app</title><style>
    html,body{margin:0;height:100%;overflow:hidden}
    #bar{position:fixed;top:0;left:0;right:0;height:50px;background:#ff0000}
    #sc{position:fixed;top:50px;bottom:0;left:0;right:0;overflow:auto}
  </style></head><body><div id="bar"></div><div id="sc">${bands(40)}</div></body></html>`,
  '/stopped.html': STOPPED_PAGE,
  '/waiting.html': WAITING_PAGE,
  // The body scrolls, the document does not.
  '/body-scroll.html': `<!doctype html><html><head><title>Body scroller</title><style>
    html{overflow:hidden;height:100%}
    body{margin:0;height:100%;overflow:auto}
  </style></head><body>${bands(40)}</body></html>`,
};

/** Pictures that come only after so many milliseconds. */
const LATE_PICTURES: Record<string, number | undefined> = {
  '/late.svg': 500,
  '/later.svg': 4500,
  '/latest.svg': 6000,
};

function serveFixtures(): Promise<{ origin: string; close: () => void }> {
  const longPage = readFileSync(path.join(ROOT, 'scripts/fixtures/long-page.html'));
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    if (pathname === '/never.svg') {
      return; // a picture whose server does not answer
    }
    if (pathname === '/never.html') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.flushHeaders(); // and a page that begins and never goes on
      return;
    }
    const late = LATE_PICTURES[pathname];
    if (late !== undefined) {
      setTimeout(() => {
        response.writeHead(200, { 'content-type': 'image/svg+xml' });
        response.end(
          '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="#f00"/></svg>',
        );
      }, late);
      return;
    }
    const [, kind, index] = pathname.split('/');
    const page = kind === 'case' ? CASES[Number(index)]?.html : VARIANTS[pathname];
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(page ?? longPage);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: () => {
          server.closeAllConnections();
          server.close();
        },
      });
    });
  });
}

/** What the capture made, decoded in the service worker. */
interface Measured {
  url: string;
  title: string;
  width: number;
  heights: number[];
  /** One colour per output row, sampled in one column of the image. */
  column: Rgba[];
}

/** Captures the page at `url` through the e2e hook and returns the preview tab. */
async function capture(
  context: BrowserContext,
  worker: Worker,
  url: string,
  hook: 'capture' | 'captureBare' = 'capture',
): Promise<Page> {
  const [preview] = await Promise.all([
    context.waitForEvent('page', { timeout: 60_000 }),
    worker.evaluate(
      async ({ pageUrl, name }) => {
        const [tab] = await chrome.tabs.query({ url: pageUrl });
        if (tab?.id === undefined) {
          throw new Error('fixture tab not found');
        }
        const hooks = Reflect.get(globalThis, '__ubermenschE2e') as Record<
          string,
          (tabId: number) => Promise<void>
        >;
        await hooks[name]?.(tab.id);
      },
      { pageUrl: url, name: hook },
    ),
  ]);
  await preview.waitForLoadState('domcontentloaded');
  return preview;
}

/** `at`: which column to sample, as a share of the width. */
async function measureLast(worker: Worker, at = 0.5): Promise<Measured> {
  return worker.evaluate(async (share) => {
    const record = Reflect.get(globalThis, '__ubermenschE2eLast') as {
      url: string;
      title: string;
      width: number;
      heights: number[];
      parts: Blob[];
    };
    const column: [number, number, number, number][] = [];
    for (const part of record.parts) {
      const bitmap = await createImageBitmap(part);
      const canvas = new OffscreenCanvas(1, bitmap.height);
      const context2d = canvas.getContext('2d');
      if (context2d === null) {
        throw new Error('no canvas');
      }
      const x = Math.floor(bitmap.width * share);
      context2d.drawImage(bitmap, x, 0, 1, bitmap.height, 0, 0, 1, bitmap.height);
      const data = context2d.getImageData(0, 0, 1, bitmap.height).data;
      for (let row = 0; row < bitmap.height; row += 1) {
        column.push([
          data[row * 4] ?? 0,
          data[row * 4 + 1] ?? 0,
          data[row * 4 + 2] ?? 0,
          data[row * 4 + 3] ?? 0,
        ]);
      }
    }
    return {
      url: record.url,
      title: record.title,
      width: record.width,
      heights: record.heights,
      column,
    };
  }, at);
}

/** Everywhere the extension could keep an image: nothing of a capture may be there. */
async function storedAnywhere(worker: Worker): Promise<string> {
  return worker.evaluate(async () => {
    const databases = (await indexedDB.databases()).map(({ name }) => `database ${name}`);
    const caches = (await self.caches.keys()).map((name) => `cache ${name}`);
    const local = Object.keys(await chrome.storage.local.get(null)).map((key) => `local ${key}`);
    const session = Object.keys(await chrome.storage.session.get(null)).map(
      (key) => `session ${key}`,
    );
    return [...databases, ...caches, ...local, ...session].join(', ');
  });
}

const near = (rgb: Rgba, want: Rgb): boolean =>
  rgb[3] === 255 && want.every((value, index) => Math.abs((rgb[index] ?? 0) - value) <= 3);

/** Rows nothing was drawn on (alpha below 255): a seam or a cut-off frame. */
function blankRows(column: Rgba[]): number[] {
  return column.flatMap((rgb, row) => (rgb[3] === 255 ? [] : [row]));
}

/** The bands of the long page sit after the sticky bars, which take 40px each. */
function longPageBandTop(index: number): number {
  return index * 100 + (index >= 2 ? 40 : 0) + (index >= 20 ? 40 : 0);
}

function checkBands(label: string, measured: Measured, scale: number, top: (i: number) => number) {
  let wrongBands = 0;
  for (let index = 0; index < 40; index += 1) {
    // Below the fixed header (60px) for the first band, in the middle for the rest.
    const row = Math.floor((top(index) + (index === 0 ? 80 : 50)) * scale);
    if (!near(measured.column[row] ?? [0, 0, 0, 0], bandColor(index))) {
      wrongBands += 1;
      if (wrongBands <= 3) {
        console.log(`  band ${index} at row ${row}: ${JSON.stringify(measured.column[row])}`);
      }
    }
  }
  check(`${label}: every band is in place`, wrongBands === 0, `${wrongBands} wrong`);
  const blank = blankRows(measured.column);
  check(
    `${label}: no blank row`,
    blank.length === 0,
    `${blank.length} blank, first ${blank.slice(0, 5).join(', ')}`,
  );
}

async function checkLongPage(
  { context, worker }: ExtensionBrowser,
  scale: number,
  origin: string,
): Promise<void> {
  const fixtureUrl = `${origin}/long-page.html`;
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(fixtureUrl);
  await page.evaluate((y) => {
    window.scrollTo({ top: y, behavior: 'instant' });
  }, START_SCROLL);
  await page.waitForFunction((y) => window.scrollY === y, START_SCROLL);
  const before = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    clientWidth: document.documentElement.clientWidth,
    innerHeight: window.innerHeight,
    dpr: window.devicePixelRatio,
  }));

  const started = Date.now();
  const preview = await capture(context, worker, fixtureUrl);
  const pageErrors: string[] = [];
  preview.on('pageerror', (err) => pageErrors.push(err.message));
  const label = `scale ${scale}`;
  check(`${label}: the preview opened`, preview.url().includes('/capture.html#'), preview.url());
  console.log(
    `  (${Date.now() - started} ms for ${before.scrollHeight}px, viewport ${before.innerHeight}px)`,
  );

  await preview.getByRole('button', { name: 'Download' }).waitFor({ timeout: 10_000 });
  await preview.waitForFunction(() =>
    document.querySelector('output')?.textContent?.includes('File size'),
  );
  const shown = await preview.locator('main').innerText();
  check(
    `${label}: the preview shows the page, the quality and the size`,
    shown.includes('Long fixture page') &&
      shown.includes('PNG (lossless)') &&
      shown.includes('File size'),
    shown.slice(0, 120).replaceAll('\n', ' | '),
  );
  const stored = await storedAnywhere(worker);
  check(`${label}: the capture is stored nowhere`, stored === '', stored);
  // Re-encoding and downloading work from the page's memory alone.
  await preview.locator('select').selectOption('jpeg-low');
  await preview.waitForFunction(() =>
    document.querySelector('output')?.textContent?.includes('File size'),
  );
  const download = preview.waitForEvent('download');
  await preview.getByRole('button', { name: 'Download' }).click();
  const file = (await download).suggestedFilename();
  check(
    `${label}: Download saves a JPEG named from the title`,
    /^long-fixture-page-\d{8}-\d{4}\.jpg$/.test(file),
    file,
  );
  check(`${label}: no errors in the preview`, pageErrors.length === 0, pageErrors.join('; '));

  const measured = await measureLast(worker);
  const s = before.dpr;
  const total = measured.heights.reduce((sum, height) => sum + height, 0);
  check(
    `${label}: image height == scrollHeight x dpr`,
    total === Math.floor(before.scrollHeight * s),
    `${total} vs ${before.scrollHeight} x ${s}`,
  );
  check(
    `${label}: image width == viewport without scrollbar x dpr`,
    measured.width === Math.floor(before.clientWidth * s),
    `${measured.width} vs ${before.clientWidth} x ${s}`,
  );
  const count = (want: Rgb): number => measured.column.filter((rgb) => near(rgb, want)).length;
  // A bar's edge rows can blend at a fractional scale, so allow one row either side.
  const once = (rows: number, css: number): boolean => Math.abs(rows - css * s) <= 2;
  const red = count([255, 0, 0]);
  const blue = count([0, 0, 255]);
  const green = count([0, 255, 0]);
  check(`${label}: the fixed header appears once`, once(red, 60), `${red} red rows`);
  check(`${label}: the sticky bar appears once`, once(blue, 40), `${blue} blue rows`);
  check(`${label}: the lower sticky bar appears once`, once(green, 40), `${green} green rows`);
  const greenAt = measured.column.findIndex((rgb) => near(rgb, [0, 255, 0]));
  check(
    `${label}: the lower sticky bar is at its own place`,
    Math.abs(greenAt - longPageBandTop(20) * s + 40 * s) <= 2,
    `row ${greenAt}`,
  );
  check(
    `${label}: the header is at the top`,
    near(measured.column[0] ?? [0, 0, 0, 0], [255, 0, 0]),
  );
  checkBands(label, measured, s, longPageBandTop);

  const after = await page.evaluate(() => {
    const styleOf = (id: string): string =>
      document.getElementById(id)?.getAttribute('style') ?? '';
    const computed = (id: string): CSSStyleDeclaration | undefined => {
      const element = document.getElementById(id);
      return element === null ? undefined : getComputedStyle(element);
    };
    return {
      scrollY: window.scrollY,
      header: styleOf('header'),
      sticky: styleOf('sticky'),
      low: styleOf('sticky-low'),
      headerVisibility: computed('header')?.visibility,
      stickyPosition: computed('sticky')?.position,
      lowPosition: computed('sticky-low')?.position,
      html: document.documentElement.getAttribute('style') ?? '',
      body: document.body.getAttribute('style') ?? '',
      behavior: getComputedStyle(document.documentElement).scrollBehavior,
    };
  });
  check(
    `${label}: scroll position restored`,
    after.scrollY === START_SCROLL,
    String(after.scrollY),
  );
  check(
    `${label}: hidden and unstuck elements restored`,
    after.header === '' &&
      after.sticky === '' &&
      after.low === '' &&
      after.headerVisibility === 'visible' &&
      after.stickyPosition === 'sticky' &&
      after.lowPosition === 'sticky',
    JSON.stringify(after),
  );
  check(
    `${label}: page styles restored`,
    after.html === '' && after.body === '' && after.behavior === 'smooth',
    JSON.stringify(after),
  );

  // Its image lives in the preview's memory only: a reload finds nothing.
  await preview.reload();
  await preview.getByRole('alert').waitFor({ timeout: 10_000 });
  const gone = await preview.getByRole('alert').innerText();
  check(`${label}: a reloaded preview says the screenshot is gone`, gone.includes('no longer'));
  await preview.close();

  if (scale === 1) {
    await page.goto('chrome://version/');
    const badge = await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tab?.id === undefined) {
        return { text: 'no tab', title: '' };
      }
      const hook = Reflect.get(globalThis, '__ubermenschE2e') as {
        capture: (tabId: number) => Promise<void>;
      };
      await hook.capture(tab.id);
      return {
        text: await chrome.action.getBadgeText({ tabId: tab.id }),
        title: await chrome.action.getTitle({ tabId: tab.id }),
      };
    });
    check(
      'chrome:// page refused with the ! badge and the reason',
      badge.text === '!' && badge.title.includes('does not let extensions'),
      JSON.stringify(badge),
    );
  }
}

/** The bands in a layout other than the document scrolling: each must come out whole. */
async function checkVariants(
  { context, worker }: ExtensionBrowser,
  scale: number,
  origin: string,
): Promise<void> {
  const page = context.pages()[0] ?? (await context.newPage());
  for (const [route, title] of [
    ['/quirks.html', 'Quirks page'],
    ['/fixed-app.html', 'Fixed app'],
    ['/body-scroll.html', 'Body scroller'],
  ] as const) {
    const url = `${origin}${route}`;
    await page.goto(url);
    const label = `${route.slice(1, -5)} at scale ${scale}`;
    // The quirks page goes through the bare tab too: url and title come from the page itself.
    const bare = route === '/quirks.html';
    const preview = await capture(context, worker, url, bare ? 'captureBare' : 'capture');
    await preview.getByRole('button', { name: 'Download' }).waitFor({ timeout: 10_000 });
    const measured = await measureLast(worker);
    const s = await page.evaluate(() => window.devicePixelRatio);
    const total = measured.heights.reduce((sum, height) => sum + height, 0);
    // Below a bar that ends in the middle of a device row, Chrome does not scroll the last one of the
    // app into the window.
    const hidden = route === '/fixed-app.html' && !Number.isInteger(50 * s) ? 1 : 0;
    check(`${label}: the whole 4000px`, total === Math.floor(4000 * s) - hidden, `${total}`);
    checkBands(label, measured, s, (index) => index * 100);
    if (bare) {
      check(
        `${label}: a tab without url or title is named by the page`,
        measured.url === url && measured.title === title,
        JSON.stringify({ url: measured.url, title: measured.title }),
      );
    }
    const restored = await page.evaluate(() =>
      [document.documentElement, document.body, ...document.querySelectorAll('body *')].every(
        (element) =>
          element === null ||
          element.getAttribute('style') === null ||
          !/visibility|scroll-behavior|scrollbar|position/.test(
            element.getAttribute('style') ?? '',
          ),
      ),
    );
    check(`${label}: page styles restored`, restored);
    await preview.close();
  }
}

/** Where the image first differs from what it should show; empty when every row is right. */
function firstDifference(
  shown: Rgba[],
  shows: Column,
  wanted: CaptureCase,
  view: number,
  scale: number,
): string {
  const { mayShow } = wanted;
  const column = mayShow === undefined ? shown : shown.filter((rgb) => !near(rgb, mayShow));
  let edge = 0;
  for (const [rows, colour] of shows(view)) {
    // A row that an edge runs through at a fractional scale may show either colour.
    const blend = wanted.soft === true ? 1 : 0;
    const from = Math.ceil(edge * scale) + blend;
    edge += rows;
    for (let row = from; row < Math.floor(edge * scale) - blend; row += 1) {
      const found = column[row];
      if (found === undefined) {
        return wanted.isCut === true ? '' : `only ${column.length} rows, no ${colour.join()}`;
      }
      if (!near(found, colour)) {
        return `row ${row} of ${column.length} is ${found.join()}, not ${colour.join()}`;
      }
    }
  }
  const height = edge * scale;
  return Math.abs(height - column.length) < 1 ? '' : `${column.length} rows, not ${height}`;
}

/** What a capture left in the page: every style it sets is an important one, the cases have none. */
function leftBehind(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const roots = [document, ...((Reflect.get(window, 'roots') as ShadowRoot[] | undefined) ?? [])];
    const changed = '[style*="important"], [data-ubermensch-part]';
    return roots
      .flatMap((root) => Array.from(root.querySelectorAll(changed)))
      .map((element) => `${element.localName}: ${element.getAttribute('style')}`);
  });
}

async function checkCase(
  { context, worker }: ExtensionBrowser,
  page: Page,
  origin: string,
  wanted: CaptureCase,
  scrollbars: boolean,
): Promise<void> {
  const url = `${origin}/case/${CASES.indexOf(wanted)}`;
  await page.goto(url, { waitUntil: 'commit' });
  await page.waitForFunction(() => document.querySelector('script') !== null);
  if (scrollbars) {
    await page.addStyleTag({
      content: `::-webkit-scrollbar{width:15px;height:15px;background:rgb(${SCROLLBAR.join()})}`,
    });
  }
  await wanted.before?.(page);
  const place = (): Promise<unknown> => page.evaluate(wanted.same ?? 'scrollY');
  const placeBefore = await place();
  const started = Date.now();
  const captured = capture(context, worker, url);
  await wanted.during?.(page);
  const preview = await captured;
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  await preview.getByRole('button', { name: /^Download/ }).waitFor({ timeout: 10_000 });
  const note = await preview.getByRole('note').allInnerTexts();
  const columns = await Promise.all(
    [wanted, ...(wanted.beside === undefined ? [] : [wanted.beside])].map(
      async ({ at, shows }) => ({ shows, column: (await measureLast(worker, at)).column }),
    ),
  );
  const edge = scrollbars ? (await measureLast(worker, 0.9999)).column : [];
  await preview.close();
  const [view, ratio] = await page.evaluate(
    () => [window.visualViewport?.height ?? 0, window.devicePixelRatio] as const,
  );
  const scale = Number(ratio.toFixed(4)); // 1.1, which the page knows as a 32-bit number
  const wrong = columns
    .map(({ column, shows }) => firstDifference(column, shows, wanted, view, scale))
    .filter((difference) => difference !== '')
    .join('; beside it: ');
  const label = `${wanted.name} at scale ${scale}`;
  check(`${label}: every row (${seconds} s)`, wrong === '', wrong);
  if (scrollbars) {
    const shown = edge.filter((rgb) => near(rgb, SCROLLBAR)).length;
    check(`${label}: no scrollbar`, shown === 0, `${shown} rows`);
  }
  const isCut = note.some((text) => text.startsWith('Only the top part'));
  check(`${label}: says so when it is cut`, isCut === (wanted.isCut === true), note.join());
  const left = await leftBehind(page);
  const placeAfter = await place();
  check(
    `${label}: the page is as it was`,
    left.length === 0 && placeAfter === placeBefore,
    `${left.join('; ')} at ${String(placeAfter)}, before ${String(placeBefore)}`,
  );
}

/** Captures that must stop, each with its reason on the icon and the page as it was. */
async function checkStopped({ context, worker }: ExtensionBrowser, page: Page, origin: string) {
  const url = `${origin}/stopped.html`;
  for (const { name, reason, when, happens } of STOPPED_CASES) {
    await page.goto(url);
    const tabId = await worker.evaluate(async (pageUrl) => {
      const [tab] = await chrome.tabs.query({ url: pageUrl });
      return tab?.id ?? -1;
    }, url);
    if (when === 'before') {
      await happens(page, worker, tabId);
    }
    const ended = worker.evaluate(async (id) => {
      const hook = Reflect.get(globalThis, '__ubermenschE2e') as {
        capture: (tab: number) => Promise<void>;
      };
      await hook.capture(id);
      return {
        text: await chrome.action.getBadgeText({ tabId: id }),
        title: await chrome.action.getTitle({ tabId: id }),
      };
    }, tabId);
    if (when === 'during') {
      await page.waitForTimeout(1200);
      await happens(page, worker, tabId);
    }
    const badge = await ended;
    const previews = context.pages().filter((other) => other.url().includes('/capture.html'));
    check(
      `${name}: no image, and the reason on the icon`,
      badge.text === '!' && badge.title.includes(reason) && previews.length === 0,
      JSON.stringify({ ...badge, previews: previews.length }),
    );
    const left = await leftBehind(page);
    check(`${name}: the page is as it was`, left.length === 0, left.join('; '));
    await worker.evaluate((id) => chrome.tabs.setZoom(id, 1), tabId);
    for (const other of context.pages().filter((one) => one !== page)) {
      await other.close();
    }
    await page.bringToFront();
  }
}

/** Everything a capture could leave in a page, to compare it with how it was. */
function wholePage(page: Page): Promise<string> {
  return page.evaluate(() =>
    [window.scrollY, document.adoptedStyleSheets.length, document.documentElement.outerHTML].join(
      '\n',
    ),
  );
}

/**
 * A page left half way and gone back to: Chrome shows it as it was left, without loading it. Once
 * while it is scrolled, and once while a step waits in it, which must neither hold up the capture
 * nor go on when the page is back.
 */
async function checkBack({ worker }: ExtensionBrowser, page: Page, origin: string): Promise<void> {
  for (const { name, route, after } of [
    { name: 'half way', route: '/stopped.html', after: 100 },
    { name: 'while it waited for a picture', route: '/waiting.html', after: 1400 },
  ]) {
    const url = `${origin}${route}`;
    await page.goto(url, { waitUntil: 'commit' });
    await page.waitForFunction(() => document.querySelectorAll('.band').length === 40);
    await page.evaluate(() => {
      addEventListener('pageshow', (event) => {
        Reflect.set(window, 'kept', event.persisted);
      });
    });
    const before = await wholePage(page);
    const ended = worker.evaluate(async (pageUrl) => {
      const [tab] = await chrome.tabs.query({ url: pageUrl });
      const hook = Reflect.get(globalThis, '__ubermenschE2e') as {
        capture: (tab: number) => Promise<void>;
      };
      await hook.capture(tab?.id ?? -1);
    }, url);
    await page.waitForFunction(() => window.scrollY > 0);
    await page.waitForTimeout(after);
    const changed = (await wholePage(page)) !== before;
    const left = Date.now();
    await page.evaluate(
      (other) => {
        location.href = other;
      },
      `${origin.replace('127.0.0.1', 'localhost')}/other.html`,
    );
    await ended;
    const seconds = (Date.now() - left) / 1000;
    check(`the page left ${name}: the capture ends`, seconds < 20, `after ${seconds} s`);
    await page.evaluate(() => {
      history.back();
    });
    await page.waitForURL(url, { waitUntil: 'commit' });
    await page.waitForFunction(() => Reflect.get(window, 'kept') !== undefined);
    const kept = await page.evaluate(() => Reflect.get(window, 'kept') === true);
    const back = await wholePage(page);
    await page.waitForTimeout(1500);
    const later = await wholePage(page);
    check(
      `Back to the page left ${name}: it is as it was, and stays so`,
      changed && kept && back === before && later === before,
      JSON.stringify({ changed, kept, back: back === before, later: later === before }),
    );
  }
}

/** With `zooms`, each page at the next of them, and with scrollbars, which must not be captured. */
async function checkCases(
  browser: ExtensionBrowser,
  origin: string,
  cases: CaptureCase[],
  zooms: number[] = [],
): Promise<void> {
  const page = browser.context.pages()[0] ?? (await browser.context.newPage());
  await page.goto(`${origin}/stopped.html`);
  for (const [index, wanted] of cases.entries()) {
    const zoom = zooms[index % zooms.length];
    if (zoom !== undefined) {
      await browser.worker.evaluate(async (factor) => {
        const [tab] = await chrome.tabs.query({ active: true });
        await chrome.tabs.setZoom(tab?.id ?? -1, factor);
      }, zoom);
    }
    await checkCase(browser, page, origin, wanted, zoom !== undefined).catch((err: unknown) => {
      check(`${wanted.name}: captured`, false, err instanceof Error ? err.message : String(err));
    });
  }
}

/** What this checks, each in a browser of its own; with `only`, just the pages with that name. */
function jobs(origin: string, only: string | undefined): (() => Promise<void>)[] {
  // Each browser starts on its own, because for a moment that sets the test browser's language.
  let starting: Promise<unknown> = Promise.resolve();
  const inBrowser =
    (
      options: Parameters<typeof launchWithExtension>[0],
      run: (browser: ExtensionBrowser) => Promise<void>,
    ) =>
    async (): Promise<void> => {
      const start = starting.then(() => launchWithExtension(options));
      starting = start.catch(() => undefined);
      const browser = await start;
      try {
        await run(browser);
      } finally {
        await browser.context.close();
      }
    };
  if (only !== undefined) {
    const some = CASES.filter(({ name }) => name.includes(only));
    if (some.length === 0) {
      throw new Error(`no page is called "${only}"`);
    }
    return [
      ...[1, 1.25].map((scale) =>
        inBrowser({ scale }, (browser) => checkCases(browser, origin, some)),
      ),
      ...ZOOMS.map((zoom) =>
        inBrowser({ scrollbars: true }, (browser) => checkCases(browser, origin, some, [zoom])),
      ),
    ];
  }
  const halves = [0, 1].map((half) => CASES.filter((_wanted, index) => index % 2 === half));
  return [
    ...halves.flatMap((half) => [
      ...[1, 1.25].map((scale) =>
        inBrowser({ scale }, (browser) => checkCases(browser, origin, half)),
      ),
      inBrowser({ scrollbars: true }, (browser) => checkCases(browser, origin, half, ZOOMS)),
    ]),
    inBrowser({ backForwardCache: true }, async (browser) => {
      const page = browser.context.pages()[0] ?? (await browser.context.newPage());
      await checkBack(browser, page, origin);
      await checkStopped(browser, page, origin);
    }),
    ...[1, 2, 1.25].map((scale) =>
      inBrowser({ scale }, (browser) => checkLongPage(browser, scale, origin)),
    ),
    ...[1, 1.25].map((scale) =>
      inBrowser({ scale }, (browser) => checkVariants(browser, scale, origin)),
    ),
    () => checkHiddenWindow(`${origin}/stopped.html`, 4040, check),
  ];
}

async function main(): Promise<void> {
  await buildE2e();
  const fixtures = await serveFixtures();
  const left = jobs(fixtures.origin, process.argv[2]);
  try {
    await Promise.all(
      Array.from({ length: BROWSERS }, async () => {
        for (let job = left.shift(); job !== undefined; job = left.shift()) {
          await job();
        }
      }),
    );
  } finally {
    fixtures.close();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('all checks passed');
}

void main();

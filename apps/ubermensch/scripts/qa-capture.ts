/**
 * Headless real-Chrome check of the full-page screenshot. Builds the extension in the `e2e` mode
 * (into node_modules/.cache/ubermensch/e2e, never dist/; that build alone has `<all_urls>` and the
 * `__ubermenschE2e` hook, since a headless browser cannot press an extension shortcut), serves a
 * long fixture page (scripts/fixtures/long-page.html: a fixed header, a sticky bar on the first
 * screen and another far below it, 40 coloured bands, smooth scrolling) on 127.0.0.1, captures it
 * at device scale 1, 2 and 1.25 (a viewport that is not a whole number of device rows), and checks:
 * the image is exactly as tall as the page, no row is left blank, the fixed header and each sticky
 * bar appear once, every band is where it belongs, the page's scroll position and styles are back
 * as they were, and the stored copy is gone once the preview has opened (a reload shows it gone).
 * Then the layouts a page can scroll in: no doctype (quirks mode), an app in a fixed frame that
 * scrolls inside, and a body that scrolls instead of the document; and a chrome:// page must be
 * refused with the `!` badge.
 *
 * What this cannot check: the shipped build has no `<all_urls>`, only `activeTab`, which Chrome
 * grants on a real shortcut or menu click. The `captureBare` hook hands the capture a tab without
 * url or title, as such an event could, and the capture must still work (the page names itself).
 * Once per release, on the store build: press Alt+Shift+F on an https page and see the preview.
 *
 *   pnpm --filter ubermensch exec tsx scripts/qa-capture.ts
 */
import { readFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { type BrowserContext, chromium, type Page, type Worker } from '@playwright/test';
import { build } from 'vite';

import { chromiumBinary } from './browser';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'node_modules/.cache/ubermensch/e2e');
const VIEWPORT = { width: 1000, height: 700 };
// A whole number of device rows at every scale checked (x 1.25 = 1540), so it can be restored exactly.
const START_SCROLL = 1232;

type Rgba = [number, number, number, number];
type Rgb = [number, number, number];

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : `: ${detail}`}`);
  if (!ok) {
    failures += 1;
  }
}

async function buildE2e(): Promise<void> {
  await build({
    configFile: path.join(ROOT, 'vite.config.ts'),
    mode: 'e2e',
    logLevel: 'warn',
    build: { outDir: OUT, emptyOutDir: true },
  });
}

function bandColor(index: number): Rgb {
  return [((index * 61) % 160) + 40, ((index * 37) % 200) + 30, ((index * 53) % 160) + 40];
}

/** 40 plain bands of 100px for the layout variants, in the long page's colours. */
function bandsHtml(): string {
  return Array.from({ length: 40 }, (_unused, index) => {
    const [r, g, b] = bandColor(index);
    return `<div style="height:100px;background:rgb(${r},${g},${b})"></div>`;
  }).join('');
}

/** The pages other than the long page: the same bands in the layouts a page can scroll in. */
const VARIANTS: Record<string, string> = {
  // No doctype: quirks mode, where the html element measures the whole page, not the viewport.
  '/quirks.html': `<html><head><title>Quirks page</title></head><body style="margin:0">${bandsHtml()}</body></html>`,
  // An app in a fixed frame under a fixed bar, scrolling inside the frame.
  '/fixed-app.html': `<!doctype html><html><head><title>Fixed app</title><style>
    html,body{margin:0;height:100%;overflow:hidden}
    #bar{position:fixed;top:0;left:0;right:0;height:50px;background:#ff0000}
    #sc{position:fixed;top:50px;bottom:0;left:0;right:0;overflow:auto}
  </style></head><body><div id="bar"></div><div id="sc">${bandsHtml()}</div></body></html>`,
  // The body scrolls, the document does not.
  '/body-scroll.html': `<!doctype html><html><head><title>Body scroller</title><style>
    html{overflow:hidden;height:100%}
    body{margin:0;height:100%;overflow:auto}
  </style></head><body>${bandsHtml()}</body></html>`,
};

function serveFixtures(): Promise<{ origin: string; close: () => void }> {
  const longPage = readFileSync(path.join(ROOT, 'scripts/fixtures/long-page.html'));
  const server = createServer((request, response) => {
    const variant = VARIANTS[request.url ?? ''];
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(variant ?? longPage);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ origin: `http://127.0.0.1:${port}`, close: () => server.close() });
    });
  });
}

async function workerOf(context: BrowserContext): Promise<Worker> {
  const found = context.serviceWorkers().find((w) => w.url().endsWith('/service-worker-loader.js'));
  return found ?? context.waitForEvent('serviceworker', { timeout: 15_000 });
}

/** What the capture made, decoded in the service worker. */
interface Measured {
  url: string;
  title: string;
  width: number;
  heights: number[];
  /** One colour per output row, sampled in the middle of the image. */
  column: Rgba[];
}

/** Captures the page at `url` through the e2e hook and returns the preview tab. */
async function capture(
  context: BrowserContext,
  worker: Worker,
  url: string,
  hook: 'capture' | 'captureBare' = 'capture',
): Promise<Page> {
  const previewOpened = context.waitForEvent('page', { timeout: 60_000 });
  await worker.evaluate(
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
  );
  const preview = await previewOpened;
  await preview.waitForLoadState('domcontentloaded');
  return preview;
}

async function measureLast(worker: Worker): Promise<Measured> {
  return worker.evaluate(async () => {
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
      const x = Math.floor(bitmap.width / 2);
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
  });
}

async function storedCount(worker: Worker): Promise<number> {
  return worker.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('ubermensch-captures');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      if (!db.objectStoreNames.contains('captures')) {
        return 0;
      }
      return await new Promise<number>((resolve, reject) => {
        const req = db.transaction('captures').objectStore('captures').count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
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

async function launch(scale: number): Promise<{ context: BrowserContext; worker: Worker }> {
  const profile = mkdtempSync(path.join(tmpdir(), 'ubermensch-capture-'));
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...chromiumBinary(),
    // A real device scale, not Playwright's emulation: captureVisibleTab ignores the emulated one.
    viewport: null,
    args: [
      `--disable-extensions-except=${OUT}`,
      `--load-extension=${OUT}`,
      `--force-device-scale-factor=${scale}`,
      `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
    ],
  });
  // tsx names nested functions with a `__name` helper that pages do not have.
  await context.addInitScript({ content: 'window.__name = (fn) => fn;' });
  return { context, worker: await workerOf(context) };
}

async function checkLongPage(scale: number, origin: string): Promise<void> {
  const { context, worker } = await launch(scale);
  try {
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
    const stored = await storedCount(worker);
    check(`${label}: the stored copy is gone once the preview has it`, stored === 0, `${stored}`);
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
    check(`${label}: nothing stored after the reload`, (await storedCount(worker)) === 0);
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
  } finally {
    await context.close();
  }
}

/** The bands in a layout other than the document scrolling: each must come out whole. */
async function checkVariants(scale: number, origin: string): Promise<void> {
  const { context, worker } = await launch(scale);
  try {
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
      check(`${label}: the whole 4000px`, total === Math.floor(4000 * s), `${total}`);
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
  } finally {
    await context.close();
  }
}

async function main(): Promise<void> {
  await buildE2e();
  const fixtures = await serveFixtures();
  try {
    for (const scale of [1, 2, 1.25]) {
      await checkLongPage(scale, fixtures.origin);
    }
    for (const scale of [1, 1.25]) {
      await checkVariants(scale, fixtures.origin);
    }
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

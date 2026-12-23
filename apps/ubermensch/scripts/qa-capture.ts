/**
 * Headless real-Chrome check of the full-page screenshot. Builds the extension in the `e2e` mode
 * (into node_modules/.cache/ubermensch/e2e, never dist/; that build alone has `<all_urls>` and the
 * `__ubermenschE2e` hook, since a headless browser cannot press an extension shortcut), serves a
 * long fixture page (scripts/fixtures/long-page.html: a fixed header, a sticky bar, 40 coloured
 * bands, smooth scrolling) on 127.0.0.1, captures it at device scale 1 and 2, and checks:
 * the image is exactly as tall as the page, the fixed header and the sticky bar each appear once,
 * every band is where it belongs, and the page's scroll position and styles are back as they were.
 * Then a chrome:// page must be refused with the `!` badge.
 *
 *   pnpm --filter ubermensch exec tsx scripts/qa-capture.ts
 */
import { readFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { type BrowserContext, chromium, type Worker } from '@playwright/test';
import { build } from 'vite';

import { chromiumBinary } from './browser';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'node_modules/.cache/ubermensch/e2e');
const VIEWPORT = { width: 1000, height: 700 };
const START_SCROLL = 1234;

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

function serveFixture(): Promise<{ url: string; close: () => void }> {
  const html = readFileSync(path.join(ROOT, 'scripts/fixtures/long-page.html'));
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}/long-page.html`, close: () => server.close() });
    });
  });
}

async function workerOf(context: BrowserContext): Promise<Worker> {
  const found = context.serviceWorkers().find((w) => w.url().endsWith('/service-worker-loader.js'));
  return found ?? context.waitForEvent('serviceworker', { timeout: 15_000 });
}

/** What the preview's stored capture holds, decoded in the extension page. */
interface Measured {
  width: number;
  heights: number[];
  /** One colour per output row, sampled in the middle of the image. */
  column: [number, number, number][];
}

async function captureAt(scale: number, fixtureUrl: string): Promise<void> {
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
  try {
    const worker = await workerOf(context);
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(fixtureUrl);
    await page.evaluate((y) => {
      window.scrollTo({ top: y, behavior: 'instant' });
    }, START_SCROLL);
    await page.waitForFunction((y) => window.scrollY === y, START_SCROLL);
    const before = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      clientWidth: document.documentElement.clientWidth,
      dpr: window.devicePixelRatio,
    }));

    const previewOpened = context.waitForEvent('page', { timeout: 60_000 });
    const started = Date.now();
    await worker.evaluate(async (url) => {
      const [tab] = await chrome.tabs.query({ url: `${new URL(url).origin}/*` });
      if (tab?.id === undefined) {
        throw new Error('fixture tab not found');
      }
      const hook = Reflect.get(globalThis, '__ubermenschE2e') as {
        capture: (tabId: number) => Promise<void>;
      };
      await hook.capture(tab.id);
    }, fixtureUrl);
    const preview = await previewOpened;
    const pageErrors: string[] = [];
    preview.on('pageerror', (err) => pageErrors.push(err.message));
    await preview.waitForLoadState('domcontentloaded');
    const label = `scale ${scale}`;
    check(`${label}: the preview opened`, preview.url().includes('/capture.html#'), preview.url());
    console.log(`  (${Date.now() - started} ms for ${before.scrollHeight}px)`);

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

    const id = decodeURIComponent(new URL(preview.url()).hash.slice(1));
    const measured: Measured = await preview.evaluate(async (captureId) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('ubermensch-captures');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const record = await new Promise<{ width: number; heights: number[]; parts: Blob[] }>(
        (resolve, reject) => {
          const req = db.transaction('captures').objectStore('captures').get(captureId);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        },
      );
      db.close();
      const column: [number, number, number][] = [];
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
          column.push([data[row * 4] ?? 0, data[row * 4 + 1] ?? 0, data[row * 4 + 2] ?? 0]);
        }
      }
      return { width: record.parts.length > 0 ? record.width : 0, heights: record.heights, column };
    }, id);

    const s = before.dpr;
    const total = measured.heights.reduce((sum, height) => sum + height, 0);
    check(
      `${label}: image height == scrollHeight x dpr`,
      total === Math.round(before.scrollHeight * s),
      `${total} vs ${before.scrollHeight} x ${s}`,
    );
    check(
      `${label}: image width == viewport without scrollbar x dpr`,
      measured.width === Math.round(before.clientWidth * s),
      `${measured.width} vs ${before.clientWidth} x ${s}`,
    );
    const near = (rgb: [number, number, number], want: [number, number, number]): boolean =>
      rgb.every((value, index) => Math.abs(value - (want[index] ?? 0)) <= 3);
    const redRows = measured.column.filter((rgb) => near(rgb, [255, 0, 0])).length;
    const blueRows = measured.column.filter((rgb) => near(rgb, [0, 0, 255])).length;
    check(`${label}: the fixed header appears once`, redRows === 60 * s, `${redRows} red rows`);
    check(`${label}: the sticky bar appears once`, blueRows === 40 * s, `${blueRows} blue rows`);
    check(`${label}: the header is at the top`, near(measured.column[0] ?? [0, 0, 0], [255, 0, 0]));
    let wrongBands = 0;
    for (let index = 0; index < 40; index += 1) {
      const top = index < 2 ? index * 100 : 240 + (index - 2) * 100;
      const row = Math.round((top + (index === 0 ? 80 : 50)) * s);
      const want: [number, number, number] = [
        ((index * 61) % 160) + 40,
        ((index * 37) % 200) + 30,
        ((index * 53) % 160) + 40,
      ];
      if (!near(measured.column[row] ?? [0, 0, 0], want)) {
        wrongBands += 1;
        console.log(`  band ${index} at row ${row}: ${JSON.stringify(measured.column[row])}`);
      }
    }
    check(`${label}: every band is in place`, wrongBands === 0, `${wrongBands} wrong`);

    const after = await page.evaluate(() => {
      const header = document.getElementById('header');
      const sticky = document.getElementById('sticky');
      return {
        scrollY: window.scrollY,
        header: header?.getAttribute('style') ?? '',
        sticky: sticky?.getAttribute('style') ?? '',
        headerVisibility: header === null ? '' : getComputedStyle(header).visibility,
        stickyVisibility: sticky === null ? '' : getComputedStyle(sticky).visibility,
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
      `${label}: hidden elements restored`,
      after.header === '' &&
        after.sticky === '' &&
        after.headerVisibility === 'visible' &&
        after.stickyVisibility === 'visible',
      JSON.stringify(after),
    );
    check(
      `${label}: page styles restored`,
      after.html === '' && after.body === '' && after.behavior === 'smooth',
      JSON.stringify(after),
    );

    // The preview deletes its capture when it closes.
    await preview.close();
    const gone = await worker.evaluate(async (captureId) => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('ubermensch-captures');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const found = await new Promise<unknown>((resolve) => {
          const req = db.transaction('captures').objectStore('captures').get(captureId);
          req.onsuccess = () => resolve(req.result);
        });
        db.close();
        if (found === undefined) {
          return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return false;
    }, id);
    check(`${label}: closing the preview deletes the capture`, gone);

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

async function main(): Promise<void> {
  await buildE2e();
  const fixture = await serveFixture();
  try {
    for (const scale of [1, 2]) {
      await captureAt(scale, fixture.url);
    }
  } finally {
    fixture.close();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('all checks passed');
}

void main();

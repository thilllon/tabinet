/**
 * Draws `assets/demo.gif`, `demo.mp4`, `before-sort.png` and `after-sort.png` (`pnpm demo`).
 *
 * Nothing in them is real, and nothing is recorded: a made-up window (`demo-scene.html`) is drawn
 * in a headless browser that has no network, one frame after the other. Never replace this with a
 * recording of a screen or of a real browser window: that publishes whatever else is on it.
 *
 * The order of the tabs, the groups and their colours are not drawn by hand. They are what the
 * extension's own `sortTabGroups()` makes of the tabs below, on the tests' fake of `chrome.*`, so
 * the pictures cannot promise what a click does not do.
 *
 * Needs `ffmpeg` on the PATH; `PW_CHROMIUM` picks the browser, as for the e2e scripts.
 * `DEMO_OUT=<dir>` writes somewhere else than `assets/`.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium, type Page } from '@playwright/test';

import messages from '../public/_locales/en/messages.json' with { type: 'json' };
import { sortTabGroups } from '../src/lib/sort-tabs';
import { createChromeFake } from '../src/tests/chrome-fake';
import { resolveChromiumExecutable } from './e2e/browser';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.resolve(process.env.DEMO_OUT ?? path.join(APP_DIR, 'assets'));
const FRAMES_DIR = path.join(APP_DIR, 'node_modules/.cache/tabinet/demo');
/** The frames' names, as ffmpeg spells a number of four digits. */
const FRAMES = '%04d.png';
/** One GIF frame lasts a whole number of hundredths of a second, which 25 a second are. */
const FPS = 25;

/** The one tab in front. */
const ACTIVE = 'https://news.example/';
/**
 * The window before the click. `.example` is reserved (RFC 2606), so none of these can be or
 * become somebody's site.
 */
const TABS: readonly [url: string, title: string][] = [
  ['https://docs.example/trip', 'Trip'],
  ['https://video.example/bread', 'Bread'],
  ['https://code.example/pulls', 'Pulls'],
  [ACTIVE, 'News'],
  ['https://shop.example/cart', 'Cart'],
  ['https://docs.example/costs', 'Costs'],
  ['https://code.example/bugs', 'Bugs'],
  ['https://mail.example/inbox', 'Inbox'],
  ['https://video.example/later', 'Later'],
  ['https://shop.example/cart', 'Cart'],
  ['https://code.example/wiki', 'Wiki'],
];

interface StripTab {
  id: number;
  site: string;
  title: string;
  active: boolean;
  group?: { title: string; color: string };
}

/** What `demo-scene.html` declares. */
declare function load(scene: object): void;
declare function seek(ms: number): number;

async function readStrip(): Promise<StripTab[]> {
  const titles = new Map(TABS);
  const groups = new Map((await chrome.tabGroups.query({})).map((group) => [group.id, group]));
  const tabs = await chrome.tabs.query({ currentWindow: true });
  return tabs
    .sort((a, b) => a.index - b.index)
    .map(({ id = -1, url = '', active, groupId }) => {
      const group = groups.get(groupId);
      return {
        id,
        site: new URL(url).hostname,
        title: titles.get(url) ?? url,
        active,
        group: group && { title: group.title ?? '', color: group.color },
      };
    });
}

/** The strip as it is, after a click, and after a click with "Group tabs by site" on. */
async function sortFakeWindow(): Promise<StripTab[][]> {
  globalThis.chrome = createChromeFake().chrome;
  for (const [url] of TABS) {
    await chrome.tabs.create({ url, active: url === ACTIVE });
  }
  const before = await readStrip();
  await sortTabGroups();
  const sorted = await readStrip();
  await chrome.storage.sync.set({ groupBySite: true });
  await sortTabGroups();
  return [before, sorted, await readStrip()];
}

async function openScene(page: Page, strips: StripTab[][]): Promise<number> {
  const font = readFileSync(
    createRequire(import.meta.url).resolve(
      '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
    ),
  );
  const logo = readFileSync(path.join(APP_DIR, 'public/img/logo.svg'));
  await page.setContent(readFileSync(path.join(APP_DIR, 'scripts/demo-scene.html'), 'utf8'));
  await page.addStyleTag({
    content: `@font-face { font-family: 'Inter Variable'; font-weight: 100 900; src: url(data:font/woff2;base64,${font.toString('base64')}); }`,
  });
  await page.evaluate(() => document.fonts.load('600 16px "Inter Variable"'));
  await page.evaluate((scene) => load(scene), {
    strips,
    logo: `data:image/svg+xml;base64,${logo.toString('base64')}`,
    optionPlace: `Tabinet ${messages.settingsTitle.message}`,
    optionName: messages.settingsGroupBySite.message,
  });
  return page.evaluate(() => seek(0));
}

function encode(output: string, options: string): void {
  const input = `-v error -y -framerate ${FPS} -i ${FRAMES} -map_metadata -1`;
  execFileSync('ffmpeg', [...`${input} ${options}`.split(' '), path.join(OUT_DIR, output)], {
    cwd: FRAMES_DIR,
  });
}

async function main(): Promise<void> {
  const strips = await sortFakeWindow();
  rmSync(FRAMES_DIR, { recursive: true, force: true });
  mkdirSync(FRAMES_DIR, { recursive: true });
  mkdirSync(OUT_DIR, { recursive: true });

  const executablePath = resolveChromiumExecutable();
  const browser = await chromium.launch(
    executablePath ? { executablePath } : { channel: 'chromium' },
  );
  try {
    const context = await browser.newContext({
      viewport: { width: 1040, height: 560 },
      deviceScaleFactor: 2,
      offline: true,
    });
    const page = await context.newPage();
    const length = await openScene(page, strips);

    const strip = page.locator('#strip');
    const square = '#window { border-radius: 0 }';
    await strip.screenshot({ path: path.join(OUT_DIR, 'before-sort.png'), style: square });
    const frames = Math.round((length / 1000) * FPS);
    for (let frame = 0; frame < frames; frame++) {
      await page.evaluate((ms) => seek(ms), (frame / FPS) * 1000);
      const name = `${String(frame).padStart(4, '0')}.png`;
      writeFileSync(path.join(FRAMES_DIR, name), await page.screenshot());
    }
    await strip.screenshot({ path: path.join(OUT_DIR, 'after-sort.png'), style: square });
  } finally {
    await browser.close();
  }

  encode('demo.mp4', '-c:v libx264 -crf 20 -pix_fmt yuv420p -movflags +faststart');
  encode(
    'demo.gif',
    '-vf scale=1040:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
  );
  console.log(`Drawn into ${OUT_DIR}`);
}

await main();

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import { type Browser, type BrowserContext, chromium, type Worker } from '@playwright/test';

/**
 * A headless Chromium for the icon and screenshot scripts; never a visible window. `PW_CHROMIUM`
 * names a binary; otherwise the newest Chrome for Testing in Playwright's cache is used, and
 * failing that Playwright's own `chromium` channel (full Chromium in new headless mode).
 */
function findChromium(): string | undefined {
  const fromEnv = process.env.PW_CHROMIUM;
  if (fromEnv !== undefined && fromEnv !== '') {
    return fromEnv;
  }
  const cache = path.join(homedir(), 'Library/Caches/ms-playwright');
  if (!existsSync(cache)) {
    return undefined;
  }
  const builds = readdirSync(cache)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const build of builds) {
    for (const arch of ['chrome-mac-arm64', 'chrome-mac', 'chrome-mac-x64']) {
      const binary = path.join(
        cache,
        build,
        arch,
        'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      );
      if (existsSync(binary)) {
        return binary;
      }
    }
  }
  return undefined;
}

/** Which Chromium to start: a found binary, else Playwright's `chromium` channel. */
export function chromiumBinary(): { executablePath: string } | { channel: 'chromium' } {
  const executablePath = findChromium();
  return executablePath === undefined ? { channel: 'chromium' } : { executablePath };
}

export async function launchHeadless(): Promise<Browser> {
  return chromium.launch({ headless: true, ...chromiumBinary() });
}

/** Where the `e2e` build goes: out of dist/, rebuilt on every run, safe to lose. */
export const E2E_OUT = path.join(import.meta.dirname, '..', 'node_modules/.cache/ubermensch/e2e');

/**
 * Builds the extension in the `e2e` mode: the only build with `<all_urls>` and the
 * `__ubermenschE2e` hook, since a headless browser cannot press an extension shortcut.
 */
export async function buildE2e(): Promise<void> {
  const { build } = await import('vite');
  await build({
    configFile: path.join(import.meta.dirname, '..', 'vite.config.ts'),
    mode: 'e2e',
    logLevel: 'warn',
    build: { outDir: E2E_OUT, emptyOutDir: true },
  });
}

/** The Chrome for Testing bundle's own defaults domain; the owner's Chrome is never touched. */
const TEST_BROWSER_DOMAIN = 'com.google.chrome.for.testing';

/**
 * Chrome on macOS ignores `--lang` and takes its UI language, and so `chrome.i18n`'s, from the
 * Cocoa `AppleLanguages` default. This sets it for the test browser's domain only and returns how
 * to put it back; elsewhere it does nothing. Chrome reads it once, at startup.
 */
function pinMacLanguage(locale: string): () => void {
  if (process.platform !== 'darwin') {
    return () => undefined;
  }
  let previous: string[] | undefined;
  try {
    previous = execFileSync('defaults', ['read', TEST_BROWSER_DOMAIN, 'AppleLanguages'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .replace(/[()",]/g, ' ')
      .split(/\s+/)
      .filter((item) => item !== '');
  } catch {
    previous = undefined;
  }
  execFileSync('defaults', ['write', TEST_BROWSER_DOMAIN, 'AppleLanguages', '-array', locale]);
  return () => {
    if (previous === undefined) {
      execFileSync('defaults', ['delete', TEST_BROWSER_DOMAIN, 'AppleLanguages']);
    } else {
      execFileSync('defaults', [
        'write',
        TEST_BROWSER_DOMAIN,
        'AppleLanguages',
        '-array',
        ...previous,
      ]);
    }
  };
}

export interface ExtensionBrowser {
  context: BrowserContext;
  worker: Worker;
}

/**
 * A headless Chromium with the e2e build loaded, in a fresh profile, at a real device scale
 * (captureVisibleTab ignores Playwright's emulated one) and in the given UI language.
 */
export async function launchWithExtension(options: {
  scale?: number;
  locale?: string;
  window?: { width: number; height: number };
  args?: string[];
  /** What Playwright turns off and a person's Chrome does: pages kept ready for Back, scrollbars. */
  backForwardCache?: boolean;
  scrollbars?: boolean;
}): Promise<ExtensionBrowser> {
  const { scale = 1, locale = 'en', window = { width: 1000, height: 700 }, args = [] } = options;
  const profile = mkdtempSync(path.join(tmpdir(), 'ubermensch-e2e-'));
  const restoreLanguage = pinMacLanguage(locale);
  const removeProfile = (): void => {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  };
  const context = await chromium
    .launchPersistentContext(profile, {
      headless: true,
      ...chromiumBinary(),
      ignoreDefaultArgs: [
        ...(options.backForwardCache === true ? ['--disable-back-forward-cache'] : []),
        ...(options.scrollbars === true ? ['--hide-scrollbars'] : []),
      ],
      viewport: null,
      env: { ...process.env, LANGUAGE: locale },
      args: [
        `--disable-extensions-except=${E2E_OUT}`,
        `--load-extension=${E2E_OUT}`,
        `--force-device-scale-factor=${scale}`,
        `--window-size=${window.width},${window.height}`,
        `--lang=${locale}`,
        ...args,
      ],
    })
    .catch((err: unknown) => {
      removeProfile();
      throw err;
    })
    .finally(restoreLanguage);
  context.on('close', removeProfile);
  try {
    // tsx names nested functions with a `__name` helper that pages do not have.
    await context.addInitScript({ content: 'window.__name = (fn) => fn;' });
    const found = context
      .serviceWorkers()
      .find((w) => w.url().endsWith('/service-worker-loader.js'));
    const worker = found ?? (await context.waitForEvent('serviceworker', { timeout: 15_000 }));
    return { context, worker };
  } catch (err) {
    await context.close();
    throw err;
  }
}

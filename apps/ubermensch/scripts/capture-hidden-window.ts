import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { chromium } from '@playwright/test';

import { chromiumBinary, E2E_OUT } from './browser';

/** What Chrome's debugging protocol answers to `Runtime.evaluate`. */
interface Evaluated {
  result: { value?: unknown };
  exceptionDetails?: { text: string; exception?: { description?: string } };
}

/** How long a question may take, a whole capture included. */
const PATIENCE_MS = 60_000;

interface Answer {
  /** Of the question; an event has none. */
  id?: number;
  result?: unknown;
  error?: { message: string };
}

/** Seconds in which a capture ends that cannot go on. */
const SOON = 5;

type Ask = (method: string, params?: object, sessionId?: string) => Promise<unknown>;

/** Looks until there is something. Asking too early may also fail: that is not there yet either. */
async function until<T>(what: string, look: () => Promise<T | undefined>): Promise<T> {
  let problem: unknown;
  for (let tries = 0; tries < 300; tries += 1) {
    const found = await look().catch((err: unknown) => {
      problem = err;
      return undefined;
    });
    if (found !== undefined) {
      return found;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${what} did not come`, { cause: problem });
}

async function connect(address: string): Promise<Ask> {
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', () => {
      reject(new Error(`no connection to ${address}`));
    });
  });
  let last = 0;
  return (method, params = {}, sessionId = undefined) =>
    new Promise((resolve, reject) => {
      last += 1;
      const id = last;
      const over = new AbortController();
      const { signal } = over;
      const giveUp = (why: string): void => {
        over.abort();
        reject(new Error(`${method}: ${why}`));
      };
      const late = setTimeout(giveUp, PATIENCE_MS, 'no answer');
      signal.addEventListener('abort', () => {
        clearTimeout(late);
      });
      socket.addEventListener(
        'message',
        ({ data }) => {
          const answer = JSON.parse(String(data)) as Answer;
          if (answer.id !== id) {
            return;
          }
          if (answer.error !== undefined) {
            giveUp(answer.error.message);
            return;
          }
          over.abort();
          resolve(answer.result);
        },
        { signal },
      );
      socket.addEventListener('close', () => giveUp('Chrome is gone'), { signal });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
}

/**
 * A headless Chrome with the e2e build and one page, without Playwright, which makes every page say
 * that it is visible. `inWorker` runs an expression in the extension's service worker.
 */
async function withPlainChrome(
  url: string,
  run: (inWorker: (expression: string) => Promise<unknown>) => Promise<void>,
): Promise<void> {
  const profile = mkdtempSync(path.join(tmpdir(), 'ubermensch-e2e-'));
  const binary = chromiumBinary();
  const chrome = spawn(
    'executablePath' in binary ? binary.executablePath : chromium.executablePath(),
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      `--disable-extensions-except=${E2E_OUT}`,
      `--load-extension=${E2E_OUT}`,
      '--window-size=1000,700',
      '--no-first-run',
      '--use-mock-keychain',
      '--password-store=basic',
      url,
    ],
    { stdio: 'ignore' },
  );
  const ended = new Promise((resolve) => chrome.once('exit', resolve));
  try {
    const address = await until('the address of Chrome', async () => {
      const [port, route] = (
        await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')
      ).split('\n');
      return route === undefined ? undefined : `ws://127.0.0.1:${port}${route}`;
    });
    const ask = await connect(address);
    const targetId = await until('the worker of the extension', async () => {
      const { targetInfos } = (await ask('Target.getTargets')) as {
        targetInfos: { targetId: string; type: string; url: string }[];
      };
      return targetInfos.find(
        (target) =>
          target.type === 'service_worker' && target.url.endsWith('/service-worker-loader.js'),
      )?.targetId;
    });
    const { sessionId } = (await ask('Target.attachToTarget', { targetId, flatten: true })) as {
      sessionId: string;
    };
    await run(async (expression) => {
      const { result, exceptionDetails } = (await ask(
        'Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true },
        sessionId,
      )) as Evaluated;
      if (exceptionDetails !== undefined) {
        throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      }
      return result.value;
    });
    await ask('Browser.close').catch(() => undefined);
  } finally {
    chrome.kill();
    await ended;
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * A capture of a page that goes out of sight half way: its window is minimized, or another tab
 * comes in front. Chrome draws nothing of a page that is not to be seen, so every screen after that
 * would be the last one again: the capture has to stop, soon and with its reason where the person
 * is now, and to work again once the page is back.
 */
export async function checkHiddenWindow(
  url: string,
  height: number,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  await withPlainChrome(url, async (inWorker) => {
    const page = await until('the page', () =>
      inWorker(`chrome.tabs.query({ url: ${JSON.stringify(url)}, status: 'complete' })
        .then(([tab]) => tab && { id: tab.id, windowId: tab.windowId })`),
    );
    const { id, windowId } = page as { id: number; windowId: number };
    const inPage = (expression: string): Promise<unknown> =>
      inWorker(`chrome.scripting.executeScript({
        target: { tabId: ${id} },
        func: () => ${expression},
      }).then(([answer]) => answer.result)`);
    /** `icons`: what the icon says on this tab, and on the one in front by then. */
    const captured = (): Promise<unknown> =>
      inWorker(`__ubermenschE2e.capture(${id}).then(async () => {
        const [front] = await chrome.tabs.query({ active: true, windowId: ${windowId} });
        return {
          icons: await Promise.all([${id}, front.id].map(async (tabId) => [
            await chrome.action.getBadgeText({ tabId }),
            await chrome.action.getTitle({ tabId }),
          ].join(' '))),
          wanted: chrome.i18n.getMessage('captureErrorInterrupted'),
          previews: (await chrome.tabs.query({ url: chrome.runtime.getURL('capture.html') })).length,
          rows: globalThis.__ubermenschE2eLast?.heights.reduce((sum, rows) => sum + rows, 0) ?? 0,
        };
      })`);

    for (const { name, hide, show } of [
      {
        name: 'the window minimized',
        hide: `chrome.windows.update(${windowId}, { state: 'minimized' })`,
        show: `chrome.windows.update(${windowId}, { state: 'normal', focused: true })`,
      },
      {
        name: 'another tab in front',
        hide: `chrome.tabs.create({ url: 'about:blank', windowId: ${windowId} })`,
        show: `chrome.tabs.update(${id}, { active: true })`,
      },
    ]) {
      let seconds = Infinity;
      // A busy computer serves pages out of sight last, so the soonest of three counts.
      for (let tries = 1; tries <= 3 && seconds >= SOON; tries += 1) {
        const stopped = captured();
        await until('the second screen', async () =>
          (await inPage('scrollY > 0')) === true ? true : undefined,
        );
        const started = Date.now();
        await inWorker(hide);
        const seen = await inPage('document.visibilityState');
        const { icons, wanted, previews } = (await stopped) as {
          icons: string[];
          wanted: string;
          previews: number;
        };
        seconds = (Date.now() - started) / 1000;
        check(
          `${name}: no image, and the reason on the icon`,
          seen === 'hidden' &&
            icons.every((icon) => icon.startsWith('!') && icon.includes(wanted)) &&
            previews === 0,
          JSON.stringify({ seen, icons, previews }),
        );
        const left = await inPage(
          `document.querySelectorAll('[style*="important"], [data-ubermensch-part]').length`,
        );
        check(`${name}: the page is as it was`, left === 0, `${String(left)} left`);
        await inWorker(show);
        await until('the page in sight', async () =>
          (await inPage('document.visibilityState')) === 'visible' ? true : undefined,
        );
      }
      check(`${name}: the capture ends soon`, seconds < SOON, `after ${seconds} s`);
    }

    const again = (await captured()) as { icons: string[]; previews: number; rows: number };
    check(
      'the page in sight again: the whole of it',
      again.icons[0]?.startsWith('!') === false && again.previews === 1 && again.rows === height,
      JSON.stringify(again),
    );
  });
}

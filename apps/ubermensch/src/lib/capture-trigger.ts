import { CAPTURE_COMMAND } from '@/constants';
import { clearCaptureBadge, showCaptureFailure } from '@/lib/capture-badge';
import { CaptureError } from '@/lib/capture-run';
import { captureBlockReason } from '@/lib/capture-url';
import { captureFullPage } from '@/lib/full-page-capture';
import { t } from '@/lib/i18n';
import type { CaptureFailure } from '@/types';

let capturing = false;

/** In the session storage while a capture runs: the tab it runs in. */
const RUNNING_KEY = 'capturing';

let ending: Promise<void> | undefined;

/**
 * For a worker that has just started: no capture runs in it yet, so one that is noted was cut short
 * with the worker before, and its progress would stay on the icon.
 */
export function endInterruptedCapture(): Promise<void> {
  ending = (async () => {
    const { [RUNNING_KEY]: tabId } = await chrome.storage.session.get(RUNNING_KEY);
    if (typeof tabId === 'number') {
      await chrome.storage.session.remove(RUNNING_KEY);
      await fail(tabId, 'failed', 'the worker was stopped');
    }
  })();
  return ending;
}

/**
 * The command and the icon menu item both land here. A second trigger while a capture runs is
 * ignored; a page Chrome keeps closed is refused before anything runs in it; every failure ends
 * as the `!` badge with its reason as the icon's tooltip, and in the console.
 */
export async function triggerCapture(tab: chrome.tabs.Tab | undefined): Promise<void> {
  const tabId = tab?.id;
  if (capturing || tab === undefined || tabId === undefined) {
    return;
  }
  capturing = true;
  try {
    await ending?.catch(() => undefined); // or it would take this capture for the one before
    if (tab.incognito) {
      // The extension runs in incognito in Chrome's default "spanning" mode: the preview of an
      // incognito page would open, and stay, among the tabs of the normal profile.
      await fail(tabId, 'incognito', 'refused in incognito');
      return;
    }
    if (tab.url === undefined) {
      // The command or menu event normally carries the url, since `activeTab` is granted before
      // it is sent. Without it nothing can be decided here: Chrome itself refuses the script on a
      // page closed to extensions, which ends as the same "restricted" reason.
      console.warn('Übermensch: the triggering tab came without its url; trying the page itself');
    } else {
      const fileAccess = await chrome.extension.isAllowedFileSchemeAccess().catch(() => false);
      const blocked = captureBlockReason(tab.url, fileAccess);
      if (blocked !== undefined) {
        await fail(tabId, blocked, 'refused before capturing');
        return;
      }
    }
    await chrome.storage.session.set({ [RUNNING_KEY]: tabId }).catch(() => undefined);
    await captureFullPage(tab);
    await clearCaptureBadge(tabId).catch(() => undefined);
  } catch (err) {
    await fail(tabId, err instanceof CaptureError ? err.reason : 'failed', err);
  } finally {
    await chrome.storage.session.remove(RUNNING_KEY).catch(() => undefined);
    capturing = false;
  }
}

async function fail(tabId: number, reason: CaptureFailure, detail: unknown): Promise<void> {
  console.error(
    `Übermensch: full-page capture failed (${reason})`,
    detail instanceof Error ? detail.message : detail,
  );
  const tabIds = [tabId];
  if (reason === 'interrupted') {
    // As a rule because the person is on another tab by now: they are told there, too.
    const [front] = await chrome.tabs
      .query({ active: true, lastFocusedWindow: true })
      .catch(() => []);
    if (front?.id !== undefined && front.id !== tabId) {
      tabIds.push(front.id);
    }
  }
  // The tab may have closed meanwhile; there is no icon state left to set then.
  await Promise.all(tabIds.map((id) => showCaptureFailure(id, reason).catch(() => undefined)));
}

/** "Capture full page" on the icon's right-click menu, made again in the current language. */
export async function registerCaptureMenu(): Promise<void> {
  // The callback form: the promise form is Chrome 123+, above this extension's floor (111).
  await new Promise<void>((resolve) => {
    chrome.contextMenus.removeAll(() => {
      resolve();
    });
  });
  chrome.contextMenus.create({
    id: CAPTURE_COMMAND,
    title: t('cmdCaptureFullPage'),
    contexts: ['action'],
  });
}

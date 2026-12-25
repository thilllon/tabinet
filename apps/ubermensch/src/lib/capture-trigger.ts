import { CAPTURE_COMMAND, POLICY } from '@/constants';
import { clearCaptureBadge, showCaptureFailure } from '@/lib/capture-badge';
import { CaptureError } from '@/lib/capture-run';
import { sweepCaptures } from '@/lib/capture-store';
import { captureBlockReason } from '@/lib/capture-url';
import { captureFullPage } from '@/lib/full-page-capture';
import { t } from '@/lib/i18n';
import type { CaptureFailure } from '@/types';

let capturing = false;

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
  // A capture its preview never took (Chrome closed first, say) goes now, once it is old enough
  // that no preview can still be opening it.
  await sweepCaptures(Date.now() - POLICY.capture.keepMs).catch((err: unknown) => {
    console.error('Übermensch: sweeping old captures failed', err);
  });
  try {
    if (tab.incognito) {
      // The extension runs in incognito in Chrome's default "spanning" mode, which shares this
      // profile's IndexedDB: a capture would write an incognito page to disk in the normal profile.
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
    await captureFullPage(tab);
    await clearCaptureBadge(tabId).catch(() => undefined);
  } catch (err) {
    await fail(tabId, err instanceof CaptureError ? err.reason : 'failed', err);
  } finally {
    capturing = false;
  }
}

async function fail(tabId: number, reason: CaptureFailure, detail: unknown): Promise<void> {
  console.error(
    `Übermensch: full-page capture failed (${reason})`,
    detail instanceof Error ? detail.message : detail,
  );
  // The tab may have closed meanwhile; there is no icon state left to set then.
  await showCaptureFailure(tabId, reason).catch(() => undefined);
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

/**
 * Deletes every stored capture. Run when Chrome starts and when the extension is installed or
 * updated: no capture is running then, and a preview restored with its tab finds it gone.
 */
export async function sweepAllCaptures(): Promise<void> {
  await sweepCaptures(Number.POSITIVE_INFINITY);
}

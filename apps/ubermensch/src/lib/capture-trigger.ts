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
  try {
    const fileAccess = await chrome.extension.isAllowedFileSchemeAccess().catch(() => false);
    const blocked = captureBlockReason(tab.url, fileAccess);
    if (blocked !== undefined) {
      await fail(tabId, blocked, 'refused before capturing');
      return;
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
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: CAPTURE_COMMAND,
    title: t('cmdCaptureFullPage'),
    contexts: ['action'],
  });
}

/** Deletes the captures a preview tab did not delete itself (Chrome crashed, say). */
export async function sweepOldCaptures(now: number): Promise<void> {
  await sweepCaptures(now - POLICY.capture.keepMs);
}

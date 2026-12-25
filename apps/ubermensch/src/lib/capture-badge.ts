import { POLICY } from '@/constants';
import { type MessageKey, t } from '@/lib/i18n';
import type { CaptureFailure } from '@/types';

/**
 * What the toolbar icon says about a capture. There is no popup, so the icon is the one place to
 * say it: the badge shows progress, or `!` for a few seconds, and the icon's tooltip the reason.
 * Every value is set for the captured tab only, so other tabs keep their own, and Chrome clears
 * them when that tab navigates.
 */

const FAILURE_KEYS: Record<CaptureFailure, MessageKey> = {
  restricted: 'captureErrorRestricted',
  'file-access': 'captureErrorFileAccess',
  incognito: 'captureErrorIncognito',
  pdf: 'captureErrorPdf',
  zoomed: 'captureErrorZoomed',
  interrupted: 'captureErrorInterrupted',
  failed: 'captureErrorFailed',
};

/** The explanation of a failure, in the UI language. */
export function failureMessage(reason: CaptureFailure): string {
  return t(FAILURE_KEYS[reason]);
}

/** The badge text while capturing: how far along, in percent. */
export function progressBadge(done: number, total: number): string {
  const percent = total <= 0 ? 0 : Math.min(99, Math.floor((done / total) * 100));
  return `${percent}%`;
}

const timers = new Map<number, ReturnType<typeof setTimeout>>();

function cancelTimer(tabId: number): void {
  const timer = timers.get(tabId);
  if (timer !== undefined) {
    clearTimeout(timer);
    timers.delete(tabId);
  }
}

/** Badge and tooltip back to the extension's own. */
export async function clearCaptureBadge(tabId: number): Promise<void> {
  cancelTimer(tabId);
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text: '' }),
    chrome.action.setTitle({ tabId, title: t('actionTitle') }),
  ]);
}

export async function showCaptureProgress(
  tabId: number,
  done: number,
  total: number,
): Promise<void> {
  cancelTimer(tabId);
  await Promise.all([
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#2563eb' }),
    chrome.action.setBadgeText({ tabId, text: progressBadge(done, total) }),
    chrome.action.setTitle({ tabId, title: t('captureProgressTitle', progressBadge(done, total)) }),
  ]);
}

/** `!` and the reason as the tooltip, for `POLICY.capture.errorBadgeMs`. */
export async function showCaptureFailure(tabId: number, reason: CaptureFailure): Promise<void> {
  cancelTimer(tabId);
  await Promise.all([
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#dc2626' }),
    chrome.action.setBadgeText({ tabId, text: '!' }),
    chrome.action.setTitle({ tabId, title: t('captureErrorTitle', failureMessage(reason)) }),
  ]);
  timers.set(
    tabId,
    setTimeout(() => {
      timers.delete(tabId);
      // The tab may be gone by then; there is nothing left to clear.
      void clearCaptureBadge(tabId).catch(() => undefined);
    }, POLICY.capture.errorBadgeMs),
  );
}

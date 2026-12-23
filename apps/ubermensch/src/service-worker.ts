import { CAPTURE_COMMAND } from '@/constants';
import { registerCaptureMenu, sweepAllCaptures, triggerCapture } from '@/lib/capture-trigger';
import { injectIntoOpenDocs, syncContentScript, touchesDocsAccess } from '@/lib/docs-access';
import { isOwnContentScript, isPathRequest, type PathRequest } from '@/lib/messages';
import { answerPath, type ServiceDeps, signInAndAnswer } from '@/lib/path-service';
import type { PathAnswer } from '@/types';

import contentScriptFile from './content-script.ts?iife';

/*
 * The service worker: event wiring only, every listener registered synchronously at module top
 * level. The work is in src/lib/. It answers the content script's questions (Drive is called from
 * here, never from the page), keeps the content script registered exactly while docs.google.com
 * access is granted, opens the options page on an icon click, and takes a full-page screenshot
 * from the `capture-full-page` command or the icon's menu item.
 */

const deps: ServiceDeps = {
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
};

/** Answers one request from the content script. Never throws: a failure is an `error` answer. */
export async function handleRequest(request: PathRequest): Promise<PathAnswer> {
  try {
    return request.type === 'ubermensch:sign-in'
      ? await signInAndAnswer(request.doc, request.account, deps)
      : await answerPath(request.doc, request.account, deps);
  } catch (err) {
    console.error('Übermensch: path request failed', err instanceof Error ? err.name : err);
    return { state: 'error', reason: 'unknown' };
  }
}

async function resync(inject: boolean): Promise<void> {
  try {
    const state = await syncContentScript(contentScriptFile);
    if (inject && state === 'registered') {
      await injectIntoOpenDocs(contentScriptFile);
    }
  } catch (err) {
    console.error('Übermensch: content script registration failed', err);
  }
}

/** The icon menu and the sweep of captures no preview took; failures are only logged. */
async function setUpCapture(): Promise<void> {
  await registerCaptureMenu().catch((err: unknown) => {
    console.error('Übermensch: menu registration failed', err);
  });
  await sweepAllCaptures().catch((err: unknown) => {
    console.error('Übermensch: sweeping old captures failed', err);
  });
}

chrome.runtime.onInstalled.addListener(() => {
  void resync(false);
  void setUpCapture();
});

chrome.runtime.onStartup.addListener(() => {
  void resync(false);
  // Menus keep the language they were made in; making them again follows a new Chrome language.
  void setUpCapture();
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === CAPTURE_COMMAND) {
    void triggerCapture(tab);
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === CAPTURE_COMMAND) {
    void triggerCapture(tab);
  }
});

chrome.permissions.onAdded.addListener((permissions) => {
  if (touchesDocsAccess(permissions)) {
    void resync(true);
  }
});

chrome.permissions.onRemoved.addListener((permissions) => {
  if (touchesDocsAccess(permissions)) {
    void resync(false);
  }
});

chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!isPathRequest(message) || !isOwnContentScript(sender, chrome.runtime.id)) {
    return false;
  }
  void handleRequest(message).then(sendResponse);
  return true; // the answer comes asynchronously
});

// The headless real-Chrome check (scripts/qa-capture.ts) triggers a capture without a key press.
// Only a `vite build --mode e2e` build has this: Vite inlines MODE, so every other build drops it.
if (import.meta.env.MODE === 'e2e') {
  Reflect.set(globalThis, '__ubermenschE2e', {
    capture: async (tabId: number) => {
      await triggerCapture(await chrome.tabs.get(tabId));
    },
    // The tab as an activeTab-only event may hand it over: no url, no title.
    captureBare: async (tabId: number) => {
      const { id, index, windowId, active } = await chrome.tabs.get(tabId);
      await triggerCapture({ id, index, windowId, active } as chrome.tabs.Tab);
    },
  });
}

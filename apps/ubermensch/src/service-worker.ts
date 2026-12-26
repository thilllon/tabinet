import { CAPTURE_COMMAND } from '@/constants';
import { handOverCapture } from '@/lib/capture-store';
import { endInterruptedCapture, registerCaptureMenu, triggerCapture } from '@/lib/capture-trigger';
import {
  hasDocsAccess,
  injectIntoOpenDocs,
  stopInOpenTabs,
  syncContentScript,
  touchesDocsAccess,
} from '@/lib/docs-access';
import {
  isCaptureRequest,
  isOwnContentScript,
  isOwnPreview,
  isPathRequest,
  type PathRequest,
  STOP_MESSAGE,
  type StopMessage,
} from '@/lib/messages';
import { answerPath, type ServiceDeps, signInAndAnswer } from '@/lib/path-service';
import type { PathAnswer } from '@/types';

import contentScriptFile from './content-script.ts?iife';

/*
 * The service worker: event wiring only, every listener registered synchronously at module top
 * level. The work is in src/lib/. It answers the content script's questions (Drive is called from
 * here, never from the page), keeps the content script registered, and running in open tabs,
 * exactly while docs.google.com access is granted, opens the options page on an icon click, and
 * takes a full-page screenshot from the `capture-full-page` command or the icon's menu item.
 */

async function requireDocsAccess(): Promise<void> {
  if (!(await hasDocsAccess())) {
    throw new Error('access to Google Docs is off');
  }
}

const deps: ServiceDeps = {
  // Access may go while a path is read or Google's window is open: from then on nothing more is
  // asked, and an answer already on its way is not used.
  fetch: async (input, init) => {
    await requireDocsAccess();
    const response = await fetch(input, init);
    await requireDocsAccess();
    return response;
  },
  now: () => Date.now(),
};

/** Answers one request from the content script. Never throws: a failure is an `error` answer. */
export async function handleRequest(request: PathRequest): Promise<PathAnswer | StopMessage> {
  try {
    if (!(await hasDocsAccess())) {
      return STOP_MESSAGE; // a copy that has not heard yet: no sign-in and no Drive for it either
    }
    return request.type === 'ubermensch:sign-in'
      ? await signInAndAnswer(request.doc, request.account, deps)
      : await answerPath(request.doc, request.account, deps);
  } catch (err) {
    console.error('Übermensch: path request failed', err instanceof Error ? err.name : err);
    return { state: 'error', reason: 'unknown' };
  }
}

/** What an event asks of the Docs tabs that are open already. */
type InOpenTabs = 'start' | 'stop' | 'nothing';

function reportFailure(err: unknown): void {
  console.error('Übermensch: content script registration failed', err);
}

async function matchAccess(inOpenTabs: InOpenTabs): Promise<void> {
  const state = await syncContentScript(contentScriptFile).catch(reportFailure);
  if (inOpenTabs === 'start' && state === 'registered') {
    // Not waited for: a frozen tab takes the script only when it is next looked at.
    injectIntoOpenDocs(contentScriptFile).catch(reportFailure);
  } else if (inOpenTabs === 'stop' && !(await hasDocsAccess())) {
    await stopInOpenTabs();
  }
}

let matching: Promise<void> = Promise.resolve();

/**
 * One event after the other, each with a look of its own at the access: side by side, switching it
 * off could finish after switching it on again, and leave the script out with the access there.
 */
function resync(inOpenTabs: InOpenTabs): void {
  matching = matching.then(() => matchAccess(inOpenTabs)).catch(reportFailure);
}

function setUpCaptureMenu(): void {
  registerCaptureMenu().catch((err: unknown) => {
    console.error('Übermensch: menu registration failed', err);
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  // The copies in open Docs tabs lost their extension with the update: put new ones in.
  resync(details.reason === 'update' ? 'start' : 'nothing');
  setUpCaptureMenu();
});

chrome.runtime.onStartup.addListener(() => {
  resync('nothing');
  // Menus keep the language they were made in; making them again follows a new Chrome language.
  setUpCaptureMenu();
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
    resync('start');
  }
});

chrome.permissions.onRemoved.addListener((permissions) => {
  if (touchesDocsAccess(permissions)) {
    resync('stop');
  }
});

chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (isCaptureRequest(message)) {
    sendResponse(isOwnPreview(sender, chrome.runtime.id) && handOverCapture(message.id));
    return false;
  }
  if (!isPathRequest(message) || !isOwnContentScript(sender, chrome.runtime.id)) {
    return false;
  }
  void handleRequest(message).then(sendResponse);
  return true; // the answer comes asynchronously
});

endInterruptedCapture().catch((err: unknown) => {
  console.error('Übermensch: clearing the progress of a stopped capture failed', err);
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

import {
  hasDocsAccess,
  injectIntoOpenDocs,
  stopInOpenTabs,
  syncContentScript,
  touchesDocsAccess,
} from '@/lib/docs-access';
import {
  isOwnContentScript,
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
 * exactly while docs.google.com access is granted, and opens the options page on an icon click.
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

chrome.runtime.onInstalled.addListener((details) => {
  // The copies in open Docs tabs lost their extension with the update: put new ones in.
  void resync(details.reason === 'update');
});

chrome.runtime.onStartup.addListener(() => {
  void resync(false);
});

chrome.permissions.onAdded.addListener((permissions) => {
  if (touchesDocsAccess(permissions)) {
    void resync(true);
  }
});

chrome.permissions.onRemoved.addListener((permissions) => {
  if (touchesDocsAccess(permissions)) {
    void resync(false);
    void stopInOpenTabs();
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

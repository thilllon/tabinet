/**
 * The content script on Docs, Sheets and Slides (registered only once docs.google.com access is
 * granted, see src/lib/docs-access.ts). It adds one element after the title and asks the worker
 * where the file lives, again whenever the person comes back to the page; it never signs in by
 * itself, only from a click on its own button. Built as a self-contained IIFE (`?iife` import in
 * the worker), so it imports nothing at run time.
 */
import { findAccountEmail, findMountAnchor } from '@/lib/docs-dom';
import { parseDocUrl } from '@/lib/docs-url';
import { isPathAnswer, isStopMessage, type PathRequest } from '@/lib/messages';
import { loadingView, pathView, type PathView } from '@/lib/path-format';
import { createHost, HOST_ATTRIBUTE, renderView } from '@/lib/path-mount';
import type { DocRef, PathAnswer } from '@/types';

const RUNNING_FLAG = '__ubermenschDrivePath';
/** How long DOM changes are let settle before the mount is checked again. */
const SETTLE_MS = 250;

/**
 * Whether the extension is still there. An update, a reload or its removal leaves this copy running
 * in the page without one, and from then on reading a message or sending one throws.
 */
function isConnected(): boolean {
  return chrome.runtime?.id !== undefined;
}

function start(): void {
  // What such a copy left behind: it ran in a world of its own, so its flag is not seen here.
  document.querySelectorAll(`[${HOST_ATTRIBUTE}]`).forEach((left) => {
    left.remove();
  });
  const { host, root } = createHost(document);
  let current: DocRef | undefined;
  /** The account's address when the page was last asked for; Google may draw its button later. */
  let email: string | undefined;
  let request = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let stale = false;
  let view: PathView = loadingView();
  const listening = new AbortController();

  const draw = (next: PathView): void => {
    view = next;
    renderView(root, view, (action) => {
      void load(action === 'sign-in');
    });
  };

  const ask = async (doc: DocRef, interactive: boolean): Promise<PathAnswer | undefined> => {
    email = findAccountEmail(document);
    const message: PathRequest = {
      type: interactive ? 'ubermensch:sign-in' : 'ubermensch:get-path',
      doc,
      account: { index: doc.accountIndex, email },
    };
    try {
      const answer: unknown = await chrome.runtime.sendMessage(message);
      if (isStopMessage(answer)) {
        stop();
        return undefined;
      }
      return isPathAnswer(answer) ? answer : { state: 'error', reason: 'unknown' };
    } catch {
      // The extension was reloaded or removed under this page: take our element away and stop.
      stop();
      return undefined;
    }
  };

  /** `again`: the page shows an answer already, and it stays until the new one is here. */
  const load = async (interactive: boolean, again = false): Promise<void> => {
    if (!isConnected()) {
      stop();
      return;
    }
    const doc = current;
    if (doc === undefined) {
      return;
    }
    request += 1;
    const mine = request;
    const unknownAccount = email === undefined;
    if (!again) {
      draw(loadingView());
    }
    const answer = await ask(doc, interactive);
    if (answer === undefined || mine !== request || stopped) {
      return;
    }
    schedule(); // the account button may have come meanwhile
    // A sign-in that ran out takes no path away; one that may be another account's does go.
    if (again && answer.state !== 'ready' && !(unknownAccount && email !== undefined)) {
      return;
    }
    const next = pathView(answer, doc);
    // The same path once more: leave its links alone, one may have the focus or the mouse on it.
    if (JSON.stringify(next) !== JSON.stringify(view)) {
      draw(next);
    }
  };

  /** The person is back at the page, and may have moved the file in between. */
  const onReturn = (): void => {
    if (document.visibilityState === 'visible') {
      stale = true;
      schedule();
    }
  };

  /**
   * Docs keeps the caret in a frame of its own, and coming back to it fires `focus` on that frame's
   * window only.
   */
  const followFrame = (): void => {
    const frame = document.activeElement;
    if (frame instanceof HTMLIFrameElement) {
      try {
        frame.contentWindow?.addEventListener('focus', onReturn, { signal: listening.signal });
      } catch {
        // A frame of another site, such as a dialog, cannot be listened to.
      }
    }
  };

  const check = (): void => {
    timer = undefined;
    if (stopped) {
      return;
    }
    if (!isConnected()) {
      stop();
      return;
    }
    const doc = parseDocUrl(location.href);
    if (doc === undefined) {
      host.remove();
      return;
    }
    if (
      current === undefined ||
      doc.fileId !== current.fileId ||
      doc.accountIndex !== current.accountIndex
    ) {
      current = doc;
      void load(false);
    } else if (
      // While loading, an answer is on its way already, a sign-in's too: asking would drop it.
      view.kind !== 'loading' &&
      (stale || (email === undefined && findAccountEmail(document) !== undefined))
    ) {
      void load(false, true);
    }
    stale = false;
    followFrame();
    const anchor = findMountAnchor(document);
    if (anchor === undefined) {
      return; // Google changed its title bar: show nothing rather than guess.
    }
    if (host.parentElement !== anchor) {
      anchor.append(host);
    }
  };

  const schedule = (): void => {
    if (timer === undefined && !stopped) {
      timer = setTimeout(check, SETTLE_MS);
    }
  };

  const observer = new MutationObserver(schedule);

  const onMessage = (message: unknown): void => {
    if (isStopMessage(message)) {
      stop();
    }
  };

  function stop(): void {
    stopped = true;
    observer.disconnect();
    listening.abort();
    chrome.runtime?.onMessage?.removeListener(onMessage);
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    host.remove();
    // Access may come back while this page stays open: let a new copy in.
    Reflect.deleteProperty(window, RUNNING_FLAG);
  }

  draw(view);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  const { signal } = listening;
  window.addEventListener('popstate', schedule, { signal });
  document.addEventListener('visibilitychange', onReturn, { signal });
  window.addEventListener('focus', onReturn, { signal });
  window.addEventListener('blur', schedule, { signal }); // the caret may have gone into a frame
  chrome.runtime.onMessage.addListener(onMessage);
  check();
}

// Injected again into a tab that already runs it (access granted while the tab was open, then
// the page's own registration): one copy is enough.
if (Reflect.get(window, RUNNING_FLAG) !== true) {
  Reflect.set(window, RUNNING_FLAG, true);
  try {
    start();
  } catch (err) {
    // Never break the page: a failure here only means no path is shown.
    console.warn('Übermensch: the folder path could not start', err);
  }
}

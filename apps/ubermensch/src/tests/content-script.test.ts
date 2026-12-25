import { beforeEach, describe, expect, it, vi } from 'vitest';

import { isPathRequest, STOP_MESSAGE } from '@/lib/messages';
import type { PathAnswer } from '@/types';

import { installPageFake, type PageFake } from './page-fake';
import { getChromeFake } from './setup';

const DOC_A = 'https://docs.google.com/document/d/docA-1234567890/edit';
const DOC_B = 'https://docs.google.com/document/d/docB-1234567890/edit';

/** Longer than the script waits for the page to settle. */
const SETTLED_MS = 300;

function folder(name: string): PathAnswer {
  return {
    state: 'ready',
    path: { kind: 'path', partial: false, segments: [{ id: name, name, kind: 'folder' }] },
  };
}

/** Puts a copy of the script into the page, as Chrome does on a load or an injection. */
async function inject(): Promise<void> {
  vi.resetModules();
  await import('@/content-script');
  await settle();
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(SETTLED_MS);
}

interface Question {
  answer(answer: PathAnswer): void;
  /** The worker ended before it answered, or the extension went away. */
  lose(): void;
  /** Access was off when the worker looked. */
  stop(): void;
}

/** From now on the worker leaves every question open; the list has them in the order asked. */
function leaveOpen(): Question[] {
  const open: Question[] = [];
  getChromeFake().state.answer = () =>
    new Promise((resolve, reject) => {
      open.push({
        answer: resolve,
        lose: () => {
          reject(new Error('The message channel closed before a response was received.'));
        },
        stop: () => {
          resolve(STOP_MESSAGE);
        },
      });
    });
  return open;
}

describe('the content script', () => {
  let page: PageFake;

  beforeEach(() => {
    vi.useFakeTimers();
    page = installPageFake(DOC_A);
    return () => {
      vi.useRealTimers();
    };
  });

  it('shows the path of the open file, once, however often it is injected', async () => {
    const { state } = getChromeFake();
    state.answer = () => folder('Projects');
    await inject();
    await inject();
    expect(page.labels()).toEqual(['Projects']);
    expect(state.asked).toHaveLength(1);
  });

  it('never shows the folder of a file the person has left, however late its answer', async () => {
    const open = leaveOpen();
    await inject();
    page.goTo(DOC_B);
    await settle();
    expect(open).toHaveLength(2);
    open[1]?.answer(folder("B's folder"));
    open[0]?.answer(folder("A's folder"));
    await settle();
    expect(page.labels()).toEqual(["B's folder"]);
  });

  it('lets a click ask at once, also while a question is open', async () => {
    const { state } = getChromeFake();
    state.answer = () => ({ state: 'needs-sign-in' });
    await inject();
    const open = leaveOpen();
    page.focused();
    await settle();
    page.click();
    expect(open).toHaveLength(2);
    open[1]?.answer(folder('Projects'));
    await settle();
    expect(page.labels()).toEqual(['Projects']);
  });

  it('keeps out from under the buttons that Google lays over the end of the title row', async () => {
    const open = leaveOpen();
    await inject();
    page.layOut({ label: [116, 512], buttons: [300, 900] }); // as wide as the path to come
    open[0]?.answer(folder('Projects'));
    await vi.advanceTimersByTimeAsync(0);
    expect(page.place()).toEqual([116, 300]);
    page.resized({ label: [116, 468], buttons: [260, 800] });
    await settle();
    expect(page.place()).toEqual([116, 260]);
    page.resized({ label: [320, 800], buttons: [1038, 1600] });
    await settle();
    expect(page.place()).toEqual([320, 800]);
  });

  describe('when the person comes back to an open tab', () => {
    beforeEach(async () => {
      const { state } = getChromeFake();
      state.answer = () => folder('Projects');
      await inject();
      state.answer = () => folder('Finance');
    });

    it('shows where the file is now, once the tab is visible again', async () => {
      page.hidden();
      await settle();
      expect(page.labels()).toEqual(['Projects']);
      page.shown();
      await settle();
      expect(page.labels()).toEqual(['Finance']);
    });

    it('asks once for each return, whatever else changes in the page', async () => {
      page.shown();
      page.focused();
      await settle();
      page.goTo(DOC_A); // the page changes, the file does not
      await settle();
      expect(getChromeFake().state.asked).toHaveLength(2); // one on load, one for the return
    });

    it('asks again when the page gets the focus without ever being hidden', async () => {
      page.focused();
      await settle();
      expect(page.labels()).toEqual(['Finance']);
    });

    it("asks again when the caret returns to the editor's own frame", async () => {
      const editor = page.enterFrame(true);
      await settle();
      page.enterFrame(false); // a dialog of another site, which cannot be listened to
      await settle();
      expect(page.labels()).toEqual(['Projects']);
      editor.focused();
      await settle();
      expect(page.labels()).toEqual(['Finance']);
    });

    it('keeps the path until the new one is there', async () => {
      const { state } = getChromeFake();
      let answerNow = (_answer: PathAnswer): void => undefined;
      state.answer = () =>
        new Promise((resolve) => {
          answerNow = resolve;
        });
      page.focused();
      await settle();
      expect(state.asked).toHaveLength(2);
      expect(page.labels()).toEqual(['Projects']);
      answerNow(folder('Finance'));
      await settle();
      expect(page.labels()).toEqual(['Finance']);
    });

    it('asks one question at a time, and one more for all returns meanwhile', async () => {
      const { state } = getChromeFake();
      const open = leaveOpen();
      for (let i = 0; i < 20; i += 1) {
        page.focused();
        await settle();
      }
      expect(open).toHaveLength(1);
      state.answer = () => folder('Finance');
      open[0]?.answer(folder('Projects'));
      await settle();
      expect(page.labels()).toEqual(['Finance']);
      expect(state.asked).toHaveLength(3); // on load, for the first return, for the others
    });

    it('keeps the path when Drive has no other to give', async () => {
      const { state } = getChromeFake();
      const others: PathAnswer[] = [
        { state: 'needs-sign-in' },
        { state: 'error', reason: 'network' },
      ];
      for (const answer of others) {
        state.answer = () => answer;
        page.focused();
        await settle();
        expect(page.labels()).toEqual(['Projects']);
      }
      expect(state.asked).toHaveLength(3);
    });

    it('leaves the links alone while the path is the same', async () => {
      const link = page.drawn();
      getChromeFake().state.answer = () => folder('Projects');
      page.focused();
      await settle();
      expect(getChromeFake().state.asked).toHaveLength(2);
      expect(page.drawn()).toBe(link);
    });
  });

  describe("when Google's account button is drawn after the path was asked for", () => {
    /** Kim signed in for this account number; the page is Lee's. */
    const byAddress = (message: unknown): PathAnswer =>
      isPathRequest(message) && message.account.email === 'lee@example.com'
        ? { state: 'needs-sign-in' }
        : folder("Kim's folder");

    it('asks again for its account', async () => {
      const { state } = getChromeFake();
      state.answer = byAddress;
      await inject();
      expect(page.labels()).toEqual(["Kim's folder"]);
      page.signedInAs('lee@example.com');
      await settle();
      expect(page.labels()).toEqual(['Show folder']);
      page.goTo(DOC_A);
      await settle();
      expect(state.asked).toHaveLength(2);
    });

    it('asks again also when it came while the path was read', async () => {
      const { state } = getChromeFake();
      let answerNow = (_answer: PathAnswer): void => undefined;
      state.answer = () =>
        new Promise((resolve) => {
          answerNow = resolve;
        });
      await inject();
      page.signedInAs('lee@example.com');
      await settle();
      state.answer = byAddress;
      answerNow(folder("Kim's folder"));
      await settle();
      expect(page.labels()).toEqual(['Show folder']);
    });

    it('takes the other path away also when a return falls into that question', async () => {
      const { state } = getChromeFake();
      state.answer = byAddress;
      await inject();
      const open = leaveOpen();
      page.signedInAs('lee@example.com');
      await settle();
      page.focused();
      await settle();
      state.answer = byAddress;
      open.forEach((question) => {
        question.answer({ state: 'needs-sign-in' });
      });
      await settle();
      expect(page.labels()).toEqual(['Show folder']);
    });

    it('takes it away also when that question was lost with the page left meanwhile', async () => {
      const { state } = getChromeFake();
      state.answer = byAddress;
      await inject();
      leaveOpen();
      page.signedInAs('lee@example.com');
      await settle();
      state.answer = byAddress;
      page.backFromCache();
      await settle();
      expect(page.labels()).toEqual(['Show folder']);
    });

    it('keeps the path when the button goes away again', async () => {
      const { state } = getChromeFake();
      state.answer = () => folder('Projects');
      page.signedInAs('kim@example.com');
      await inject();
      state.answer = () => ({ state: 'needs-sign-in' });
      page.signedInAs(undefined);
      page.focused();
      await settle();
      expect(state.asked).toHaveLength(2);
      expect(page.labels()).toEqual(['Projects']);
    });

    it('takes the path away when the page names another account than before', async () => {
      const { state } = getChromeFake();
      state.answer = byAddress;
      page.signedInAs('kim@example.com');
      await inject();
      expect(page.labels()).toEqual(["Kim's folder"]);
      page.signedInAs('lee@example.com');
      await settle();
      expect(page.labels()).toEqual(['Show folder']);
      page.focused();
      await settle();
      expect(page.labels()).toEqual(['Show folder']);
      expect(state.asked).toHaveLength(3); // for Kim, for Lee, and for the return
    });

    it('does not drop the answer to a sign-in for it', async () => {
      const { state } = getChromeFake();
      state.answer = () => ({ state: 'needs-sign-in' });
      await inject();
      let signedIn = (_answer: PathAnswer): void => undefined;
      state.answer = (message) =>
        isPathRequest(message) && message.type === 'ubermensch:sign-in'
          ? new Promise((resolve) => {
              signedIn = resolve;
            })
          : { state: 'needs-sign-in' };
      page.click();
      page.signedInAs('lee@example.com');
      await settle();
      expect(state.asked).toHaveLength(2);
      signedIn(folder('Projects'));
      await vi.advanceTimersByTimeAsync(0);
      expect(page.labels()).toEqual(['Projects']);
    });
  });

  it('does not let a returning focus drop the answer to a sign-in', async () => {
    const { state } = getChromeFake();
    state.answer = () => ({ state: 'needs-sign-in' });
    await inject();
    let signedIn = (_answer: PathAnswer): void => undefined;
    state.answer = (message) =>
      isPathRequest(message) && message.type === 'ubermensch:sign-in'
        ? new Promise((resolve) => {
            signedIn = resolve;
          })
        : { state: 'needs-sign-in' };
    page.click();
    page.focused(); // Google's window has closed
    await settle();
    signedIn(folder('Projects'));
    await settle();
    expect(page.labels()).toEqual(['Projects']);
  });

  describe('when the worker ends before it answers', () => {
    it('keeps the path, and asks again at the next return', async () => {
      const { state } = getChromeFake();
      state.answer = () => folder('Projects');
      await inject();
      const open = leaveOpen();
      page.focused();
      await settle();
      open[0]?.lose();
      await settle();
      expect(page.labels()).toEqual(['Projects']);
      state.answer = () => folder('Finance');
      page.focused();
      await settle();
      expect(page.labels()).toEqual(['Finance']);
    });

    it('offers to try again when it was signing in', async () => {
      const { state } = getChromeFake();
      state.answer = () => ({ state: 'needs-sign-in' });
      await inject();
      const open = leaveOpen();
      page.click();
      await settle();
      open[0]?.lose();
      await settle();
      expect(page.labels()).toEqual(['Folder unavailable']);
      state.answer = () => ({ state: 'needs-sign-in' });
      page.click();
      await settle();
      expect(page.labels()).toEqual(['Show folder']);
    });
  });

  describe('back from the browser history, where an open question gets no answer any more', () => {
    it('asks again for the path it shows', async () => {
      const { state } = getChromeFake();
      state.answer = () => folder('Projects');
      await inject();
      leaveOpen();
      page.focused();
      await settle();
      state.answer = () => folder('Finance');
      page.backFromCache();
      await settle();
      expect(page.labels()).toEqual(['Finance']);
    });

    it('does not stay at finding the folder', async () => {
      const { state } = getChromeFake();
      leaveOpen();
      await inject();
      expect(page.labels()).toEqual(['Finding folder...']);
      state.answer = () => ({ state: 'needs-sign-in' });
      page.backFromCache();
      await settle();
      expect(page.labels()).toEqual(['Show folder']);
    });
  });

  describe('when access to Google Docs is switched off', () => {
    it('takes its label away and asks nothing more', async () => {
      const { state, fire } = getChromeFake();
      state.answer = () => folder('Projects');
      await inject();
      await fire.message(STOP_MESSAGE);
      expect(page.labels()).toEqual([]);
      page.goTo(DOC_B);
      await settle();
      expect(page.labels()).toEqual([]);
      expect(state.asked).toHaveLength(1);
    });

    it('does the same when the worker refuses to answer', async () => {
      const { state } = getChromeFake();
      state.answer = () => ({ state: 'needs-sign-in' });
      await inject();
      expect(page.labels()).toEqual(['Show folder']);
      state.answer = () => STOP_MESSAGE;
      page.click();
      await settle();
      expect(page.labels()).toEqual([]);
    });

    it('can be injected again when access comes back', async () => {
      const { state, fire } = getChromeFake();
      state.answer = () => folder('Projects');
      await inject();
      await fire.message(STOP_MESSAGE);
      await inject();
      expect(page.labels()).toEqual(['Projects']);
    });

    it('stays one copy when the old one hears it again after that', async () => {
      const { state, fire } = getChromeFake();
      state.answer = () => folder('Projects');
      await inject();
      const open = leaveOpen();
      page.focused();
      await settle();
      await fire.message(STOP_MESSAGE);
      state.answer = () => folder('Projects');
      await inject();
      open[0]?.stop(); // the answer to what the old copy had asked
      await settle();
      const asked = state.asked.length;
      await inject();
      expect(state.asked).toHaveLength(asked);
      expect(page.labels()).toEqual(['Projects']);
    });
  });

  describe('when the extension was updated, reloaded or removed under the page', () => {
    it('leaves instead of keeping a button that does nothing', async () => {
      const { state, fire } = getChromeFake();
      state.answer = () => ({ state: 'needs-sign-in' });
      await inject();
      fire.invalidated();
      page.click();
      await settle();
      expect(page.labels()).toEqual([]);
    });

    it('leaves also when a question was still open', async () => {
      const { state, fire } = getChromeFake();
      state.answer = () => folder('Projects');
      await inject();
      const open = leaveOpen();
      page.focused();
      await settle();
      fire.invalidated();
      open[0]?.lose();
      await vi.advanceTimersByTimeAsync(0);
      expect(page.labels()).toEqual([]);
    });

    it('leaves also when Chrome ends that question a moment before the extension', async () => {
      const { state, fire } = getChromeFake();
      state.answer = () => folder('Projects');
      await inject();
      const open = leaveOpen();
      page.focused();
      await settle();
      open[0]?.lose();
      await vi.advanceTimersByTimeAsync(0);
      fire.invalidated();
      await settle();
      expect(page.labels()).toEqual([]);
    });

    it('does not keep the folder of one file next to the title of another', async () => {
      const { state, fire } = getChromeFake();
      state.answer = () => folder('Projects');
      await inject();
      fire.invalidated();
      page.goTo(DOC_B);
      await settle();
      expect(page.labels()).toEqual([]);
    });

    it('gives way to the copy of the next version', async () => {
      getChromeFake().state.answer = () => ({ state: 'needs-sign-in' });
      await inject();
      page.newWorld();
      await inject();
      expect(page.labels()).toEqual(['Show folder']);
    });
  });
});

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

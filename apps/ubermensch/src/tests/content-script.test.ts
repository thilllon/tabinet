import { beforeEach, describe, expect, it, vi } from 'vitest';

import { STOP_MESSAGE } from '@/lib/messages';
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

import { POLICY } from '@/constants';
import {
  type AreaView,
  boxInFrame,
  findScrollArea,
  rowsToScroll,
  type ScrollArea,
} from '@/lib/capture-area';
import { boxAround, everyElement, isStyled, painted } from '@/lib/capture-dom';
import { createLayers } from '@/lib/capture-layers';
import { findMarks, isAllNew, lastMark, type Mark, marksFrom, shiftOf } from '@/lib/capture-marks';
import { shownFrame } from '@/lib/capture-plan';
import { createSettle } from '@/lib/capture-settle';
import { createPointerShield, createStyleChanges, type StyleChanges } from '@/lib/capture-styles';

/**
 * The steps of a full-page screenshot inside the page. src/capture-script.ts puts `runPageStep`
 * into the extension's isolated world of the tab, where the page's own scripts do not see it, and
 * the worker calls it once per step. Whatever a capture changes in the page is put back: by
 * `restore`, by the page itself when it is left (the back/forward cache would keep it as it is),
 * and by a timer when no step comes any more (the worker was stopped).
 */

/**
 * - `claim`: how many rows this frame has to scroll, if the window is about it. The other steps
 *   run in the one with the most: some pages are only a shell around a frame.
 * - `prepare`: picks what is scrolled (capture-area.ts), turns off what moves the page by itself
 *   (smooth and snapping scrolling, sizes that are only estimated until they are seen), measures.
 * - `scroll`: scrolls to `target.top` and puts what stays in the window in its place.
 * - `ready`: right before the screenshot. Waits for what is still loading, fading in or moving,
 *   puts the page where it should be once more, and says where it really is. Remembers what comes
 *   next, so that nothing is lost or repeated when that moves from now on.
 * - `check`: right after the screenshot, whether that is still so. Changes nothing.
 * - `restore`: puts the page back as it was. Safe to run twice; false when there was nothing to
 *   put back, because this is another document than the one prepared.
 *
 * `scroll`, `ready` and `check` answer nothing once the page is out of sight.
 */
export type PageStep = 'claim' | 'prepare' | 'scroll' | 'ready' | 'check' | 'restore';

/** Which screen a step is about. */
export interface PageTarget {
  /** Counts the screens from 0. */
  screen: number;
  /** The content row to scroll to, and the first one that no screenshot has yet. */
  top: number;
  seam: number;
}

/** The page as it is at the moment. */
export interface PageView extends AreaView {
  /**
   * How far the content below the seam has moved down since the last screenshot (up is negative):
   * a header that turns fixed leaves its place, a picture further up arrives late.
   */
  moved: number;
  /**
   * How far that below this screen has, since `ready` looked at it: an advertisement that comes in
   * the middle of the window moves only what is under it.
   */
  movedBelow: number;
  /** How many elements the page has: a feed brings more of them each time it gets taller. */
  elements: number;
  /** The height of all its pictures: a page gets taller with those that come late, too. */
  pictures: number;
  /** The window's size and zoom: a screenshot taken with others does not fit the ones before. */
  windowState: string;
  /** An app shows another page in the same document by now. */
  replaced: boolean;
}

/** What `prepare` reports about the page. */
export interface PageMetrics {
  ok: true;
  view: PageView;
  /** The width of the window, which is what a screenshot shows, and its device pixels per pixel. */
  innerWidth: number;
  devicePixelRatio: number;
  /** The page's own address and title, for when the tab Chrome handed over carries neither. */
  url: string;
  title: string;
}

export type PrepareResult = PageMetrics | { ok: false; reason: 'pdf' | 'zoomed' };

/** What lies around the seam between two screens. */
interface Seam {
  below: Mark[];
  /** What the screen before has on it already, right above the seam. */
  above: Mark[];
  /** What the page ends with. */
  last: Mark[];
}

interface PageCapture {
  scroll(target: PageTarget): Promise<PageView>;
  ready(target: PageTarget): Promise<PageView>;
  check(): PageView;
  restore(): Promise<void>;
}

/** The page is left, or a site copies it as it is now, to show the copy when the person returns. */
const LEAVING = [
  'pagehide',
  'turbo:before-cache',
  'turbolinks:before-cache',
  'htmx:beforeHistorySave',
];

/** The window a screenshot shows: this one, or the one around the frame this runs in. */
function shownWindow(): Window {
  return (window.frameElement === null ? null : window.top) ?? window;
}

/** To the fraction; `innerHeight` is a whole number. */
function heightOf({ visualViewport, innerHeight }: Window): number {
  return visualViewport?.height ?? innerHeight;
}

/** The area where a screenshot of that window has it. */
function inShownWindow(view: AreaView): AreaView {
  const frame = window.frameElement;
  if (frame === null) {
    return view;
  }
  const { left, top } = boxInFrame(frame);
  // Rows below the window's edge stay there, however far the frame is scrolled.
  const beyond = Math.max(0, top + view.top + view.height - heightOf(shownWindow()));
  return {
    left: left + view.left,
    top: top + view.top,
    width: view.width,
    height: view.height - beyond,
    scrollTop: view.scrollTop,
    scrollHeight: view.scrollHeight - beyond,
  };
}

/**
 * Such a section has an estimated height until it comes near the window, so the page would change
 * its length with every screen.
 */
function showEstimated(styles: StyleChanges): void {
  const estimated = everyElement().filter(
    (element) => getComputedStyle(element).getPropertyValue('content-visibility') === 'auto',
  );
  for (const element of estimated) {
    if (isStyled(element)) {
      styles.set(element, { 'content-visibility': 'visible' });
    }
  }
}

/** Smooth scrolling would animate every step, and a snapping page stops elsewhere than asked. */
function stopOwnScrolling(area: ScrollArea, styles: StyleChanges): void {
  const { scroller, documentScrolls } = area;
  const html = document.documentElement;
  for (const element of documentScrolls ? [html, document.body] : [scroller]) {
    if (element !== null && isStyled(element)) {
      styles.set(element, { 'scroll-behavior': 'auto', 'scroll-snap-type': 'none' });
    }
  }
  // An overlay scrollbar takes no room, so hiding it moves nothing; a classic one takes room and
  // is cut off instead (the measured width leaves it out).
  const scrolling = documentScrolls ? html : scroller;
  if (scrolling instanceof HTMLElement) {
    const { borderLeftWidth, borderRightWidth } = getComputedStyle(scrolling);
    const borders = Number.parseFloat(borderLeftWidth) + Number.parseFloat(borderRightWidth);
    const gutter = documentScrolls
      ? window.innerWidth - area.view().width
      : scrolling.offsetWidth - borders - scrolling.clientWidth;
    if (gutter < 1) {
      styles.set(scrolling, { 'scrollbar-width': 'none' });
    }
  }
}

/** Rounded corners and faded edges of a list that scrolls would be on every screen of it. */
function squareOff(area: ScrollArea, styles: StyleChanges): void {
  for (const box of area.frame) {
    if (isStyled(box)) {
      styles.set(box, {
        'mask-image': 'none',
        'border-top-left-radius': '0px',
        'border-top-right-radius': '0px',
        'border-bottom-left-radius': '0px',
        'border-bottom-right-radius': '0px',
      });
    }
  }
}

/** Wheel and touch would scroll the page away between a look at it and the screenshot. */
function holdStill(): () => void {
  const options = { capture: true, passive: false } as const;
  const stop = (event: Event): void => {
    if (event.cancelable) {
      event.preventDefault();
    }
    event.stopImmediatePropagation();
  };
  window.addEventListener('wheel', stop, options);
  window.addEventListener('touchmove', stop, options);
  return () => {
    window.removeEventListener('wheel', stop, options);
    window.removeEventListener('touchmove', stop, options);
  };
}

function picturesHeight(): number {
  return Array.from(document.querySelectorAll('img,video,iframe')).reduce(
    (sum, picture) => sum + picture.getBoundingClientRect().height,
    0,
  );
}

let current: PageCapture | undefined;

function prepare(): PrepareResult {
  const shown = shownWindow();
  if (document.contentType === 'application/pdf') {
    return { ok: false, reason: 'pdf' };
  }
  // A screenshot shows only the part a trackpad pinch zoomed into, and nothing can undo that.
  if ((shown.visualViewport?.scale ?? 1) > 1.01) {
    return { ok: false, reason: 'zoomed' };
  }
  const entry = navigation.currentEntry?.key;
  const area = findScrollArea();
  const { scroller } = area;
  const before = area.view();
  /** What was in the middle of the window, to come back to it. */
  const home = marksFrom(area, before.scrollTop + before.height / 2);
  const styles = createStyleChanges();
  const shield = createPointerShield();
  const layers = createLayers(area, styles);
  const settle = createSettle(shield.without);
  const letGo = holdStill();
  let seam: Seam = { below: home, above: [], last: [] };
  /** The one at the end of this screen, as it was right before the screenshot. */
  let next = seam;
  let screen = 0;
  let replaced = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const movedAt = ({ below, above, last }: Seam, findings = findMarks(area, below)): number =>
    shiftOf(findings, findMarks(area, above), findMarks(area, last));

  const look = (): PageView => {
    const findings = findMarks(area, seam.below);
    replaced ||= navigation.currentEntry?.key !== entry && isAllNew(findings);
    return {
      ...inShownWindow(area.view()),
      // The first screen begins at the top, wherever that is.
      moved: screen === 0 ? 0 : movedAt(seam, findings),
      movedBelow: 0,
      elements: document.getElementsByTagName('*').length,
      pictures: picturesHeight(),
      windowState: [
        shown.innerWidth,
        shown.innerHeight,
        shown.devicePixelRatio,
        shown.visualViewport?.scale ?? 1,
      ].join(' '),
      replaced,
    };
  };

  /** After every wait: a page that comes back from the back/forward cache goes on where it was. */
  const goOn = (): void => {
    if (current !== capture) {
      throw new Error('put back meanwhile');
    }
  };

  const goTo = async (target: PageTarget, isSettled: boolean): Promise<void> => {
    const scroll = async (): Promise<void> => {
      area.scrollTo(target.top + look().moved);
      await painted();
      goOn();
    };
    await scroll();
    // Again after every change, which can move the content or wake the page's own scripts.
    for (let i = 0; i < 3 && layers.arrange(target.screen, isSettled); i += 1) {
      await scroll();
    }
  };

  /** Where every box was that this capture scrolls. */
  const scrolled = new Map<Element, { left: number; top: number }>();
  const remember = (box: Element): void => {
    if (!scrolled.has(box)) {
      scrolled.set(box, { left: box.scrollLeft, top: box.scrollTop });
    }
  };

  /**
   * The end of a box can be below the window (a header above a list as tall as the window), and is
   * seen only when what is around it scrolls the little it can.
   */
  const bringUp = (element: Element): void => {
    const { defaultView, scrollingElement } = element.ownerDocument;
    if (scrollingElement !== null) {
      remember(scrollingElement);
      scrollingElement.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    }
    for (let box = boxAround(element); box !== null; box = boxAround(box)) {
      const { top, bottom } = element.getBoundingClientRect();
      const below = Math.min(top, bottom - heightOf(defaultView ?? window));
      if (below >= 1) {
        remember(box);
        box.scrollBy({ top: below, behavior: 'instant' });
      }
    }
  };

  /**
   * The page can have got longer above: back to what was there, not to a number. From the very top
   * there is nothing above; Chrome does not follow the content there either.
   */
  let shift = 0;
  const goHome = (): void => {
    const now = before.scrollTop < 1 ? 0 : shiftOf(findMarks(area, home));
    if (now !== shift) {
      shift = now;
      area.scrollTo(before.scrollTop + shift);
    }
  };

  const putBack = (): void => {
    clearTimeout(timer);
    for (const event of LEAVING) {
      window.removeEventListener(event, putBack);
    }
    current = undefined;
    letGo();
    shield.lower();
    styles.putBack();
    if (replaced) {
      return; // the other page stands where it wants to
    }
    for (const [box, was] of scrolled) {
      box.scrollTo({ ...was, behavior: 'instant' });
    }
    goHome();
  };

  /** No step for that long: the worker was stopped. */
  const waitForNext = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => void capture.restore(), POLICY.capture.abandonedMs);
  };

  const capture: PageCapture = {
    async scroll(target) {
      waitForNext();
      if (screen !== target.screen) {
        look(); // at the marks of the screen before, for the last time
        screen = target.screen;
        seam = next;
        // The first screen stays as the person had it, an open menu under the pointer included.
        shield.raise();
      }
      await goTo(target, false);
      return look();
    },
    async ready(target) {
      waitForNext();
      await settle();
      goOn();
      await goTo(target, true);
      if (screen === 0) {
        // What the looks at the layers changed for a moment makes Chrome draw the pictures anew.
        await painted();
        goOn();
      }
      const view = look();
      const end = shownFrame(target.seam + view.moved, view)?.end;
      if (end !== undefined) {
        next = shield.without(() => ({
          below: marksFrom(area, end),
          above: marksFrom(area, end, 'up'),
          last: lastMark(area),
        }));
      }
      return view;
    },
    check() {
      waitForNext();
      return { ...look(), movedBelow: movedAt(next) };
    },
    async restore() {
      putBack();
      // Heights that are only estimated are so again once this is drawn.
      for (let i = 0; i < 3 && !replaced; i += 1) {
        await painted();
        goHome();
      }
    },
  };

  current = capture;
  for (const event of LEAVING) {
    window.addEventListener(event, putBack);
  }
  waitForNext();

  try {
    remember(scroller);
    showEstimated(styles);
    stopOwnScrolling(area, styles);
    if (!area.documentScrolls) {
      squareOff(area, styles);
      bringUp(scroller);
    }
    if (window.frameElement !== null) {
      bringUp(window.frameElement);
    }
    return {
      ok: true,
      view: look(),
      innerWidth: shown.innerWidth,
      devicePixelRatio: shown.devicePixelRatio,
      url: shown.location.href,
      title: shown.document.title,
    };
  } catch (err) {
    putBack(); // the worker asks for that only once this has answered
    throw err;
  }
}

/**
 * Waits as long as the page can be seen, and answers nothing after that: Chrome runs the timers of
 * a hidden page once a second at most, and none of one it keeps in the back/forward cache.
 */
async function whileInSight<T>(work: T | Promise<T>): Promise<T | undefined> {
  const done = new AbortController();
  const outOfSight = new Promise<undefined>((resolve) => {
    const look = (): void => {
      if (document.visibilityState === 'hidden') {
        resolve(undefined);
      }
    };
    look();
    document.addEventListener('visibilitychange', look, { signal: done.signal });
  });
  return Promise.race([outOfSight, work]).finally(() => {
    done.abort();
  });
}

/** Runs one step; what it does is with `PageStep`. */
export async function runPageStep(
  step: PageStep,
  target: PageTarget,
): Promise<number | PrepareResult | PageView | boolean | undefined> {
  if (step === 'claim') {
    return rowsToScroll();
  }
  const prepared = current;
  if (step === 'restore') {
    await whileInSight(prepared?.restore());
    return prepared !== undefined;
  }
  if (step === 'prepare') {
    // A capture that was cut short may have left its changes.
    await whileInSight(prepared?.restore());
    return prepare();
  }
  if (prepared === undefined) {
    // It was put back meanwhile: Chrome hands this over as an empty result.
    throw new Error('capture state lost');
  }
  return whileInSight(prepared[step](target));
}

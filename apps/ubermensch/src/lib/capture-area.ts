import { WHOLE_WINDOW } from '@/constants';
import { boxAround, everyElement, pixels } from '@/lib/capture-dom';

/**
 * What a full-page screenshot scrolls, inside the page (src/capture-script.ts): the document, or
 * the list or dialog that scrolls while the document around it stands still.
 */

/** The scrolling area as it is at the moment, in CSS pixels of the window. */
export interface AreaView {
  /** Its place in the window, its scrollbar left out. */
  left: number;
  top: number;
  width: number;
  height: number;
  /** The content row at its upper edge, and how tall the content is. */
  scrollTop: number;
  scrollHeight: number;
}

export interface ScrollArea {
  scroller: Element;
  documentScrolls: boolean;
  /** The scrolling area and every box around it: never hidden or moved, that blanks the image. */
  frame: Set<Element>;
  view(): AreaView;
  /** Window pixels per pixel of the area: an app can be zoomed or scaled as a whole. */
  ratio(): number;
  /** Brings a content row to the upper edge, or as near to it as the area scrolls. */
  scrollTo(top: number): void;
  /** Whether an element moves with the content: it is in the area and not fixed to the window. */
  carries(element: Element): boolean;
}

/**
 * CSS pixels a document may have to scroll itself around an app that scrolls inside: its margins,
 * or a bar above a list as tall as the window.
 */
const SPARE = 120;

/**
 * Whether a box that scrolls is what the window is about: most of its height, and half its width
 * or the middle of it. One text field of two, or the list beside an open message, is not.
 */
export function isMainBox(
  box: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>,
  view: { width: number; height: number },
): boolean {
  const left = Math.max(box.left, 0);
  const right = Math.min(box.right, view.width);
  const height = Math.min(box.bottom, view.height) - Math.max(box.top, 0);
  const isInMiddle = left <= view.width * 0.4 && right >= view.width * 0.6;
  return (
    height >= view.height * 0.6 && right - left > (isInMiddle ? view.width / 3 : view.width / 2)
  );
}

/** Whether the person cannot scroll the document: an app, or a page behind an open dialog. */
function isLocked(): boolean {
  const { overflowY } = getComputedStyle(document.documentElement);
  // The body's applies to the window as long as the html element has none.
  const applied =
    overflowY === 'visible' && document.body !== null
      ? getComputedStyle(document.body).overflowY
      : overflowY;
  return applied === 'hidden' || applied === 'clip';
}

/** A closed dialog can lie over the whole window all the time, without anything to see. */
function canBeSeen(element: Element): boolean {
  return element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
}

/** The document's own box, and the element whose client size is the window's. */
function documentBoxes(): { root: Element; viewport: Element } {
  const html = document.documentElement;
  return {
    root: document.scrollingElement ?? html,
    // Scrollbars left out: the html element, but the body in quirks mode (no doctype), where the
    // html element measures its whole content.
    viewport: document.compatMode === 'BackCompat' && document.body !== null ? document.body : html,
  };
}

/** Where a frame has its page, in the window around it. */
export function boxInFrame(frame: Element): Pick<DOMRect, 'left' | 'top' | 'width' | 'height'> {
  const { left, top, right, bottom } = frame.getBoundingClientRect();
  const style = getComputedStyle(frame);
  const inset = (side: 'top' | 'right' | 'bottom' | 'left'): number =>
    pixels(style, `border-${side}-width`) + pixels(style, `padding-${side}`);
  return {
    left: left + inset('left'),
    top: top + inset('top'),
    width: right - left - inset('left') - inset('right'),
    height: bottom - top - inset('top') - inset('bottom'),
  };
}

/** The rounded size of a scrollbar: a pixel of content goes rather than one of a bar stays. */
function withoutBar(bar: number): number {
  return bar > 0 && !Number.isInteger(window.devicePixelRatio) ? bar + 1 : bar;
}

/**
 * The window without its scrollbars, to the fraction. The other sizes of it are whole numbers: 914
 * for 914.9 at 67 %, a row too few in the image. In a frame this one is, too, but not the frame.
 */
function insideWindow(viewport: Element): { width: number; height: number } {
  const { frameElement, visualViewport, innerWidth, innerHeight } = window;
  const { clientWidth, clientHeight } = viewport;
  if (frameElement === null) {
    return visualViewport ?? { width: clientWidth, height: clientHeight };
  }
  const { width, height } = boxInFrame(frameElement);
  return {
    width: width - withoutBar(innerWidth - clientWidth),
    height: height - withoutBar(innerHeight - clientHeight),
  };
}

/** CSS pixels a person can scroll the document. */
function documentSpare(): number {
  const { root, viewport } = documentBoxes();
  return isLocked() ? 0 : root.scrollHeight - viewport.clientHeight;
}

/** The box an app scrolls in, when the document has next to nothing to scroll. */
function innerScroller(): HTMLElement | undefined {
  const { root } = documentBoxes();
  const spare = documentSpare();
  if (spare > SPARE) {
    return undefined;
  }
  let largest = 0;
  let found: HTMLElement | undefined;
  for (const element of everyElement()) {
    if (
      element === root ||
      !(element instanceof HTMLElement) ||
      element.scrollHeight - element.clientHeight <= Math.max(1, spare) ||
      !['auto', 'scroll', 'overlay'].includes(getComputedStyle(element).overflowY) ||
      !canBeSeen(element)
    ) {
      continue;
    }
    const box = element.getBoundingClientRect();
    if (
      isMainBox(box, { width: window.innerWidth, height: window.innerHeight }) &&
      box.width * box.height >= largest
    ) {
      largest = box.width * box.height;
      found = element;
    }
  }
  return found;
}

/**
 * The scroll position of a box at its top: 0, or less in one that counts from its end, as a chat
 * often does. Asked for, because the sizes it could be reckoned from are rounded to whole pixels.
 */
function topOf(box: HTMLElement): number {
  const before = box.scrollTop;
  box.scrollTo({ top: Number.MIN_SAFE_INTEGER, behavior: 'instant' });
  const top = box.scrollTop;
  box.scrollTo({ top: before, behavior: 'instant' });
  return top;
}

/**
 * How many rows there are to scroll here, for a frame that is what the window is about: some pages
 * are only a shell around one, as many a blog is. A page that scrolls itself claims the window
 * whatever its frames have; a few pixels, which a frame leaves below it in its box, are no such
 * scrolling. A frame from another site claims nothing: it may not look at the page around it.
 */
export function rowsToScroll(): number {
  const inner = innerScroller();
  const rows = inner === undefined ? documentSpare() : inner.scrollHeight - inner.clientHeight;
  if (window === window.top) {
    return rows > SPARE ? WHOLE_WINDOW : rows;
  }
  const { frameElement, top: shown } = window;
  if (
    rows <= 1 ||
    frameElement === null ||
    shown === null ||
    window.parent !== shown ||
    !canBeSeen(frameElement) ||
    // Drawn larger or smaller by the page around it, where its pixels are none of the window.
    Math.abs(boxInFrame(frameElement).width / window.innerWidth - 1) > 0.01
  ) {
    return 0;
  }
  const view = { width: shown.innerWidth, height: shown.innerHeight };
  return isMainBox(frameElement.getBoundingClientRect(), view) ? rows : 0;
}

export function findScrollArea(): ScrollArea {
  const { root, viewport } = documentBoxes();
  const inner = innerScroller();
  const scroller = inner ?? root;
  const frame = new Set<Element>([document.documentElement]);
  if (document.body !== null) {
    frame.add(document.body);
  }
  for (let box: Element | null = scroller; box !== null; box = boxAround(box)) {
    frame.add(box);
  }

  const ratio = (): number => {
    if (inner === undefined) {
      return 1;
    }
    const rect = inner.getBoundingClientRect();
    const drawn =
      inner.offsetWidth > inner.offsetHeight
        ? rect.width / inner.offsetWidth
        : rect.height / inner.offsetHeight;
    // Element sizes are rounded to whole pixels, which is no zoom.
    return Number.isFinite(drawn) && Math.abs(drawn - 1) > 0.01 ? drawn : 1;
  };

  const range = (): number => scroller.scrollHeight - scroller.clientHeight;
  const first = { top: inner === undefined ? 0 : topOf(inner), range: range() };
  /** What the area's own scroll position is at the top: further below 0 as a chat gets longer. */
  const start = (): number => (first.top < 0 ? first.top + first.range - range() : 0);

  const view = (): AreaView => {
    const inside = insideWindow(viewport);
    if (inner === undefined) {
      return {
        left: 0,
        top: 0,
        width: inside.width,
        height: inside.height,
        scrollTop: window.scrollY,
        scrollHeight: scroller.scrollHeight,
      };
    }
    const zoom = ratio();
    const rect = inner.getBoundingClientRect();
    const { clientLeft, clientTop, clientWidth, clientHeight } = inner;
    // From the edges inwards: borders are exact in the style, scrollbars only the difference of two
    // rounded sizes. Where that is not exact, a pixel of content goes rather than one of a bar stays.
    const style = getComputedStyle(inner);
    const spare = zoom === 1 && Number.isInteger(window.devicePixelRatio) ? 0 : 1;
    const inset = (side: 'top' | 'right' | 'bottom' | 'left', taken: number): number => {
      const border = pixels(style, `border-${side}-width`);
      const bar = taken - border;
      return (bar > 1 ? taken + spare : border) * zoom;
    };
    const left = Math.max(0, rect.left + inset('left', clientLeft));
    const top = Math.max(0, rect.top + inset('top', clientTop));
    const right = rect.right - inset('right', inner.offsetWidth - clientLeft - clientWidth);
    const bottom = rect.bottom - inset('bottom', inner.offsetHeight - clientTop - clientHeight);
    const height = Math.max(0, Math.min(bottom, inside.height) - top);
    return {
      left,
      top,
      width: Math.max(0, Math.min(right, inside.width) - left),
      height,
      scrollTop: (inner.scrollTop - start()) * zoom,
      // Less the rows that stay beyond the window's edges however far the area is scrolled.
      scrollHeight: (inner.scrollHeight - inner.clientHeight) * zoom + height,
    };
  };

  return {
    scroller,
    documentScrolls: inner === undefined,
    frame,
    view,
    ratio,
    scrollTo: (top) => {
      (inner ?? window).scrollTo({ top: top / ratio() + start(), behavior: 'instant' });
    },
    carries: (element) => {
      let box: Element | null = element;
      while (box !== null && box !== scroller && getComputedStyle(box).position !== 'fixed') {
        box = boxAround(box);
      }
      return box === scroller;
    },
  };
}

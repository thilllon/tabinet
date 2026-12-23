/**
 * The one function a full-page capture injects into the tab, with `chrome.scripting.executeScript`
 * (`func`), once per step. It is serialized into the page, so it is self-contained: no imports, no
 * closures, no helpers outside its body; values come in through `args`. What it changes in the
 * page between steps is kept on `window` of the extension's isolated world (shared by every
 * injection into the same document, invisible to the page's own scripts), so `restore` can put
 * back exactly what `prepare` and `hide` changed. The worker runs `restore` before `prepare` too, so a
 * capture cut short by a crash never leaves its changes behind for the next one.
 */

export type PageStep = 'prepare' | 'scroll' | 'hide' | 'restore';

/** What `prepare` reports about the page: its scrolling area, in CSS pixels. */
export interface PageMetrics {
  ok: true;
  /** The full height of the scrolling area's content. */
  scrollHeight: number;
  /** The scrolling area's place in the viewport, its scrollbar left out. */
  viewLeft: number;
  viewTop: number;
  viewWidth: number;
  viewHeight: number;
  /** The viewport itself, which is what a screenshot shows. */
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  /** Whether the whole document scrolls (else the largest scrolling element). */
  documentScrolls: boolean;
  /** The page's own address and title, for when the tab Chrome handed over carries neither. */
  url: string;
  title: string;
}

export type PrepareResult = PageMetrics | { ok: false; reason: 'pdf' };

/**
 * Runs one step in the page.
 * - `prepare`: picks the scrolling area (the document, else the largest visible scrolling
 *   element), turns smooth scrolling off, hides an overlay scrollbar, and measures.
 * - `scroll`: scrolls the area to `arg`, waits two frames for paint, returns where it really is.
 * - `hide`: hides every fixed element (visibility only, so nothing moves) and unsticks every
 *   sticky one, leaving out the scrolling area and the boxes around it.
 * - `restore`: puts every style back and scrolls to where the page was. Safe to run twice.
 */
export async function capturePageStep(
  step: PageStep,
  arg: number,
): Promise<PrepareResult | number | boolean> {
  const KEY = '__ubermenschCapture';
  interface SavedStyle {
    element: HTMLElement;
    property: string;
    value: string;
    priority: string;
  }
  interface State {
    scroller: Element;
    documentScrolls: boolean;
    startX: number;
    startY: number;
    saved: SavedStyle[];
    hidden: boolean;
  }
  const holder = window as unknown as Record<string, State | undefined>;

  if (step === 'restore') {
    const state = holder[KEY];
    if (state === undefined) {
      return false;
    }
    // Last change first, so a property changed twice ends at its original value.
    for (const saved of [...state.saved].reverse()) {
      if (saved.value === '') {
        saved.element.style.removeProperty(saved.property);
      } else {
        saved.element.style.setProperty(saved.property, saved.value, saved.priority);
      }
    }
    if (state.documentScrolls) {
      window.scrollTo({ left: state.startX, top: state.startY, behavior: 'instant' });
    } else {
      state.scroller.scrollTo({ left: state.startX, top: state.startY, behavior: 'instant' });
    }
    holder[KEY] = undefined;
    return true;
  }

  if (step === 'prepare') {
    if (document.contentType === 'application/pdf') {
      return { ok: false, reason: 'pdf' } as const;
    }
    const root = document.scrollingElement ?? document.documentElement;
    const html = document.documentElement;
    // The element whose client size is the viewport, scrollbars left out: the html element, but
    // the body in quirks mode (no doctype), where the html element measures its whole content.
    const viewport =
      document.compatMode === 'BackCompat' && document.body !== null ? document.body : html;
    let scroller: Element = root;
    let documentScrolls = root.scrollHeight > viewport.clientHeight + 1;
    if (!documentScrolls) {
      // An app that scrolls inside an element: take the largest one that is on screen. The body
      // and the html element count too (a page whose body scrolls), the root itself does not.
      const candidates = [html, document.body, ...Array.from(document.querySelectorAll('body *'))];
      let bestArea = 0;
      for (const element of candidates) {
        if (element === null || element === root) {
          continue;
        }
        if (!(element instanceof HTMLElement) || element.scrollHeight <= element.clientHeight + 1) {
          continue;
        }
        const overflow = getComputedStyle(element).overflowY;
        if (overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') {
          continue;
        }
        const rect = element.getBoundingClientRect();
        const width = Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0);
        const height = Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0);
        const area = width > 0 && height > 0 ? width * height : 0;
        if (area > bestArea) {
          bestArea = area;
          scroller = element;
        }
      }
      documentScrolls = scroller === root;
    }

    const saved: SavedStyle[] = [];
    const setStyle = (element: HTMLElement, property: string, value: string): void => {
      saved.push({
        element,
        property,
        value: element.style.getPropertyValue(property),
        priority: element.style.getPropertyPriority(property),
      });
      element.style.setProperty(property, value, 'important');
    };

    // Smooth scrolling would animate every step; the screenshot must see the final position.
    const target = documentScrolls ? html : scroller;
    if (target instanceof HTMLElement) {
      setStyle(target, 'scroll-behavior', 'auto');
    }
    if (documentScrolls && document.body !== null) {
      setStyle(document.body, 'scroll-behavior', 'auto');
    }

    // An overlay scrollbar takes no room, so hiding it moves nothing; a classic one takes room
    // and is cut off instead (the measured width leaves it out).
    if (target instanceof HTMLElement) {
      const style = getComputedStyle(target);
      const borders = parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
      const gutter = documentScrolls
        ? window.innerWidth - viewport.clientWidth
        : target.offsetWidth - borders - target.clientWidth;
      if (gutter <= 0) {
        setStyle(target, 'scrollbar-width', 'none');
      }
    }

    let viewLeft = 0;
    let viewTop = 0;
    let viewWidth = viewport.clientWidth;
    let viewHeight = viewport.clientHeight;
    let scrollHeight = root.scrollHeight;
    if (!documentScrolls) {
      const rect = scroller.getBoundingClientRect();
      viewLeft = rect.left + scroller.clientLeft;
      viewTop = rect.top + scroller.clientTop;
      viewWidth = scroller.clientWidth;
      viewHeight = scroller.clientHeight;
      scrollHeight = scroller.scrollHeight;
    }

    holder[KEY] = {
      scroller,
      documentScrolls,
      startX: documentScrolls ? window.scrollX : scroller.scrollLeft,
      startY: documentScrolls ? window.scrollY : scroller.scrollTop,
      saved,
      hidden: false,
    };
    return {
      ok: true,
      scrollHeight,
      viewLeft,
      viewTop,
      viewWidth,
      viewHeight,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
      documentScrolls,
      url: location.href,
      title: document.title,
    };
  }

  const state = holder[KEY];
  if (state === undefined) {
    throw new Error('capture state lost');
  }

  if (step === 'hide') {
    if (state.hidden) {
      return true;
    }
    state.hidden = true;
    const change = (element: HTMLElement, property: string, value: string): void => {
      state.saved.push({
        element,
        property,
        value: element.style.getPropertyValue(property),
        priority: element.style.getPropertyPriority(property),
      });
      element.style.setProperty(property, value, 'important');
    };
    for (const element of Array.from(document.querySelectorAll('body *'))) {
      // The scrolling area itself, or a box around it (an app laid out in a fixed frame), is what
      // is being captured: hiding it would blank every frame after the first.
      if (
        !(element instanceof HTMLElement) ||
        element === state.scroller ||
        element.contains(state.scroller)
      ) {
        continue;
      }
      const position = getComputedStyle(element).position;
      if (position === 'fixed') {
        change(element, 'visibility', 'hidden');
      } else if (position === 'sticky') {
        // Unstuck rather than hidden: a relative box with no offset takes exactly the room the
        // sticky one took (so nothing moves) and keeps being the containing block of what is
        // inside it, but stays at its own place, where the frame that shows that place draws it.
        change(element, 'position', 'relative');
        for (const side of ['top', 'right', 'bottom', 'left']) {
          change(element, side, 'auto');
        }
      }
    }
    return true;
  }

  // step === 'scroll'
  if (state.documentScrolls) {
    window.scrollTo({ left: state.startX, top: arg, behavior: 'instant' });
  } else {
    state.scroller.scrollTo({ left: state.startX, top: arg, behavior: 'instant' });
  }
  // Two animation frames: the first runs before the new position is painted, the second after.
  // A timer stands in when frames do not come (a tab Chrome throttles).
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 250);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  });
  return state.documentScrolls ? window.scrollY : state.scroller.scrollTop;
}

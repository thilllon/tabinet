/**
 * The one function a full-page capture injects into the tab, with `chrome.scripting.executeScript`
 * (`func`), once per step. It is serialized into the page, so it is self-contained: no imports, no
 * closures, no helpers outside its body; values come in through `args`. What it changes in the
 * page between steps is kept on `window` of the extension's isolated world (shared by every
 * injection into the same document, invisible to the page's own scripts), so it can all be put
 * back: by `restore`, by the page itself when it is left (the back/forward cache would keep it as
 * it is), and by a timer when no step comes any more (the worker was stopped).
 */

export type PageStep = 'prepare' | 'scroll' | 'ready' | 'restore';

/** Which screen a `scroll` or `ready` step is about. */
export interface PageTarget {
  /** Counts the screens from 0. */
  screen: number;
  /** The content row to scroll to, and the first one that no screenshot has yet. */
  top: number;
  seam: number;
}

/** From `POLICY.capture`, which a function serialized into a page cannot read. */
export interface PageLimits {
  lateMs: number;
  abandonedMs: number;
}

/** The scrolling area as it is at the moment, in CSS pixels of the window. */
export interface PageView {
  /** Its place in the window, its scrollbar left out. */
  left: number;
  top: number;
  width: number;
  height: number;
  /** The content row at its upper edge, and how tall the content is. */
  scrollTop: number;
  scrollHeight: number;
  /**
   * How far the content at the seam has moved down since the last screenshot (up is negative): a
   * header that turns fixed leaves its place, a picture further up arrives late.
   */
  moved: number;
  /** How many elements the page has: a feed brings more of them each time it gets taller. */
  elements: number;
  /** The window's size and zoom: a screenshot taken with others does not fit the ones before. */
  windowState: string;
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

/**
 * Runs one step in the page.
 * - `prepare`: picks the scrolling area (the document, else the largest scrolling element that is
 *   most of the window's height), turns off what moves the page by itself (smooth and snapping
 *   scrolling, sizes that are only estimated until they are seen), and measures.
 * - `scroll`: scrolls the area to `target.top` and takes fixed and sticky elements out of the way.
 * - `ready`: right before the screenshot. Waits for what is still loading or fading in, puts the
 *   page where it should be once more, and says where it really is.
 * - `restore`: puts every style back and scrolls to where the page was. Safe to run twice; false
 *   when there was nothing to put back, because this is another document than the one prepared.
 */
export async function capturePageStep(
  step: PageStep,
  target: PageTarget,
  limits: PageLimits,
): Promise<PrepareResult | PageView | boolean> {
  const KEY = '__ubermenschCapture';
  type Styled = HTMLElement | SVGElement;
  interface Change {
    /** The style attribute as the page had it. */
    before: string | null;
    /** As this capture last left it; undefined once the page has changed it too. */
    after: string | null | undefined;
    was: Map<string, { value: string; priority: string }>;
  }
  /** Where an element is in the content: in the layout, and as drawn (transforms included). */
  interface Place {
    laid: number;
    drawn: number;
  }
  interface State {
    scroller: Element;
    documentScrolls: boolean;
    /** The element whose client size is the window's, scrollbars left out. */
    viewport: Element;
    /** The scrolling area and every box around it: never hidden, that would blank the image. */
    frame: Set<Element>;
    startX: number;
    screen: number;
    /** The element at the seam, and where it was at the last screenshot. */
    anchor: ({ element: HTMLElement } & Place) | undefined;
    changes: Map<Styled, Change>;
    waitedFor: WeakSet<HTMLImageElement>;
    timer: ReturnType<typeof setTimeout> | undefined;
    putBack(): void;
  }
  const holder = window as unknown as Record<string, State | undefined>;

  if (step === 'restore') {
    const prepared = holder[KEY];
    prepared?.putBack();
    return prepared !== undefined;
  }

  const isStyled = (element: Element): element is Styled =>
    element instanceof HTMLElement || element instanceof SVGElement;

  /** The box an element is drawn in: the slot it was put into, its parent, or its host. */
  const around = (element: Element): Element | null => {
    const root = element.getRootNode();
    return (
      element.assignedSlot ??
      element.parentElement ??
      (root instanceof ShadowRoot ? root.host : null)
    );
  };

  /** Every element of the page, those inside web components included. */
  const everyElement = (): Element[] => {
    const found: Element[] = [];
    const walk = (from: Document | ShadowRoot): void => {
      for (const element of Array.from(from.querySelectorAll('*'))) {
        found.push(element);
        let inner = element.shadowRoot;
        // Only an extension can look into a closed one. Asking costs a little each time, and what
        // carries one is a custom element or an empty box as a rule.
        if (
          inner === null &&
          element instanceof HTMLElement &&
          (element.childElementCount === 0 || element.localName.includes('-'))
        ) {
          try {
            inner = chrome.dom.openOrClosedShadowRoot(element);
          } catch {
            // Not an element that can carry one.
          }
        }
        if (inner !== null) {
          walk(inner);
        }
      }
    };
    walk(document);
    return found;
  };

  const change = (state: State, element: Styled, styles: Record<string, string>): void => {
    const now = element.getAttribute('style');
    let entry = state.changes.get(element);
    if (entry === undefined) {
      entry = { before: now, after: now, was: new Map() };
      state.changes.set(element, entry);
    }
    const untouched = entry.after === now;
    for (const [property, value] of Object.entries(styles)) {
      if (!entry.was.has(property)) {
        entry.was.set(property, {
          value: element.style.getPropertyValue(property),
          priority: element.style.getPropertyPriority(property),
        });
      }
      element.style.setProperty(property, value, 'important');
    }
    entry.after = untouched ? element.getAttribute('style') : undefined;
  };

  /** Window pixels per pixel of the scrolling area: an app can be zoomed or scaled as a whole. */
  const ratioOf = (state: State): number => {
    const { scroller } = state;
    if (state.documentScrolls || !(scroller instanceof HTMLElement)) {
      return 1;
    }
    const rect = scroller.getBoundingClientRect();
    const ratio =
      scroller.offsetWidth > scroller.offsetHeight
        ? rect.width / scroller.offsetWidth
        : rect.height / scroller.offsetHeight;
    // Element sizes are rounded to whole pixels, which is no zoom.
    return Number.isFinite(ratio) && Math.abs(ratio - 1) > 0.01 ? ratio : 1;
  };

  const look = (state: State): Omit<PageView, 'moved'> => {
    const { scroller, viewport } = state;
    // The window without its scrollbars, to the fraction. The other sizes of it are whole numbers:
    // 914 for 914.9 at 67 %, a row too few in the image.
    const inside = window.visualViewport ?? {
      width: viewport.clientWidth,
      height: viewport.clientHeight,
    };
    const elements = document.getElementsByTagName('*').length;
    const windowState = [
      window.innerWidth,
      window.innerHeight,
      window.devicePixelRatio,
      window.visualViewport?.scale ?? 1,
    ].join(' ');
    if (state.documentScrolls || !(scroller instanceof HTMLElement)) {
      return {
        left: 0,
        top: 0,
        width: inside.width,
        height: inside.height,
        scrollTop: window.scrollY,
        scrollHeight: scroller.scrollHeight,
        elements,
        windowState,
      };
    }
    const ratio = ratioOf(state);
    const rect = scroller.getBoundingClientRect();
    const { clientLeft, clientTop, clientWidth, clientHeight } = scroller;
    // From the edges inwards: borders are exact in the style, scrollbars only the difference of two
    // rounded sizes. Where that is not exact, a pixel of content goes rather than one of a bar stays.
    const style = getComputedStyle(scroller);
    const spare = ratio === 1 && Number.isInteger(window.devicePixelRatio) ? 0 : 1;
    const inset = (side: 'top' | 'right' | 'bottom' | 'left', taken: number): number => {
      const border = Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0;
      const bar = taken - border;
      return (bar > 1 ? taken + spare : border) * ratio;
    };
    const left = Math.max(0, rect.left + inset('left', clientLeft));
    const top = Math.max(0, rect.top + inset('top', clientTop));
    const right = rect.right - inset('right', scroller.offsetWidth - clientLeft - clientWidth);
    const bottom = rect.bottom - inset('bottom', scroller.offsetHeight - clientTop - clientHeight);
    const height = Math.max(0, Math.min(bottom, inside.height) - top);
    return {
      left,
      top,
      width: Math.max(0, Math.min(right, inside.width) - left),
      height,
      scrollTop: scroller.scrollTop * ratio,
      // Less the rows that stay beyond the window's edges however far the area is scrolled.
      scrollHeight: (scroller.scrollHeight - scroller.clientHeight) * ratio + height,
      elements,
      windowState,
    };
  };

  const placeOf = (state: State, element: HTMLElement): Place => {
    let laid = 0;
    for (let box: Element | null = element; box instanceof HTMLElement; box = box.offsetParent) {
      laid += box.offsetTop;
    }
    const { top, scrollTop } = look(state);
    return {
      laid: laid * ratioOf(state),
      drawn: element.getBoundingClientRect().top - top + scrollTop,
    };
  };

  /** Trusted only when the layout and the drawing agree: a parallax effect moves one of them. */
  const moved = (state: State): number => {
    const { anchor } = state;
    if (anchor === undefined || !anchor.element.isConnected) {
      return 0;
    }
    const now = placeOf(state, anchor.element);
    const shift = now.drawn - anchor.drawn;
    if (Math.abs(shift - (now.laid - anchor.laid)) > 1) {
      return 0;
    }
    // In the units Chrome lays out in: in a scaled app, positions are off by a millionth or so.
    return Math.round(shift * 64) / 64;
  };

  if (step === 'prepare') {
    if (document.contentType === 'application/pdf') {
      return { ok: false, reason: 'pdf' } as const;
    }
    // A screenshot shows only the part a trackpad pinch zoomed into, and nothing can undo that.
    if ((window.visualViewport?.scale ?? 1) > 1.01) {
      return { ok: false, reason: 'zoomed' } as const;
    }
    const html = document.documentElement;
    const root = document.scrollingElement ?? html;
    // The html element, but the body in quirks mode (no doctype), where the html element measures
    // its whole content.
    const viewport =
      document.compatMode === 'BackCompat' && document.body !== null ? document.body : html;
    const windowX = window.scrollX;
    const windowY = window.scrollY;
    /** Where every other box this capture scrolls was. */
    const scrolled = new Map<Element, { left: number; top: number }>();
    const state: State = {
      scroller: root,
      documentScrolls: true,
      viewport,
      frame: new Set(),
      startX: windowX,
      screen: 0,
      anchor: undefined,
      changes: new Map(),
      waitedFor: new WeakSet(),
      timer: undefined,
      putBack: () => {
        clearTimeout(state.timer);
        window.removeEventListener('pagehide', state.putBack);
        holder[KEY] = undefined;
        for (const [element, { before, after, was }] of state.changes) {
          if (element.getAttribute('style') === after) {
            if (before === null) {
              element.removeAttribute('style');
            } else {
              element.style.cssText = before;
            }
            continue;
          }
          for (const [property, { value, priority }] of was) {
            // One that the page has set itself meanwhile stays as the page wants it.
            if (element.style.getPropertyPriority(property) !== 'important') {
              continue;
            }
            if (value === '') {
              element.style.removeProperty(property);
            } else {
              element.style.setProperty(property, value, priority);
            }
          }
        }
        for (const [box, was] of scrolled) {
          box.scrollTo({ ...was, behavior: 'instant' });
        }
        window.scrollTo({ left: windowX, top: windowY, behavior: 'instant' });
      },
    };
    holder[KEY] = state;
    window.addEventListener('pagehide', state.putBack);
    state.timer = setTimeout(state.putBack, limits.abandonedMs);

    const elements = everyElement();
    // Such a section has an estimated height until it comes near the window, so the page would
    // change its length with every screen.
    const estimated = elements.filter(
      (element) => getComputedStyle(element).getPropertyValue('content-visibility') === 'auto',
    );
    for (const element of estimated) {
      if (isStyled(element)) {
        change(state, element, { 'content-visibility': 'visible' });
      }
    }

    // An app scrolls inside an element, while its document has next to nothing to scroll. That is
    // most of the window's height, often between other columns; a box with a scrollbar on a page
    // that fits the window is lower.
    const spare = root.scrollHeight - viewport.clientHeight;
    if (spare <= viewport.clientHeight / 2) {
      let largest = 0;
      for (const element of elements) {
        if (
          element === root ||
          !(element instanceof HTMLElement) ||
          element.scrollHeight - element.clientHeight <= Math.max(1, spare) ||
          !['auto', 'scroll', 'overlay'].includes(getComputedStyle(element).overflowY)
        ) {
          continue;
        }
        const rect = element.getBoundingClientRect();
        const width = Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0);
        const height = Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0);
        if (
          width >= window.innerWidth / 3 &&
          height >= window.innerHeight * 0.6 &&
          width * height >= largest
        ) {
          largest = width * height;
          state.scroller = element;
          state.documentScrolls = false;
        }
      }
    }
    const { scroller, documentScrolls } = state;
    for (let box: Element | null = scroller; box !== null; box = around(box)) {
      state.frame.add(box);
    }
    state.frame.add(html);
    if (document.body !== null) {
      state.frame.add(document.body);
    }

    // Smooth scrolling would animate every step, and a snapping page stops elsewhere than asked.
    const scrolling = documentScrolls ? html : scroller;
    if (isStyled(scrolling)) {
      change(state, scrolling, { 'scroll-behavior': 'auto', 'scroll-snap-type': 'none' });
    }
    if (documentScrolls && document.body !== null) {
      change(state, document.body, { 'scroll-behavior': 'auto', 'scroll-snap-type': 'none' });
    }

    // An overlay scrollbar takes no room, so hiding it moves nothing; a classic one takes room
    // and is cut off instead (the measured width leaves it out).
    if (scrolling instanceof HTMLElement) {
      const style = getComputedStyle(scrolling);
      const borders = parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
      const gutter = documentScrolls
        ? window.innerWidth - viewport.clientWidth
        : scrolling.offsetWidth - borders - scrolling.clientWidth;
      if (gutter <= 0) {
        change(state, scrolling, { 'scrollbar-width': 'none' });
      }
    }

    if (!documentScrolls) {
      scrolled.set(scroller, { left: scroller.scrollLeft, top: scroller.scrollTop });
      state.startX = scroller.scrollLeft;
      // The area can reach below the window (a header above a list as tall as the window), and its
      // end is seen only when what is around it scrolls the little it can.
      window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
      for (let box = around(scroller); box !== null; box = around(box)) {
        const { top, bottom } = scroller.getBoundingClientRect();
        const below = Math.min(top, bottom - window.innerHeight);
        if (below > 0) {
          scrolled.set(box, { left: box.scrollLeft, top: box.scrollTop });
          box.scrollBy({ top: below, behavior: 'instant' });
        }
      }
    }
    return {
      ok: true,
      view: { ...look(state), moved: 0 },
      innerWidth: window.innerWidth,
      devicePixelRatio: window.devicePixelRatio,
      url: location.href,
      title: document.title,
    };
  }

  // step === 'scroll' || step === 'ready'
  const state = holder[KEY];
  if (state === undefined) {
    // Another document, or one that was put back: Chrome hands this over as an empty result.
    throw new Error('capture state lost');
  }
  clearTimeout(state.timer);
  state.timer = setTimeout(state.putBack, limits.abandonedMs);

  /** Whether a fixed element scrolls like the rest: it does inside a transformed box. */
  const scrollsAlong = (element: Styled): boolean => {
    let box = element instanceof HTMLElement ? element.offsetParent : null;
    while (box !== null && box !== state.scroller) {
      box = around(box);
    }
    return box !== null;
  };

  /** The element at a content row that is on screen now, and where it is. */
  const anchorAt = (row: number): State['anchor'] => {
    const { left, top, width, scrollTop } = look(state);
    for (const element of document.elementsFromPoint(left + width / 2, top + row - scrollTop)) {
      if (!(element instanceof HTMLElement) || state.frame.has(element)) {
        continue;
      }
      let box: Element | null = element;
      while (box !== null && box !== state.scroller && getComputedStyle(box).position !== 'fixed') {
        box = around(box);
      }
      if (box === state.scroller) {
        return { element, ...placeOf(state, element) };
      }
    }
    return undefined;
  };

  // Two animation frames: the first runs before the new position is painted, the second after.
  // A timer stands in when frames do not come (a tab Chrome throttles).
  const painted = (): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, 250);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    });

  const scroll = async (): Promise<void> => {
    const top = (target.top + moved(state)) / ratioOf(state);
    if (state.documentScrolls) {
      window.scrollTo({ left: state.startX, top, behavior: 'instant' });
    } else {
      state.scroller.scrollTo({ left: state.startX, top, behavior: 'instant' });
    }
    await painted();
  };

  /** Takes what stays in the window out of the way; true when there was something new. */
  const clear = (): boolean => {
    const sticky: Styled[] = [];
    const fixed: Styled[] = [];
    // Looked at on every screen: many a header turns fixed only once the page has scrolled.
    for (const element of everyElement()) {
      if (!isStyled(element) || state.frame.has(element)) {
        continue;
      }
      const style = getComputedStyle(element);
      if (style.position === 'sticky') {
        sticky.push(element);
      } else if (
        // The first screen shows them. A page's background is one too, behind everything.
        target.screen > 0 &&
        style.position === 'fixed' &&
        style.opacity !== '0' &&
        !(Number(style.zIndex) < 0) &&
        !scrollsAlong(element)
      ) {
        fixed.push(element);
      }
    }
    for (const element of sticky) {
      // Unstuck rather than hidden: a relative box with no offset takes exactly the room the
      // sticky one took (so nothing moves) and keeps being the containing block of what is inside
      // it, but stays at its own place, where the screen that shows that place has it.
      change(state, element, {
        position: 'relative',
        top: 'auto',
        right: 'auto',
        bottom: 'auto',
        left: 'auto',
      });
    }
    for (const element of fixed) {
      // Not `visibility`: a visible child would still show, and a field inside lose the focus.
      change(state, element, { transition: 'none', opacity: '0' });
    }
    return sticky.length + fixed.length > 0;
  };

  const inView = (element: Element): boolean => {
    const rect = element.getBoundingClientRect();
    return (
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < window.innerHeight &&
      rect.left < window.innerWidth
    );
  };

  /** Pictures on this screen that are still on their way, then what is fading in. */
  const settle = async (): Promise<void> => {
    const until = performance.now() + limits.lateMs;
    const atMostUntilThen = async (all: Promise<unknown>[]): Promise<void> => {
      await Promise.race([
        Promise.allSettled(all),
        new Promise((resolve) => {
          setTimeout(resolve, Math.max(0, until - performance.now()));
        }),
      ]);
      await painted();
    };
    const pictures = everyElement().filter(
      (element): element is HTMLImageElement =>
        element instanceof HTMLImageElement &&
        !element.complete &&
        !state.waitedFor.has(element) &&
        inView(element),
    );
    if (pictures.length > 0) {
      for (const picture of pictures) {
        state.waitedFor.add(picture); // once: one that never comes must not hold up every screen
      }
      await atMostUntilThen(pictures.map((picture) => picture.decode()));
    }
    const fading = document.getAnimations().filter((animation) => {
      const { effect, currentTime, playbackRate, playState } = animation;
      if (playState !== 'running' || !(effect instanceof KeyframeEffect)) {
        return false;
      }
      // One that goes on for longer, or for ever, is no fade.
      const left =
        (Number(effect.getComputedTiming().endTime) - Number(currentTime)) / playbackRate;
      return left > 0 && left <= limits.lateMs && effect.target !== null && inView(effect.target);
    });
    if (fading.length > 0) {
      await atMostUntilThen(fading.map((animation) => animation.finished));
    }
  };

  if (state.screen !== target.screen) {
    state.screen = target.screen;
    state.anchor = anchorAt(target.seam);
  }
  if (step === 'ready') {
    await settle();
  }
  await scroll();
  if (clear()) {
    await scroll();
  }
  return { ...look(state), moved: moved(state) };
}

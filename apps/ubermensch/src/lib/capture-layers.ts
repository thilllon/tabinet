import type { AreaView, ScrollArea } from '@/lib/capture-area';
import {
  boxAround,
  elementsAt,
  everyElement,
  hasContent,
  hasText,
  isDrawn,
  isInside,
  isOpaque,
  isStyled,
  pixels,
  type Styled,
  zoomOf,
} from '@/lib/capture-dom';
import { addSheet, type Part, type StyleChanges } from '@/lib/capture-styles';

/**
 * What stays where it is in the window while the content scrolls under it: fixed and sticky boxes,
 * and what an app lays over its list. A full-page screenshot shows them as a window as tall as the
 * whole content would: a header at its top, a cookie banner at its end, each once, and a backdrop
 * behind all of it. Inside the page (src/capture-script.ts).
 */

/** Where in the image something belongs that stays in the window. */
export interface Stay {
  belongs: 'top' | 'end' | 'everywhere' | 'nowhere';
  /** Its upper edge on the first screen, below the one of the scrolling area, and its height. */
  top: number;
  height: number;
}

/** How much of a box the content of the page is in front of. */
export type Cover = 'none' | 'some' | 'all';

/** What decides where a box belongs; the calls cost more, and most boxes need none of them. */
export interface Look {
  top: number;
  height: number;
  /** It takes up most of the window. */
  isWide: boolean;
  /** It shows text, a picture or a control rather than a background alone. */
  hasContent(): boolean;
  /** Some of that is text. */
  hasText(): boolean;
  cover(): Cover;
  /** The page shows nothing besides: it draws itself in this box and only takes the scroll position. */
  isAlone(): boolean;
}

export function whereItBelongs(box: Look, viewHeight: number): Stay['belongs'] {
  // A strip down one side of the window goes down the whole page, too.
  const isTall = box.top <= 1 && box.top + box.height >= viewHeight - 1;
  if (box.isWide || (isTall && !box.hasContent())) {
    if (!box.hasContent()) {
      return 'everywhere';
    }
    const cover = box.cover();
    if (cover === 'all' && box.hasText()) {
      return 'end'; // a footer that the page uncovers as it ends
    }
    // Neither behind the content nor all there is: an open dialog, or a first screen of its own.
    return cover === 'none' && !box.isAlone() ? 'top' : 'everywhere';
  }
  const isLow = box.top + box.height / 2 > viewHeight / 2 + 1;
  // A tall one is a column beside the page, which begins where the page does.
  return isLow && (box.height <= viewHeight / 2 || box.cover() === 'all') ? 'end' : 'top';
}

/** Its upper edge on this screen, below the one of the area; `undefined` when it is not on it. */
export function placeOnScreen(
  stay: Stay,
  view: Pick<AreaView, 'height' | 'scrollTop' | 'scrollHeight'>,
): number | undefined {
  if (stay.belongs === 'nowhere') {
    return undefined;
  }
  const below = stay.belongs === 'end' ? Math.max(0, view.scrollHeight - view.height) : 0;
  const top = stay.top + below - view.scrollTop;
  return top < view.height && top + stay.height > 0 ? top : undefined;
}

interface Held extends Stay {
  /** As it was drawn when it got its place. */
  opacity: string;
  clipPath: string;
  /** A background and nothing else is drawn once over the whole content. */
  spans: boolean;
  /** The translation it had, and how much further down this capture has it. */
  own: { x: number; y: number } | undefined;
  shift: number;
}

/** The same for what a style sheet draws before or after an element. */
interface HeldPart extends Stay {
  clipPath: string;
  spans: boolean;
  /** The translation it had, in the units of its style. */
  own: { x: string; y: string };
  /** This capture has a rule for it by now. */
  isChanged: boolean;
}

export interface Layers {
  /**
   * Puts everything that stays in the window where this screen has it. `isSettled`: the page has
   * had its time to react to the scroll position. True when anything changed.
   */
  arrange(screen: number, isSettled: boolean): boolean;
}

/**
 * Not `opacity`, which a script that fades the box would take for the page's own. Nor `visibility`:
 * a visible child would still show, and a field inside lose the focus.
 */
const HIDDEN = { 'clip-path': 'inset(100%)' };
const AT_ONCE = { 'transition-property': 'none' };
/** CSS pixels that a place may be off: page heights are rounded. */
const NEAR = 1.5;
/** The share of the window that "most of it" is. */
const MOST = 0.8;
const PARTS: Part[] = ['::before', '::after'];

/** What makes an element that turns fixed later the box in the page again that it was. */
function flowStyles(style: CSSStyleDeclaration): Record<string, string> {
  const { position, transform, width, height } = style;
  const box = { position, transform, width, height };
  if (position === 'static') {
    return box;
  }
  const { top, left, right } = style;
  return position === 'absolute'
    ? // By its height rather than its lower edge: what it is measured from can still grow.
      { ...box, top, left, right, bottom: 'auto' }
    : { ...box, position: 'relative', top, left, right: 'auto', bottom: 'auto' };
}

/**
 * Whether nothing but its own edges says where a box is drawn. One that is turned, or centred by a
 * transform, lands elsewhere when it gets as tall as the page.
 */
function isUpright(element: Element, style: CSSStyleDeclaration): boolean {
  const { transform, translate, rotate, scale, animationName } = style;
  return (
    zoomOf(element) === 1 &&
    [transform, translate, rotate, scale, animationName].every((value) => value === 'none')
  );
}

/** A box fixed to the window, drawn over the whole content instead. */
function stretched({ scrollTop, scrollHeight }: AreaView): Record<string, string> {
  return {
    ...AT_ONCE,
    top: '0px',
    bottom: 'auto',
    height: `${scrollHeight}px`,
    'max-height': 'none',
    'box-sizing': 'border-box',
    translate: `0px ${-scrollTop}px`,
  };
}

/**
 * An edge where Chrome draws it: at the nearest device pixel. It lays out in 64ths of one, so half
 * a pixel is common, and what a millionth less makes of that is another row.
 */
function onPixel(edge: number): number {
  return Math.round(Math.round(edge * devicePixelRatio * 64) / 64) / devicePixelRatio;
}

/** A computed length in pixels, as `calc(-50% - 10px)`, whose percentages are of `whole`. */
export function lengthOf(length: string, whole: number): number {
  return [...length.matchAll(/([+-]?) ?(-?[\d.]+(?:e-?\d+)?)(px|%)/g)].reduce(
    (sum, [, sign, number, unit]) =>
      sum + (sign === '-' ? -1 : 1) * Number(number) * (unit === '%' ? whole / 100 : 1),
    0,
  );
}

/** The size of a box by its style, with the padding and borders its width can leave out. */
function sizeOf(style: CSSStyleDeclaration): [width: number, height: number] {
  const around = (...sides: string[]): number =>
    style.boxSizing === 'border-box'
      ? 0
      : sides
          .flatMap((side) => [`padding-${side}`, `border-${side}-width`])
          .reduce((sum, property) => sum + pixels(style, property), 0);
  return [
    pixels(style, 'width') + around('left', 'right'),
    pixels(style, 'height') + around('top', 'bottom'),
  ];
}

/** Whether a style draws a picture, which would be blown up to the size of the whole page. */
function drawsPicture(style: CSSStyleDeclaration): boolean {
  const { backgroundImage, maskImage, borderImageSource, content } = style;
  return [backgroundImage, maskImage, borderImageSource, content].some((image) =>
    image.includes('url('),
  );
}

/** Whether boxes fixed inside this one are placed by it, and not by the window. */
function holdsFixed(box: Element): boolean {
  const style = getComputedStyle(box);
  const { transform, translate, scale, rotate, perspective, contain, willChange } = style;
  // Those of the html element apply to the window itself.
  const filters = box === document.documentElement ? [] : [style.filter, style.backdropFilter];
  return (
    [transform, translate, scale, rotate, perspective, ...filters].some(
      (value) => value !== 'none',
    ) ||
    /paint|layout|strict|content/.test(contain) ||
    /transform|translate|scale|rotate|perspective|filter/.test(willChange)
  );
}

export function createLayers(area: ScrollArea, styles: StyleChanges): Layers {
  /** How elements were in the page as long as they were in it. */
  const inPage = new WeakMap<Element, Record<string, string>>();
  /** Those that turned fixed since, and are held in the page. */
  const kept = new Map<Element, Record<string, string>>();
  const stays = new Map<Element, Held>();
  const partStays = {
    '::before': new Map<Element, HeldPart>(),
    '::after': new Map<Element, HeldPart>(),
  };
  /** Boxes in the window that have no size, but something hanging on them: chat buttons do. */
  const hooks = new WeakSet<Element>();
  const sticks = new WeakMap<Element, boolean>();
  /** Where narrow boxes were that have a place of their own. */
  const places = new WeakMap<Element, { row: number; scrollTop: number; text: string }>();

  /** Whether what is fixed in this box scrolls like the rest: it does inside a transformed one. */
  const scrollsAlong = (within: Element | null): boolean => {
    let box = within;
    while (box !== null && !holdsFixed(box)) {
      box = boxAround(box);
    }
    return box !== null && isInside(box, area.scroller);
  };

  /** Whether what is sticky in this box sticks to the area, and not to one that scrolls by itself. */
  const sticksToArea = (within: Element | null): boolean => {
    let box = within;
    while (box !== null && !area.frame.has(box)) {
      const { overflowX, overflowY } = getComputedStyle(box);
      if (/auto|scroll|hidden/.test(`${overflowX} ${overflowY}`)) {
        return false;
      }
      box = boxAround(box);
    }
    return area.documentScrolls || box === area.scroller;
  };

  /** Whether what is in this box goes along with one that has a place of its own. */
  const goesAlong = (within: Element | null): boolean => {
    let box = within;
    while (box !== null && (stays.get(box)?.belongs ?? 'everywhere') === 'everywhere') {
      box = boxAround(box);
    }
    return box !== null;
  };

  /** The part of an element that is in the area as it is on screen. */
  const partInView = (
    element: Element,
    view: AreaView,
  ): Pick<AreaView, 'left' | 'top' | 'width' | 'height'> => {
    const rect = element.getBoundingClientRect();
    const left = Math.max(rect.left, view.left);
    const top = Math.max(rect.top, view.top);
    return {
      left,
      top,
      width: Math.min(rect.right, view.left + view.width) - left,
      height: Math.min(rect.bottom, view.top + view.height) - top,
    };
  };

  const isOnScreen = (element: Styled, style: CSSStyleDeclaration, view: AreaView): boolean => {
    const { width, height } = partInView(element, view);
    return width > 1 && height > 1 && style.opacity !== '0' && style.visibility === 'visible';
  };

  const staysInWindow = (element: Styled, style: CSSStyleDeclaration, view: AreaView): boolean => {
    const { position } = style;
    const box = boxAround(element);
    if (position === 'fixed') {
      // Chrome knows of no box around it as a rule. It names one that is only zoomed, too.
      const isFree = element instanceof HTMLElement && element.offsetParent === null;
      return isFree || !scrollsAlong(box);
    }
    if (box !== null && hooks.has(box)) {
      return true;
    }
    if (area.documentScrolls) {
      return false;
    }
    if (isInside(element, area.scroller)) {
      // In an area that is no containing block, it belongs to a box around the area.
      return (
        position === 'absolute' &&
        element instanceof HTMLElement &&
        element.offsetParent !== null &&
        !isInside(element.offsetParent, area.scroller)
      );
    }
    return (
      (position === 'absolute' || (box !== null && area.frame.has(box))) &&
      isOnScreen(element, style, view)
    );
  };

  /** Whether a box beside the scrolling area in the page lies behind it on the screen. */
  const isBehindArea = (element: Styled, view: AreaView): boolean => {
    const { left, top, width, height } = partInView(element, view);
    const all = elementsAt(left + width / 2, top + height / 2);
    const own = all.findIndex((one) => isInside(one, element));
    // What is fixed inside the area, as the dim of an open dialog, is not its content.
    const content = all.findIndex((one) => area.carries(one));
    return content >= 0 && content < own;
  };

  /** Whether its own style puts a box behind the page, or that of a box around it. */
  const isSentBehind = (element: Styled): boolean => {
    for (let box: Element | null = element; box !== null; box = boxAround(box)) {
      const { zIndex, position } = getComputedStyle(box);
      if (Number(zIndex) < 0 && position !== 'static') {
        return true;
      }
    }
    return false;
  };

  /** How much of a box the content is in front of, by 25 points of what is on screen of it. */
  const coverOf = (element: Styled, view: AreaView): Cover => {
    const { left, top, width, height } = partInView(element, view);
    const shares = [0.1, 0.3, 0.5, 0.7, 0.9];
    let points = 0;
    let under = 0;
    let buried = 0;
    for (const [x, y] of shares.flatMap((down) =>
      shares.map((across) => [across, down] as const),
    )) {
      const all = elementsAt(left + width * x, top + height * y);
      const own = all.findIndex((one) => isInside(one, element));
      const over = all
        .slice(0, Math.max(0, own))
        .filter((one) => !area.frame.has(one) && area.carries(one));
      points += own < 0 ? 0 : 1;
      under += over.length > 0 ? 1 : 0;
      buried += over.some(isOpaque) ? 1 : 0;
    }
    if (points === 0) {
      return 'all'; // cut off here, by a section further down that lets it through
    }
    if (under === 0) {
      // Behind everything by its style, where there happens to be nothing on this screen.
      return isSentBehind(element) ? 'some' : 'none';
    }
    return buried === points ? 'all' : 'some';
  };

  const belongs = (element: Styled, view: AreaView, screen: number): Stay['belongs'] => {
    if (screen > 0) {
      return 'nowhere'; // It came up only later, as a button back to the top does.
    }
    if (!area.documentScrolls && isBehindArea(element, view)) {
      return 'everywhere';
    }
    const { top, width, height } = element.getBoundingClientRect();
    const parts = (): Element[] => [element, ...everyElement(element)];
    return whereItBelongs(
      {
        top: top - view.top,
        height,
        isWide: width * height >= view.width * view.height * MOST,
        hasContent: () => parts().some(hasContent),
        hasText: () => parts().some(hasText),
        cover: () => coverOf(element, view),
        isAlone: () =>
          !everyElement().some((one) => !area.frame.has(one) && isDrawn(one) && area.carries(one)),
      },
      view.height,
    );
  };

  const hold = (element: Styled, style: CSSStyleDeclaration, place: Stay): Held => {
    const { opacity, clipPath, position } = style;
    const isBackground = (): boolean =>
      everyElement(element).length === 0 &&
      !hasContent(element) &&
      ![style, ...PARTS.map((part) => getComputedStyle(element, part))].some(drawsPicture);
    const held = {
      ...place,
      opacity,
      clipPath,
      spans:
        place.belongs === 'everywhere' &&
        area.documentScrolls &&
        position === 'fixed' &&
        isUpright(element, style) &&
        isBackground(),
      own: undefined,
      shift: 0,
    };
    stays.set(element, held);
    return held;
  };

  /** The translation an element has by its own style, in pixels. */
  const translationOf = (element: Styled): { x: number; y: number } => {
    if (getComputedStyle(element).translate === 'none') {
      return { x: 0, y: 0 };
    }
    const before = element.getBoundingClientRect();
    styles.set(element, { translate: 'none' });
    const after = element.getBoundingClientRect();
    return { x: before.left - after.left, y: before.top - after.top };
  };

  const show = (element: Styled, held: Held, view: AreaView): boolean => {
    if (held.belongs === 'everywhere') {
      return held.spans && styles.set(element, stretched(view));
    }
    // A shape of its own would turn into this one step by step.
    const hide = (): boolean =>
      styles.set(element, held.clipPath === 'none' ? HIDDEN : { ...AT_ONCE, ...HIDDEN });
    // A column beside the page gets longer as it loads. What is at the end grows upwards.
    const grown = Math.max(0, element.getBoundingClientRect().height - held.height);
    held.height += grown;
    held.top -= held.belongs === 'end' ? grown : 0;
    const top = placeOnScreen(held, view);
    if (top === undefined) {
      return hide();
    }
    // Only what is not so already: the page's own fades go on, and end as it expects them to.
    const { opacity, clipPath } = getComputedStyle(element);
    const isFaded = opacity !== held.opacity;
    let isNew = clipPath !== held.clipPath && styles.set(element, { 'clip-path': held.clipPath });
    if (isFaded) {
      isNew = styles.set(element, { ...AT_ONCE, opacity: held.opacity }) || isNew;
    }
    const isThere = (): boolean =>
      Math.abs(view.top + top - element.getBoundingClientRect().top) < NEAR;
    if (isThere()) {
      return isNew;
    }
    // One that is sliding there by itself may be there without its transition.
    isNew = styles.set(element, AT_ONCE) || isNew;
    if (isThere()) {
      return isNew;
    }
    held.own ??= translationOf(element);
    // By whole device pixels, or its lines would blur.
    held.shift += onPixel(view.top + top) - onPixel(element.getBoundingClientRect().top);
    isNew =
      styles.set(element, {
        translate: `${held.own.x}px ${held.own.y + held.shift}px`,
      }) || isNew;
    // In a box that is scaled it lands elsewhere: better not at all than in the wrong place.
    return (!isThere() && hide()) || isNew;
  };

  const showPart = (element: Styled, part: Part, held: HeldPart, view: AreaView): boolean => {
    if (held.belongs === 'everywhere') {
      return held.spans && styles.setPart(element, part, stretched(view));
    }
    const top = placeOnScreen(held, view);
    if (top === undefined) {
      held.isChanged = true;
      return styles.setPart(element, part, { ...AT_ONCE, ...HIDDEN });
    }
    const by = onPixel(view.top + top) - onPixel(view.top + held.top);
    if (by === 0 && !held.isChanged) {
      return false; // still where the page has it
    }
    held.isChanged = true;
    return styles.setPart(element, part, {
      ...AT_ONCE,
      'clip-path': held.clipPath,
      translate: `${held.own.x} calc(${held.own.y} + ${by}px)`,
    });
  };

  /** A box that a script moves along with the window, as a shop's quick menu: where it was. */
  const followed = (element: Styled, view: AreaView): Stay | undefined => {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.width > view.width / 3) {
      return undefined;
    }
    const row = rect.top - view.top + view.scrollTop;
    const text = element.textContent?.trim().slice(0, 300) ?? '';
    const last = places.get(element);
    places.set(element, { row, scrollTop: view.scrollTop, text });
    // Without text it could be a cell that its list uses again further down.
    if (last === undefined || text === '' || text !== last.text) {
      return undefined;
    }
    const scrolled = view.scrollTop - last.scrollTop;
    const wasInWindow = (at: number, scrollTop: number): boolean =>
      at + rect.height > scrollTop && at < scrollTop + view.height;
    return scrolled > view.height / 10 &&
      Math.abs(row - last.row - scrolled) < scrolled / 10 &&
      // Not one of a wall of pictures, which are laid out again as they arrive.
      wasInWindow(last.row, last.scrollTop) &&
      wasInWindow(row, view.scrollTop) &&
      area.carries(element) // and not in a fixed box, which stands still as a whole
      ? { belongs: 'top', top: last.row, height: rect.height }
      : undefined;
  };

  /**
   * Takes an animation off an element, which then is what it comes to be as a rule. One that
   * would not be seen without it gets the last of it that can be.
   */
  const endAnimation = (element: Styled, effect: KeyframeEffect): boolean => {
    const end = effect.getKeyframes().findLast(({ opacity }) => Number(opacity) > 0);
    const isNew = styles.set(element, { 'animation-name': 'none' });
    if (end === undefined || getComputedStyle(element).opacity !== '0') {
      return isNew;
    }
    const shown = Object.entries(end).flatMap(([name, value]) =>
      typeof value === 'string' && !['easing', 'composite'].includes(name)
        ? [[name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`), value]]
        : [],
    );
    return styles.set(element, { ...AT_ONCE, ...Object.fromEntries(shown) }) || isNew;
  };

  /** What the loop over the elements does not reach: the page's own boxes, and animations. */
  const arrangePage = (): boolean => {
    let isNew = false;
    for (const element of [document.documentElement, document.body]) {
      if (element === null) {
        continue;
      }
      const { backgroundAttachment, backgroundImage } = getComputedStyle(element);
      // One picture would be blown up to the size of the whole page.
      if (
        area.documentScrolls &&
        backgroundAttachment.includes('fixed') &&
        !backgroundImage.includes('url(')
      ) {
        isNew = styles.set(element, { 'background-attachment': 'scroll' }) || isNew;
      }
    }
    // Blocks that fade in with the scroll position are half there wherever the screen ends. Without
    // the animation they are what they come to be.
    for (const { effect, timeline } of document.getAnimations()) {
      if (
        timeline !== null &&
        !(timeline instanceof DocumentTimeline) &&
        effect instanceof KeyframeEffect &&
        effect.pseudoElement === null &&
        effect.target !== null &&
        isStyled(effect.target) &&
        area.carries(effect.target)
      ) {
        isNew = endAnimation(effect.target, effect) || isNew;
      }
    }
    return isNew;
  };

  /** One element; true when anything changed. */
  const arrangeOne = (
    element: Styled,
    view: AreaView,
    screen: number,
    isSettled: boolean,
  ): boolean => {
    const held = stays.get(element);
    if (held !== undefined) {
      return show(element, held, view);
    }
    const before = kept.get(element);
    if (before !== undefined) {
      return styles.set(element, before);
    }
    const style = getComputedStyle(element);
    const { position } = style;
    let isNew = false;
    if (style.backgroundAttachment.includes('fixed')) {
      isNew = styles.set(element, { 'background-attachment': 'scroll' });
    }
    if (position === 'sticky') {
      const doesStick = sticks.get(element) ?? sticksToArea(boxAround(element));
      const isFirst = screen === 0 && doesStick && !sticks.has(element);
      sticks.set(element, doesStick);
      const { top, height } = element.getBoundingClientRect();
      const isLong =
        height > view.height - Number.parseFloat(style.bottom) && // or that is `auto`
        coverOf(element, view) === 'none'; // one behind the content waits for it to go
      // At its own place, where the screen that shows that place has it. It still sticks sideways.
      isNew = (doesStick && styles.set(element, { top: 'auto', bottom: 'auto' })) || isNew;
      // For a column that sticks by its lower edge, that can be at the end of the page: one taller
      // than the window begins where it is now.
      if (isFirst && isLong && Math.abs(element.getBoundingClientRect().top - top) >= NEAR) {
        const place: Stay = { belongs: 'top', top: top - view.top, height };
        return show(element, hold(element, style, place), view) || isNew;
      }
    }
    // Until the first screen has settled, a header may be on its way back into the page.
    if (screen === 0 && !isSettled) {
      return isNew;
    }
    if (!staysInWindow(element, style, view)) {
      if (element.checkVisibility()) {
        inPage.set(element, flowStyles(style));
      }
      const place =
        position === 'absolute' && isSettled && area.documentScrolls
          ? followed(element, view)
          : undefined;
      return place === undefined
        ? isNew
        : show(element, hold(element, style, place), view) || isNew;
    }
    const flow = inPage.get(element);
    if (position === 'fixed' && flow !== undefined) {
      kept.set(element, flow);
      return styles.set(element, flow) || isNew;
    }
    const { top, width, height } = element.getBoundingClientRect();
    if (width <= 1 || height <= 1) {
      hooks.add(element);
      return isNew;
    }
    if (goesAlong(boxAround(element)) || !isOnScreen(element, style, view)) {
      return isNew;
    }
    const place = { belongs: belongs(element, view, screen), top: top - view.top, height };
    return show(element, hold(element, style, place), view) || isNew;
  };

  /**
   * What a style sheet draws before or after an element, and fixes to the window: the background
   * of a side panel, a gradient behind everything, a dim over it. True when anything changed.
   */
  const arrangePart = (
    element: Styled,
    part: Part,
    view: AreaView,
    screen: number,
    isSettled: boolean,
  ): boolean => {
    const before = partStays[part].get(element);
    if (before !== undefined) {
      return showPart(element, part, before, view);
    }
    const style = getComputedStyle(element, part);
    const { content, position, opacity, visibility, translate, clipPath } = style;
    if (content === 'none' || content === 'normal') {
      return false;
    }
    let isNew =
      style.backgroundAttachment.includes('fixed') &&
      styles.setPart(element, part, { 'background-attachment': 'scroll' });
    if (position === 'sticky' && sticksToArea(element)) {
      isNew = styles.setPart(element, part, { top: 'auto', bottom: 'auto' }) || isNew;
    }
    if (
      position !== 'fixed' ||
      (screen === 0 && !isSettled) ||
      scrollsAlong(element) ||
      goesAlong(element)
    ) {
      return isNew;
    }
    const [width, height] = sizeOf(style);
    // Apart at the spaces, those inside `calc()` left out.
    const [x = '0px', y = '0px'] = translate === 'none' ? [] : translate.split(/ (?![^(]*\))/);
    const down = pixels(style, 'top') + pixels(style, 'margin-top') + lengthOf(y, height);
    const top = down + new DOMMatrixReadOnly(style.transform).m42 - view.top;
    const canBeSeen = opacity !== '0' && visibility === 'visible' && width > 1 && height > 1;
    if (!canBeSeen || top >= view.height || top + height <= 0) {
      return isNew;
    }
    const look: Look = {
      top,
      height,
      isWide: width * height >= view.width * view.height * MOST,
      hasContent: () => false,
      hasText: () => false,
      cover: () => 'none',
      isAlone: () => false,
    };
    const belonging = screen > 0 ? 'nowhere' : whereItBelongs(look, view.height);
    const held: HeldPart = {
      belongs: belonging,
      top,
      height,
      clipPath,
      spans:
        belonging === 'everywhere' &&
        area.documentScrolls &&
        isUpright(element, style) &&
        content === '""' &&
        !drawsPicture(style),
      own: { x, y },
      isChanged: false,
    };
    partStays[part].set(element, held);
    return showPart(element, part, held, view) || isNew;
  };

  return {
    arrange(screen, isSettled) {
      const view = area.view();
      let isNew = arrangePage();
      // What lets clicks through is not found at a point, which is how boxes are told apart.
      const removeSheet =
        screen === 0 && isSettled ? addSheet('*{pointer-events:auto!important}') : undefined;
      try {
        // Looked at on every screen: many a header turns fixed only once the page has scrolled.
        for (const element of everyElement().filter(isStyled)) {
          if (!area.frame.has(element)) {
            isNew = arrangeOne(element, view, screen, isSettled) || isNew;
          }
          for (const part of PARTS) {
            isNew = arrangePart(element, part, view, screen, isSettled) || isNew;
          }
        }
      } finally {
        removeSheet?.();
      }
      return isNew;
    },
  };
}

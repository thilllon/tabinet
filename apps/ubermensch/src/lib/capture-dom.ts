/**
 * The page's elements as a full-page screenshot needs them, inside the page
 * (src/capture-script.ts): with those inside web components, which the page's own calls leave out.
 */

/** An element that styles can be set on. */
export type Styled = HTMLElement | SVGElement;

export function isStyled(element: Element): element is Styled {
  return element instanceof HTMLElement || element instanceof SVGElement;
}

/** The box an element is drawn in: the slot it was put into, its parent, or its host. */
export function boxAround(element: Element): Element | null {
  const root = element.getRootNode();
  return (
    element.assignedSlot ?? element.parentElement ?? (root instanceof ShadowRoot ? root.host : null)
  );
}

/** Whether `element` is `outer` or anywhere inside it. */
export function isInside(element: Element, outer: Element): boolean {
  for (let box: Element | null = element; box !== null; box = boxAround(box)) {
    if (box === outer) {
      return true;
    }
  }
  return false;
}

function shadowRootOf(element: Element): ShadowRoot | null {
  if (element.shadowRoot !== null) {
    return element.shadowRoot;
  }
  // Only an extension can look into a closed one. Asking costs a little each time, and what
  // carries one is a custom element or an empty box as a rule.
  if (
    !(element instanceof HTMLElement) ||
    (element.childElementCount > 0 && !element.localName.includes('-'))
  ) {
    return null;
  }
  try {
    return chrome.dom.openOrClosedShadowRoot(element);
  } catch {
    return null; // not an element that can carry one
  }
}

/** Every element of the page, or in one element of it, a box before what is in it. */
export function everyElement(within?: Element): Element[] {
  const found: Element[] = [];
  const walkInto = (element: Element): void => {
    const inner = shadowRootOf(element);
    if (inner !== null) {
      walk(inner);
    }
  };
  const walk = (from: Document | ShadowRoot | Element): void => {
    for (const element of Array.from(from.querySelectorAll('*'))) {
      found.push(element);
      walkInto(element);
    }
  };
  if (within !== undefined) {
    walkInto(within);
  }
  walk(within ?? document);
  return found;
}

/** A number of CSS pixels in a computed style. */
export function pixels(style: CSSStyleDeclaration, property: string): number {
  return Number.parseFloat(style.getPropertyValue(property)) || 0;
}

/** The CSS `zoom` of an element and all around it. Chrome tells it from 128 on. */
export function zoomOf(element: Element): number {
  const zoom: unknown = Reflect.get(element, 'currentCSSZoom');
  return typeof zoom === 'number' ? zoom : 1;
}

/** What is at a point of the window, from the front to the back. */
export function elementsAt(
  x: number,
  y: number,
  root: Document | ShadowRoot = document,
): Element[] {
  return root.elementsFromPoint(x, y).flatMap((element) => {
    if (element.getRootNode() !== root) {
      return []; // a shadow root also names what it lies in
    }
    const inner = shadowRootOf(element);
    return inner === null ? [element] : [...elementsAt(x, y, inner), element];
  });
}

const PICTURES = 'img,svg,video,canvas,iframe,object,embed';
const CONTROLS = 'input,textarea,select,button,progress,meter';

/** Whether an element can be seen at all: icon sheets and texts for screen readers cannot. */
function hasRoom(element: Element): boolean {
  const { left, right, width, height } = element.getBoundingClientRect();
  const { visibility, opacity } = getComputedStyle(element);
  return (
    width > 1 &&
    height > 1 &&
    right > 0 &&
    left < window.innerWidth &&
    visibility === 'visible' &&
    opacity !== '0'
  );
}

/** Whether an element has text of its own, not only in the elements inside it. */
export function hasText(element: Element): boolean {
  return (
    Array.from(element.childNodes).some(
      (node) => node instanceof Text && node.data.trim() !== '',
    ) && hasRoom(element)
  );
}

/** Whether an element itself has something to show: text, a picture or a control. */
export function hasContent(element: Element): boolean {
  return (element.matches(`${PICTURES},${CONTROLS}`) && hasRoom(element)) || hasText(element);
}

/** Whether an element draws anything at all, its background included. */
export function isDrawn(element: Element): boolean {
  const { backgroundColor, backgroundImage } = getComputedStyle(element);
  // As Chrome writes a colour that shows nothing: `rgba(0, 0, 0, 0)`, or `oklch(0 0 0 / 0)`.
  const isClear = /^rgba\(.*, 0\)$|\/ 0\)$/.test(backgroundColor);
  return hasContent(element) || ((backgroundImage !== 'none' || !isClear) && hasRoom(element));
}

/** Whether nothing behind an element can be seen through it. */
export function isOpaque(element: Element): boolean {
  const { backgroundColor, opacity } = getComputedStyle(element);
  // A colour one can see through is written with its share: `rgba(0, 0, 0, 0.5)`, `oklab(... / 0.5)`.
  return opacity === '1' && !/^rgba|\//.test(backgroundColor);
}

/**
 * Resolves once what was changed is on screen: the first of two animation frames runs before it is
 * painted, the second after. A timer stands in when frames do not come (a tab Chrome throttles).
 */
export function painted(): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 250);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  });
}

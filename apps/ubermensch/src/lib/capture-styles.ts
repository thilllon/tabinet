import type { Styled } from '@/lib/capture-dom';

/** What a style sheet draws before or after the content of an element. */
export type Part = '::before' | '::after';

/**
 * The styles a full-page screenshot sets in the page for as long as it takes (inline and
 * `!important`), and how to put back what was there before. Longhands only: of a shorthand the
 * page has set in part, the old value cannot be asked for.
 */
export interface StyleChanges {
  /** Sets them; true when any of them was not so already. */
  set(element: Styled, styles: Record<string, string>): boolean;
  /** The same for a ::before or ::after, which has no style attribute: by a rule of its own. */
  setPart(element: Styled, part: Part, styles: Record<string, string>): boolean;
  putBack(): void;
}

interface Change {
  /** The style attribute as the page had it, and what of it was in force. */
  before: string | null;
  inForce: string;
  /** As this capture last left it; undefined once the page has changed it too. */
  after: string | null | undefined;
  properties: Map<string, { was: string; priority: string; asked: string; got: string }>;
}

/** On an element whose ::before or ::after has a rule: which one, for the rule to find it. */
export const PART_ATTRIBUTE = 'data-ubermensch-part';

/** Gives the page, or a web component in it, a style sheet; the answer takes it away again. */
export function addSheet(css: string, root: Document | ShadowRoot = document): () => void {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  return () => {
    root.adoptedStyleSheets = root.adoptedStyleSheets.filter((other) => other !== sheet);
  };
}

/** Keeps what comes under the resting mouse pointer from being shown as pointed at. */
export interface PointerShield {
  raise(): void;
  lower(): void;
  /** Nothing is found at a point of the window behind it, so it is down while `look` does that. */
  without<T>(look: () => T): T;
}

export function createPointerShield(): PointerShield {
  let remove: (() => void) | undefined;
  const raise = (): void => {
    remove ??= addSheet('*{pointer-events:none!important}');
  };
  const lower = (): void => {
    remove?.();
    remove = undefined;
  };
  return {
    raise,
    lower,
    without(look) {
      if (remove === undefined) {
        return look();
      }
      lower();
      try {
        return look();
      } finally {
        raise();
      }
    },
  };
}

/** A form with a field named `style` hands out that field when it is asked for its styles. */
function styleOf(element: Styled): CSSStyleDeclaration {
  const { prototype } = element instanceof HTMLElement ? HTMLElement : SVGElement;
  const style: unknown = Reflect.get(prototype, 'style', element);
  return style instanceof CSSStyleDeclaration ? style : element.style;
}

export function createStyleChanges(): StyleChanges {
  const changes = new Map<Styled, Change>();
  const parts = new Map<string, { styles: Record<string, string>; css: string; remove(): void }>();
  const names = new Map<Styled, string>();

  return {
    set(element, styles) {
      const style = styleOf(element);
      const now = element.getAttribute('style');
      const change = changes.get(element) ?? {
        before: now,
        inForce: style.cssText,
        after: now,
        properties: new Map(),
      };
      const untouched = change.after === now;
      let isNew = false;
      for (const [property, asked] of Object.entries(styles)) {
        const value = style.getPropertyValue(property);
        const priority = style.getPropertyPriority(property);
        const own = change.properties.get(property);
        // Chrome writes a value its own way, so the one it made of ours is what is compared.
        const isOurs = own !== undefined && priority === 'important' && value === own.got;
        if (isOurs && own.asked === asked) {
          continue;
        }
        style.setProperty(property, asked, 'important');
        change.properties.set(property, {
          // What the page has set in the meantime is what it wants back.
          ...(isOurs ? { was: own.was, priority: own.priority } : { was: value, priority }),
          asked,
          got: style.getPropertyValue(property),
        });
        isNew = true;
      }
      if (isNew) {
        change.after = untouched ? element.getAttribute('style') : undefined;
        changes.set(element, change);
      }
      return isNew;
    },

    setPart(element, part, styles) {
      const name = names.get(element) ?? String(names.size);
      const selector = `[${PART_ATTRIBUTE}="${name}"]${part}`;
      const before = parts.get(selector);
      const all = { ...before?.styles, ...styles };
      const css = Object.entries(all)
        .map(([property, value]) => `${property}:${value}!important`)
        .join(';');
      if (css === (before?.css ?? '')) {
        return false;
      }
      names.set(element, name);
      element.setAttribute(PART_ATTRIBUTE, name);
      before?.remove();
      const root = element.getRootNode();
      parts.set(selector, {
        styles: all,
        css,
        remove: addSheet(`${selector}{${css}}`, root instanceof ShadowRoot ? root : document),
      });
      return true;
    },

    putBack() {
      for (const [element, { before, inForce, after, properties }] of changes) {
        const style = styleOf(element);
        if (element.getAttribute('style') === after) {
          if (before === null) {
            element.removeAttribute('style');
            continue;
          }
          // A strict page refuses the styles in its own HTML: those must not come into force now.
          style.cssText = inForce;
          if (inForce !== '' && element.getAttribute('style') !== before) {
            element.setAttribute('style', before); // to the letter, for rules that ask for it
          }
          continue;
        }
        for (const [property, { was, priority, got }] of properties) {
          // One that the page has set itself meanwhile stays as the page wants it.
          if (
            style.getPropertyPriority(property) !== 'important' ||
            style.getPropertyValue(property) !== got
          ) {
            continue;
          }
          if (was === '') {
            style.removeProperty(property);
          } else {
            style.setProperty(property, was, priority);
          }
        }
      }
      changes.clear();
      for (const { remove } of parts.values()) {
        remove();
      }
      parts.clear();
      for (const element of names.keys()) {
        element.removeAttribute(PART_ATTRIBUTE);
      }
      names.clear();
    },
  };
}

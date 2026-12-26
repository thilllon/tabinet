import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Styled } from '@/lib/capture-dom';
import { createStyleChanges } from '@/lib/capture-styles';

beforeEach(() => {
  for (const name of ['HTMLElement', 'SVGElement', 'CSSStyleDeclaration']) {
    vi.stubGlobal(name, class {});
  }
});

/** An element with a style attribute, as far as a style change reads and writes it. */
function styled(before: Record<string, string>): Styled {
  const declared = new Map(
    Object.entries(before).map(([name, value]) => [name, { value, priority: '' }]),
  );
  const text = (): string =>
    [...declared]
      .map(([name, { value, priority }]) => `${name}: ${value}${priority && ` !${priority}`};`)
      .join(' ');
  const write = (css: string): void => {
    declared.clear();
    for (const [, name = '', value = '', important] of css.matchAll(
      /([\w-]+): ([^;!]+?)( !important)?;/g,
    )) {
      declared.set(name, { value, priority: important === undefined ? '' : 'important' });
    }
  };
  const style = {
    getPropertyValue: (name: string) => declared.get(name)?.value ?? '',
    getPropertyPriority: (name: string) => declared.get(name)?.priority ?? '',
    setProperty: (name: string, value: string, priority = '') => {
      declared.set(name, { value, priority });
    },
    removeProperty: (name: string) => declared.delete(name),
    get cssText() {
      return text();
    },
    set cssText(css: string) {
      write(css);
    },
  };
  return {
    style,
    getAttribute: () => (declared.size === 0 ? null : text()),
    setAttribute: (_name: string, css: string) => {
      write(css);
    },
    removeAttribute: () => {
      declared.clear();
    },
  } as unknown as Styled;
}

describe('putting the styles of a page back', () => {
  it('leaves an element as it was', () => {
    const element = styled({ top: '10px' });
    const styles = createStyleChanges();
    styles.set(element, { top: 'auto', bottom: 'auto' });
    expect(element.getAttribute('style')).toBe('top: auto !important; bottom: auto !important;');
    styles.putBack();
    expect(element.getAttribute('style')).toBe('top: 10px;');
  });

  it('leaves alone what the page has set itself meanwhile, also as important', () => {
    const element = styled({ top: '10px', bottom: '0px' });
    const styles = createStyleChanges();
    styles.set(element, { top: 'auto', bottom: 'auto', left: 'auto' });
    element.style.setProperty('top', '24px', 'important');
    element.style.setProperty('color', 'red');
    styles.putBack();
    expect(element.getAttribute('style')).toBe('top: 24px !important; bottom: 0px; color: red;');
  });
});

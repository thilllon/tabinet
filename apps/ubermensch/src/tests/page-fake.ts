import { MOUNT_ANCHORS } from '@/lib/docs-dom';
import { HOST_ATTRIBUTE } from '@/lib/path-mount';

/**
 * The little of a Google Docs page the content script touches, installed on `globalThis` (vitest
 * runs without a DOM): the title row it adds its label to, the address and a MutationObserver. A
 * test changes the page through `PageFake` and then lets the script's timer run.
 */

export class FakeElement extends EventTarget {
  className = '';
  textContent = '';
  title = '';
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  shadow: FakeElement | undefined;
  readonly attributes = new Map<string, string>();
  readonly tagName: string;
  readonly ownerDocument: unknown;

  constructor(tagName: string, ownerDocument: unknown) {
    super();
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  attachShadow(): FakeElement {
    this.shadow = new FakeElement('shadow', this.ownerDocument);
    return this.shadow;
  }

  append(child: FakeElement): void {
    child.remove();
    child.parentElement = this;
    this.children.push(child);
  }

  replaceChildren(...children: FakeElement[]): void {
    this.children = children;
  }

  remove(): void {
    const parent = this.parentElement;
    if (parent !== null) {
      parent.children = parent.children.filter((child) => child !== this);
      this.parentElement = null;
    }
  }
}

export interface PageFake {
  /** What each label in the title row says, folders joined with " > ". */
  labels(): string[];
  /** Clicks the button of the first label. */
  click(): void;
  /** Another file in the same page, without a load. */
  goTo(href: string): void;
  /** The next copy of the script gets a world of its own, as after an update of the extension. */
  newWorld(): void;
}

export function installPageFake(href: string): PageFake {
  const observers = new Set<() => void>();
  const page = new EventTarget();
  const titleRow = new FakeElement('div', page);
  const hosts = (): FakeElement[] =>
    titleRow.children.filter((child) => child.getAttribute(HOST_ATTRIBUTE) !== null);
  const row = (host: FakeElement | undefined): FakeElement[] =>
    host?.shadow?.children.at(-1)?.children ?? [];

  Object.assign(page, {
    documentElement: new FakeElement('html', page),
    createElement: (tagName: string) => new FakeElement(tagName, page),
    querySelector: (selector: string) => (selector === MOUNT_ANCHORS[0] ? titleRow : null),
    querySelectorAll: (selector: string) => (selector === `[${HOST_ATTRIBUTE}]` ? hosts() : []),
  });

  const globals = {
    window: new EventTarget(),
    document: page,
    location: { href },
    MutationObserver: class {
      readonly changed: () => void;
      constructor(changed: () => void) {
        this.changed = changed;
      }
      observe(): void {
        observers.add(this.changed);
      }
      disconnect(): void {
        observers.delete(this.changed);
      }
    },
  };
  Object.assign(globalThis, globals);

  return {
    labels: () =>
      hosts().map((host) =>
        row(host)
          .filter((child) => child.className !== 'sep')
          .map((child) => child.textContent)
          .join(' > '),
      ),
    click: () => {
      row(hosts()[0])[0]?.dispatchEvent(new Event('click'));
    },
    goTo: (next) => {
      globals.location.href = next;
      observers.forEach((changed) => changed());
    },
    newWorld: () => {
      Reflect.set(globalThis, 'window', new EventTarget());
    },
  };
}

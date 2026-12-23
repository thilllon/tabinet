import { ACCOUNT_SELECTORS, MOUNT_ANCHORS } from '@/lib/docs-dom';
import { HOST_ATTRIBUTE } from '@/lib/path-mount';

/**
 * The little of a Google Docs page the content script touches, installed on `globalThis` (vitest
 * runs without a DOM): the title row it adds its label to, the address, focus and visibility, and a
 * MutationObserver. A test changes the page through `PageFake` and then lets the script's timer run.
 * There is no layout: the test says where the label and Google's buttons are.
 */

export class FakeElement extends EventTarget {
  className = '';
  textContent = '';
  title = '';
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  shadow: FakeElement | undefined;
  /** Where the element is in the title row; with less room it ends earlier. */
  box = { left: 0, right: 0 };
  readonly styles = new Map<string, string>();
  readonly style = {
    setProperty: (name: string, value: string): void => {
      this.styles.set(name, value);
    },
  };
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

  getBoundingClientRect(): { left: number; right: number } {
    const { left, right } = this.box;
    const room = Number.parseFloat(this.styles.get('--room') ?? '');
    return { left, right: Number.isNaN(room) ? right : Math.min(right, left + room) };
  }

  get clientWidth(): number {
    const { left, right } = this.getBoundingClientRect();
    return right - left;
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

/** A frame in the page. The window of another site's can be had, but not touched, as in Chrome. */
export class FakeFrame extends FakeElement {
  readonly contentWindow: object;

  constructor(ownerDocument: unknown, sameSite: boolean) {
    super('iframe', ownerDocument);
    this.contentWindow = sameSite
      ? new EventTarget()
      : new Proxy(
          {},
          {
            get: () => {
              throw new Error('Blocked a frame from accessing a cross-origin frame.');
            },
          },
        );
  }

  /** The caret comes back to this frame: only its own window hears of it. */
  focused(): void {
    if (this.contentWindow instanceof EventTarget) {
      this.contentWindow.dispatchEvent(new Event('focus'));
    }
  }
}

export interface PageFake {
  /** What each label in the title row says, folders joined with " > ". */
  labels(): string[];
  /** The first folder, text or button of the first label, as drawn. */
  drawn(): FakeElement | undefined;
  /** Clicks the button of the first label. */
  click(): void;
  /** Another file in the same page, without a load. */
  goTo(href: string): void;
  /** From now on the label is here at its full width, and Google's buttons there. */
  layOut(boxes: { label: [number, number]; buttons: [number, number] }): void;
  /** The same, because the window gets another width. */
  resized(boxes: { label: [number, number]; buttons: [number, number] }): void;
  /** Where the first label is in the title row. */
  place(): [number, number];
  /** Google's account button is drawn, with this address on it, or taken away. */
  signedInAs(email: string | undefined): void;
  /** Another tab comes to the front, or this one does. */
  hidden(): void;
  shown(): void;
  /** The page itself gets the focus. */
  focused(): void;
  /** Back in the browser's history to this page, which Chrome had kept as it was. */
  backFromCache(): void;
  /** The caret goes from the page into a frame, which takes the focus for itself. */
  enterFrame(sameSite: boolean): FakeFrame;
  /** The next copy of the script gets a world of its own, as after an update of the extension. */
  newWorld(): void;
}

export function installPageFake(href: string): PageFake {
  const observers = new Set<() => void>();
  const page = new EventTarget();
  const titleRow = new FakeElement('div', page);
  const buttons = new FakeElement('div', page);
  const hosts = (): FakeElement[] =>
    titleRow.children.filter((child) => child.getAttribute(HOST_ATTRIBUTE) !== null);
  const row = (host: FakeElement | undefined): FakeElement[] =>
    host?.shadow?.children.at(-1)?.children ?? [];

  const body = new FakeElement('body', page);
  const accountButton = new FakeElement('a', page);
  const elements = (selector: string): FakeElement[] => {
    if (selector === `[${HOST_ATTRIBUTE}]`) {
      return hosts();
    }
    return selector === ACCOUNT_SELECTORS[0] ? [accountButton] : [];
  };
  const pageChanged = (): void => {
    observers.forEach((changed) => changed());
  };
  Object.assign(page, {
    documentElement: new FakeElement('html', page),
    activeElement: body,
    visibilityState: 'visible',
    createElement: (tagName: string) => new FakeElement(tagName, page),
    querySelector: (selector: string) =>
      selector === MOUNT_ANCHORS[0]
        ? titleRow
        : selector === '.docs-titlebar-buttons'
          ? buttons
          : null,
    querySelectorAll: elements,
  });

  const globals = {
    window: new EventTarget(),
    document: page,
    location: { href },
    HTMLIFrameElement: FakeFrame,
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
  const visibility = (visibilityState: string): void => {
    Object.assign(page, { visibilityState });
    page.dispatchEvent(new Event('visibilitychange'));
  };

  const layOut: PageFake['layOut'] = (boxes) => {
    buttons.box = { left: boxes.buttons[0], right: boxes.buttons[1] };
    hosts().forEach((host) => {
      host.box = { left: boxes.label[0], right: boxes.label[1] };
    });
  };

  return {
    labels: () =>
      hosts().map((host) =>
        row(host)
          .filter((child) => child.className !== 'sep')
          .map((child) => child.textContent)
          .join(' > '),
      ),
    drawn: () => row(hosts()[0])[0],
    click: () => {
      row(hosts()[0])[0]?.dispatchEvent(new Event('click'));
    },
    goTo: (next) => {
      globals.location.href = next;
      pageChanged();
    },
    layOut,
    resized: (boxes) => {
      layOut(boxes);
      globals.window.dispatchEvent(new Event('resize'));
    },
    place: () => {
      const { left, right } = hosts()[0]?.getBoundingClientRect() ?? { left: 0, right: 0 };
      return [left, right];
    },
    signedInAs: (email) => {
      accountButton.setAttribute(
        'aria-label',
        email === undefined ? '' : `Google Account: ${email}`,
      );
      pageChanged();
    },
    hidden: () => {
      visibility('hidden');
    },
    shown: () => {
      visibility('visible');
    },
    focused: () => {
      Object.assign(page, { activeElement: body });
      globals.window.dispatchEvent(new Event('focus'));
    },
    backFromCache: () => {
      globals.window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    },
    enterFrame: (sameSite) => {
      const frame = new FakeFrame(page, sameSite);
      Object.assign(page, { activeElement: frame });
      globals.window.dispatchEvent(new Event('blur'));
      return frame;
    },
    newWorld: () => {
      Reflect.set(globalThis, 'window', new EventTarget());
    },
  };
}

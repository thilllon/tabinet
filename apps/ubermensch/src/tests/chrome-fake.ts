import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * In-memory fake of the `chrome.*` subset Übermensch uses (promise forms only): i18n read from
 * public/_locales, `storage.session` and `storage.sync`, `permissions`, `scripting`, `tabs`,
 * `identity`, `contextMenus`, `commands`, the `action` badge, messages both ways and the events the
 * worker listens to. The single cast to `typeof chrome` is at the end of
 * `createChromeFake()`.
 */

interface FakeEvent<T extends (...args: never[]) => unknown> {
  addListener(callback: T): void;
  removeListener(callback: T): void;
  hasListener(callback: T): boolean;
  emit(...args: Parameters<T>): ReturnType<T>[];
}

function makeEvent<T extends (...args: never[]) => unknown>(): FakeEvent<T> {
  const listeners = new Set<T>();
  return {
    addListener: (callback) => {
      listeners.add(callback);
    },
    removeListener: (callback) => {
      listeners.delete(callback);
    },
    hasListener: (callback) => listeners.has(callback),
    emit: (...args) => Array.from(listeners, (callback) => callback(...args) as ReturnType<T>),
  };
}

const LOCALES_DIR = path.resolve(import.meta.dirname, '../../public/_locales');

interface MessageEntry {
  message: string;
}

/** One language's messages, read from public/_locales. */
export function readLocale(code: string): Record<string, MessageEntry> {
  const parsed: unknown = JSON.parse(
    readFileSync(path.join(LOCALES_DIR, code, 'messages.json'), 'utf8'),
  );
  const out: Record<string, MessageEntry> = {};
  if (typeof parsed === 'object' && parsed !== null) {
    for (const [key, value] of Object.entries(parsed)) {
      const message: unknown =
        typeof value === 'object' && value !== null ? Reflect.get(value, 'message') : undefined;
      if (typeof message === 'string') {
        out[key] = { message };
      }
    }
  }
  return out;
}

/** Chrome's substitution rules for the subset the messages use: `$1`..`$9` and `$$`. */
export function formatChromeMessage(message: string, subs: string[]): string {
  return message.replace(/\$(\$|[1-9])/g, (_match, token: string) =>
    token === '$' ? '$' : (subs[Number(token) - 1] ?? ''),
  );
}

export interface FakeState {
  session: Map<string, unknown>;
  grantedOrigins: Set<string>;
  optionalOrigins: Set<string>;
  permissionAnswer: boolean;
  registered: Map<string, chrome.scripting.RegisteredContentScript>;
  /**
   * `script` says how a copy of the content script in the tab takes a message: it is there, or the
   * tab is frozen and the message waits, as an injection does. Without it Chrome rejects the message.
   * All of them are in the one window there is, so one at most is `active`.
   */
  tabs: {
    id: number;
    url: string;
    active?: boolean;
    discarded?: boolean;
    script?: 'running' | 'frozen';
  }[];
  injected: { tabId: number; files: string[] }[];
  /** Messages sent to tabs, in order, also the ones nobody was there to take. */
  tabMessages: { tabId: number; message: unknown }[];
  /** The worker's side of `runtime.sendMessage`, for tests of the content script. */
  answer: (message: unknown) => unknown;
  /** Messages the content script sent. */
  asked: unknown[];
  /** What `launchWebAuthFlow` answers: a redirect URL, an Error, or a function of the request. */
  authAnswer: string | Error | ((url: string) => string | Error);
  authRequests: string[];
  optionsOpened: number;
  language: string;
  sync: Map<string, unknown>;
  menus: chrome.contextMenus.CreateProperties[];
  commands: chrome.commands.Command[];
  /** Per tab id: the badge text and tooltip last set for that tab. */
  badges: Map<number, { text?: string; title?: string; color?: string }>;
  fileAccess: boolean;
  createdTabs: chrome.tabs.CreateProperties[];
}

export interface ChromeFake {
  chrome: typeof chrome;
  state: FakeState;
  fire: {
    installed(reason?: 'install' | 'update'): void;
    startup(): void;
    actionClicked(): void;
    command(name: string, tab?: chrome.tabs.Tab): void;
    menuClicked(menuItemId: string, tab?: chrome.tabs.Tab): void;
    message(message: unknown, sender?: chrome.runtime.MessageSender): Promise<unknown>;
    tabRemoved(tabId: number): void;
    /** The extension goes away under its pages: what a copy left in one still sees of `chrome`. */
    invalidated(): void;
  };
}

export const FAKE_EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';

export function createChromeFake(): ChromeFake {
  const state: FakeState = {
    session: new Map(),
    grantedOrigins: new Set(),
    optionalOrigins: new Set(['https://docs.google.com/*']),
    permissionAnswer: true,
    registered: new Map(),
    tabs: [],
    injected: [],
    tabMessages: [],
    answer: () => undefined,
    asked: [],
    authAnswer: new Error('The user did not approve access.'),
    authRequests: [],
    optionsOpened: 0,
    language: 'en',
    sync: new Map(),
    menus: [],
    commands: [],
    badges: new Map(),
    fileAccess: false,
    createdTabs: [],
  };

  const storageChanged =
    makeEvent<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void>();
  const permissionsAdded = makeEvent<(permissions: chrome.permissions.Permissions) => void>();
  const permissionsRemoved = makeEvent<(permissions: chrome.permissions.Permissions) => void>();
  const tabRemoved = makeEvent<(tabId: number) => void>();
  const installed = makeEvent<(details: { reason: string }) => void>();
  const startup = makeEvent<() => void>();
  const actionClicked = makeEvent<(tab: unknown) => void>();
  const commandEvent = makeEvent<(command: string, tab?: chrome.tabs.Tab) => void>();
  const menuClicked =
    makeEvent<(info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) => void>();
  const badge = (tabId: number | undefined) => {
    const key = tabId ?? -1;
    const entry = state.badges.get(key) ?? {};
    state.badges.set(key, entry);
    return entry;
  };
  const messageEvent =
    makeEvent<
      (
        message: unknown,
        sender: chrome.runtime.MessageSender,
        sendResponse: (response: unknown) => void,
      ) => boolean | undefined
    >();

  const clone = <T>(value: T): T => structuredClone(value);

  const session = {
    get: async (keys: string | string[] | null): Promise<Record<string, unknown>> => {
      const out: Record<string, unknown> = {};
      const wanted =
        keys === null ? [...state.session.keys()] : typeof keys === 'string' ? [keys] : keys;
      for (const key of wanted) {
        if (state.session.has(key)) {
          out[key] = clone(state.session.get(key));
        }
      }
      return out;
    },
    set: async (items: Record<string, unknown>): Promise<void> => {
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const [key, value] of Object.entries(items)) {
        changes[key] = { oldValue: state.session.get(key), newValue: clone(value) };
        state.session.set(key, clone(value));
      }
      storageChanged.emit(changes, 'session');
    },
    remove: async (keys: string | string[]): Promise<void> => {
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const key of typeof keys === 'string' ? [keys] : keys) {
        if (state.session.has(key)) {
          changes[key] = { oldValue: state.session.get(key) };
          state.session.delete(key);
        }
      }
      storageChanged.emit(changes, 'session');
    },
  };

  const sync = {
    get: async (keys: string | string[] | null): Promise<Record<string, unknown>> => {
      const out: Record<string, unknown> = {};
      const wanted =
        keys === null ? [...state.sync.keys()] : typeof keys === 'string' ? [keys] : keys;
      for (const key of wanted) {
        if (state.sync.has(key)) {
          out[key] = clone(state.sync.get(key));
        }
      }
      return out;
    },
    set: async (items: Record<string, unknown>): Promise<void> => {
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const [key, value] of Object.entries(items)) {
        changes[key] = { oldValue: state.sync.get(key), newValue: clone(value) };
        state.sync.set(key, clone(value));
      }
      storageChanged.emit(changes, 'sync');
    },
  };

  const originsOf = (permissions: chrome.permissions.Permissions): string[] =>
    permissions.origins ?? [];

  const fake = {
    i18n: {
      getMessage: (key: string, subs?: string | string[]): string => {
        const entry = readLocale(state.language)[key] ?? readLocale('en')[key];
        if (entry === undefined) {
          return '';
        }
        return formatChromeMessage(
          entry.message,
          subs === undefined ? [] : typeof subs === 'string' ? [subs] : subs,
        );
      },
      getUILanguage: () => state.language,
    },
    storage: { session, sync, onChanged: storageChanged },
    permissions: {
      contains: async (permissions: chrome.permissions.Permissions) =>
        originsOf(permissions).every((origin) => state.grantedOrigins.has(origin)),
      request: async (permissions: chrome.permissions.Permissions) => {
        const origins = originsOf(permissions);
        if (!origins.every((origin) => state.optionalOrigins.has(origin))) {
          throw new Error('Only permissions specified in the manifest may be requested.');
        }
        if (!state.permissionAnswer) {
          return false;
        }
        const added = origins.filter((origin) => !state.grantedOrigins.has(origin));
        added.forEach((origin) => state.grantedOrigins.add(origin));
        if (added.length > 0) {
          permissionsAdded.emit({ origins: added });
        }
        return true;
      },
      remove: async (permissions: chrome.permissions.Permissions) => {
        const removed = originsOf(permissions).filter((origin) =>
          state.grantedOrigins.delete(origin),
        );
        if (removed.length > 0) {
          permissionsRemoved.emit({ origins: removed });
        }
        return true;
      },
      onAdded: permissionsAdded,
      onRemoved: permissionsRemoved,
    },
    scripting: {
      getRegisteredContentScripts: async (filter?: { ids?: string[] }) =>
        [...state.registered.values()].filter(
          (script) => filter?.ids === undefined || filter.ids.includes(script.id),
        ),
      registerContentScripts: async (scripts: chrome.scripting.RegisteredContentScript[]) => {
        for (const script of scripts) {
          if (state.registered.has(script.id)) {
            throw new Error(`Duplicate script ID '${script.id}'`);
          }
          state.registered.set(script.id, clone(script));
        }
      },
      updateContentScripts: async (scripts: chrome.scripting.RegisteredContentScript[]) => {
        for (const script of scripts) {
          if (!state.registered.has(script.id)) {
            throw new Error(`Nonexistent script ID '${script.id}'`);
          }
          state.registered.set(script.id, clone(script));
        }
      },
      unregisterContentScripts: async (filter?: { ids?: string[] }) => {
        for (const id of filter?.ids ?? [...state.registered.keys()]) {
          state.registered.delete(id);
        }
      },
      executeScript: async (injection: { target: { tabId: number }; files?: string[] }) => {
        const tab = state.tabs.find((candidate) => candidate.id === injection.target.tabId);
        if (tab === undefined || tab.discarded === true) {
          throw new Error(`No tab with id: ${injection.target.tabId}`);
        }
        if (!state.grantedOrigins.has('https://docs.google.com/*')) {
          throw new Error('Cannot access contents of the page.');
        }
        if (tab.script === 'frozen') {
          return new Promise(() => {});
        }
        state.injected.push({ tabId: tab.id, files: injection.files ?? [] });
        return [{ frameId: 0, result: undefined }];
      },
    },
    tabs: {
      onRemoved: tabRemoved,
      // Match patterns as the code uses them: a scheme, a host and a path ending in `*`.
      query: async (query: { url?: string | string[]; active?: boolean }) => {
        const patterns =
          query.url === undefined
            ? undefined
            : typeof query.url === 'string'
              ? [query.url]
              : query.url;
        return state.tabs
          .filter(
            (tab) =>
              (query.active === undefined || (tab.active ?? false) === query.active) &&
              (patterns === undefined ||
                patterns.some((pattern) => tab.url.startsWith(pattern.replace(/\*$/, '')))),
          )
          .map((tab) => clone(tab));
      },
      sendMessage: async (tabId: number, message: unknown) => {
        state.tabMessages.push({ tabId, message: clone(message) });
        const script = state.tabs.find((tab) => tab.id === tabId)?.script;
        if (script === 'frozen') {
          return new Promise(() => {});
        }
        if (script === undefined) {
          throw new Error('Could not establish connection. Receiving end does not exist.');
        }
        return undefined;
      },
      get: async (tabId: number) => {
        const tab = state.tabs.find((candidate) => candidate.id === tabId);
        if (tab === undefined) {
          throw new Error(`No tab with id: ${tabId}.`);
        }
        return clone(tab);
      },
      create: async (properties: chrome.tabs.CreateProperties) => {
        state.createdTabs.push(clone(properties));
        const id = 1000 + state.createdTabs.length;
        return { id, url: properties.url ?? '' };
      },
    },
    contextMenus: {
      // The callback form only, as in Chrome before 123 (the floor is 111): no promise comes
      // back, and the items go a moment later, so code that awaits it races its own create().
      removeAll: (callback?: () => void): undefined => {
        setTimeout(() => {
          state.menus = [];
          callback?.();
        }, 0);
        return undefined;
      },
      create: (properties: chrome.contextMenus.CreateProperties) => {
        if (state.menus.some((menu) => menu.id === properties.id)) {
          throw new Error(`Cannot create item with duplicate id ${String(properties.id)}`);
        }
        state.menus.push(clone(properties));
        return properties.id ?? '';
      },
      onClicked: menuClicked,
    },
    commands: {
      getAll: async () => clone(state.commands),
      onCommand: commandEvent,
    },
    extension: {
      isAllowedFileSchemeAccess: async () => state.fileAccess,
    },
    identity: {
      getRedirectURL: (pathPart?: string) =>
        `https://${FAKE_EXTENSION_ID}.chromiumapp.org/${pathPart ?? ''}`,
      launchWebAuthFlow: async (details: { url: string; interactive?: boolean }) => {
        state.authRequests.push(details.url);
        const answer =
          typeof state.authAnswer === 'function' ? state.authAnswer(details.url) : state.authAnswer;
        if (answer instanceof Error) {
          throw answer;
        }
        return answer;
      },
    },
    runtime: {
      id: FAKE_EXTENSION_ID,
      onInstalled: installed,
      onStartup: startup,
      onMessage: messageEvent,
      openOptionsPage: async () => {
        state.optionsOpened += 1;
      },
      sendMessage: async (message: unknown) => {
        state.asked.push(clone(message));
        return state.answer(message);
      },
    },
    action: {
      onClicked: actionClicked,
      setBadgeText: async (details: { tabId?: number; text: string }) => {
        badge(details.tabId).text = details.text;
      },
      setBadgeBackgroundColor: async (details: { tabId?: number; color: string }) => {
        badge(details.tabId).color = details.color;
      },
      setTitle: async (details: { tabId?: number; title: string }) => {
        badge(details.tabId).title = details.title;
      },
    },
  };

  return {
    // The fake covers only what the extension calls; this is the one place it stands in for the
    // whole `chrome` namespace.
    chrome: fake as unknown as typeof chrome,
    state,
    fire: {
      installed: (reason = 'install') => {
        installed.emit({ reason });
      },
      startup: () => {
        startup.emit();
      },
      actionClicked: () => {
        actionClicked.emit({});
      },
      command: (name, tab) => {
        commandEvent.emit(name, tab);
      },
      menuClicked: (menuItemId, tab) => {
        menuClicked.emit({ menuItemId, editable: false, pageUrl: tab?.url }, tab);
      },
      tabRemoved: (tabId) => {
        tabRemoved.emit(tabId);
      },
      message: (message, sender = { id: FAKE_EXTENSION_ID }) =>
        new Promise((resolve) => {
          const results = messageEvent.emit(message, sender, resolve);
          if (!results.includes(true)) {
            resolve(undefined);
          }
        }),
      invalidated: () => {
        const gone = (): never => {
          throw new Error('Extension context invalidated.');
        };
        Object.assign(fake.runtime, { id: undefined, sendMessage: gone });
        Object.assign(fake.i18n, { getMessage: gone });
      },
    },
  };
}

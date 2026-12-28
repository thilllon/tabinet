import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatMessage, toCatalog } from '@/lib/i18n';
import { UI_LANGUAGE_KEY } from '@/lib/ui-language';

import { fetchPackagedFile, getChromeFake, readLocaleFile } from './chrome-fake';

/** Lets every pending promise chain in the worker run to its end. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 200; turn++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function openTabs(keys: string[]): Promise<void> {
  for (const key of keys) {
    await chrome.tabs.create({ url: `https://example.com/${key}`, active: false });
  }
}

async function strip(): Promise<string[]> {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  return tabs
    .sort((a, b) => a.index - b.index)
    .map((tab) => new URL(tab.url ?? 'about:blank').pathname.slice(1));
}

describe('icon click', () => {
  beforeEach(async () => {
    // The listeners must land on this test's fake, so the worker is imported after it exists.
    vi.resetModules();
    await import('@/service-worker');
  });

  it('sorts the focused window by url', async () => {
    await openTabs(['b', 'd', 'a', 'c']);
    getChromeFake().fire.actionClicked();
    await settle();
    expect(await strip()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('moves nothing when the window is already sorted', async () => {
    await openTabs(['a', 'b', 'c', 'd']);
    const move = vi.spyOn(chrome.tabs, 'move');
    getChromeFake().fire.actionClicked();
    await settle();
    expect(move).not.toHaveBeenCalled();
    expect(await strip()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('moves only the tab that is out of place', async () => {
    await openTabs(['d', 'a', 'b', 'c']);
    const move = vi.spyOn(chrome.tabs, 'move');
    getChromeFake().fire.actionClicked();
    await settle();
    expect(await strip()).toEqual(['a', 'b', 'c', 'd']);
    expect(move).toHaveBeenCalledTimes(1);
    expect(move.mock.calls[0][0]).toHaveLength(1);
  });

  it('ends sorted after a double click', async () => {
    // A move plan is only right for the order it was made from. Two runs side by side would both
    // plan from the same order and the second would undo part of the first.
    await openTabs(['b', 'd', 'a', 'c']);
    getChromeFake().fire.actionClicked();
    getChromeFake().fire.actionClicked();
    await settle();
    expect(await strip()).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('group tabs by site', () => {
  /** The strip without its first tab, as `host/path`, with `[title]` in front of a tab in a group and `*` after the active. */
  async function groupedStrip(): Promise<string[]> {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    return Promise.all(
      tabs.slice(1).map(async (tab) => {
        const { host, pathname } = new URL(tab.url ?? 'about:blank');
        const title =
          tab.groupId > -1 ? `[${(await chrome.tabGroups.get(tab.groupId)).title}] ` : '';
        return `${title}${host}${pathname}${tab.active ? '*' : ''}`;
      }),
    );
  }

  async function open(...pages: string[]): Promise<number[]> {
    const ids: number[] = [];
    for (const page of pages) {
      const tab = await chrome.tabs.create({ url: `https://${page}`, active: false });
      ids.push(tab.id ?? -1);
    }
    return ids;
  }

  async function click(): Promise<void> {
    getChromeFake().fire.actionClicked();
    await settle();
  }

  beforeEach(async () => {
    vi.resetModules();
    await import('@/service-worker');
    // Pinned and active, so that none of the tabs under test is.
    await chrome.tabs.create({ url: 'https://first.test/', pinned: true, active: true });
  });

  it('makes no group while the option is off, which is the default', async () => {
    await open('b.test/2', 'a.test/1', 'b.test/1');
    const group = vi.spyOn(chrome.tabs, 'group');
    await click();
    expect(await groupedStrip()).toEqual(['a.test/1', 'b.test/1', 'b.test/2']);
    expect(group).not.toHaveBeenCalled();
  });

  it('makes a group for each site with two tabs, then sorts groups and tabs', async () => {
    await chrome.storage.sync.set({ groupBySite: true });
    await open('c.test/2', 'b.test/2', 'x.test/', 'a.test/', 'c.test/1', 'www.b.test/1');
    await click();
    expect(await groupedStrip()).toEqual([
      '[b.test] www.b.test/1',
      '[b.test] b.test/2',
      '[c.test] c.test/1',
      '[c.test] c.test/2',
      'a.test/',
      'x.test/',
    ]);
  });

  it('changes nothing on a second click, and takes a new tab into its group', async () => {
    await chrome.storage.sync.set({ groupBySite: true });
    await open('b.test/2', 'a.test/', 'b.test/3');
    await click();
    const group = vi.spyOn(chrome.tabs, 'group');
    const move = vi.spyOn(chrome.tabs, 'move');
    await click();
    expect(group).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
    await open('b.test/1');
    await click();
    expect(await groupedStrip()).toEqual([
      '[b.test] b.test/1',
      '[b.test] b.test/2',
      '[b.test] b.test/3',
      'a.test/',
    ]);
  });

  it('never activates another tab, and leaves the groups somebody made alone', async () => {
    await chrome.storage.sync.set({ groupBySite: true });
    const [work, , active] = await open('b.test/1', 'b.test/2', 'b.test/3', 'a.test/');
    const own = await chrome.tabs.group({ tabIds: [work ?? -1] });
    await chrome.tabGroups.update(own, { title: 'Work', collapsed: true });
    await chrome.tabs.update(active ?? -1, { active: true });
    const activated = vi.fn();
    chrome.tabs.onActivated.addListener(activated);
    await click();
    expect(await groupedStrip()).toEqual([
      '[b.test] b.test/2',
      '[b.test] b.test/3*',
      '[Work] b.test/1',
      'a.test/',
    ]);
    expect(activated).not.toHaveBeenCalled();
    expect((await chrome.tabGroups.get(own)).collapsed).toBe(true);
  });

  it('sorts and groups even while a duplicate page asks before it closes', async () => {
    await chrome.storage.sync.set({ groupBySite: true });
    await open('b.test/2', 'a.test/', 'a.test/', 'b.test/1');
    // Chrome answers `tabs.remove` only once the person has answered "Leave site?".
    const remove = vi
      .spyOn(chrome.tabs, 'remove')
      .mockImplementation(() => new Promise<void>(() => undefined));
    await click();
    expect(await groupedStrip()).toEqual([
      '[b.test] b.test/1',
      '[b.test] b.test/2',
      'a.test/',
      'a.test/',
    ]);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('collects duplicates in their own group, and the rest of the site in its group', async () => {
    await chrome.storage.sync.set({ groupBySite: true, duplicateTabHandling: 'group' });
    await open('a.test/1', 'a.test/1', 'a.test/2', 'a.test/3', 'b.test/1', 'b.test/1');
    await click();
    expect(await groupedStrip()).toEqual([
      '[a.test] a.test/2',
      '[a.test] a.test/3',
      '[a.test (2)] a.test/1',
      '[a.test (2)] a.test/1',
      '[b.test (2)] b.test/1',
      '[b.test (2)] b.test/1',
    ]);
  });

  it('leaves no group with one tab after closing duplicates', async () => {
    await chrome.storage.sync.set({ groupBySite: true });
    await open('a.test/', 'a.test/', 'b.test/');
    await click();
    expect(await groupedStrip()).toEqual(['a.test/', 'b.test/']);
  });

  it('keeps the pinned or grouped copy of a duplicate, wherever the loose one is', async () => {
    await chrome.storage.sync.set({ groupBySite: true });
    const [, grouped, other] = await open('a.test/1', 'a.test/1', 'c.test/', 'first.test/');
    const own = await chrome.tabs.group({ tabIds: [grouped ?? -1, other ?? -1] });
    await chrome.tabGroups.update(own, { title: 'Work' });
    await click();
    expect(await groupedStrip()).toEqual(['[Work] a.test/1', '[Work] c.test/']);
  });

  it('sorts all the same when Chrome refuses to group a site', async () => {
    await chrome.storage.sync.set({ groupBySite: true });
    await open('b.test/2', 'a.test/', 'b.test/1');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    getChromeFake().failNext('tabs.group', 1, 'Tabs cannot be edited right now');
    await click();
    expect(await groupedStrip()).toEqual(['a.test/', 'b.test/1', 'b.test/2']);
  });
});

describe('duplicate tabs grouped by the icon click', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('titles the group in the language chosen in Settings, waiting for it to load', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // A worker woken by this very click: the language files arrive only after it.
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      await gate;
      return fetchPackagedFile(input);
    });
    const fake = getChromeFake();
    fake.state.sync.set(UI_LANGUAGE_KEY, 'ko');
    fake.state.sync.set('duplicateTabHandling', 'group');
    await openTabs(['a', 'a']);
    vi.resetModules();
    await import('@/service-worker');

    fake.fire.actionClicked();
    await settle();
    // Grouped, but the title waits for the language; set now it would be in Chrome's.
    const groups = () => [...fake.state.groups.values()];
    expect(groups()).toHaveLength(1);
    expect(groups()[0]?.title ?? '').toBe('');

    release();
    await settle();
    const ko = toCatalog(await readLocaleFile('ko'));
    const entry = ko.workerDuplicatesHostGroupTitle;
    expect(entry).toBeDefined();
    expect(groups()[0]?.title).toBe(formatMessage(entry ?? { message: '' }, ['example.com', '2']));
  });
});

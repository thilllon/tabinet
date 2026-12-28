import { describe, expect, it } from 'vitest';

import { planSiteGroups, siteOf } from '@/lib/site-groups';

const SETTINGS = { groupingMode: 'subdomain', groupSuspendedTabs: false } as const;
const SUSPENDER = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/suspended.html';

let nextId = 1;
function tab(
  url: string,
  extra: Partial<Omit<chrome.tabs.Tab, 'lastAccessed'>> = {},
): chrome.tabs.Tab {
  nextId += 1;
  return {
    id: nextId,
    index: 0,
    windowId: 1,
    groupId: -1,
    pinned: false,
    active: false,
    highlighted: false,
    incognito: false,
    selected: false,
    discarded: false,
    autoDiscardable: true,
    frozen: false,
    lastAccessed: 0,
    url,
    ...extra,
  };
}

describe('siteOf', () => {
  it('is the hostname without www., or the domain', () => {
    expect(siteOf(tab('https://www.example.com/a'), 'subdomain')).toBe('example.com');
    expect(siteOf(tab('https://mail.google.com/'), 'subdomain')).toBe('mail.google.com');
    expect(siteOf(tab('https://mail.google.com/'), 'domain')).toBe('google.com');
    expect(siteOf(tab('http://127.0.0.1:3000/'), 'domain')).toBe('127.0.0.1');
  });

  it('tells apart hosts that only share a public suffix', () => {
    expect(siteOf(tab('https://www.nts.go.kr/'), 'domain')).toBe('nts.go.kr');
    expect(siteOf(tab('https://hometax.nts.go.kr/'), 'domain')).toBe('nts.go.kr');
    expect(siteOf(tab('https://foo.github.io/a'), 'domain')).toBe('foo.github.io');
    expect(siteOf(tab('https://a.co.uk/'), 'domain')).toBe('a.co.uk');
    expect(siteOf(tab('https://go.com/'), 'domain')).toBe('go.com');
    expect(siteOf(tab('http://[::1]/'), 'domain')).toBe('[::1]');
  });

  it('reads the page a suspended or still loading tab stands for', () => {
    expect(siteOf(tab(`${SUSPENDER}#ttl=x&uri=https://a.test/p`), 'subdomain')).toBe('a.test');
    expect(siteOf(tab('', { pendingUrl: 'https://a.test/' }), 'subdomain')).toBe('a.test');
  });

  it('is nothing for anything but a web page', () => {
    for (const url of ['chrome://settings/', 'file:///a.txt', 'about:blank', '', SUSPENDER]) {
      expect(siteOf(tab(url), 'subdomain')).toBeUndefined();
    }
  });
});

describe('planSiteGroups', () => {
  it('groups a site from minTabs loose tabs on, in strip order', () => {
    const tabs = ['https://b.test/1', 'https://a.test/1', 'https://b.test/2'].map((url) =>
      tab(url),
    );
    expect(planSiteGroups(tabs, [], SETTINGS, 2)).toEqual([
      { site: 'b.test', tabIds: [tabs[0]?.id, tabs[2]?.id], groupId: undefined },
    ]);
    expect(planSiteGroups(tabs, [], SETTINGS, 3)).toEqual([]);
  });

  it('lets a single tab join the group that has the name of its site', () => {
    const loose = tab('https://a.test/2');
    const groups = [
      { id: 7, title: 'Work' },
      { id: 8, title: 'a.test' },
      { id: 9, title: 'a.test' },
    ];
    expect(planSiteGroups([loose], groups, SETTINGS, 2)).toEqual([
      { site: 'a.test', tabIds: [loose.id], groupId: 8 },
    ]);
  });

  it('leaves pinned tabs and tabs in a group where they are, and does not count them', () => {
    const tabs = [
      tab('https://a.test/1', { pinned: true }),
      tab('https://a.test/2', { groupId: 7 }),
      tab('https://a.test/3'),
    ];
    expect(planSiteGroups(tabs, [{ id: 7, title: 'Work' }], SETTINGS, 2)).toEqual([]);
  });

  it('leaves suspended tabs loose while they are kept together', () => {
    const tabs = [1, 2].map((n) => tab(`${SUSPENDER}#uri=https://a.test/${n}`));
    expect(planSiteGroups(tabs, [], SETTINGS, 2)).toHaveLength(1);
    expect(planSiteGroups(tabs, [], { ...SETTINGS, groupSuspendedTabs: true }, 2)).toEqual([]);
  });
});

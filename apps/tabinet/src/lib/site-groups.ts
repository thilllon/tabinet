import { extractGroupingKey, isSuspended, tabToUrl, UNKNOWN_TAB_URL } from '@/lib/sort-order';
import type { SortSettings } from '@/types';

/**
 * "Group tabs by site" (off by default): which loose tabs of a window go into which tab group
 * before the sort. Pure; `sort-tabs.ts` makes the Chrome calls.
 */

export interface SiteGroup {
  /** The site, which is the title of its group. */
  site: string;
  tabIds: [number, ...number[]];
  /** The group of that name the window already has; without one, a new group is made. */
  groupId?: number;
}

/** Everybody can have a host under these, so there "by domain" takes one label more. */
const SHARED_SUFFIX =
  /^(?:(?:go|or|ne|re|pe)\.[a-z]{2}|(?:github|gitlab)\.io|(?:vercel|netlify|web)\.app|pages\.dev)$/;
const IPV4 = /^[\d.]+$/;

type SiteSettings = Pick<SortSettings, 'groupingMode' | 'groupSuspendedTabs'>;

/** The site a tab belongs to, `www.` left out; none for anything but a web page. */
export function siteOf(
  tab: chrome.tabs.Tab,
  groupingMode: SortSettings['groupingMode'],
): string | undefined {
  // A suspended tab counts as the page it stands for.
  const url = tabToUrl(tab, false);
  const isWebPage = url.protocol === 'https:' || url.protocol === 'http:';
  if (!isWebPage || url.href === UNKNOWN_TAB_URL) {
    return undefined;
  }
  const host = url.hostname.replace(/^www\./, '');
  if (IPV4.test(host)) {
    return host;
  }
  const key = extractGroupingKey(host, groupingMode);
  return SHARED_SUFFIX.test(key) ? host.split('.').slice(-3).join('.') : key;
}

/**
 * The groups to make or fill from `tabs` (one window's, in strip order) and the window's `groups`.
 * Only loose tabs move: never a pinned one, and never one somebody has put into a group. A site
 * with a group of its name joins it, also with a single tab; any other needs `minTabs`. While
 * suspended tabs are kept together, that choice wins and they stay loose.
 */
export function planSiteGroups(
  tabs: readonly chrome.tabs.Tab[],
  groups: readonly Pick<chrome.tabGroups.TabGroup, 'id' | 'title'>[],
  settings: SiteSettings,
  minTabs: number,
): SiteGroup[] {
  const groupIdOf = new Map<string, number>();
  for (const group of groups) {
    if (group.title !== undefined && !groupIdOf.has(group.title)) {
      groupIdOf.set(group.title, group.id);
    }
  }

  const plan = new Map<string, SiteGroup>();
  for (const tab of tabs) {
    const isLoose = !tab.pinned && tab.groupId === -1;
    if (tab.id === undefined || !isLoose || (settings.groupSuspendedTabs && isSuspended(tab))) {
      continue;
    }
    const site = siteOf(tab, settings.groupingMode);
    if (site === undefined) {
      continue;
    }
    const planned = plan.get(site);
    if (planned === undefined) {
      plan.set(site, { site, tabIds: [tab.id], groupId: groupIdOf.get(site) });
    } else {
      planned.tabIds.push(tab.id);
    }
  }
  return [...plan.values()].filter(
    ({ tabIds, groupId }) => groupId !== undefined || tabIds.length >= minTabs,
  );
}

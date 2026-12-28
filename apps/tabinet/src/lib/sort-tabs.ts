/**
 * Sorting the current window: what a click on the toolbar icon (or its shortcut) does. The event
 * listener that calls it lives in `src/service-worker.ts`; the pure ordering rules are in
 * `sort-order.ts` and `move-plan.ts`.
 */

import { POLICY } from '@/constants';
import { formatNumber, t, uiLanguageReady } from '@/lib/i18n';
import { isContiguous, type MoveBatch, planMoves } from '@/lib/move-plan';
import { planSiteGroups } from '@/lib/site-groups';
import {
  findDuplicateTabs,
  hashStringToColor,
  sortByCustom,
  sortByTitleOrUrl,
} from '@/lib/sort-order';
import { DEFAULT_SORT_SETTINGS } from '@/lib/sort-settings';
import type { DuplicateTabHandling, SortSettings } from '@/types';

/*
 * Core sort orchestration
 */

/** What a click on the toolbar icon does: sorts the last-focused window. */
export async function sortTabGroups(): Promise<void> {
  const settings = await chrome.storage.sync.get<SortSettings>(DEFAULT_SORT_SETTINGS);

  const currentWindow = await chrome.windows.getLastFocused();

  if (settings.groupBySite && currentWindow.id !== undefined) {
    await groupTabsBySite(currentWindow.id, settings);
  }

  const pinnedTabs = await chrome.tabs.query({
    windowId: currentWindow.id,
    pinned: true,
    currentWindow: true,
  });
  let groupOffset = pinnedTabs.length;

  if (pinnedTabs.length > 0 && settings.sortPinnedTabs) {
    await sortTabs(pinnedTabs, pinnedTabs[0].groupId, settings);
  }

  const tabGroups = await chrome.tabGroups.query({ windowId: currentWindow.id });

  // Sort tab groups by title (you can prefix names with numbers to override order)
  tabGroups.sort((a, b) => (a.title ?? '').localeCompare(b.title ?? ''));

  for (const tabGroup of tabGroups) {
    await chrome.tabGroups.move(tabGroup.id, { index: groupOffset });
    const color = hashStringToColor(tabGroup.title ?? '');
    await chrome.tabGroups.update(tabGroup.id, { color });
    const tabs = await chrome.tabs.query({
      windowId: currentWindow.id,
      groupId: tabGroup.id,
    });
    groupOffset += tabs.length;
    await sortTabs(tabs, tabGroup.id, settings);
  }

  // Sort ungrouped tabs
  const ungroupedTabs = await chrome.tabs.query({
    windowId: currentWindow.id,
    pinned: false,
    groupId: -1,
  });
  await sortTabs(ungroupedTabs, -1, settings);

  // Last: closing a page that asks "Leave site?" waits for the person's answer.
  if (currentWindow.id !== undefined) {
    await handleDuplicateTabs(settings.duplicateTabHandling, currentWindow.id);
  }
}

async function sortTabs(
  tabs: chrome.tabs.Tab[],
  groupId: number,
  settings: SortSettings,
): Promise<void> {
  if (tabs.length === 0) {
    return;
  }

  const firstTabIndex = tabs[0].index;
  // The order on the strip right now; the sort functions below reorder `tabs` in place.
  const before = tabs.map((tab) => ({ id: tab.id, index: tab.index }));

  switch (settings.sortBy) {
    case 'url':
    case 'title':
      sortByTitleOrUrl(tabs, settings.sortBy, settings.groupSuspendedTabs, settings.sortPinnedTabs);
      break;
    case 'custom':
      sortByCustom(
        tabs,
        settings.groupFrom,
        settings.groupSuspendedTabs,
        settings.preserveOrderWithinGroups,
        settings.sortPinnedTabs,
        settings.groupingMode,
      );
      break;
  }

  const filteredIds = tabs.map((tab) => tab.id).filter((id): id is number => id !== undefined);
  if (filteredIds.length === 0) {
    return;
  }
  const tabIds: [number, ...number[]] = [filteredIds[0], ...filteredIds.slice(1)];

  // Only the tabs that are out of place move (see move-plan.ts). The plan counts positions from
  // the block's first tab, so it needs the block to be one unbroken run of known ids; anything
  // else gets one whole-block `chrome.tabs.move` call.
  const beforeIds = before.map((tab) => tab.id).filter((id): id is number => id !== undefined);
  const plannable =
    beforeIds.length === before.length && isContiguous(before.map((tab) => tab.index));
  const batches: MoveBatch[] = plannable
    ? planMoves(beforeIds, filteredIds)
    : [{ tabIds, index: 0 }];

  for (const batch of batches) {
    await chrome.tabs.move(batch.tabIds, { index: firstTabIndex + batch.index });
  }
  // A tab moved to the edge of its group can drop out of it; one that did not move cannot.
  if (groupId > -1 && batches.length > 0) {
    await chrome.tabs.group({ groupId, tabIds });
  }
}

/**
 * Puts loose tabs of one site into a tab group (`planSiteGroups()`), which the sort then orders like
 * any other. The active tab stays the active one; a collapsed group it joins opens, since Chrome
 * never hides the active tab. A site Chrome refuses to group stays loose and the sort goes on.
 * Duplicates that `handleDuplicateTabs()` takes away at the end are left out, or a group could end
 * up with a single tab.
 */
async function groupTabsBySite(windowId: number, settings: SortSettings): Promise<void> {
  const tabs = await chrome.tabs.query({ windowId });
  const groups = await chrome.tabGroups.query({ windowId });
  const leaving = new Set(duplicatesLeaving(tabs, settings.duplicateTabHandling));
  const staying = tabs.filter((tab) => !leaving.has(tab));
  const plan = planSiteGroups(staying, groups, settings, POLICY.siteGroups.minTabs);
  for (const { site, tabIds, groupId } of plan) {
    try {
      if (groupId !== undefined) {
        await chrome.tabs.group({ tabIds, groupId });
        continue;
      }
      const created = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
      await chrome.tabGroups.update(created, { title: site, color: hashStringToColor(site) });
    } catch (err) {
      console.error(`[tabinet] ${tabIds.length} tabs not grouped`, err);
    }
  }
}

/*
 * Duplicate tab handling
 */

async function handleDuplicateTabs(
  duplicateHandling: DuplicateTabHandling,
  windowId: number,
): Promise<void> {
  if (duplicateHandling === 'none') {
    return;
  }

  const allTabs = await chrome.tabs.query({ windowId });
  const duplicates = findDuplicateTabs(allTabs);

  if (duplicateHandling === 'closeAllButOne') {
    for (const [_, tabs] of duplicates) {
      await closeDuplicateTabs(tabs);
    }
  } else if (duplicateHandling === 'group') {
    for (const [url, tabs] of duplicates) {
      await groupDuplicateTabs(url, tabs);
    }
  }
}

/** The tabs `handleDuplicateTabs()` will close, or put into a group of their own. */
function duplicatesLeaving(
  tabs: chrome.tabs.Tab[],
  duplicateHandling: DuplicateTabHandling,
): chrome.tabs.Tab[] {
  if (duplicateHandling === 'none') {
    return [];
  }
  const duplicates = [...findDuplicateTabs(tabs).values()];
  return duplicateHandling === 'group' ? duplicates.flat() : duplicates.flatMap(duplicatesToClose);
}

/** All but the one being looked at, else the one pinned, else the one in a group, else the first. */
function duplicatesToClose(tabs: chrome.tabs.Tab[]): chrome.tabs.Tab[] {
  const tabToKeep =
    tabs.find((tab) => tab.active) ??
    tabs.find((tab) => tab.pinned) ??
    tabs.find((tab) => tab.groupId > -1) ??
    tabs[0];
  return tabs.filter((tab) => tab.id !== tabToKeep.id);
}

async function closeDuplicateTabs(tabs: chrome.tabs.Tab[]): Promise<void> {
  const tabIdsToClose = duplicatesToClose(tabs)
    .map((tab) => tab.id)
    .filter((id): id is number => id !== undefined);

  if (tabIdsToClose.length > 0) {
    await chrome.tabs.remove(tabIdsToClose);
  }
}

async function groupDuplicateTabs(url: string, tabs: chrome.tabs.Tab[]): Promise<void> {
  const filteredIds = tabs.map((tab) => tab.id).filter((id): id is number => id !== undefined);

  if (filteredIds.length < 2) {
    return;
  }

  const tabIds: [number, ...number[]] = [filteredIds[0], ...filteredIds.slice(1)];

  const groupId = await chrome.tabs.group({ tabIds });
  // The title is in the language chosen in Settings, which a worker just woken by this click may
  // still be reading. Waited for only here, after the tabs are grouped, so no move is held up.
  await uiLanguageReady();

  try {
    const urlObj = new URL(url);
    const groupTitle = t(
      'workerDuplicatesHostGroupTitle',
      urlObj.hostname,
      formatNumber(tabIds.length),
    );
    await chrome.tabGroups.update(groupId, {
      title: groupTitle,
      color: hashStringToColor(urlObj.hostname),
      collapsed: false,
    });
  } catch {
    const groupTitle = t('workerDuplicatesGroupTitle', formatNumber(tabIds.length));
    await chrome.tabGroups.update(groupId, {
      title: groupTitle,
      color: hashStringToColor(groupTitle),
    });
  }
}

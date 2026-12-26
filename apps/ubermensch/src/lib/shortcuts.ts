/** Where Chrome lets a person choose the keys of every extension's commands. */
export const SHORTCUTS_URL = 'chrome://extensions/shortcuts';

/** The keys of one command as Chrome reports them, or `undefined` when none is set. */
export function commandShortcut(
  commands: readonly chrome.commands.Command[],
  name: string,
): string | undefined {
  const shortcut = commands.find((command) => command.name === name)?.shortcut;
  return shortcut === undefined || shortcut === '' ? undefined : shortcut;
}

/** Opens Chrome's shortcuts page in a new tab (an extension may open it, not link to it). */
export async function openShortcutSettings(): Promise<void> {
  await chrome.tabs.create({ url: SHORTCUTS_URL });
}

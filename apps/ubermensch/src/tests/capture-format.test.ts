import { describe, expect, it } from 'vitest';

import { formatBytes, formatInteger } from '@/lib/display-format';
import { commandShortcut } from '@/lib/shortcuts';

describe('display formats', () => {
  it('formats file sizes in the UI language', () => {
    expect(formatBytes(512, 'en')).toBe('512 byte');
    expect(formatBytes(840_000, 'en')).toBe('840 kB');
    expect(formatBytes(1_234_567, 'en')).toBe('1.2 MB');
    expect(formatBytes(1_234_567, 'es')).toBe('1,2 MB');
  });

  it('formats whole numbers', () => {
    expect(formatInteger(12_345, 'en')).toBe('12,345');
  });
});

describe('commandShortcut', () => {
  const commands = [
    { name: '_execute_action', shortcut: '' },
    { name: 'capture-full-page', shortcut: 'Alt+Shift+F', description: 'Capture full page' },
  ];

  it('reports the keys Chrome has, or none', () => {
    expect(commandShortcut(commands, 'capture-full-page')).toBe('Alt+Shift+F');
    expect(commandShortcut(commands, '_execute_action')).toBeUndefined();
    expect(commandShortcut(commands, 'missing')).toBeUndefined();
  });
});

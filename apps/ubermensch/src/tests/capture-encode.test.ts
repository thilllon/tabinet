import { afterEach, describe, expect, it, vi } from 'vitest';

import { downloadEach } from '@/lib/capture-encode';

afterEach(() => {
  vi.useRealTimers();
});

describe('downloadEach', () => {
  it('never starts more than ten downloads within a second', async () => {
    vi.useFakeTimers();
    const started: { part: number; at: number }[] = [];
    const all = downloadEach(24, (part) => {
      started.push({ part, at: Date.now() });
    });
    await vi.runAllTimersAsync();
    await all;
    expect(started.map(({ part }) => part)).toEqual(
      Array.from({ length: 24 }, (_unused, part) => part),
    );
    for (const { at } of started) {
      const within = started.filter((other) => other.at >= at && other.at < at + 1000);
      expect(within.length).toBeLessThanOrEqual(10);
    }
  });

  it('starts a few at once', async () => {
    const started: number[] = [];
    void downloadEach(3, (part) => {
      started.push(part);
    });
    expect(started).toEqual([0, 1, 2]);
  });
});

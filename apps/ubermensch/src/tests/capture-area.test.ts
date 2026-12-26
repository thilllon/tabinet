import { describe, expect, it } from 'vitest';

import { isMainBox } from '@/lib/capture-area';

const WINDOW = { width: 1000, height: 600 };
const box = (left: number, top: number, right: number, bottom: number) =>
  isMainBox({ left, top, right, bottom }, WINDOW);

describe('what a screenshot scrolls inside an app', () => {
  it('is a box of most of the window: more than half its width, or the middle of it', () => {
    expect(box(0, 50, 1000, 600)).toBe(true);
    expect(box(260, 0, 1000, 600)).toBe(true); // messages beside a list of channels
    expect(box(300, 0, 700, 600)).toBe(true); // a list between two columns
  });

  it('is not one of two text fields side by side, nor the list beside an open message', () => {
    expect(box(0, 80, 500, 500)).toBe(false);
    expect(box(500, 80, 1000, 500)).toBe(false);
    expect(box(150, 0, 510, 600)).toBe(false);
  });

  it('is not a low box, nor one that is mostly outside the window', () => {
    expect(box(0, 0, 1000, 350)).toBe(false);
    expect(box(0, 400, 1000, 1400)).toBe(false);
    expect(box(-900, 0, 400, 600)).toBe(false);
  });
});

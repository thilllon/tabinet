import { describe, expect, it } from 'vitest';

import { type Finding, isAllNew, isSameShown, type Moved, shiftOf } from '@/lib/capture-marks';

/** A mark that is so much further down, in the layout too, or only as it is drawn. */
const laid = (by: number): Moved => ({ by, sure: true });
const drawn = (by: number): Moved => ({ by, sure: false });

describe('isSameShown', () => {
  const row = { text: 'Row 11', picture: 'https://example.com/11.png', background: 'white none' };

  it('knows an element whose row, picture or colour is another one now', () => {
    expect(isSameShown(row, { ...row })).toBe(true);
    expect(isSameShown(row, { ...row, text: 'Row 28' })).toBe(false);
    expect(isSameShown(row, { ...row, picture: 'https://example.com/28.png' })).toBe(false);
    expect(isSameShown(row, { ...row, background: 'red none' })).toBe(false);
  });

  it('takes a picture that has come meanwhile for the same element', () => {
    expect(isSameShown({ ...row, picture: '' }, row)).toBe(true);
  });
});

describe('shiftOf', () => {
  it('is how far the nearest mark has moved that says so for sure', () => {
    expect(shiftOf([laid(-60), laid(-60), laid(0)])).toBe(-60);
    expect(shiftOf([drawn(40), 'gone', laid(300), laid(0)])).toBe(300);
    expect(shiftOf([laid(80.0000001)])).toBe(80);
  });

  it('is nothing without such a mark', () => {
    expect(shiftOf([])).toBe(0);
    expect(shiftOf(['gone', 'other', drawn(40)])).toBe(0);
  });

  it('does not trust one row of a list that uses its rows again', () => {
    expect(shiftOf(['other', 'other', laid(750), 'other'])).toBe(0);
    expect(shiftOf(['other', laid(60), laid(60)])).toBe(60); // a counter among still content
  });

  it('follows a page that is moved as a whole: above the seam and at its end, too', () => {
    const below: Finding[] = [drawn(-120), 'gone', drawn(-119.6)];
    expect(shiftOf(below, [drawn(-120)], [drawn(-120)])).toBe(-120);
    expect(shiftOf(below, ['gone', drawn(-120)], [drawn(-120.3)])).toBe(-120);
    // One block that slides into its place: what is above it stays, or what the page ends with.
    expect(shiftOf(below, [laid(0)], [drawn(-120)])).toBe(0);
    expect(shiftOf(below, [drawn(-120)], [laid(0)])).toBe(0);
    expect(shiftOf([...below, drawn(-60)], [drawn(-120)], [drawn(-120)])).toBe(0);
    // Nobody can say so.
    expect(shiftOf(below, [], [drawn(-120)])).toBe(0);
    expect(shiftOf(below, [drawn(-120)], ['gone'])).toBe(0);
  });
});

describe('isAllNew', () => {
  it('is when nothing of what was there is left', () => {
    expect(isAllNew(['gone', 'other'])).toBe(true);
    expect(isAllNew(['gone', laid(0)])).toBe(false);
    expect(isAllNew(['gone', drawn(40)])).toBe(false);
    expect(isAllNew([])).toBe(false);
  });
});

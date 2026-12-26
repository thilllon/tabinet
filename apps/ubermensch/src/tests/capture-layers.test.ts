import { describe, expect, it } from 'vitest';

import {
  type Cover,
  lengthOf,
  type Look,
  placeOnScreen,
  type Stay,
  whereItBelongs,
} from '@/lib/capture-layers';

const VIEW = 600;

function look(
  top: number,
  height: number,
  {
    cover = 'none',
    ...is
  }: { cover?: Cover; wide?: boolean; empty?: boolean; textless?: boolean; alone?: boolean } = {},
): Look {
  return {
    top,
    height,
    isWide: is.wide ?? false,
    hasContent: () => !is.empty,
    hasText: () => !is.empty && !is.textless,
    cover: () => cover,
    isAlone: () => is.alone ?? false,
  };
}

const placeOf = (...args: Parameters<typeof look>): Stay['belongs'] =>
  whereItBelongs(look(...args), VIEW);

describe('lengthOf', () => {
  it('reads what Chrome computes for a translation', () => {
    expect(lengthOf('0px', 50)).toBe(0);
    expect(lengthOf('-12.5px', 50)).toBe(-12.5);
    expect(lengthOf('-50%', 50)).toBe(-25);
    expect(lengthOf('calc(-1000% + 20px)', 50)).toBe(-480);
    expect(lengthOf('calc(10% - 20px)', 50)).toBe(-15);
    expect(lengthOf('1e-05px', 50)).toBe(0.00001);
  });
});

describe('where a box belongs that stays in the window', () => {
  it('is the top for a header and a column beside the page, the end for a bar below', () => {
    expect(placeOf(0, 60)).toBe('top');
    expect(placeOf(60, 540)).toBe('top');
    expect(placeOf(0, 600)).toBe('top');
    expect(placeOf(480, 120)).toBe('end');
    expect(placeOf(520, 60)).toBe('end');
  });

  it('is everywhere for a backdrop: nothing on it, or behind the content', () => {
    expect(placeOf(0, 600, { wide: true, empty: true })).toBe('everywhere');
    expect(placeOf(0, 600, { wide: true, textless: true, cover: 'some' })).toBe('everywhere');
    // A picture that a page with a background of its own covers on the first screen.
    expect(placeOf(0, 600, { wide: true, textless: true, cover: 'all' })).toBe('everywhere');
    expect(placeOf(0, 600, { wide: true, cover: 'some' })).toBe('everywhere');
  });

  it('is everywhere for a strip of colour from the top of the window to its end', () => {
    expect(placeOf(0, 600, { empty: true })).toBe('everywhere');
    expect(placeOf(0, 600)).toBe('top'); // a column with something in it
    expect(placeOf(60, 540, { empty: true })).toBe('top');
  });

  it('is everywhere for a stage on which the whole page is drawn', () => {
    expect(placeOf(0, 600, { wide: true, alone: true })).toBe('everywhere');
  });

  it('is the top for an open dialog', () => {
    expect(placeOf(0, 600, { wide: true })).toBe('top');
  });

  it('is the end for a footer that the page uncovers there, however tall', () => {
    expect(placeOf(300, 300, { cover: 'all' })).toBe('end');
    expect(placeOf(150, 450, { cover: 'all' })).toBe('end');
    expect(placeOf(0, 600, { wide: true, cover: 'all' })).toBe('end');
  });
});

describe('its place on a screen', () => {
  const at = (scrollTop: number) => ({ height: VIEW, scrollTop, scrollHeight: 2000 });
  const header: Stay = { belongs: 'top', top: 0, height: 60 };
  const banner: Stay = { belongs: 'end', top: 480, height: 120 };

  it('is as far down as a window as tall as the page would have it', () => {
    expect(placeOnScreen(header, at(0))).toBe(0);
    expect(placeOnScreen(header, at(40))).toBe(-40);
    expect(placeOnScreen(header, at(60))).toBeUndefined();
    expect(placeOnScreen(banner, at(0))).toBeUndefined();
    expect(placeOnScreen(banner, at(1300))).toBe(580);
    expect(placeOnScreen(banner, at(1400))).toBe(480);
  });

  it('is where it was on a page that fits the window', () => {
    const fits = { height: VIEW, scrollTop: 0, scrollHeight: 400 };
    expect(placeOnScreen(header, fits)).toBe(0);
    expect(placeOnScreen(banner, fits)).toBe(480);
  });

  it('is none for what came up only later', () => {
    expect(placeOnScreen({ belongs: 'nowhere', top: 0, height: 60 }, at(0))).toBeUndefined();
  });
});

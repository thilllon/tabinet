import type { AreaView, ScrollArea } from '@/lib/capture-area';
import { boxAround, elementsAt, everyElement, isDrawn, isInside, zoomOf } from '@/lib/capture-dom';

/**
 * Elements a full-page screenshot remembers, to tell how far the content has moved since: a header
 * that turns fixed leaves its place, a picture further up arrives late. Inside the page
 * (src/capture-script.ts).
 */

/** What an element shows, enough to know it again. */
export interface Shown {
  text: string;
  /** Its first picture; empty while a stand-in for it is shown. */
  picture: string;
  background: string;
}

export interface Mark {
  element: HTMLElement;
  shown: Shown;
  /** Where it is in the content: in the layout, and as drawn (transforms included). */
  laid: number;
  drawn: number;
  /** A letter of the element's own text, which moves in it when a picture in it gets its size. */
  letter: Range | undefined;
  /** How far below the element's upper edge that letter is. */
  within: number;
  /** The boxes around it that cut off what is in them, as a news ticker does. */
  clips: Clip[];
}

interface Clip {
  box: Element;
  /** How far below its upper edge the mark is, and how tall it is. */
  within: number;
  height: number;
}

/**
 * How far down a mark has moved as it is drawn, and whether that is so for the page: the layout
 * says the same, and it has not moved by itself.
 */
export interface Moved {
  by: number;
  sure: boolean;
}

/** One mark now: gone, showing something else, or still there. */
export type Finding = 'gone' | 'other' | Moved;

/** CSS pixels between two looks for a mark: no line of text is missed. */
const STEP = 8;
/** A few are enough to tell which of them to believe. */
const MOST = 8;

function shownBy(element: HTMLElement): Shown {
  const image = element instanceof HTMLImageElement ? element : element.querySelector('img');
  const picture = image?.currentSrc ?? '';
  const { backgroundColor, backgroundImage } = getComputedStyle(element);
  return {
    text: element.textContent?.trim().slice(0, 300) ?? '',
    picture: picture.startsWith('data:') ? '' : picture,
    background: `${backgroundColor} ${backgroundImage}`,
  };
}

/** Lists take their rows out at one end and use them again at the other, with other content. */
export function isSameShown(before: Shown, now: Shown): boolean {
  return (
    now.text === before.text &&
    now.background === before.background &&
    // One that was still to come is no other one.
    (before.picture === '' || now.picture === before.picture)
  );
}

function letterAt(element: HTMLElement, x: number, y: number): Range | undefined {
  const caret = document.caretRangeFromPoint(x, y);
  const text = caret?.startContainer;
  if (caret === null || !(text instanceof Text) || text.parentElement !== element) {
    return undefined;
  }
  // A space can have no place of its own, at the end of a line.
  const further = text.data.slice(caret.startOffset).search(/\S/);
  if (further < 0) {
    return undefined;
  }
  const at = caret.startOffset + further;
  caret.setStart(text, at);
  caret.setEnd(text, at + 1);
  // The nearest one can also be above the point, where nothing has to move with what is below.
  return caret.getBoundingClientRect().bottom > y ? caret : undefined;
}

function placeOf(
  area: ScrollArea,
  view: AreaView,
  element: HTMLElement,
  letter: Range | undefined,
): Pick<Mark, 'laid' | 'drawn' | 'within'> {
  let laid = 0;
  for (let box: Element | null = element; box instanceof HTMLElement; box = box.offsetParent) {
    // In pixels of its own, as long as a page with CSS `zoom` is not scaled as a whole.
    laid += box.offsetTop * (area.documentScrolls ? zoomOf(box) : 1);
  }
  const { top } = element.getBoundingClientRect();
  return {
    laid: laid * area.ratio(),
    drawn: top - view.top + view.scrollTop,
    within: letter === undefined ? 0 : letter.getBoundingClientRect().top - top,
  };
}

function clipsAround(area: ScrollArea, element: Element): Clip[] {
  const { top } = element.getBoundingClientRect();
  const clips: Clip[] = [];
  for (let box = boxAround(element); box !== null && !area.frame.has(box); box = boxAround(box)) {
    // Many a page lies in a box that could cut something off, and has nothing to.
    if (getComputedStyle(box).overflowY !== 'visible' && box.scrollHeight > box.clientHeight) {
      const rect = box.getBoundingClientRect();
      clips.push({ box, within: top - rect.top, height: rect.height });
    }
  }
  return clips;
}

/** Whether what a box cuts off has moved in it, and not because the box got taller or shorter. */
function movedWithin(element: Element, { box, within, height }: Clip): boolean {
  const rect = box.getBoundingClientRect();
  return (
    Math.abs(element.getBoundingClientRect().top - rect.top - within) > 1 &&
    Math.abs(rect.height - height) <= 1
  );
}

function markOf(
  area: ScrollArea,
  view: AreaView,
  element: HTMLElement,
  letter: Range | undefined,
): Mark {
  return {
    element,
    shown: shownBy(element),
    letter,
    clips: clipsAround(area, element),
    ...placeOf(area, view, element, letter),
  };
}

/** Marks from a content row that is on screen now to the lower or the upper edge, nearest first. */
export function marksFrom(area: ScrollArea, row: number, way: 'down' | 'up' = 'down'): Mark[] {
  const view = area.view();
  const found = new Map<HTMLElement, Range | undefined>();
  const isOnScreen = (y: number): boolean => y >= view.top && y < view.top + view.height;
  const from = view.top + Math.max(0, row - view.scrollTop);
  const step = way === 'down' ? STEP : -STEP;
  // Twice as many, because the boxes around others are left out again.
  for (let y = from; isOnScreen(y) && found.size < MOST * 2; y += step) {
    for (const share of [0.5, 0.25, 0.75]) {
      const x = view.left + view.width * share;
      const element = elementsAt(x, y).find(
        (one): one is HTMLElement =>
          one instanceof HTMLElement && !area.frame.has(one) && area.carries(one),
      );
      if (element !== undefined) {
        found.set(element, found.get(element) ?? letterAt(element, x, y));
      }
    }
  }
  const all = Array.from(found);
  return (
    all
      // A box around another one says less: it stays where it is when something in it grows.
      .filter(([box]) => !all.some(([other]) => other !== box && isInside(other, box)))
      .slice(0, MOST)
      .map(([element, letter]) => markOf(area, view, element, letter))
  );
}

/** A mark at what the page ends with: when that has moved too, all of the page has. */
export function lastMark(area: ScrollArea): Mark[] {
  const last = everyElement().findLast(
    (one): one is HTMLElement =>
      one instanceof HTMLElement && !area.frame.has(one) && isDrawn(one) && area.carries(one),
  );
  return last === undefined ? [] : [markOf(area, area.view(), last, undefined)];
}

export function findMarks(area: ScrollArea, marks: Mark[]): Finding[] {
  const view = area.view();
  return marks.map(({ element, shown, letter, clips, ...before }) => {
    if (element.getClientRects().length === 0) {
      return 'gone'; // or hidden, and then it seems to be at the very top
    }
    if (!isSameShown(shown, shownBy(element))) {
      return 'other';
    }
    // A letter whose text was set anew is nowhere any more.
    const isLost = letter?.collapsed === true;
    const now = placeOf(area, view, element, isLost ? undefined : letter);
    const by = now.drawn - before.drawn;
    return {
      by: isLost ? by : by + now.within - before.within,
      // The layout and the drawing have to agree: a parallax effect moves one of them.
      sure:
        !isLost &&
        Math.abs(by - (now.laid - before.laid)) <= 1 &&
        !clips.some((clip) => movedWithin(element, clip)),
    };
  });
}

const isThere = (one: Finding): one is Moved => typeof one === 'object';

/**
 * How far a page has moved that is pushed up or down as a whole, by a transform the layout knows
 * nothing of: what is below the seam, above it and at the end of the page have all moved alike.
 * One block that slides into its place, or a picture that scrolls more slowly, is not all of it.
 */
function wholeShift(below: Moved[], above: Finding[], last: Finding[]): number {
  const shift = below[0]?.by ?? 0;
  const isWhole =
    above.some(isThere) &&
    last.some(isThere) &&
    [...below, ...above, ...last]
      .filter(isThere)
      .every(({ by, sure }) => !sure && Math.abs(by - shift) <= 1);
  return isWhole ? shift : 0;
}

/**
 * How far the content has moved down (up is negative), as far as the marks tell for sure. Those
 * `above` it, and at what comes `last` on the page, help where the layout does not tell.
 */
export function shiftOf(findings: Finding[], above: Finding[] = [], last: Finding[] = []): number {
  const here = findings.filter(isThere);
  const others = findings.filter((one) => one === 'other').length;
  // In a list that uses its rows again, one that shows the same by chance has moved, not the page.
  if (others > here.length) {
    return 0;
  }
  const nearest = here.find(({ sure }) => sure);
  const shift = nearest?.by ?? wholeShift(here, above, last);
  // In the units Chrome lays out in: in a scaled app, positions are off by a millionth or so.
  return Math.round(shift * 64) / 64;
}

/** Whether nothing of what was there is left: an app has drawn another page. */
export function isAllNew(findings: Finding[]): boolean {
  return findings.length > 0 && findings.every((one) => typeof one === 'string');
}

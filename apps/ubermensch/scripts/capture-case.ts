/**
 * What the pages are made of that scripts/qa-capture.ts captures: what real pages do that a
 * screenshot put together from several gets wrong easily. All are drawn in plain colours, so one
 * column of the image tells whether any row is missing, repeated or out of place.
 */
import type { Page, Worker } from '@playwright/test';

export type Rgb = [number, number, number];
/** So many rows of one colour. */
export type Run = [rows: number, colour: Rgb];
/** What one column of the image shows from the top, in a window `view` pixels tall. */
export type Column = (view: number) => Run[];

export interface CaptureCase {
  name: string;
  html: string;
  shows: Column;
  /** Which column: a share of the image's width, the middle unless given. */
  at?: number;
  /** Another one, for what is beside the content. */
  beside?: { at: number; shows: Column };
  /** The image is the top part of the page only, which a note has to say: `shows` may go on. */
  isCut?: boolean;
  /** Chrome draws this one between two pixels: a row next to an edge is a blend, or one off. */
  soft?: boolean;
  /** Rows of this colour may be there or not: what comes only while the page is captured. */
  mayShow?: Rgb;
  /** What a person has done on the page before, and does on it meanwhile. */
  before?: (page: Page) => Promise<void>;
  during?: (page: Page) => Promise<void>;
  /** An expression that has to say the same afterwards as before: `scrollY` unless given. */
  same?: string;
}

/** A capture that must stop, with a part of the reason the person is shown. */
export interface StoppedCase {
  name: string;
  reason: string;
  /** Before the capture starts, or about a second after. */
  when: 'before' | 'during';
  happens: (page: Page, worker: Worker, tabId: number) => Promise<unknown>;
}

export const RED: Rgb = [255, 0, 0];
export const BLUE: Rgb = [0, 0, 255];
export const WHITE: Rgb = [255, 255, 255];
export const NIGHT: Rgb = [16, 32, 64];

/** `NIGHT` as a style sheet has it. */
export const night = `rgb(${NIGHT.join(',')})`;

/** The colour of the nth band, also for the scripts of the pages. */
export const BAND_COLOR = `const bandColor = (index) => 'rgb(' + [index * 61 % 160 + 40,
  index * 37 % 200 + 30, index * 53 % 160 + 40] + ')';`;
export function bandColor(index: number): Rgb {
  return [((index * 61) % 160) + 40, ((index * 37) % 200) + 30, ((index * 53) % 160) + 40];
}

/** Plain bands, each in a colour of its own, and the rows they make. */
export function bands(count: number, from = 0, height = 100): string {
  return Array.from({ length: count }, (_unused, index) => {
    const colour = bandColor(from + index).join(',');
    return `<div class="band" style="height:${height}px;background:rgb(${colour})"></div>`;
  }).join('');
}
export function bandRuns(count: number, from = 0, height = 100): Run[] {
  return Array.from({ length: count }, (_unused, index) => [height, bandColor(from + index)]);
}

/** Only the first of them, as many rows as the image has. */
export function cutOff(runs: Run[], rows: number): Run[] {
  let left = rows;
  return runs.flatMap(([height, colour]): Run[] => {
    const shown = Math.min(height, left);
    left -= shown;
    return shown > 0 ? [[shown, colour]] : [];
  });
}

export function doc(css: string, body: string, script = ''): string {
  return `<!doctype html><html><head><title>Case</title><link rel="icon" href="data:,"><style>
    body{margin:0}${css}</style></head><body>${body}<script>${script}</script></body></html>`;
}

export const onScroll = (code: string): string => `addEventListener('scroll', () => { ${code} });`;
export const BAR = 'position:fixed;top:0;left:0;right:0;z-index:5';

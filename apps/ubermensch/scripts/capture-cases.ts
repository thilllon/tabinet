/**
 * The pages scripts/qa-capture.ts captures: what real pages do that a screenshot put together from
 * several gets wrong easily. All are drawn in plain colours, so one column of the image tells
 * whether any row is missing, repeated or out of place.
 */
import type { Page } from '@playwright/test';

export type Rgb = [number, number, number];
/** So many rows of one colour. */
export type Run = [rows: number, colour: Rgb];

export interface CaptureCase {
  name: string;
  html: string;
  /** What one column of the image shows from the top, in a window `view` pixels tall. */
  shows: (view: number) => Run[];
  /** Which column: a share of the image's width, the middle unless given. */
  at?: number;
  /** The page goes on for ever: `shows` only has to begin like the image, and a note says so. */
  endless?: boolean;
  /** Chrome draws this one between two pixels, so the rows next to an edge are a blend of both. */
  soft?: boolean;
}

/** A capture that must stop, with a part of the reason the person is shown. */
export interface StoppedCase {
  name: string;
  reason: string;
  /** Before the capture starts, or about a second after. */
  when: 'before' | 'during';
  happens: (page: Page, setZoom: (factor: number) => Promise<void>) => Promise<void>;
}

const RED: Rgb = [255, 0, 0];
const BLUE: Rgb = [0, 0, 255];
const WHITE: Rgb = [255, 255, 255];
const NIGHT: Rgb = [16, 32, 64];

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

function doc(css: string, body: string, script = ''): string {
  return `<!doctype html><html><head><title>Case</title><link rel="icon" href="data:,"><style>
    body{margin:0}${css}</style></head><body>${body}<script>${script}</script></body></html>`;
}

const onScroll = (code: string): string => `addEventListener('scroll', () => { ${code} });`;
const BAR = 'position:fixed;top:0;left:0;right:0;z-index:5';

export const CASES: CaptureCase[] = [
  {
    name: 'a header that turns fixed and leaves its place',
    html: doc(
      `#h{height:60px;background:#f00}.on #h{${BAR}}`,
      `<div id="h"></div>${bands(20)}`,
      onScroll(`document.body.classList.toggle('on', scrollY > 80)`),
    ),
    shows: () => [[60, RED], ...bandRuns(20)],
  },
  {
    name: 'a header that turns fixed and keeps its place',
    html: doc(
      `#h{height:60px;background:#f00}.on{padding-top:60px}.on #h{${BAR}}`,
      `<div id="h"></div>${bands(20)}`,
      onScroll(`document.body.classList.toggle('on', scrollY > 80)`),
    ),
    shows: () => [[60, RED], ...bandRuns(20)],
  },
  {
    name: 'a sticky header that gets lower on scroll',
    html: doc(
      '#h{position:sticky;top:0;height:100px;background:#f00;z-index:5}.on #h{height:60px}',
      `<div id="h"></div>${bands(20)}`,
      onScroll(`document.body.classList.toggle('on', scrollY > 50)`),
    ),
    shows: () => [[100, RED], ...bandRuns(20)],
  },
  {
    name: 'a button that appears on scroll',
    html: doc(
      `#t{visibility:hidden;opacity:0;transition:opacity .2s;position:fixed;right:20px;bottom:20px;
        width:80px;height:80px;background:#f00}.on #t{visibility:visible;opacity:1}`,
      `${bands(20)}<div id="t"></div>`,
      onScroll(`document.body.classList.toggle('on', scrollY > 300)`),
    ),
    at: 0.94,
    shows: () => bandRuns(20),
  },
  {
    name: 'a fixed header with a transition and a visible child',
    html: doc(
      `#h{${BAR};height:60px;background:#00f;transition:all .3s}
        #m{visibility:visible;height:60px;background:#f00}`,
      `<div id="h"><div id="m"></div></div>${bands(20)}`,
    ),
    shows: () => [[60, RED], [40, bandColor(0)], ...bandRuns(19, 1)],
  },
  {
    name: 'bars inside web components',
    html: doc(
      '',
      `${bands(20)}<x-open></x-open><x-closed></x-closed><div id="plain"></div>`,
      `const bar = (top, colour) => '<style>div{position:fixed;left:0;right:0;height:20px;top:' + top +
        'px;background:' + colour + '}</style><div></div>';
      window.roots = [];
      const fill = (host, mode, top, colour) => {
        const root = host.attachShadow({ mode });
        root.innerHTML = bar(top, colour);
        window.roots.push(root);
      };
      fill(document.querySelector('x-open'), 'open', 0, '#f00');
      fill(document.querySelector('x-closed'), 'closed', 20, '#00f');
      fill(document.querySelector('#plain'), 'closed', 40, '#f00');`,
    ),
    shows: () => [[20, RED], [20, BLUE], [20, RED], [40, bandColor(0)], ...bandRuns(19, 1)],
  },
  {
    name: 'a page background that is a fixed layer',
    html: doc(
      `#bg{position:fixed;inset:0;z-index:-1;background:rgb(${NIGHT.join(',')})}`,
      '<div id="bg"></div><div style="height:2000px"></div>',
    ),
    shows: () => [[2000, NIGHT]],
  },
  {
    name: 'a fixed box inside a transformed one',
    html: doc(
      `#m{position:relative;transform:translateZ(0);height:400px;background:#fff}
        #f{position:fixed;left:0;right:0;top:100px;height:200px;background:#f00}`,
      `${bands(12)}<div id="m"><div id="f"></div></div>${bands(6, 12)}`,
    ),
    shows: () => [...bandRuns(12), [100, WHITE], [200, RED], [100, WHITE], ...bandRuns(6, 12)],
  },
  {
    name: 'a bar that sticks to the bottom',
    html: doc(
      '#b{position:sticky;bottom:0;height:50px;background:#f00}',
      `<div>${bands(14)}<div id="b"></div></div>${bands(6, 14)}`,
    ),
    shows: () => [...bandRuns(14), [50, RED], ...bandRuns(6, 14)],
  },
  {
    name: 'scroll snapping',
    html: doc('html{scroll-snap-type:y mandatory}.band{scroll-snap-align:start}', bands(6, 0, 420)),
    shows: () => bandRuns(6, 0, 420),
  },
  {
    name: 'an app list that reaches below the window',
    html: doc(
      'html,body{height:100%;overflow:hidden}#bar{height:60px}#l{height:100vh;overflow:auto}',
      `<div id="bar"></div><div id="l">${bands(20)}</div>`,
    ),
    shows: () => bandRuns(20),
  },
  {
    name: 'an app on a page that keeps its margin',
    html: doc('body{margin:8px}#l{height:100vh;overflow:auto}', `<div id="l">${bands(20)}</div>`),
    shows: () => bandRuns(20),
  },
  {
    name: 'an app of three columns',
    html: doc(
      `#a{display:flex;height:100vh}#a>*{overflow:auto}#n{width:18%}#t{width:30%}
        #m{flex:1;display:flex;flex-direction:column}
        #l{flex:1;overflow:auto;border:1px solid rgb(1,2,3)}
        header,footer{flex:none;height:50px;background:#f00}`,
      `<div id="a"><div id="n"><div style="height:1500px"></div></div>
        <div id="m"><header></header><div id="l">${bands(20)}</div><footer></footer></div>
        <div id="t"><div style="height:2500px"></div></div></div>`,
    ),
    shows: () => bandRuns(20),
  },
  {
    name: 'an app drawn smaller with a transform',
    html: doc(
      `html,body{height:100%;overflow:hidden}
        #l{height:125vh;width:125vw;transform:scale(.8);transform-origin:0 0;overflow:auto}`,
      `<div id="l">${bands(20)}</div>`,
    ),
    shows: () => bandRuns(20, 0, 80),
    soft: true,
  },
  {
    name: 'an app drawn smaller with zoom',
    html: doc(
      'html,body{height:100%;overflow:hidden}#l{height:125vh;zoom:.8;overflow:auto}',
      `<div id="l">${bands(20)}</div>`,
    ),
    shows: () => bandRuns(20, 0, 80),
  },
  {
    name: 'a box that scrolls on a page that fits the window',
    html: doc(
      'pre{width:96%;height:55vh;margin:40px auto;overflow:auto;background:#f00}',
      `<pre>${'a line of code\n'.repeat(60)}</pre>`,
    ),
    at: 0.01,
    shows: (view) => [[view, WHITE]],
  },
  {
    name: 'pictures that load late and have no size before',
    html: doc(
      'img{display:block}',
      [0, 1, 2, 3]
        .map((index) => `${bands(4, index * 4)}<img loading="lazy" src="/late.svg?${index}">`)
        .join(''),
    ),
    at: 0.3,
    shows: () => [0, 1, 2, 3].flatMap((index) => [...bandRuns(4, index * 4), [300, RED] as Run]),
  },
  {
    name: 'sections that fade in once they are seen',
    html: doc(
      '.band{opacity:0;transition:opacity .9s}.band.in{opacity:1}',
      bands(20),
      `const seen = new IntersectionObserver((entries) => {
        for (const { isIntersecting, target } of entries) {
          if (isIntersecting) target.classList.add('in');
        }
      });
      for (const band of document.querySelectorAll('.band')) seen.observe(band);`,
    ),
    shows: () => bandRuns(20),
  },
  {
    name: 'sections whose height is only estimated until they are seen',
    html: doc(
      'section{content-visibility:auto;contain-intrinsic-size:auto 80px}',
      Array.from({ length: 7 }, (_unused, index) => bands(3, index * 3))
        .map((section) => `<section>${section}</section>`)
        .join(''),
    ),
    shows: () => bandRuns(21),
  },
  {
    // The effect moves what is drawn, not the page: the rows beside it must stay in place.
    name: 'a parallax effect',
    html: doc(
      '#p{height:300px;width:70%;background:#f00}',
      `${bands(4)}<div id="p"></div>${bands(14, 4)}`,
      onScroll(
        `document.getElementById('p').style.transform = 'translateY(' + scrollY * 0.4 + 'px)'`,
      ),
    ),
    at: 0.9,
    shows: () => [...bandRuns(4), [300, WHITE], ...bandRuns(14, 4)],
  },
  {
    name: 'a page that never finishes loading',
    html: doc(
      '',
      `${bands(12)}<img src="/never.svg" style="position:absolute;top:0;width:50px;height:50px">`,
    ),
    shows: () => bandRuns(12),
  },
  {
    // Once per screen, while the capture waits for the page to settle.
    name: 'a page that is scrolled away while it is captured',
    html: doc(
      '',
      bands(20),
      `let quiet = true;
      ${onScroll(`if (quiet) {
        quiet = false;
        setTimeout(() => scrollTo(0, 0), 400);
        setTimeout(() => { quiet = true; }, 1100);
      }`)}`,
    ),
    shows: () => bandRuns(20),
  },
  {
    name: 'an endless feed',
    html: doc(
      '',
      bands(12),
      `let count = 12;
      let loading = false;
      ${onScroll(`if (loading || scrollY + innerHeight < document.body.scrollHeight - 100) return;
        loading = true;
        setTimeout(() => {
          for (const end = count + 12; count < end; count += 1) {
            const band = document.createElement('div');
            band.style.cssText = 'height:100px;background:rgb(' + [count * 61 % 160 + 40,
              count * 37 % 200 + 30, count * 53 % 160 + 40] + ')';
            document.body.append(band);
          }
          loading = false;
        }, 150);`)}`,
    ),
    shows: () => bandRuns(160),
    endless: true,
  },
];

/** A long page with a fixed header and a sticky bar, which each of these stops half way. */
export const STOPPED_PAGE = doc(
  `#h{${BAR};height:60px;background:#f00}#s{position:sticky;top:60px;height:40px}`,
  `<div id="h"></div><div id="s"></div>${bands(40)}`,
);

export const STOPPED: StoppedCase[] = [
  {
    name: 'reloading the page',
    reason: 'The capture stopped',
    when: 'during',
    happens: async (page) => {
      await page.reload({ waitUntil: 'commit' });
    },
  },
  {
    name: 'a link to another page of the same site',
    reason: 'The capture stopped',
    when: 'during',
    happens: async (page) => {
      await page.evaluate(() => {
        location.href = '/other.html';
      });
    },
  },
  {
    name: 'another zoom',
    reason: 'The capture stopped',
    when: 'during',
    happens: async (_page, setZoom) => {
      await setZoom(1.25);
    },
  },
  {
    name: 'another window size',
    reason: 'The capture stopped',
    when: 'during',
    happens: async (page) => {
      const session = await page.context().newCDPSession(page);
      const { windowId } = await session.send('Browser.getWindowForTarget');
      await session.send('Browser.setWindowBounds', { windowId, bounds: { width: 800 } });
    },
  },
  {
    name: 'a page zoomed with a pinch',
    reason: 'zoomed in',
    when: 'before',
    happens: async (page) => {
      const session = await page.context().newCDPSession(page);
      await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.5 });
    },
  },
];

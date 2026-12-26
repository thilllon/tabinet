import type { Page } from '@playwright/test';

import {
  BAND_COLOR,
  bandRuns,
  bands,
  type CaptureCase,
  doc,
  onScroll,
  RED,
  type Run,
  WHITE,
} from './capture-case';

/** The band or picture in the middle of the window, and where. */
const IN_THE_MIDDLE = `(() => {
  const one = document.elementFromPoint(innerWidth / 4, innerHeight / 2);
  const all = Array.from(document.querySelectorAll('.band, img'));
  return all.indexOf(one) + ' at ' + Math.round(one.getBoundingClientRect().top);
})()`;

/** Six tall cards with a space below each; the style or the script lets them fade in. */
const cards = (css: string, script = ''): string =>
  doc(`.band{margin:0 0 40px}${css}`, bands(6, 0, 300), script);
const cardRuns = (): Run[] => bandRuns(6, 0, 300).flatMap((run) => [run, [40, WHITE] as Run]);

async function flick(page: Page): Promise<void> {
  await page.mouse.move(300, 300);
  for (let delta = 120; delta > 2; delta *= 0.85) {
    await page.mouse.wheel(0, delta);
    await page.waitForTimeout(16);
  }
}

/** Pages that are not the same any more by the time the next screen is taken. */
export const CHANGE_CASES: CaptureCase[] = [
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
    // It comes while the space between two blocks is where one screen ends and the next begins.
    name: 'a picture that comes late above blocks with margins',
    html: doc(
      'main{padding-top:10px}img{display:block}.band{margin:0 0 20px}',
      `<main><img src="/late.svg?4500">${bands(25, 0, 89)}</main>`,
    ),
    at: 0.3,
    shows: () => [[10, WHITE], ...bandRuns(25, 0, 89).flatMap((run) => [run, [20, WHITE] as Run])],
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
    name: 'cards that fade in well inside the window',
    html: cards(
      `.band{opacity:0;transform:translateY(40px);transition:opacity .6s,transform .6s}
        .band.in{opacity:1;transform:none}`,
      `const seen = new IntersectionObserver((entries) => {
        for (const { isIntersecting, target } of entries) {
          if (isIntersecting) target.classList.add('in');
        }
      }, { rootMargin: '0px 0px -20% 0px' });
      for (const band of document.querySelectorAll('.band')) seen.observe(band);`,
    ),
    shows: cardRuns,
  },
  {
    name: 'cards that fade in with the scroll position itself',
    html: cards(
      `@keyframes appear{from{opacity:0}to{opacity:1}}
        .band{animation:appear linear both;animation-timeline:view();
          animation-range:entry 0% cover 40%}`,
    ),
    shows: cardRuns,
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
    // Without `auto` the estimate comes back as soon as a section is out of sight.
    name: 'sections that are estimated again once they are out of sight',
    html: doc(
      'section{content-visibility:auto;contain-intrinsic-size:1px 200px}',
      `<section>${[0, 1, 2, 3].map((index) => bands(9, index * 9)).join('</section><section>')}</section>`,
    ),
    before: async (page) => {
      for (let top = 0; top <= 2000; top += 250) {
        await page.evaluate(`scrollTo(0, ${top})`);
        await page.waitForTimeout(50);
      }
    },
    shows: () => bandRuns(36),
    same: IN_THE_MIDDLE,
  },
  {
    name: 'pictures above the place where the person is',
    html: doc(
      'img{display:block}',
      [0, 1, 2, 3]
        .map((index) => `<img data-src="/late.svg?${index}">${bands(4, index * 4)}`)
        .join(''),
      `const seen = new IntersectionObserver((entries) => {
        for (const { isIntersecting, target } of entries) {
          if (isIntersecting) target.src = target.dataset.src;
        }
      });
      for (const image of document.images) seen.observe(image);`,
    ),
    before: async (page) => {
      await page.waitForTimeout(800);
      await page.evaluate(
        `document.querySelectorAll('.band')[14].scrollIntoView({ block: 'center' })`,
      );
      await page.waitForTimeout(800);
    },
    at: 0.3,
    shows: () => [0, 1, 2, 3].flatMap((index) => [[300, RED] as Run, ...bandRuns(4, index * 4)]),
    same: IN_THE_MIDDLE,
  },
  {
    name: 'a chat that loads older messages at its top',
    html: doc(
      'html,body{height:100%;overflow:hidden}#log{height:100vh;overflow:auto;overflow-anchor:none}',
      `<div id="log">${bands(16)}</div>`,
      `let isAll = false;
      log.addEventListener('scroll', () => {
        if (isAll || log.scrollTop >= 200) return;
        isAll = true;
        const before = log.scrollHeight;
        log.insertAdjacentHTML('afterbegin', '${bands(8, 16)}');
        log.scrollTop += log.scrollHeight - before;
      });`,
    ),
    before: async (page) => {
      await page.evaluate('log.scrollTop = log.scrollHeight');
    },
    shows: () => [...bandRuns(8, 16), ...bandRuns(16)],
    same: 'Math.round(log.scrollHeight - log.scrollTop - log.clientHeight)',
  },
  {
    name: 'a list that uses its rows again',
    html: doc(
      'html,body{height:100%;overflow:hidden}#l{height:100vh;overflow:auto;overflow-anchor:none}',
      '<div id="l"><div id="above"></div></div>',
      `${BAND_COLOR}
      const rows = Array.from({ length: Math.ceil(innerHeight / 50) + 6 }, () => {
        const row = document.createElement('div');
        row.style.height = '50px';
        l.append(row);
        return row;
      });
      const below = document.createElement('div');
      l.append(below);
      const draw = () => {
        const first = Math.max(0, Math.min(44 - rows.length, Math.floor(l.scrollTop / 50) - 3));
        above.style.height = first * 50 + 'px';
        rows.forEach((row, index) => { row.style.background = bandColor(first + index); });
        below.style.height = (44 - rows.length - first) * 50 + 'px';
      };
      l.addEventListener('scroll', draw);
      draw();`,
    ),
    shows: () => bandRuns(44, 0, 50),
  },
  {
    name: 'a table that fills its rows again',
    html: doc(
      `#all{position:relative;height:2200px}table{position:absolute;width:100%;border-spacing:0}
        td{height:50px;padding:0;color:#fff}`,
      '<div id="all"><table id="table"></table></div>',
      `${BAND_COLOR}
      const cells = Array.from({ length: Math.ceil(innerHeight / 50) + 6 }, () =>
        table.insertRow().insertCell());
      const draw = () => {
        const first = Math.max(0, Math.min(44 - cells.length, Math.floor(scrollY / 50) - 3));
        table.style.top = first * 50 + 'px';
        cells.forEach((cell, index) => {
          cell.textContent = 'Row ' + (first + index);
          cell.style.background = bandColor(first + index);
        });
      };
      addEventListener('scroll', draw);
      draw();`,
    ),
    shows: () => bandRuns(44, 0, 50),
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
    name: 'a page that the person scrolls while it is captured',
    html: doc('', bands(20)),
    during: async (page) => {
      // Once it has begun: the page goes back to where it was then.
      await page.waitForFunction(`document.documentElement.hasAttribute('style')`);
      await flick(page);
      for (let presses = 0; presses < 2; presses += 1) {
        await page.keyboard.press('PageDown');
        await page.waitForTimeout(300);
      }
    },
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
    isCut: true,
  },
  {
    name: 'an endless feed that takes out what is out of sight',
    html: doc(
      '#feed{position:relative}#feed div{position:absolute;left:0;right:0;height:100px}',
      '<div id="feed"></div>',
      `${BAND_COLOR}
      let count = 12;
      let isLoading = false;
      const draw = () => {
        const from = Math.max(0, Math.floor(scrollY / 100) - 3);
        const to = Math.min(count, Math.ceil((scrollY + innerHeight) / 100) + 3);
        feed.style.height = count * 100 + 'px';
        feed.replaceChildren(...Array.from({ length: to - from }, (_unused, index) => {
          const post = document.createElement('div');
          post.style.background = bandColor(from + index);
          post.style.transform = 'translateY(' + (from + index) * 100 + 'px)';
          return post;
        }));
        if (isLoading || scrollY + 2 * innerHeight < count * 100) return;
        isLoading = true;
        setTimeout(() => {
          count += 12;
          isLoading = false;
          draw();
        }, 150);
      };
      addEventListener('scroll', draw);
      draw();`,
    ),
    shows: () => bandRuns(160),
    isCut: true,
  },
];

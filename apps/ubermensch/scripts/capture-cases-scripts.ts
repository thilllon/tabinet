import {
  BAR,
  bandColor,
  bandRuns,
  bands,
  BLUE,
  type CaptureCase,
  doc,
  onScroll,
  RED,
} from './capture-case';

/** What the page's own scripts and styles do to what a capture changes, and the other way round. */
export const SCRIPT_CASES: CaptureCase[] = [
  {
    // The way jQuery does it: from the opacity it finds to none, and later back to what it found.
    // On the third screen, when the capture has hidden the bar already.
    name: 'a bar that a script fades out and in',
    html: doc(
      `#h{${BAR};height:60px;background:#f00}`,
      `<div id="h"></div>${bands(20)}`,
      `const bar = document.getElementById('h');
      let isShown = true;
      let isFading = false;
      let found = 1;
      const fade = () => {
        if (isFading || isShown === scrollY < innerHeight) return;
        isShown = !isShown;
        isFading = true;
        bar.style.display = '';
        if (!isShown) found = Number(getComputedStyle(bar).opacity);
        const start = performance.now();
        const step = () => {
          const share = Math.min(1, (performance.now() - start) / 200);
          bar.style.opacity = found * (isShown ? share : 1 - share);
          if (share < 1) return requestAnimationFrame(step);
          bar.style.display = isShown ? '' : 'none';
          isFading = false;
          fade();
        };
        step();
      };
      ${onScroll('fade();')}
      window.look = () => new Promise((resolve) => setTimeout(() => {
        const { display, opacity } = getComputedStyle(bar);
        resolve(display + ' ' + opacity);
      }, 600));`,
    ),
    shows: () => [[60, RED], [40, bandColor(0)], ...bandRuns(19, 1)],
    same: 'look()',
  },
  {
    name: 'a button that a script lets pulse for ever',
    html: doc(
      `#b{position:fixed;right:2%;top:20px;width:20%;height:80px;background:#f00;z-index:9}`,
      `${bands(20)}<div id="b"></div>`,
      `const pulse = () => {
        const share = (Math.sin(performance.now() / 200) + 1) / 2;
        document.getElementById('b').style.opacity = 1 - share * 0.008;
        requestAnimationFrame(pulse);
      };
      pulse();`,
    ),
    at: 0.9,
    shows: () => [[20, bandColor(0)], [80, RED], ...bandRuns(19, 1)],
  },
  {
    // Left behind, it would lie over the page unseen and take the clicks.
    name: 'a notice that goes once it has faded out',
    html: doc(
      `#n{${BAR};height:60px;background:#f00;transition:opacity .3s}#n.out{opacity:0}`,
      `${bands(20)}<div id="n"></div>`,
      `const notice = document.getElementById('n');
      notice.addEventListener('transitionend', () => notice.remove());
      ${onScroll(`notice.classList.add('out')`)}`,
    ),
    shows: () => [[60, RED], [40, bandColor(0)], ...bandRuns(19, 1)],
    same: `document.querySelector('.out') === null`,
  },
  {
    name: 'a form that has a field named style',
    html: doc(
      '#f{position:sticky;top:0;height:60px;margin:0;background:#f00}',
      `<form id="f" style="width:100%;color:#f00"><select name="style"></select></form>${bands(20)}`,
    ),
    at: 0.9,
    shows: () => [[60, RED], ...bandRuns(20)],
    same: `document.getElementById('f').getAttribute('style')`,
  },
  {
    // What the policy has refused must not be in force after the capture. The text of it, which
    // only the page itself can set without that, is not put back then.
    name: 'a page that allows no styles in its elements',
    html: doc(`#h{${BAR};height:60px;background:#f00}`, `<div id="place"></div>${bands(20)}`),
    before: async (page) => {
      await page.evaluate(() => {
        const policy = document.createElement('meta');
        policy.httpEquiv = 'Content-Security-Policy';
        policy.content = "style-src 'none'";
        document.head.append(policy);
        const place = document.querySelector('#place');
        if (place !== null) {
          place.innerHTML = '<div id="h" style="display:none"></div>';
        }
      });
    },
    shows: () => [[60, RED], [40, bandColor(0)], ...bandRuns(19, 1)],
    same: `getComputedStyle(document.getElementById('h')).display`,
  },
  {
    name: 'cards that light up under the pointer',
    html: doc(
      '#top{height:100vh;background:#00f}.band:hover{background:#f00!important}',
      `<div id="top"></div>${bands(15)}`,
    ),
    before: async (page) => {
      await page.mouse.move(300, 200);
    },
    shows: (view) => [[view, BLUE], ...bandRuns(15)],
  },
];

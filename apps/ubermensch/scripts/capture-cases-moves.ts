import { BAR, bandRuns, bands, BLUE, type CaptureCase, doc, onScroll, RED } from './capture-case';

/** What moves by itself where one screen ends, and pages that are not all there for a while. */
export const MOVE_CASES: CaptureCase[] = [
  {
    // At scale 1, one screen ends in the first of them and the next one in the second.
    name: 'headlines that roll on by themselves',
    html: doc(
      `.ticker{height:40px;overflow:hidden;position:relative;background:#f00;color:#f00}
        .ticker p{height:40px;margin:0}#two{position:absolute;left:0;right:0;top:0}`,
      `${bands(4, 0, 110)}<div class="ticker"><div id="one">${'<p>News of today</p>'.repeat(9)}</div></div>
        ${bands(4, 4)}<div class="ticker"><div id="two">${'<p>And of the day before</p>'.repeat(9)}</div></div>
        ${bands(10, 8)}`,
      `const roll = () => {
        const by = -(performance.now() / 15) % 320 + 'px';
        one.style.marginTop = by;
        two.style.top = by;
        requestAnimationFrame(roll);
      };
      roll();`,
    ),
    shows: () => [
      ...bandRuns(4, 0, 110),
      [40, RED],
      ...bandRuns(4, 4),
      [40, RED],
      ...bandRuns(10, 8),
    ],
  },
  {
    // The body scrolls what sticks out of it, so the page keeps its height.
    name: 'a page pulled up as a whole that stays as tall',
    html: doc(
      `html,body{overflow-x:hidden}body{scrollbar-width:none}#h{${BAR};height:160px;background:#f00;transition:height .3s}
        .on #h{height:40px}main{padding-top:40px;transform:translateY(120px);
          transition:transform .3s}.on main{transform:none}`,
      `<div id="h"></div><main>${bands(20)}</main>`,
      onScroll(`document.body.classList.toggle('on', scrollY > 50)`),
    ),
    shows: () => [[160, RED], ...bandRuns(20)],
  },
  {
    name: 'a page pulled up as a whole in a box that cuts it off',
    html: doc(
      `#h{${BAR};height:160px;background:#f00;transition:height .3s}.on #h{height:40px}
        #cut{overflow:hidden}main{padding:40px 0 120px;transform:translateY(120px);
          transition:transform .3s}.on main{transform:none}`,
      `<div id="h"></div><div id="cut"><main>${bands(20)}</main></div>`,
      onScroll(`document.body.classList.toggle('on', scrollY > 50)`),
    ),
    shows: () => [[160, RED], ...bandRuns(20), [120, [255, 255, 255]]],
  },
  {
    // It lies across the end of a screen, and all that is on either side of it moves with it.
    name: 'a wide picture that scrolls more slowly',
    html: doc(
      `#p{height:600px;overflow:hidden;background:#f00}#p div{height:100px;background:#f00}`,
      `${bands(2)}<div id="p">${'<div></div>'.repeat(9)}</div>${bands(12, 2)}`,
      onScroll(`for (const part of document.querySelectorAll('#p div')) {
        part.style.transform = 'translateY(' + scrollY * -0.3 + 'px)';
      }`),
    ),
    shows: () => [...bandRuns(2), [600, RED], ...bandRuns(12, 2)],
  },
  {
    name: 'a page that a dialog holds half way',
    html: doc(
      `.held,.held body{height:100%;overflow:hidden}
        #d{display:none;position:fixed;inset:20% 30%;background:#00f}.held #d{display:block}`,
      `${bands(30)}<div id="d">Subscribe</div>`,
      onScroll(`if (scrollY > 700) document.documentElement.classList.add('held')`),
    ),
    at: 0.1,
    shows: () => bandRuns(30),
    isCut: true,
    same: '0', // the dialog has moved the page to its top
  },
  {
    // On the second screen, which is not yet past the one window that is left of the page.
    name: 'a page that a dialog takes out of the flow',
    html: doc(
      '.held{position:fixed;left:0;right:0}',
      bands(40),
      onScroll(`if (document.body.className !== '' || scrollY < 100) return;
        document.body.style.top = -scrollY + 'px';
        document.body.className = 'held';`),
    ),
    shows: () => bandRuns(40),
    isCut: true,
    same: '0',
  },
  {
    name: 'a page that a dialog holds soon after it begins to scroll',
    html: doc(
      '.held,.held body{height:100%;overflow:hidden}',
      bands(40),
      onScroll(`if (scrollY > 100) document.documentElement.classList.add('held')`),
    ),
    shows: () => bandRuns(40),
    isCut: true,
    same: '0',
  },
  {
    // The other column keeps the box as tall as it is, which cuts nothing off.
    name: 'an advertisement that comes late beside a longer column',
    html: doc(
      `#all{overflow:hidden}main{float:left;width:60%}aside{float:right;width:30%;height:2200px;
          background:#00f}`,
      `<div id="all"><main>${bands(1)}<div id="ad"></div>${bands(15, 1)}</main><aside></aside></div>`,
      onScroll(`setTimeout(() => { document.getElementById('ad').style.height = '250px'; }, 300)`),
    ),
    at: 0.3,
    // It comes above what is taken already, so all that is below it goes on without a gap.
    shows: () => [...bandRuns(16), [350, [255, 255, 255]]],
    soft: true,
  },
  {
    // Below the upper edge of the screen and above the next one, a little later on every screen:
    // one comes between any two steps of a capture, also right after the screenshot. The noise
    // beside them makes that take as long as on a page full of pictures.
    name: 'advertisements that come at any moment',
    html: doc(
      '.ad{height:100px;background:#f00}main{width:40%}',
      `<main>${bands(40)}</main>`,
      `const noise = Object.assign(document.createElement('canvas'), { width: 500, height: 500 });
      const dots = new ImageData(500, 500);
      for (let from = 0; from < dots.data.length; from += 50000) {
        crypto.getRandomValues(dots.data.subarray(from, from + 50000));
      }
      noise.getContext('2d').putImageData(dots, 0, 0);
      document.body.style.background = 'url(' + noise.toDataURL() + ')';
      let seen = 0;
      let count = 0;
      const show = () => {
        const isBelow = (band) => band.getBoundingClientRect().top > innerHeight * 0.35;
        const ad = document.createElement('div');
        ad.className = 'ad';
        Array.from(document.querySelectorAll('.band')).find(isBelow)?.before(ad);
      };
      ${onScroll(`if (scrollY < seen + innerHeight / 3) return;
        seen = scrollY;
        count += 1;
        setTimeout(show, 650 + count * 65 % 600);`)}`,
    ),
    at: 0.2,
    shows: () => bandRuns(40),
    mayShow: RED,
  },
  {
    name: 'a list that is gone for a moment as it is drawn anew',
    html: doc(
      '#more{height:60px;background:#00f}',
      `<main>${bands(24)}</main><div id="more"></div>`,
      `const main = document.querySelector('main');
      let isAnew = false;
      ${onScroll(`if (isAnew || scrollY < 700) return;
        isAnew = true;
        main.style.display = 'none';
        setTimeout(() => { main.style.display = ''; }, 1200);`)}`,
    ),
    shows: () => [...bandRuns(24), [60, BLUE]],
  },
];

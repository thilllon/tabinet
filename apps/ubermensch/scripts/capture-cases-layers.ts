import {
  BAR,
  bandColor,
  bandRuns,
  bands,
  BLUE,
  type CaptureCase,
  doc,
  NIGHT,
  night,
  onScroll,
  RED,
  type Run,
  WHITE,
} from './capture-case';

/** Pages with something that stays in the window while they scroll: once in the image, in place. */
export const LAYER_CASES: CaptureCase[] = [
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
    // Where one screen ends in the space between two of them, no box tells that they moved.
    name: 'a header that turns fixed above paragraphs with margins',
    html: doc(
      `#h{height:60px;background:#f00}.on #h{${BAR}}p{margin:0 0 20px}`,
      `<div id="h"></div>${bands(20, 0, 80).replaceAll('div', 'p')}`,
      onScroll(`document.body.classList.toggle('on', scrollY > 80)`),
    ),
    shows: () => [[60, RED], ...bandRuns(20, 0, 80).flatMap((run) => [run, [20, WHITE] as Run])],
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
    // What is below goes up with it as it is drawn, not in the layout.
    name: 'a header that gets lower and pulls the whole page up',
    html: doc(
      `#h{${BAR};height:160px;background:#f00;transition:height .3s}.on #h{height:40px}
        main{padding-top:40px;transform:translateY(120px);transition:transform .3s}
        .on main{transform:none}`,
      `<div id="h"></div><main>${bands(20)}</main>`,
      onScroll(`document.body.classList.toggle('on', scrollY > 50)`),
    ),
    shows: () => [[160, RED], ...bandRuns(20)],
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
    // Little is in front of it on the first screen: only the style of the box around it tells.
    name: 'a picture in a box that is behind the page',
    html: doc(
      `#behind{position:relative;z-index:-1}canvas{position:fixed;inset:0;width:100%;height:100%}
        .band{margin:0 0 1880px}`,
      `<div id="behind"><canvas width="10" height="10"></canvas></div>${bands(2, 0, 20)}`,
      `const pen = document.querySelector('canvas').getContext('2d');
      pen.fillStyle = '${night}';
      pen.fillRect(0, 0, 10, 10);`,
    ),
    shows: () => bandRuns(2, 0, 20).flatMap((run) => [run, [1880, NIGHT] as Run]),
  },
  {
    name: 'a backdrop in front of nothing but not behind everything',
    html: doc(
      `#bg{position:fixed;inset:0;background:${night}}main{position:relative;color:#fff}
        section{height:380px}hr{height:20px;margin:0;border:0;background:#f00}`,
      `<div id="bg"></div><main>${'<section>Text on the dark page</section><hr>'.repeat(5)}</main>`,
    ),
    shows: () =>
      Array.from({ length: 5 }, (): Run[] => [
        [380, NIGHT],
        [20, RED],
      ]).flat(),
  },
  {
    name: 'a picture drawn behind the text',
    html: doc(
      '#bg{position:fixed;inset:0;width:100%;height:100%}main{position:relative;height:2000px}',
      '<canvas id="bg" width="10" height="10"></canvas><main>Text in front of the picture</main>',
      `const pen = document.getElementById('bg').getContext('2d');
      pen.fillStyle = '${night}';
      pen.fillRect(0, 0, 10, 10);`,
    ),
    shows: () => [[2000, NIGHT]],
  },
  {
    name: 'a stage that stands still while the page scrolls',
    html: doc(
      `#stage{position:fixed;inset:0;background:${night};color:#fff}#track{height:2000px}`,
      '<div id="stage"><h1>Our story</h1></div><div id="track"></div>',
    ),
    shows: () => [[2000, NIGHT]],
  },
  {
    name: 'colours that change from the top of the window to its end',
    html: doc(
      `body{min-height:100vh;background:linear-gradient(#f00 50%,#00f 50%) fixed}
        #bg{position:fixed;top:0;bottom:0;left:0;width:20%;z-index:-1;
          background:linear-gradient(#00f 50%,#f00 50%)}
        #page{height:2000px}`,
      '<div id="bg"></div><div id="page"></div>',
    ),
    shows: () => [
      [1000, RED],
      [1000, BLUE],
    ],
  },
  {
    name: 'a layer behind the page whose colours change from top to end',
    html: doc(
      `#bg{position:fixed;inset:0;z-index:-1;background:linear-gradient(#f00 50%,#00f 50%)}
        #page{height:2000px}`,
      '<div id="bg"></div><div id="page"></div>',
    ),
    shows: () => [
      [1000, RED],
      [1000, BLUE],
    ],
  },
  {
    name: 'a footer that the page uncovers at its end',
    html: doc(
      `footer{position:fixed;bottom:0;left:0;right:0;height:300px;background:#f00}
        main{position:relative;z-index:1;margin-bottom:300px}`,
      `<main>${bands(16)}</main><footer>Imprint</footer>`,
    ),
    shows: () => [...bandRuns(16), [300, RED]],
  },
  {
    name: 'a footer as tall as the window that a page uncovers',
    html: doc(
      `main{position:relative;z-index:1}footer{position:sticky;bottom:0;height:100vh;
          background:#f00}`,
      `<main>${bands(16)}</main><footer></footer>`,
    ),
    shows: (view) => [...bandRuns(16), [view, RED]],
  },
  {
    // Each lies behind the one before until that has gone, and is there from the start.
    name: 'sections that uncover one another',
    html: doc(
      'section{position:sticky;bottom:0;height:120vh}',
      [0, 1, 2, 3]
        .map((index) => {
          const colour = bandColor(index).join(',');
          return `<section style="z-index:${4 - index};background:rgb(${colour})"></section>`;
        })
        .join(''),
    ),
    shows: (view) => [0, 1, 2, 3].map((index): Run => [view * 1.2, bandColor(index)]),
  },
  {
    // It is there on the first screen, too, but cut off: nothing is found at any point of it.
    name: 'a footer that only a cut-out section lets through',
    html: doc(
      `#cut{position:relative;height:300px;clip-path:polygon(0 0,100% 0,100% 100%,0 100%)}
        footer{position:fixed;bottom:0;left:0;width:100%;height:300px;background:#f00}`,
      `${bands(16)}<div id="cut"><footer>Imprint</footer></div>`,
    ),
    shows: () => [...bandRuns(16), [300, RED]],
  },
  {
    name: 'a picture that stands still behind a cut-out section',
    html: doc(
      `#cut{position:relative;height:60vh;clip-path:polygon(0 0,100% 0,100% 100%,0 100%)}
        canvas{position:fixed;top:-10vh;left:0;width:100%;height:120vh;background:#f00}`,
      `${bands(10)}<div id="cut"><canvas></canvas></div>${bands(8, 10)}`,
    ),
    shows: (view) => [...bandRuns(10), [view * 0.6, RED], ...bandRuns(8, 10)],
  },
  {
    name: 'half of a page in another colour',
    html: doc(
      '#half{position:fixed;top:0;right:0;width:50%;height:100%;background:#f00;z-index:-1}',
      `<div id="half"></div><div style="width:40%">${bands(20)}</div>`,
    ),
    at: 0.2,
    shows: () => bandRuns(20),
    beside: { at: 0.8, shows: () => [[2000, RED]] },
  },
  {
    // Its lower edge is what stays: from a fixed one, it grows upwards.
    name: 'buttons that get more and dock above the end of the page',
    html: doc(
      `body{position:relative}#q{position:fixed;right:2%;bottom:20px;width:10%}
        #q div{height:80px;background:#f00}#q #up{display:none;background:#00f}
        .on #up{display:block!important}.end #q{position:absolute;bottom:200px}`,
      `${bands(20)}<div id="q"><div id="up"></div><div></div></div>`,
      onScroll(`document.body.classList.toggle('on', scrollY > 100);
        document.body.classList.toggle('end', scrollY + innerHeight > 1800)`),
    ),
    at: 0.93,
    shows: () => [...bandRuns(18), [20, bandColor(18)], [80, BLUE], [80, RED], [20, bandColor(19)]],
    soft: true,
  },
  {
    name: 'a banner at the bottom of the window',
    html: doc(
      `#c{position:fixed;left:0;right:0;bottom:0;height:100px;background:#f00;z-index:9}
        #c div{margin-top:80px;height:20px;background:#00f}`,
      `${bands(20)}<div id="c"><div></div></div>`,
    ),
    shows: () => [...bandRuns(19), [80, RED], [20, BLUE]],
  },
  {
    name: 'a chat button on a box without a size',
    html: doc(
      `#chat{position:fixed;right:0;bottom:0;width:0;height:0;z-index:9}
        #chat button{position:absolute;right:2vw;bottom:20px;width:8vw;height:80px;
          border:0;background:#f00}`,
      `${bands(20)}<div id="chat"><button></button></div>`,
    ),
    at: 0.94,
    shows: () => [...bandRuns(19), [80, RED], [20, bandColor(19)]],
  },
  {
    name: 'stripes that belong to no element',
    html: doc(
      `body::before,body::after{content:"";position:fixed;left:0;right:0;z-index:9}
        body::before{top:0;height:30px;background:#f00}
        body::after{bottom:0;height:80px;background:#00f}`,
      bands(20),
    ),
    shows: () => [
      [30, RED],
      [70, bandColor(0)],
      ...bandRuns(18, 1),
      [20, bandColor(19)],
      [80, BLUE],
    ],
  },
  {
    name: 'a section that is pinned while the page scrolls past',
    html: doc(
      `#space{height:1200px}#pin{left:0;right:0;height:600px;background:${night}}
        #pin div{height:20px;background:#f00}#pin p{margin:0;height:560px}`,
      `${bands(5)}<div id="space"><div id="pin"><div></div><p>Step one</p><div></div></div></div>
        ${bands(5, 5)}`,
      onScroll(`document.getElementById('pin').style.cssText = scrollY < 500 ? ''
        : scrollY < 1100 ? 'position:fixed;top:0' : 'transform:translateY(600px)';`),
    ),
    shows: () => [
      ...bandRuns(5),
      [20, RED],
      [560, NIGHT],
      [20, RED],
      [600, WHITE],
      ...bandRuns(5, 5),
    ],
  },
  {
    name: 'a sidebar that a script holds at its end',
    html: doc(
      `main{margin-left:40%}#side{position:absolute;left:0;top:0;width:40%;height:900px;
          background:#f00}
        #side p{margin:0;height:880px}#side div{height:20px;background:#00f}
        .on #side{position:fixed;top:auto;bottom:0}`,
      `<div id="side"><p>News</p><div></div></div><main>${bands(20)}</main>`,
      onScroll(`document.body.classList.toggle('on', scrollY + innerHeight > 900)`),
    ),
    at: 0.3,
    shows: () => [
      [880, RED],
      [20, BLUE],
      [1100, WHITE],
    ],
    beside: { at: 0.7, shows: () => bandRuns(20) },
  },
  {
    name: 'a menu that a script moves along',
    html: doc(
      `#q{position:absolute;right:2%;top:150px;width:8%;height:200px;background:#f00;
        color:#f00;transition:top .4s}`,
      `${bands(20)}<div id="q">Menu</div>`,
      onScroll(`document.getElementById('q').style.top = scrollY + 150 + 'px'`),
    ),
    at: 0.94,
    shows: () => [
      [100, bandColor(0)],
      [50, bandColor(1)],
      [200, RED],
      [50, bandColor(3)],
      ...bandRuns(16, 4),
    ],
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
    name: 'a table that is scrolled in its own box',
    html: doc(
      `#box{height:300px;margin-right:5%;overflow:auto}
        #head{position:sticky;top:0;height:40px;background:#f00}`,
      `${bands(2)}<div id="box"><div id="head"></div>${bands(10, 20)}</div>${bands(14, 2)}`,
    ),
    before: async (page) => {
      await page.evaluate('box.scrollTop = 250');
    },
    shows: () => [
      ...bandRuns(2),
      [40, RED],
      [50, bandColor(22)],
      ...bandRuns(2, 23),
      [10, bandColor(25)],
      ...bandRuns(14, 2),
    ],
    same: 'box.scrollTop',
  },
  {
    name: 'a wide table whose first column stays',
    html: doc(
      `#box{overflow-x:auto;margin:0 5%}#box::-webkit-scrollbar{height:0}table{border-spacing:0;width:2500px}
        td{height:100px;padding:0;background:${night}}
        td:first-child{position:sticky;left:0;width:300px;background:#f00}`,
      `${bands(2)}<div id="box"><table>${'<tr><td></td><td></td></tr>'.repeat(12)}</table></div>
        ${bands(4, 2)}`,
    ),
    before: async (page) => {
      await page.evaluate('box.scrollLeft = 600');
    },
    at: 0.1,
    shows: () => [...bandRuns(2), [1200, RED], ...bandRuns(4, 2)],
    beside: { at: 0.8, shows: () => [...bandRuns(2), [1200, NIGHT], ...bandRuns(4, 2)] },
    same: 'box.scrollLeft',
  },
  {
    name: 'a page that is scrolled sideways',
    html: doc(
      `table{border-spacing:0;width:2500px}td{height:100px;padding:0;background:${night}}
        td:first-child{position:sticky;left:0;width:300px;background:#f00}`,
      `<table>${'<tr><td></td><td></td></tr>'.repeat(18)}</table>`,
    ),
    before: async (page) => {
      await page.evaluate('scrollTo(500, 0)');
    },
    at: 0.05,
    shows: () => [[1800, RED]],
    beside: { at: 0.8, shows: () => [[1800, NIGHT]] },
    same: 'scrollX',
  },
];

import {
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

/** More of what stays in the window: drawn by a style sheet, sticking below, pinned by a script. */
export const PART_CASES: CaptureCase[] = [
  {
    name: 'stripes drawn before and after the box around the page',
    html: doc(
      `#app::before,#app::after{content:"";position:fixed;left:0;right:0;z-index:9}
        #app::before{top:0;height:30px;background:#f00}
        #app::after{bottom:0;height:80px;background:#00f}
        #side{position:absolute;top:300px;left:0;width:20%;height:1500px;background:#fff}
        #side::before{content:"";display:block;position:sticky;top:0;height:40px;background:#f00}`,
      `<div id="app">${bands(20)}<div id="side"></div></div>`,
    ),
    shows: () => [
      [30, RED],
      [70, bandColor(0)],
      ...bandRuns(18, 1),
      [20, bandColor(19)],
      [80, BLUE],
    ],
    beside: {
      at: 0.1,
      shows: () => [
        [30, RED],
        [70, bandColor(0)],
        ...bandRuns(2, 1),
        [40, RED],
        [1460, WHITE],
        [100, bandColor(18)],
        [20, bandColor(19)],
        [80, BLUE],
      ],
    },
  },
  {
    name: 'colours behind the page that a style sheet draws',
    html: doc(
      `body::before{content:"";position:fixed;inset:0;z-index:-1;
          background:linear-gradient(#f00 50%,#00f 50%)}
        #page{position:relative;height:2000px}
        #page::before{content:"";position:absolute;inset:0 0 0 60%;
          background:linear-gradient(#00f 50%,#f00 50%) fixed}`,
      '<div id="page"></div>',
    ),
    shows: () => [
      [1000, RED],
      [1000, BLUE],
    ],
    beside: {
      at: 0.8,
      shows: () => [
        [1000, BLUE],
        [1000, RED],
      ],
    },
  },
  {
    // Its own place is at the end of the window; only `translate` brings it to the top.
    name: 'a header that a style sheet draws and pulls up',
    html: doc(
      `body::before{content:"";position:fixed;left:0;right:0;top:500px;height:50px;
          translate:0 calc(-1000% + 0px);background:#f00}
        main{padding-top:50px}`,
      `<main>${bands(20)}</main>`,
    ),
    shows: () => [[50, RED], ...bandRuns(20)],
  },
  {
    name: 'a side panel whose background a style sheet draws',
    html: doc(
      `#side::before{content:"";position:fixed;top:0;bottom:0;left:0;width:20%;background:#f00;
          z-index:-1}
        main{margin-left:20%}`,
      `<div id="side"></div><main>${bands(20)}</main>`,
    ),
    shows: () => bandRuns(20),
    beside: { at: 0.1, shows: () => [[2000, RED]] },
  },
  {
    // All of it is border and padding, which its width and height leave out.
    name: 'a line above the page that a style sheet draws',
    html: doc(
      `body::before{content:"";position:fixed;top:0;left:0;right:0;padding-top:10px;
          border-top:20px solid #00f;background:#f00;z-index:9}`,
      bands(20),
    ),
    shows: () => [[20, BLUE], [10, RED], [70, bandColor(0)], ...bandRuns(19, 1)],
  },
  {
    name: 'a backdrop that a transform centres',
    html: doc(
      `body::before{content:"";position:fixed;top:50%;left:50%;width:100vw;height:100vh;
          transform:translate(-50%,-50%);background:${night};z-index:-1}`,
      '<div style="height:2000px"></div>',
    ),
    shows: () => [[2000, NIGHT]],
    soft: true,
  },
  {
    name: 'a backdrop that turns for ever',
    html: doc(
      `@keyframes turn{to{transform:rotate(1turn)}}#bg{position:fixed;top:-50%;left:-50%;
          width:200%;height:200%;background:${night};animation:turn 9s linear infinite;
          z-index:-1}`,
      '<div id="bg"></div><div style="height:2000px"></div>',
    ),
    shows: () => [[2000, NIGHT]],
  },
  {
    name: 'a backdrop on a page with zoom',
    html: doc(
      `body{zoom:.8}body::before{content:"";position:fixed;inset:0;background:${night};
          z-index:-1}`,
      '<div style="height:2500px"></div>',
    ),
    shows: () => [[2000, NIGHT]],
  },
  {
    name: 'a frame drawn around the window',
    html: doc(
      '#f{position:fixed;inset:0;border:20px solid #f00;pointer-events:none;z-index:9}',
      `<div id="f"></div>${bands(20)}`,
    ),
    shows: () => [
      [20, RED],
      [80, bandColor(0)],
      ...bandRuns(18, 1),
      [80, bandColor(19)],
      [20, RED],
    ],
    beside: { at: 0.005, shows: () => [[2000, RED]] },
  },
  {
    // Taller than the window, it begins where the page does and goes with it down to its end.
    name: 'a column that sticks by its lower edge',
    html: doc(
      `#all{display:flex}main{width:60%}#side{position:sticky;bottom:0;align-self:flex-end;
          width:40%;height:150vh;background:#f00}
        #side p{margin:0;height:calc(150vh - 20px)}#side div{height:20px;background:#00f}`,
      `<div id="all"><main>${bands(20)}</main><div id="side"><p>News</p><div></div></div></div>`,
    ),
    shows: () => bandRuns(20),
    beside: {
      at: 0.9,
      shows: (view) => [
        [view * 1.5 - 20, RED],
        [20, BLUE],
        [2000 - view * 1.5, WHITE],
      ],
    },
  },
  {
    name: 'a video that shrinks into a corner',
    html: doc(
      `figure{margin:0;height:400px}#v{height:400px;background:#f00}
        .on #v{position:fixed;right:2%;bottom:20px;width:30%;height:120px}`,
      `${bands(4)}<figure><div id="v"></div></figure>${bands(12, 4)}`,
      onScroll(`document.body.classList.toggle('on', scrollY > 100)`),
    ),
    shows: () => [...bandRuns(4), [400, RED], ...bandRuns(12, 4)],
    beside: { at: 0.9, shows: () => [...bandRuns(4), [400, RED], ...bandRuns(12, 4)] },
  },
  {
    name: 'a fixed header on a page with zoom',
    html: doc(
      'body{zoom:.9}#h{position:fixed;top:0;left:0;right:0;height:60px;background:#f00}',
      `<div id="h">Header</div>${bands(20)}`,
    ),
    at: 0.9,
    shows: () => [[54, RED], [36, bandColor(0)], ...bandRuns(19, 1, 90)],
  },
  {
    name: 'a header that gets lower on a page with zoom',
    html: doc(
      `body{zoom:1.25}#h{position:sticky;top:0;height:144px;background:#f00}
        .on #h{height:64px}`,
      `<div id="h"></div>${bands(16)}`,
      onScroll(`document.body.classList.toggle('on', scrollY > 50)`),
    ),
    shows: () => [[180, RED], ...bandRuns(16, 0, 125)],
  },
  {
    // Chrome names the box around it then, as if it were no longer fixed to the window.
    name: 'a page that scrolls in its body under a layer over all of it',
    html: doc(
      `html{height:100%;overflow:hidden}body{height:100%;overflow:auto}
        #h{position:fixed;top:0;left:0;right:0;height:60px;background:#f00;z-index:5}
        #dim{position:fixed;inset:0;background:rgba(0,0,0,.01);z-index:9}`,
      `<div id="h">Header</div>${bands(20)}<div id="dim"></div>`,
    ),
    at: 0.9,
    shows: () => [[60, RED], [40, bandColor(0)], ...bandRuns(19, 1)],
    same: 'document.body.scrollTop',
  },
  {
    // The pictures above it arrive, and it goes down by about as much as the page has scrolled.
    name: 'a tile of a wall that is laid out again',
    html: doc(
      `#wall{position:relative;height:3000px}#tile{position:absolute;left:0;width:20%;height:100px;
          top:calc(100vh + 100px);background:#f00;color:#f00}.on #tile{top:calc(170vh + 100px)}`,
      '<div id="wall"><div id="tile">A picture</div></div>',
      onScroll(`document.body.classList.add('on')`),
    ),
    at: 0.1,
    shows: (view) => [
      [view * 1.7 + 100, WHITE],
      [100, RED],
      [2800 - view * 1.7, WHITE],
    ],
  },
  {
    name: 'cards that take their look from the scroll position alone',
    html: doc(
      `@keyframes appear{to{opacity:1;transform:none}}
        .band{margin:0 0 40px;opacity:0;transform:translateY(40px);
          animation:appear linear forwards;animation-timeline:view();
          animation-range:entry 0% cover 40%}`,
      bands(6, 0, 300),
    ),
    shows: () => bandRuns(6, 0, 300).flatMap((run) => [run, [40, WHITE] as Run]),
  },
];

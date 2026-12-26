import {
  bandColor,
  bandRuns,
  bands,
  BLUE,
  type CaptureCase,
  cutOff,
  doc,
  RED,
  WHITE,
} from './capture-case';

/** Pages where it takes a look to tell what it is that scrolls, and how. */
export const AREA_CASES: CaptureCase[] = [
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
    name: 'an app with a bar and a button over its list',
    html: doc(
      `html,body{height:100%;overflow:hidden}#app{position:relative;height:100vh}
        #l{height:100%;overflow:auto}
        #bar{position:absolute;top:0;left:0;right:0;height:60px;background:#00f}
        #add{position:absolute;right:2%;bottom:20px;width:8%;height:80px;background:#f00}`,
      `<div id="app"><div id="l">${bands(20)}</div><div id="bar"></div><div id="add"></div></div>`,
    ),
    shows: () => [[60, BLUE], [40, bandColor(0)], ...bandRuns(19, 1)],
    beside: {
      at: 0.94,
      shows: () => [
        [60, BLUE],
        [40, bandColor(0)],
        ...bandRuns(18, 1),
        [80, RED],
        [20, bandColor(19)],
      ],
    },
  },
  {
    name: 'an app with a sheet that waits below the window',
    html: doc(
      `html,body{height:100%;overflow:hidden}#l{height:100vh;overflow:auto}
        #sheet{position:absolute;top:100%;left:0;right:0;height:80%;background:#f00}`,
      `<div id="l">${bands(20)}</div><div id="sheet"></div>`,
    ),
    shows: () => bandRuns(20),
  },
  {
    name: 'a chat that begins at its end',
    html: doc(
      `#app{display:flex;flex-direction:column;height:100vh}header,footer{flex:none;height:40px}
        #log{flex:1;overflow-y:auto;display:flex;flex-direction:column-reverse}`,
      `<div id="app"><header></header><div id="log"><div>${bands(20)}</div></div>
        <footer></footer></div>`,
    ),
    shows: () => bandRuns(20),
    soft: true,
    same: 'log.scrollTop',
  },
  {
    // Half black over white, before and after the dialog.
    name: 'a long dialog in front of a page that is held',
    html: doc(
      `body{overflow:hidden}#page{height:3000px}
        #back{position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:5}
        #modal{position:fixed;inset:0;overflow-y:auto;z-index:6}
        #dialog{width:60%;margin:30px auto;height:1500px;background:#f00}`,
      '<div id="page"></div><div id="back"></div><div id="modal"><div id="dialog"></div></div>',
    ),
    shows: () => [
      [30, [128, 128, 128]],
      [1500, RED],
      [30, [128, 128, 128]],
    ],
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
    name: 'two text fields on a page that scrolls a little',
    html: doc(
      `header{height:80px;background:#f00}footer{height:250px;background:#00f}
        #fields{display:flex;padding-right:5%}textarea{flex:1;height:70vh;margin:0;padding:0;border:0;resize:none}`,
      `<header></header><div id="fields"><textarea>${'text\n'.repeat(100)}</textarea>
        <textarea>${'text\n'.repeat(90)}</textarea></div><footer></footer>`,
    ),
    at: 0.4,
    shows: (view) => [
      [80, RED],
      [view * 0.7, WHITE],
      [250, BLUE],
    ],
  },
  {
    // It takes no clicks and is not to be seen, but it scrolls, and lies over the list.
    name: 'an app with a closed menu over the whole window',
    html: doc(
      `html,body{height:100%;overflow:hidden}#l{height:100vh;overflow:auto}
        #menu{position:fixed;inset:0;overflow-y:auto;background:#f00;opacity:0;pointer-events:none}
        #menu div{height:3000px}`,
      `<div id="l">${bands(20)}</div><div id="menu"><div></div></div>`,
    ),
    shows: () => bandRuns(20),
    same: 'l.scrollTop',
  },
  {
    name: 'an app whose panel has round corners and fades at its ends',
    html: doc(
      `html,body{height:100%;overflow:hidden;background:#222}#app{height:100vh;padding:12px;box-sizing:border-box}
        #l{height:100%;overflow:auto;border-radius:24px;
          mask-image:linear-gradient(transparent,#000 24px,#000 calc(100% - 24px),transparent)}`,
      `<div id="app"><div id="l">${bands(20)}</div></div>`,
    ),
    shows: () => bandRuns(20),
    beside: { at: 0.003, shows: () => bandRuns(20) },
    same: 'l.scrollTop',
  },
  {
    // The blog of a portal: the page itself is only a shell. This frame shows a page of 40 bands.
    name: 'a page that is a single frame',
    html: doc(
      `html,body{height:100%;overflow:hidden}
        iframe{display:block;width:100%;height:100%;border:0}`,
      '<iframe src="/quirks.html"></iframe>',
      `const [frame] = document.getElementsByTagName('iframe');
      frame.onload = () => { window.roots = [frame.contentDocument]; };`,
    ),
    before: async (page) => {
      await page.waitForFunction('window.roots');
    },
    shows: () => bandRuns(40),
    same: 'frames[0].scrollY',
  },
  {
    name: 'a frame below the bar of a portal',
    html: doc(
      // A bar that is a whole number of rows at every zoom, or the window cuts off the last one.
      `html,body{height:100%;overflow:hidden}#h{height:100px;background:#f00}
        iframe{display:block;width:100%;height:calc(100% - 100px);border:0}`,
      '<div id="h"></div><iframe src="/quirks.html"></iframe>',
      `const [frame] = document.getElementsByTagName('iframe');
      frame.onload = () => {
        window.roots = [frame.contentDocument];
        frame.contentWindow.scrollTo(0, 500);
      };`,
    ),
    before: async (page) => {
      await page.waitForFunction('window.roots && frames[0].scrollY > 0');
    },
    shows: () => bandRuns(40),
    same: 'frames[0].scrollY',
  },
  {
    // An inline frame leaves a little room for letters below it, which its box can scroll by.
    name: 'a frame in a box that scrolls by a few pixels',
    html: doc(
      `html,body{height:100%;overflow:hidden}#h{height:100px;background:#f00}
        #main{height:calc(100% - 100px);overflow:auto;scrollbar-width:none}
        iframe{width:100%;height:100%;border:0}`,
      '<div id="h"></div><div id="main"><iframe src="/quirks.html"></iframe></div>',
      `const [frame] = document.getElementsByTagName('iframe');
      frame.onload = () => { window.roots = [frame.contentDocument]; };`,
    ),
    before: async (page) => {
      await page.waitForFunction('window.roots');
    },
    shows: () => bandRuns(40),
    same: 'frames[0].scrollY',
  },
  {
    // Its rows are no rows of the window: the window as it is, rather than a page with gaps.
    name: 'a frame that the page around it draws larger',
    html: doc(
      `html{height:100%;overflow:hidden}body{zoom:1.25;height:80vh}#h{height:80px;background:#f00}
        iframe{display:block;width:100%;height:calc(80vh - 80px);border:0}`,
      '<div id="h"></div><iframe src="/quirks.html"></iframe>',
      `const [frame] = document.getElementsByTagName('iframe');
      frame.onload = () => { window.roots = [frame.contentDocument]; };`,
    ),
    before: async (page) => {
      await page.waitForFunction('window.roots');
    },
    shows: (view) => cutOff([[100, RED], ...bandRuns(40, 0, 125)], view),
    soft: true,
  },
  {
    // Chrome answers for all frames at once, and this one never has a page to ask.
    name: 'a page with a frame that never gets its content',
    html: doc(
      'iframe{position:absolute;top:0;left:0}',
      `${bands(20)}<iframe src="/never.html"></iframe>`,
    ),
    at: 0.9,
    shows: () => bandRuns(20),
  },
  {
    name: 'an open message beside the list of all of them',
    html: doc(
      `#app{display:flex;height:100vh}nav{width:15%}#list{width:36%;overflow-y:auto}
        main{flex:1}main div{height:200px;background:#f00}`,
      `<div id="app"><nav></nav><div id="list">${bands(20)}</div><main><div></div></main></div>`,
    ),
    at: 0.8,
    shows: (view) => [
      [200, RED],
      [view - 200, WHITE],
    ],
  },
];

import { BAR, bands, doc, type StoppedCase } from './capture-case';

const BARS = `#h{${BAR};height:60px;background:#f00}#s{position:sticky;top:60px;height:40px}`;

/** A long page with a fixed header and a sticky bar, which each of these stops half way. */
export const STOPPED_PAGE = doc(
  BARS,
  `<div id="h"></div><div id="s"></div><main>${bands(40)}</main>`,
);

/** The same with a picture on the second screen that a capture waits for. */
export const WAITING_PAGE = doc(
  `${BARS}img{position:absolute;top:750px;width:200px;height:100px}`,
  `<div id="h"></div><div id="s"></div><main>${bands(40)}</main><img src="/late.svg?6000">`,
);

const reason = 'The capture stopped';

export const STOPPED_CASES: StoppedCase[] = [
  {
    name: 'reloading the page',
    reason,
    when: 'during',
    happens: (page) => page.reload({ waitUntil: 'commit' }),
  },
  {
    name: 'a link to another page of the same site',
    reason,
    when: 'during',
    happens: (page) =>
      page.evaluate(() => {
        location.href = '/other.html';
      }),
  },
  {
    name: 'an app that draws another page',
    reason,
    when: 'during',
    happens: (page) =>
      page.evaluate(
        (other) => {
          history.pushState(null, '', '/another-page');
          const main = document.querySelector('main');
          if (main !== null) {
            main.innerHTML = other;
          }
          scrollTo(0, 0);
        },
        bands(30, 40),
      ),
  },
  {
    name: 'an app that draws another page with the same elements',
    reason,
    when: 'during',
    happens: (page) =>
      page.evaluate(() => {
        history.pushState(null, '', '/another-page');
        for (const band of document.querySelectorAll<HTMLElement>('.band')) {
          band.style.background = '#123456';
        }
      }),
  },
  {
    // Turbo does that, and htmx: the copy is shown at once when the person goes back.
    name: 'an app that keeps a copy of the page it leaves',
    reason,
    when: 'during',
    happens: (page) =>
      page.evaluate(() => {
        document.dispatchEvent(new Event('turbo:before-cache', { bubbles: true }));
        Reflect.set(window, 'roots', [document.documentElement.cloneNode(true)]);
      }),
  },
  {
    name: 'another zoom',
    reason,
    when: 'during',
    happens: (_page, worker, tabId) =>
      worker.evaluate((id) => chrome.tabs.setZoom(id, 1.25), tabId),
  },
  {
    name: 'another window size',
    reason,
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
  {
    name: 'another tab in front',
    reason,
    when: 'during',
    happens: (page) => page.context().newPage(),
  },
  {
    name: 'the tab moved to a window of its own',
    reason,
    when: 'during',
    happens: async (page, worker, tabId) => {
      await page.context().newPage(); // a window that loses its only tab closes
      await page.bringToFront();
      await worker.evaluate(async (id) => {
        await chrome.windows.create({ tabId: id });
      }, tabId);
    },
  },
];

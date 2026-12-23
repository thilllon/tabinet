/**
 * Store and website screenshots, headless, from a fixture page (scripts/fixtures/docs-title.html)
 * that imitates an editor title bar. The path is drawn by the extension's own code
 * (scripts/screenshot-entry.ts, bundled here) with fixture names only: no account, no real file.
 *
 *   pnpm --filter ubermensch screenshots            # every language
 *   LOCALES=en pnpm --filter ubermensch screenshots
 *
 * Writes assets/<code>/drive-path-<n>.png at 1280x800 (the store's size) and the small promo tile,
 * assets/promo-small.png at 440x280. Then, with the `e2e` build loaded in a headless Chromium in
 * each language, the full-page screenshot: a long fixture article (served on 127.0.0.1, shown as
 * example.com) is captured through the e2e hook and its preview tab shot as
 * assets/<code>/full-page-1.png, and the options page as full-page-2.png. SKIP_FULL_PAGE=1 leaves
 * those two out.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { build } from 'vite';

import { SUPPORTED_LOCALES, type SupportedLocale } from '../src/constants.ts';
import type { DocKind, DocRef, PathAnswer, PathSegment } from '../src/types.ts';
import { buildE2e, launchHeadless, launchWithExtension } from './browser';

const ROOT = path.resolve(import.meta.dirname, '..');

interface FixtureText {
  title: string;
  menus: string[];
  share: string;
  folders: {
    projects: string;
    planning: string;
    finance: string;
    reports: string;
    archive: string;
    clients: string;
    drafts: string;
    team: string;
  };
  owner: string;
  captions: [string, string, string, string, string];
  /** The long fixture article the full-page screenshot shots capture. */
  article: { title: string; site: string; sections: [string, string, string, string, string] };
}

const TEXT: Record<SupportedLocale, FixtureText> = {
  en: {
    title: 'Quarterly plan',
    menus: ['File', 'Edit', 'View', 'Insert', 'Format', 'Tools', 'Help'],
    share: 'Share',
    folders: {
      projects: 'Projects',
      planning: 'Planning',
      finance: 'Finance',
      reports: 'Reports',
      archive: 'Archive',
      clients: 'Clients',
      drafts: 'Drafts',
      team: 'Team Alpha',
    },
    owner: 'Alex Example',
    captions: [
      'The Drive folder, right next to the title',
      'Shared drives too, each folder a link',
      'Long paths are cut in the middle; hover for the whole path',
      'Sign in only when you click Show folder',
      'Shared with you? See who owns it',
    ],
    article: {
      title: 'A weekend in the mountains',
      site: 'Trail Journal',
      sections: ['Getting there', 'Where to stay', 'Trails', 'Food', 'Packing list'],
    },
  },
  es: {
    title: 'Plan trimestral',
    menus: ['Archivo', 'Editar', 'Ver', 'Insertar', 'Formato', 'Herramientas', 'Ayuda'],
    share: 'Compartir',
    folders: {
      projects: 'Proyectos',
      planning: 'Planificación',
      finance: 'Finanzas',
      reports: 'Informes',
      archive: 'Archivo',
      clients: 'Clientes',
      drafts: 'Borradores',
      team: 'Equipo Alfa',
    },
    owner: 'Alex Ejemplo',
    captions: [
      'La carpeta de Drive, junto al título',
      'También unidades compartidas, cada carpeta es un enlace',
      'Las rutas largas se acortan en el medio; pasa el cursor para verla entera',
      'Inicia sesión solo al hacer clic en Ver carpeta',
      '¿Te lo compartieron? Mira quién es el propietario',
    ],
    article: {
      title: 'Un fin de semana en la montaña',
      site: 'Diario de rutas',
      sections: ['Cómo llegar', 'Dónde alojarse', 'Rutas', 'Comida', 'Qué llevar'],
    },
  },
  ko: {
    title: '분기 계획',
    menus: ['파일', '수정', '보기', '삽입', '서식', '도구', '도움말'],
    share: '공유',
    folders: {
      projects: '프로젝트',
      planning: '기획',
      finance: '재무',
      reports: '보고서',
      archive: '보관',
      clients: '고객',
      drafts: '초안',
      team: '알파 팀',
    },
    owner: '예시 사용자',
    captions: [
      '제목 바로 옆에 Drive 폴더',
      '공유 드라이브도, 폴더마다 링크',
      '긴 경로는 가운데를 줄이고, 마우스를 올리면 전체 경로',
      '폴더 보기를 클릭할 때만 로그인',
      '공유받은 파일이면 소유자를 표시',
    ],
    article: {
      title: '산에서 보내는 주말',
      site: '트레일 저널',
      sections: ['가는 방법', '숙소', '등산로', '음식', '준비물'],
    },
  },
  ja: {
    title: '四半期計画',
    menus: ['ファイル', '編集', '表示', '挿入', '表示形式', 'ツール', 'ヘルプ'],
    share: '共有',
    folders: {
      projects: 'プロジェクト',
      planning: '企画',
      finance: '経理',
      reports: 'レポート',
      archive: 'アーカイブ',
      clients: '顧客',
      drafts: '下書き',
      team: 'チーム アルファ',
    },
    owner: 'サンプル ユーザー',
    captions: [
      'タイトルのすぐ横に Drive フォルダ',
      '共有ドライブにも対応、フォルダごとにリンク',
      '長いパスは中央を省略、ポインタを合わせると全体を表示',
      'ログインは「フォルダを表示」をクリックしたときだけ',
      '共有されたファイルならオーナーを表示',
    ],
    article: {
      title: '山で過ごす週末',
      site: 'トレイル ジャーナル',
      sections: ['アクセス', '宿泊', 'トレイル', '食事', '持ち物'],
    },
  },
};

const LOGO_COLORS: Record<DocKind, string> = {
  document: '#4285f4',
  spreadsheets: '#0f9d58',
  presentation: '#f4b400',
};

interface Scene {
  kind: DocKind;
  answer: PathAnswer;
}

function folder(id: string, name: string): PathSegment {
  return { id, name, kind: 'folder' };
}

function scenes(text: FixtureText): Scene[] {
  const f = text.folders;
  const myDrive: PathSegment = { id: 'root', name: '', kind: 'my-drive' };
  return [
    {
      kind: 'document',
      answer: {
        state: 'ready',
        path: {
          kind: 'path',
          partial: false,
          segments: [
            myDrive,
            folder('a', f.projects),
            folder('b', '2026'),
            folder('c', f.planning),
          ],
        },
      },
    },
    {
      kind: 'spreadsheets',
      answer: {
        state: 'ready',
        path: {
          kind: 'path',
          partial: false,
          segments: [
            { id: 'd', name: f.team, kind: 'shared-drive' },
            folder('e', f.finance),
            folder('g', f.reports),
          ],
        },
      },
    },
    {
      kind: 'presentation',
      answer: {
        state: 'ready',
        path: {
          kind: 'path',
          partial: false,
          segments: [
            myDrive,
            folder('h', f.archive),
            folder('i', f.clients),
            folder('j', '2024'),
            folder('k', f.projects),
            folder('l', f.drafts),
            folder('m', f.planning),
          ],
        },
      },
    },
    { kind: 'document', answer: { state: 'needs-sign-in' } },
    { kind: 'document', answer: { state: 'ready', path: { kind: 'hidden', owner: text.owner } } },
  ];
}

async function bundleRenderer(): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    resolve: { alias: { '@': path.join(ROOT, 'src') } },
    build: {
      write: false,
      minify: false,
      lib: {
        entry: path.join(ROOT, 'scripts/screenshot-entry.ts'),
        formats: ['iife'],
        name: 'UbermenschShot',
        fileName: 'shot',
      },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  for (const output of outputs) {
    if ('output' in output) {
      const chunk = output.output.find((item) => item.type === 'chunk');
      if (chunk !== undefined && chunk.type === 'chunk') {
        return chunk.code;
      }
    }
  }
  throw new Error('The renderer did not bundle');
}

function readMessages(code: string): Record<string, string> {
  const parsed: unknown = JSON.parse(
    readFileSync(path.join(ROOT, 'public/_locales', code, 'messages.json'), 'utf8'),
  );
  const out: Record<string, string> = {};
  if (typeof parsed === 'object' && parsed !== null) {
    for (const [key, value] of Object.entries(parsed)) {
      const message: unknown =
        typeof value === 'object' && value !== null ? Reflect.get(value, 'message') : undefined;
      if (typeof message === 'string') {
        out[key] = message;
      }
    }
  }
  return out;
}

/** The store's small promo tile (440x280): the mark, the name and what it does, in English. */
async function promoTile(browser: Awaited<ReturnType<typeof launchHeadless>>): Promise<void> {
  const svg = readFileSync(path.join(ROOT, 'public/img/logo.svg'), 'utf8');
  const page = await browser.newPage({ viewport: { width: 440, height: 280 } });
  await page.setContent(
    `<html><body style="margin:0;width:440px;height:280px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:linear-gradient(135deg,#5b48c9,#2f2380);font-family:'Google Sans',Roboto,Arial,sans-serif;color:#fff">
      <div style="width:84px;height:84px">${svg.replace('<svg ', '<svg style="width:84px;height:84px" ')}</div>
      <div style="font-size:34px;font-weight:600">Übermensch</div>
      <div style="font-size:15px;opacity:.9">My Drive \u203a Projects \u203a 2026, next to the title</div>
    </body></html>`,
  );
  await page.screenshot({ path: path.join(ROOT, 'assets/promo-small.png') });
  await page.close();
  console.log('assets/promo-small.png');
}

/** The fixture article, long enough to need many screens, every word from `text`. */
function articleHtml(text: FixtureText, lang: string): string {
  const { title, site, sections } = text.article;
  const lines = (count: number, seed: number): string =>
    Array.from(
      { length: count },
      (_unused, index) =>
        `<div class="line" style="width:${62 + (((index + seed) * 37) % 36)}%"></div>`,
    ).join('');
  const hues = ['#6d8fd6', '#7fb38c', '#d9a25f', '#b884c9', '#6fb0b8'];
  const body = sections
    .map(
      (section, index) =>
        `<h2>${section}</h2>${lines(6, index)}<div class="figure" style="background:${hues[index] ?? '#999'}"></div>${lines(9, index + 3)}`,
    )
    .join('');
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${title}</title><style>
    body{margin:0;font-family:system-ui,sans-serif;background:#fafaf7;color:#222}
    header{position:sticky;top:0;height:56px;display:flex;align-items:center;padding:0 32px;background:#2f4858;color:#fff;font-weight:600;font-size:18px}
    main{max-width:720px;margin:0 auto;padding:32px 24px 80px}
    h1{font-size:36px;margin:8px 0 24px} h2{font-size:24px;margin:40px 0 16px}
    .hero{height:300px;border-radius:12px;background:linear-gradient(135deg,#86a8e7,#91eae4)}
    .line{height:12px;border-radius:6px;background:#d8d8d0;margin:12px 0}
    .figure{height:220px;border-radius:12px;margin:24px 0;opacity:.85}
  </style></head><body><header>${site}</header><main><h1>${title}</h1><div class="hero"></div>${lines(5, 1)}${body}</main></body></html>`;
}

/** The preview tab of a captured article and the options page, in one language. */
async function fullPageShots(code: SupportedLocale, outDir: string): Promise<void> {
  const html = articleHtml(TEXT[code], code);
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port);
    });
  });
  // The address the preview shows is example.com, a name reserved for examples.
  const { context, worker } = await launchWithExtension({
    locale: code,
    window: { width: 1280, height: 900 },
    args: [`--host-resolver-rules=MAP example.com 127.0.0.1:${port}`],
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto('http://example.com/weekend');
    const previewOpened = context.waitForEvent('page', { timeout: 60_000 });
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'http://example.com/*' });
      const hook = Reflect.get(globalThis, '__ubermenschE2e') as {
        capture: (tabId: number) => Promise<void>;
      };
      if (tab?.id !== undefined) {
        await hook.capture(tab.id);
      }
    });
    const preview = await previewOpened;
    await preview.setViewportSize({ width: 1280, height: 800 });
    await preview.waitForFunction(() => document.querySelector('main img') !== null);
    await preview.waitForFunction(() =>
      Array.from(document.images).every((image) => image.complete && image.naturalWidth > 0),
    );
    // The buttons turn on once the image is encoded, then fade in.
    await preview.waitForFunction(() =>
      Array.from(document.querySelectorAll('main button')).every(
        (button) => button instanceof HTMLButtonElement && !button.disabled,
      ),
    );
    await preview.waitForTimeout(500);
    const first = path.join(outDir, 'full-page-1.png');
    await preview.screenshot({ path: first });
    console.log(path.relative(ROOT, first));

    const extensionId = new URL(preview.url()).host;
    const options = await context.newPage();
    await options.setViewportSize({ width: 1280, height: 800 });
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    await options.waitForFunction(() => document.querySelectorAll('section').length >= 2);
    // The shortcut row reads chrome.commands; let it arrive. The Drive section is left out: this
    // build has every host permission and no sign-in client, which a store install never shows.
    await options.waitForTimeout(300);
    await options.evaluate(() => {
      const drive = document.querySelector('section');
      if (drive instanceof HTMLElement) {
        drive.style.display = 'none';
      }
    });
    const second = path.join(outDir, 'full-page-2.png');
    await options.screenshot({ path: second });
    console.log(path.relative(ROOT, second));
  } finally {
    await context.close();
    server.close();
  }
}

async function main(): Promise<void> {
  const wanted = (process.env.LOCALES ?? SUPPORTED_LOCALES.join(','))
    .split(',')
    .map((code) => code.trim())
    .filter((code): code is SupportedLocale =>
      (SUPPORTED_LOCALES as readonly string[]).includes(code),
    );
  const renderer = await bundleRenderer();
  const fixture = pathToFileURL(path.join(ROOT, 'scripts/fixtures/docs-title.html')).href;
  const browser = await launchHeadless();
  try {
    mkdirSync(path.join(ROOT, 'assets'), { recursive: true });
    await promoTile(browser);
    for (const code of wanted) {
      const text = TEXT[code];
      const messages = { ...readMessages('en'), ...readMessages(code) };
      const outDir = path.join(ROOT, 'assets', code);
      mkdirSync(outDir, { recursive: true });
      const list = scenes(text);
      for (const [index, scene] of list.entries()) {
        const page = await browser.newPage({
          viewport: { width: 960, height: 600 },
          deviceScaleFactor: 4 / 3,
        });
        // tsx compiles with keepNames, which wraps named functions in `__name()`; the page has none.
        await page.addInitScript({ content: 'window.__name = (fn) => fn;' });
        await page.addInitScript((catalog: Record<string, string>) => {
          const getMessage = (key: string, subs?: string | string[]): string => {
            const list = subs === undefined ? [] : typeof subs === 'string' ? [subs] : subs;
            return (catalog[key] ?? '').replace(/\$(\$|[1-9])/g, (_m, token: string) =>
              token === '$' ? '$' : (list[Number(token) - 1] ?? ''),
            );
          };
          Reflect.set(window, 'chrome', { i18n: { getMessage } });
        }, messages);
        await page.goto(fixture);
        await page.addScriptTag({ content: renderer });
        const doc: DocRef = { kind: scene.kind, fileId: 'fixture-file-id-0001' };
        await page.evaluate(
          ({ text: t, scene: s, doc: d, caption, logo, lang }) => {
            document.documentElement.lang = lang;
            const byId = (id: string): HTMLElement => {
              const element = document.getElementById(id);
              if (element === null) {
                throw new Error(id);
              }
              return element;
            };
            byId('docs-title-widget').textContent = t.title;
            byId('menus').replaceChildren(
              ...t.menus.map((menu) =>
                Object.assign(document.createElement('span'), { textContent: menu }),
              ),
            );
            byId('share').textContent = t.share;
            byId('caption').textContent = caption;
            byId('logo-fill').setAttribute('fill', logo);
            const canvas = byId('canvas');
            if (s.kind === 'spreadsheets') {
              const grid = document.createElement('div');
              grid.className = 'grid';
              for (let i = 0; i < 60; i += 1) {
                grid.append(document.createElement('div'));
              }
              canvas.append(grid);
            } else {
              const sheet = document.createElement('div');
              sheet.className = 'page';
              for (let i = 0; i < 14; i += 1) {
                const line = document.createElement('div');
                line.className = 'line';
                line.style.width = `${60 + ((i * 37) % 40)}%`;
                sheet.append(line);
              }
              canvas.append(sheet);
            }
            const anchor = document.querySelector('.docs-titlebar-badges');
            const shot: unknown = Reflect.get(window, 'UbermenschShot');
            const mount =
              typeof shot === 'object' && shot !== null
                ? Reflect.get(shot, 'mountPath')
                : undefined;
            if (anchor === null || typeof mount !== 'function') {
              throw new Error('fixture not ready');
            }
            mount(anchor, s.answer, d);
          },
          {
            text,
            scene,
            doc,
            caption: text.captions[index] ?? '',
            logo: LOGO_COLORS[scene.kind],
            lang: code,
          },
        );
        const file = path.join(outDir, `drive-path-${index + 1}.png`);
        await page.screenshot({ path: file });
        await page.close();
        console.log(path.relative(ROOT, file));
      }
    }
  } finally {
    await browser.close();
  }
  if (process.env.SKIP_FULL_PAGE !== '1') {
    await buildE2e();
    for (const code of wanted) {
      await fullPageShots(code, path.join(ROOT, 'assets', code));
    }
  }
}

void main();

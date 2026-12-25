/**
 * Every text typed into the Chrome Web Store dashboard for Übermensch, as data. Title and Summary
 * come from the package (`extName` / `extDescription` in public/_locales). src/tests/store-listing.test.ts
 * checks the limits and that the permission justifications match the manifest; store-bundle.ts
 * writes all of it into release/store-<version>/SUBMIT.md.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_LOCALE,
  DOCS_ORIGINS,
  DRIVE_FILE_FIELDS,
  POLICY,
  PRIVACY_URL,
  SITE_URL,
  SUPPORT_URL,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from '../src/constants.ts';

export const LISTING_LOCALES = SUPPORTED_LOCALES;
export type ListingLocale = SupportedLocale;
export const DEFAULT_LISTING_LOCALE: ListingLocale = DEFAULT_LOCALE;

export const LOCALE_NAMES: Record<ListingLocale, string> = {
  en: 'English',
  es: 'Spanish',
  ko: 'Korean',
  ja: 'Japanese',
};

/** One plain-text Description per language, pasted as it is (no Markdown, at most 500 characters). */
export const STORE_DESCRIPTIONS: Record<ListingLocale, string> = {
  en: `Übermensch: small tools that save a few clicks every day.

Drive path: Docs, Sheets and Slides show a file's folder next to its title. Turn on access in the settings, click "Show folder" and sign in. It reads file details (name, folder, owner) and your email address, never the content. It talks only to Google.

Full-page screenshot: right-click the icon, "Capture full page", or press Alt+Shift+F. One PNG or JPEG, kept on your device.

Help: ${SUPPORT_URL}`,
  es: `Übermensch: pequeñas herramientas que ahorran clics.

Ruta de Drive: Documentos, Hojas y Presentaciones muestran la carpeta junto al título. Activa el acceso, pulsa "Ver carpeta" e inicia sesión. Lee detalles del archivo (nombre, carpeta, propietario) y tu correo, no el contenido. Solo contacta con Google.

Página completa: clic derecho en el icono, "Capturar la página completa", o Alt+Mayús+F. Un PNG o JPEG, solo en tu dispositivo.

Ayuda: ${SUPPORT_URL}`,
  ko: `Übermensch는 매일 몇 번의 클릭을 줄여 주는 작은 도구 모음입니다.

Drive 경로: Google 문서, 스프레드시트, 프레젠테이션의 제목 옆에 파일이 있는 위치를 보여 줍니다. 예: "내 드라이브 › 프로젝트 › 2026". 설정에서 Google 문서 접근을 켜고 "폴더 보기"를 클릭해 Google로 로그인하세요. 파일 정보(이름, 폴더, 소유자)와 내 계정의 이메일 주소를 읽으며, 내용은 읽지 않습니다. 데이터는 Google API 외에는 어디로도 가지 않습니다.

전체 페이지 스크린샷: 아이콘을 마우스 오른쪽 버튼으로 클릭해 "전체 페이지 캡처"를 고르거나 Alt+Shift+F를 누르세요. 페이지 전체가 PNG 또는 JPEG 이미지 한 장이 되며, 이 기기에만 남습니다.

도움말: ${SUPPORT_URL}`,
  ja: `Übermensch は、毎日の数クリックを省く小さなツール集です。

Drive パス: Google ドキュメント、スプレッドシート、スライドのタイトルの横に、ファイルの場所を表示します。例: 「マイドライブ › プロジェクト › 2026」。設定で Google ドキュメントへのアクセスをオンにし、「フォルダを表示」をクリックして Google でログインします。ファイルの情報（名前、フォルダ、オーナー）とあなたのアカウントのメールアドレスを読みます。内容は読みません。データは Google の API 以外には送られません。

ページ全体のスクリーンショット: アイコンを右クリックして「ページ全体をキャプチャ」を選ぶか、Alt+Shift+F を押します。ページ全体が PNG または JPEG の 1 枚の画像になり、このデバイスにだけ残ります。

サポート: ${SUPPORT_URL}`,
};

export const PRODUCT_DETAILS = {
  category: 'Workflow & Planning',
  homepageUrl: SITE_URL,
  supportUrl: SUPPORT_URL,
  privacyPolicyUrl: PRIVACY_URL,
  matureContent: 'No',
} as const;

export const DISTRIBUTION = {
  visibility: 'Public',
  regions: 'All regions',
  pricing: 'Free',
} as const;

export const SINGLE_PURPOSE = `Small productivity helpers for everyday work in the browser. Today it has two: it shows the Google Drive folder path of the open Google Docs, Sheets or Slides file next to the file's title, each folder linking to that folder in Google Drive; and, when the user asks from the icon's menu or a keyboard shortcut, it captures the whole page of the current tab, top to bottom, as one screenshot kept on the device.`;

/** One entry per permission in the manifest (src/tests/store-listing.test.ts checks the match). */
export const PERMISSION_JUSTIFICATIONS: Record<string, string> = {
  identity: `Used only when the user clicks "Show folder" next to a document's title: chrome.identity.launchWebAuthFlow() opens Google's sign-in for the account the document is open in (passed as login_hint) and returns an access token with the single scope https://www.googleapis.com/auth/drive.metadata.readonly. The token is kept in chrome.storage.session (memory only, cleared when Chrome closes) and sent only to www.googleapis.com. It is never requested at page load or in the background.`,
  storage: `chrome.storage.sync holds one preference, the default quality of full-page screenshots (PNG or one of three JPEG levels). chrome.storage.session holds the Google access tokens (one per account, with its email address, not used once expired) and what Drive answered about the folders already looked up (their names and parent ids, used for at most ${POLICY.cache.folderTtlMs / 60000} minutes), so the same folders are not requested again on every page. That part lives in memory and is gone when Chrome closes, when the user signs out or, for the names, when the user clears them in the settings. No token, name or screenshot is written to chrome.storage.local or Chrome sync.`,
  scripting: `chrome.scripting.registerContentScripts() registers the extension's one packaged content script on docs.google.com (Docs, Sheets and Slides editors) after the user grants that optional host permission, and unregisters it when the permission is removed (the copies in open tabs then remove themselves); chrome.scripting.executeScript() injects the same packaged file into Docs tabs already open at the moment of the grant, and again when the extension updates. The script adds the folder path next to the title; it reads the page address and the signed-in account's address shown by Google's account button, nothing else. For a full-page screenshot, chrome.scripting.executeScript() also injects one packaged function into the tab the user started it on (allowed by activeTab): it measures the page, scrolls it one screen at a time, hides fixed and sticky elements while the screens are taken, and puts the styles and the scroll position back afterwards.`,
  activeTab: `Full-page screenshot only. When the user chooses "Capture full page" on the toolbar icon's right-click menu or presses its keyboard shortcut, activeTab gives temporary access to that one tab: chrome.tabs.captureVisibleTab() takes one screen at a time while the packaged script scrolls the page, and the tab's title and address name the file. Nothing runs on any other tab, and nothing is captured without that action.`,
  contextMenus: `Adds one item, "Capture full page", to the toolbar icon's right-click menu (contexts: action). Choosing it takes the full-page screenshot of the current tab.`,
};

export const OPTIONAL_HOST_PERMISSION_JUSTIFICATIONS: Record<string, string> = {
  'https://docs.google.com/*': `Requested only when the user turns on "Access to Google Docs" in the extension's settings, and removable there. It lets the packaged content script show the file's Drive folder path next to the title in Docs, Sheets and Slides. The script reads the file id and account index from the address and the signed-in address from Google's account button; it never reads document content.`,
};

export const HOST_PERMISSIONS_AND_REMOTE_CODE = `Host permissions: none at install; one optional host permission, ${DOCS_ORIGINS.join(', ')}, granted only by the user in the settings. Calls to https://www.googleapis.com/drive/v3 are made from the service worker with the user's token (Google's API allows them by CORS; no host permission is needed). Content scripts: none declared in the manifest; one packaged script is registered at run time after the grant. The full-page screenshot needs no host permission: activeTab opens only the tab the user captures, for that action. Remote code: not used.`;

export const DATA_USAGE = `Übermensch has no server of its own and collects nothing. When the user clicks "Show folder" and signs in with Google, the extension asks Google's Drive API, with the user's own token, for the open file's metadata only: id, name, parent folder ids, shared drive id, owner's display name and type (fields=${DRIVE_FILE_FIELDS}), then the same for each parent folder, and for the email address the sign-in belongs to. It never requests file content. The token, that address and what it read about the folders are kept in Chrome's in-memory session storage: the token is used until it expires after about an hour, the folders' names for at most ${POLICY.cache.folderTtlMs / 60000} minutes, and all of it is gone when Chrome closes or the user signs out. Full-page screenshots are made and kept on the device only: the images pass through the extension's IndexedDB only until the screenshot tab opens and reads them (it deletes them as it reads; one that never reached its tab is deleted at the next Chrome start or the next screenshot), then live in that tab's memory until it closes or reloads, and are saved or copied only when the user clicks Download or Copy. They are never uploaded. Nothing is sold, used for ads or analytics, or sent anywhere except Google's API.`;

export const DATA_CERTIFICATIONS: readonly string[] = [
  'I do not sell or transfer user data to third parties, outside of the approved use cases.',
  "I do not use or transfer user data for purposes that are unrelated to my item's single purpose.",
  'I do not use or transfer user data to determine creditworthiness or for lending purposes.',
];

export const DATA_TYPES = {
  ticked: ['Personally identifiable information', 'Authentication information', 'Website content'],
  justification: `Personally identifiable information: the signed-in Google account's email address (read from Google's account button on the Docs page and confirmed with Drive's about.get) and file owners' display names, used only to pick the right account and to show "owner: name" when a folder is not visible. Authentication information: the Google access token, kept in memory (chrome.storage.session) until the user signs out or Chrome closes, and not used once it has expired. Website content: the names of the open file and its parent folders, read from the Drive API; the folders' names are kept in memory until the user signs out, clears them or closes Chrome, and used for at most ${POLICY.cache.folderTtlMs / 60000} minutes; and full-page screenshots of a page the user chose to capture, kept on the device, in the screenshot tab's memory, until that tab closes or reloads. None of it leaves the device except in requests to Google's own API.`,
  notCollected: 'health, financial, personal communications, location, web history, user activity',
} as const;

export const TEST_INSTRUCTIONS = `No test account is needed: use any Google account that has a file in a folder of its My Drive.
1. Click the toolbar icon: the settings page opens.
2. Turn on "Access to Google Docs" and accept Chrome's prompt.
3. Open a Google Docs, Sheets or Slides file of that account. Next to the title, "Show folder" appears.
4. Click "Show folder" and sign in with Google (Google may warn that the app is not verified yet while verification is pending; choose Advanced, then continue). The folder path appears, for example "My Drive › Folder". Each folder opens in Google Drive.
5. Open a file that someone shared with you on its own, from a folder your account cannot open: "Location not visible · owner: name" appears.
6. On the settings page, "Sign out" forgets the account and "Clear cached folder names" empties the cache.
7. Open any long web page, for example https://developer.chrome.com/docs/extensions/reference/api/tabs. Right-click the toolbar icon and choose "Capture full page" (or press Alt+Shift+F, Option+Shift+F on a Mac). The page scrolls by itself for a few seconds, then a new tab shows the whole page as one image.
8. In that tab, choose a quality (PNG or JPEG), then "Download" saves the file and "Copy" puts the image on the clipboard. Closing the tab deletes the screenshot.
9. On a page Chrome protects, such as chrome://settings, the same menu item shows a "!" on the icon; its tooltip explains why.
10. On the settings page, "Full-page screenshot" sets the default quality and shows the shortcut.`;

/**
 * The store screenshots, in the order uploaded: the store takes five at most. assets/<code>/ also
 * holds drive-path-4 and -5, which only the website shows. Chosen here, so a change is deliberate.
 */
export const STORE_SCREENSHOTS = [
  'drive-path-1.png',
  'drive-path-2.png',
  'drive-path-3.png',
  'full-page-1.png',
  'full-page-2.png',
] as const;
export const CWS_MAX_SCREENSHOTS = 5;

export const DESCRIPTION_MAX_CHARS = 500;
export const CWS_SUMMARY_MAX_CHARS = 132;

export const LOCALES_SOURCE = path.resolve(import.meta.dirname, '..', 'public', '_locales');

/** One message from a language's messages.json. */
export function readLocaleMessage(locale: string, key: string): string {
  const parsed: unknown = JSON.parse(
    readFileSync(path.join(LOCALES_SOURCE, locale, 'messages.json'), 'utf-8'),
  );
  const entry: unknown =
    typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, key) : undefined;
  const message: unknown =
    typeof entry === 'object' && entry !== null ? Reflect.get(entry, 'message') : undefined;
  if (typeof message !== 'string') {
    throw new Error(`${locale}/messages.json has no ${key}`);
  }
  return message;
}

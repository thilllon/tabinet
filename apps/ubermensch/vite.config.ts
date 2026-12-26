import path from 'node:path';

import { crx, type CrxPlugin, defineManifest } from '@crxjs/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { configDefaults, defineConfig } from 'vitest/config';

import packageJson from './package.json' with { type: 'json' };
import {
  CAPTURE_COMMAND,
  CAPTURE_SUGGESTED_KEY,
  DEFAULT_LOCALE,
  DOCS_ORIGINS,
} from './src/constants.ts';

const manifest = defineManifest((env) => ({
  // The user-visible text comes from public/_locales/<lang>/messages.json (English is the
  // default and the fallback); src/tests/i18n.test.ts keeps every language complete.
  default_locale: DEFAULT_LOCALE,
  name: env.mode === 'development' ? '__MSG_extName__ Dev' : '__MSG_extName__',
  description: '__MSG_extDescription__',
  version: packageJson.version,
  manifest_version: 3,
  // Floor: every colour of the pages is an `oklch()` without a fallback (111), and Vite builds for
  // 111 and later too. The APIs used without a runtime guard need less: the promise form of
  // `chrome.identity.launchWebAuthFlow` (106), `AbortSignal.timeout` (103),
  // `chrome.storage.session` (102) and `chrome.scripting.registerContentScripts` (96).
  // `chrome.contextMenus.removeAll` is called in its callback form on purpose: its promise form
  // would raise this to 123.
  minimum_chrome_version: '111',
  icons: {
    16: 'img/logo-16.png',
    32: 'img/logo-32.png',
    48: 'img/logo-48.png',
    128: 'img/logo-128.png',
  },
  action: {
    default_icon: 'img/logo-48.png',
    default_title: '__MSG_actionTitle__',
  },
  options_page: 'options.html',
  background: {
    service_worker: 'service-worker.ts',
    type: 'module',
  },
  // `identity`: `launchWebAuthFlow`, only from a click on "Show folder". `storage`: tokens and the
  // short cache in `chrome.storage.session`. `scripting`: registering the content script once
  // docs.google.com is granted, and injecting it into Docs tabs already open at that moment or
  // when the extension updates.
  // No `tabs`: one tab query filters by docs.google.com, which the host permission covers; the
  // other, to tell every tab that access is gone, uses no address.
  // `activeTab`: the full-page screenshot, only of the tab its command or menu item was used on
  // (`captureVisibleTab` and the injected scroll steps); no install warning. `contextMenus`: its
  // item on the icon's right-click menu. `scripting` also injects those scroll steps.
  permissions: ['identity', 'storage', 'scripting', 'activeTab', 'contextMenus'],
  // Granted from the options page's switch, never at install; removable there too.
  optional_host_permissions: [...DOCS_ORIGINS],
  // The real-Chrome capture check cannot press a shortcut, so that build alone may capture any
  // page it opens; scripts/qa-capture.ts builds it into node_modules/.cache, never dist/.
  ...(env.mode === 'e2e' ? { host_permissions: ['<all_urls>'] } : {}),
  commands: {
    [CAPTURE_COMMAND]: {
      // `Alt` is Option on a Mac. Chrome binds a suggested key on a fresh install only, and not at
      // all when another extension holds it; the options page shows what Chrome reports.
      suggested_key: { default: CAPTURE_SUGGESTED_KEY, mac: CAPTURE_SUGGESTED_KEY },
      description: '__MSG_cmdCaptureFullPage__',
    },
  },
}));

/** The scripts `chrome.scripting` puts into pages, each built as a self-contained file. */
const INJECTED_SCRIPTS = ['content-script.js', 'capture-script.js'];

/**
 * crxjs lists every `?iife` script in `web_accessible_resources` for all http(s) pages, which only
 * a script injected by a `<script>` tag would need. Ours go in through `chrome.scripting`, which
 * needs no such entry, and a page could otherwise probe for the files to learn the extension is
 * installed. So the entries are taken out again.
 */
function dropInjectedScriptWebResources(): CrxPlugin {
  return {
    name: 'ubermensch:drop-injected-script-war',
    enforce: 'post',
    renderCrxManifest(manifest) {
      const kept = (manifest.web_accessible_resources ?? []).filter(
        (entry) => !entry.resources.every((file) => INJECTED_SCRIPTS.includes(file)),
      );
      if (kept.length === 0) {
        delete manifest.web_accessible_resources;
      } else {
        manifest.web_accessible_resources = kept;
      }
      return manifest;
    },
  };
}

export default defineConfig({
  // The source tree is the root, so the pages build to dist/options.html; public/ and dist/ sit
  // beside it in this package.
  root: path.resolve(import.meta.dirname, 'src'),
  publicDir: path.resolve(import.meta.dirname, 'public'),
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    rollupOptions: {
      // The capture preview is opened by URL only, so crxjs does not find it in the manifest.
      input: { capture: path.resolve(import.meta.dirname, 'src/capture.html') },
      output: {
        chunkFileNames: 'assets/chunk-[hash].js',
      },
    },
  },
  server: {
    port: 5174,
    strictPort: true,
    cors: true,
    ws: { clientPort: 5174 },
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
      // The shadcn registry's files import `cn` from an npm package of that name; ours is the
      // same function, so nothing is installed for them.
      cn: path.resolve(import.meta.dirname, './src/lib/utils.ts'),
    },
  },
  plugins: [crx({ manifest }), react(), tailwindcss(), dropInjectedScriptWebResources()],
  test: {
    root: import.meta.dirname,
    include: ['src/tests/**/*.test.ts'],
    setupFiles: ['src/tests/setup.ts'],
    exclude: [...configDefaults.exclude],
  },
});

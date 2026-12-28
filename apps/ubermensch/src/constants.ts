/**
 * Plain data shared by the extension, its scripts and vite.config.ts. No `chrome.*` and no
 * imports here: vite.config.ts and the scripts read this file under Node.
 */

/**
 * Every policy number, and nowhere else: lifetimes, limits and bounds the owner would tune. Read it
 * where it is used (`POLICY.cache.folderTtlMs`), never through a local copy. src/tests/policy.test.ts
 * pins each value, so a change here is a deliberate one.
 */
export const POLICY = {
  cache: {
    /** How long one folder's name and parent are reused (shared by every file below it). */
    folderTtlMs: 10 * 60 * 1000,
    /** How long the id of the My Drive root is reused. */
    rootTtlMs: 30 * 60 * 1000,
  },
  path: {
    /** At most this many folders are walked up from a file; deeper trees show as partial. */
    maxDepth: 25,
    /** The shown path is cut in the middle once its text is longer than this. */
    maxChars: 64,
    /** One folder name longer than this is cut at the end. */
    maxSegmentChars: 32,
  },
  auth: {
    /** A token this close to its expiry is treated as expired, so no request fails half way. */
    expiryMarginMs: 60 * 1000,
  },
  request: {
    /** A Drive API request with no answer after this long counts as a network failure. */
    timeoutMs: 15 * 1000,
  },
  capture: {
    /**
     * At least this long between two `chrome.tabs.captureVisibleTab` calls: Chrome allows two a
     * second (MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND), so 550 ms keeps a margin.
     */
    frameIntervalMs: 550,
    /**
     * How long a page is left alone after a scroll before the screenshot: pages load what comes
     * into view, and fade it in, only then. Never less than `frameIntervalMs`.
     */
    settleMs: 700,
    /** How much longer it waits for pictures still on their way, for fades and other movement. */
    lateMs: 2000,
    /**
     * How often one screen is taken when the page moves under the screenshot: the person scrolls,
     * or a script does. After that the image ends above it.
     */
    maxTries: 5,
    /**
     * How often a page may grow when its end comes into view. After that it counts as endless (a
     * feed that loads more and more), and the screenshot ends there.
     */
    maxGrowths: 3,
    /** The page takes back what the capture changed in it when no step comes for this long. */
    abandonedMs: 30 * 1000,
    /** At most this many viewports are captured; a longer page keeps its top part only. */
    maxFrames: 100,
    /**
     * The tallest (and widest) one output image may be, in device pixels. Chrome refuses a canvas
     * side above 65535 and an area above 16384 x 16384; a quarter of the side keeps a wide margin.
     */
    maxCanvasSide: 16384,
    /**
     * The largest area of one output image, in device pixels: 8192 x 8192, 256 MB of pixels, a
     * quarter of Chrome's own canvas limit. A taller page is split into several images.
     */
    maxCanvasArea: 8192 * 8192,
    /** How long the error badge and its explanation stay on the toolbar icon. */
    errorBadgeMs: 8 * 1000,
    /** The quality a new install starts with. */
    defaultQuality: 'png',
    /** The JPEG quality of each choice (canvas `convertToBlob`, 0 to 1). */
    jpegQuality: { high: 0.92, medium: 0.8, low: 0.6 },
  },
} as const;

/**
 * The Google OAuth client this build signs in with: a "Web application" client in Übermensch's own
 * Google Cloud project. Its one redirect URI is `https://<extensionId>.chromiumapp.org/`, the id of
 * the store item, so Google refuses any other copy (an unpacked build has an id of its own): there
 * sign-in stays off and the UI says it is not configured. Both are public, not secrets.
 */
export const GOOGLE_OAUTH = {
  clientId: '40667342222-2ae43sdf81e8mti65r4hgbnvro9i89h4.apps.googleusercontent.com',
  extensionId: 'bgdljgcjaojjhemiahdgeahomhblknnn',
  scopes: ['https://www.googleapis.com/auth/drive.metadata.readonly'],
} as const;

/** The one optional host permission, granted from a click in the options page. */
export const DOCS_ORIGINS = ['https://docs.google.com/*'] as const;

/** Where the content script is registered once access is granted: Docs, Sheets and Slides. */
export const DOCS_CONTENT_MATCHES = [
  'https://docs.google.com/document/*',
  'https://docs.google.com/spreadsheets/*',
  'https://docs.google.com/presentation/*',
] as const;

/** The Drive API v3 fields read for each file and folder (decided by the owner; never content). */
export const DRIVE_FILE_FIELDS = 'id,name,parents,driveId,owners(displayName),mimeType';

/** The full-page screenshot command (manifest `commands`) and the icon menu item share this id. */
export const CAPTURE_COMMAND = 'capture-full-page';

/** Under this name src/capture-script.ts leaves its steps in the tab, out of the page's sight. */
export const CAPTURE_STEP_KEY = '__ubermenschCaptureStep';

/** What a page claims that scrolls itself: more than any frame in it. Finite, as JSON has it. */
export const WHOLE_WINDOW = Number.MAX_SAFE_INTEGER;

/** Its suggested key: Alt+Shift+F, which Chrome shows as Option+Shift+F on a Mac. */
export const CAPTURE_SUGGESTED_KEY = 'Alt+Shift+F';

/** The shipped languages, in the owner's order (never sorted). English is the default. */
export const SUPPORTED_LOCALES = ['en', 'es', 'ko', 'ja'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: SupportedLocale = 'en';

/** The project website's pages for this extension. */
export const SITE_URL = 'https://thilllon.github.io/tabinet/ubermensch/';
export const PRIVACY_URL = `${SITE_URL}privacy/`;
export const SUPPORT_URL = `${SITE_URL}support/`;

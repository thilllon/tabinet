import type { CaptureFailure } from '@/types';

/** Schemes Chrome never lets an extension script or capture. */
const BLOCKED_SCHEMES = new Set([
  'chrome:',
  'chrome-untrusted:',
  'chrome-search:',
  'devtools:',
  'edge:',
  'brave:',
  'opera:',
  'vivaldi:',
  'about:',
  'view-source:',
  'data:',
  'javascript:',
  'blob:',
  'filesystem:',
  // Other extensions' pages are closed to us, and our own (the preview, the settings) are no web page.
  'chrome-extension:',
]);

/** The Chrome Web Store, old and new: Chrome keeps every extension out of it. */
function isWebStore(url: URL): boolean {
  return (
    url.hostname === 'chromewebstore.google.com' ||
    (url.hostname === 'chrome.google.com' && url.pathname.startsWith('/webstore'))
  );
}

/**
 * Why a page cannot be captured, from its address alone, or `undefined` when it may be tried. An
 * unknown address (Chrome gives none for a page the extension may not see) is refused. A file on
 * this computer needs Chrome's "Allow access to file URLs" for the extension. The PDF viewer shows
 * the file's own https address, so it is recognised in the page instead (`document.contentType`).
 */
export function captureBlockReason(
  url: string | undefined,
  fileAccess: boolean,
): CaptureFailure | undefined {
  if (url === undefined || url === '') {
    return 'restricted';
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'restricted';
  }
  if (BLOCKED_SCHEMES.has(parsed.protocol) || isWebStore(parsed)) {
    return 'restricted';
  }
  if (parsed.protocol === 'file:') {
    return fileAccess ? undefined : 'file-access';
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? undefined : 'restricted';
}

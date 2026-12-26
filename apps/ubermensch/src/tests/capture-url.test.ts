import { describe, expect, it } from 'vitest';

import { captureBlockReason } from '@/lib/capture-url';

describe('captureBlockReason', () => {
  it('lets ordinary web pages through', () => {
    expect(captureBlockReason('https://example.com/a?b#c', false)).toBeUndefined();
    expect(captureBlockReason('http://127.0.0.1:8080/', false)).toBeUndefined();
    expect(captureBlockReason('https://docs.google.com/document/d/x/edit', false)).toBeUndefined();
  });

  it('refuses the pages Chrome keeps closed to extensions', () => {
    for (const url of [
      'chrome://settings/',
      'chrome://newtab/',
      'edge://settings',
      'about:blank',
      'view-source:https://example.com/',
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html',
      'chrome-untrusted://terminal/',
      'devtools://devtools/bundled/inspector.html',
      'data:text/html,hi',
      'https://chromewebstore.google.com/detail/x/abc',
      'https://chrome.google.com/webstore/detail/abc',
      'not a url',
      '',
      undefined,
    ]) {
      expect(captureBlockReason(url, true), String(url)).toBe('restricted');
    }
  });

  it('keeps the rest of chrome.google.com open', () => {
    expect(captureBlockReason('https://chrome.google.com/intl/en/chrome/', false)).toBeUndefined();
  });

  it('needs file access for a local file', () => {
    expect(captureBlockReason('file:///tmp/page.html', false)).toBe('file-access');
    expect(captureBlockReason('file:///tmp/page.html', true)).toBeUndefined();
  });
});

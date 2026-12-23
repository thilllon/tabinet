import { describe, expect, it } from 'vitest';

import {
  CAPTURE_COMMAND,
  CAPTURE_SUGGESTED_KEY,
  DOCS_CONTENT_MATCHES,
  DOCS_ORIGINS,
  DRIVE_FILE_FIELDS,
  GOOGLE_OAUTH,
  POLICY,
} from '@/constants';

describe('POLICY', () => {
  it('pins every value, so a change is deliberate', () => {
    expect(POLICY).toEqual({
      cache: { fileTtlMs: 300_000, folderTtlMs: 600_000, driveTtlMs: 1_800_000 },
      path: { maxDepth: 25, maxChars: 64, maxSegmentChars: 32 },
      auth: { expiryMarginMs: 60_000 },
      request: { timeoutMs: 15_000 },
      capture: {
        frameIntervalMs: 550,
        maxFrames: 100,
        maxCanvasSide: 16_384,
        maxCanvasArea: 67_108_864,
        keepMs: 21_600_000,
        errorBadgeMs: 8_000,
        defaultQuality: 'png',
        jpegQuality: { high: 0.92, medium: 0.8, low: 0.6 },
      },
    });
  });

  it('a file lives shorter in the cache than the folders above it', () => {
    expect(POLICY.cache.fileTtlMs).toBeLessThan(POLICY.cache.folderTtlMs);
    expect(POLICY.cache.folderTtlMs).toBeLessThanOrEqual(POLICY.cache.driveTtlMs);
  });
});

describe('the full-page capture limits', () => {
  it('stays under Chrome: two screenshots a second, a canvas of at most 16384 x 16384', () => {
    expect(POLICY.capture.frameIntervalMs).toBeGreaterThan(500);
    expect(POLICY.capture.maxCanvasSide).toBeLessThanOrEqual(32_767);
    expect(POLICY.capture.maxCanvasArea).toBeLessThanOrEqual(16_384 * 16_384);
  });

  it('keeps the JPEG choices in falling order', () => {
    const { high, medium, low } = POLICY.capture.jpegQuality;
    expect(high).toBeGreaterThan(medium);
    expect(medium).toBeGreaterThan(low);
    expect(low).toBeGreaterThan(0);
    expect(high).toBeLessThanOrEqual(1);
  });
});

describe('decided by the owner', () => {
  it('captures with Alt+Shift+F (Option+Shift+F on a Mac)', () => {
    expect(CAPTURE_COMMAND).toBe('capture-full-page');
    expect(CAPTURE_SUGGESTED_KEY).toBe('Alt+Shift+F');
  });

  it('reads metadata only, with the one restricted scope', () => {
    expect(DRIVE_FILE_FIELDS).toBe('id,name,parents,driveId,owners(displayName),mimeType');
    expect(GOOGLE_OAUTH.scopes).toEqual([
      'https://www.googleapis.com/auth/drive.metadata.readonly',
    ]);
  });

  it('runs on the three editors of docs.google.com only', () => {
    expect(DOCS_ORIGINS).toEqual(['https://docs.google.com/*']);
    expect(
      DOCS_CONTENT_MATCHES.every((match) => match.startsWith('https://docs.google.com/')),
    ).toBe(true);
  });
});

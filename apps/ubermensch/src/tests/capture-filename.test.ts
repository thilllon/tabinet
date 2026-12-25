import { describe, expect, it } from 'vitest';

import { captureFilename, captureStamp, titleSlug } from '@/lib/capture-filename';

const WHEN = new Date(2026, 11, 3, 9, 5);

describe('titleSlug', () => {
  it('lowercases ASCII, joins words with hyphens and keeps any script', () => {
    expect(titleSlug('Quarterly Plan: Q3 / Draft')).toBe('quarterly-plan-q3-draft');
    expect(titleSlug('  분기 계획 (초안)  ')).toBe('분기-계획-초안');
    expect(titleSlug('四半期の計画')).toBe('四半期の計画');
    // Only ASCII is lowercased: other scripts keep their case rules to themselves.
    expect(titleSlug('Ñandú Ärger')).toBe('Ñandú-Ärger');
  });

  it('drops every character a file system refuses', () => {
    expect(titleSlug('a<b>c:"d"|e?f*g\\h/i')).not.toMatch(/[<>:"|?*\\/]/);
    expect(titleSlug('tab\there\u0001')).toBe('tab-here');
  });

  it('never ends in a dot or hyphen and is never empty', () => {
    expect(titleSlug('...')).toBe('screenshot');
    expect(titleSlug('')).toBe('screenshot');
    expect(titleSlug('Report.')).toBe('report');
  });

  it('cuts a long title to 80 characters', () => {
    expect([...titleSlug('word '.repeat(50))].length).toBeLessThanOrEqual(80);
  });

  it('cuts it to 200 bytes too, so Chrome never cuts off the date and the number', () => {
    const bytes = (text: string): number => new TextEncoder().encode(text).length;
    for (const title of ['設計'.repeat(60), '긴 제목 '.repeat(40), '🗂️ '.repeat(60)]) {
      const name = captureFilename(title, WHEN, 'png', 11, 12);
      expect(bytes(titleSlug(title))).toBeLessThanOrEqual(200);
      expect(bytes(name)).toBeLessThan(240);
      expect(name).toMatch(/-20261203-0905-12\.png$/);
      expect(name).not.toContain('\uFFFD');
    }
    expect([...titleSlug('設計'.repeat(60))]).toHaveLength(66);
  });
});

describe('captureFilename', () => {
  it('names the file from the title and the local date and time', () => {
    expect(captureStamp(WHEN)).toBe('20261203-0905');
    expect(captureFilename('Example Domain', WHEN, 'png', 0, 1)).toBe(
      'example-domain-20261203-0905.png',
    );
  });

  it('numbers each image of a split page from 1', () => {
    expect(captureFilename('Long page', WHEN, 'jpg', 0, 3)).toBe('long-page-20261203-0905-1.jpg');
    expect(captureFilename('Long page', WHEN, 'jpg', 2, 3)).toBe('long-page-20261203-0905-3.jpg');
  });
});

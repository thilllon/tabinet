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

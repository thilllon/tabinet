import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { DOCS_ORIGINS, POLICY } from '@/constants';

import {
  CWS_JUSTIFICATION_MAX_CHARS,
  CWS_MAX_SCREENSHOTS,
  CWS_SUMMARY_MAX_CHARS,
  CWS_TEST_INSTRUCTIONS_MAX_CHARS,
  DATA_TYPES,
  DATA_USAGE,
  DESCRIPTION_MAX_CHARS,
  HOST_PERMISSIONS_AND_REMOTE_CODE,
  LISTING_LOCALES,
  OPTIONAL_HOST_PERMISSION_JUSTIFICATIONS,
  PERMISSION_JUSTIFICATIONS,
  readLocaleMessage,
  SINGLE_PURPOSE,
  STORE_DESCRIPTIONS,
  STORE_SCREENSHOTS,
  TEST_INSTRUCTIONS,
} from '../../scripts/store-listing';

const ROOT = path.resolve(import.meta.dirname, '../..');
const LONG_DASH = new RegExp(`[${String.fromCodePoint(0x2013, 0x2014)}]`);

const config = readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf-8');

/** The manifest's `permissions` array in vite.config.ts, read as text. */
function manifestPermissions(): string[] {
  const block = /^\s*permissions:\s*\[([^\]]*)\]/m.exec(config);
  if (block?.[1] === undefined) {
    throw new Error('No permissions array in vite.config.ts');
  }
  return [...block[1].matchAll(/'([^']+)'/g)].map((match) => match[1] ?? '');
}

describe('the manifest', () => {
  it('asks for a Chrome that knows the colours of the settings page', () => {
    const styles = readFileSync(path.join(ROOT, 'src/styles/index.css'), 'utf-8');
    expect(styles).toContain('--background: oklch('); // Chrome 111, and there is no fallback
    const floor = /minimum_chrome_version: '(\d+)'/.exec(config)?.[1];
    expect(Number(floor)).toBeGreaterThanOrEqual(111);
  });
});

describe('the privacy policy', () => {
  const policy = readFileSync(path.join(ROOT, 'PRIVACY_POLICY.md'), 'utf-8').replaceAll(
    /\s+/g,
    ' ',
  );

  it('quotes how long the names are used', () => {
    expect(policy).toContain(
      `used for at most ${POLICY.cache.folderTtlMs / 60_000} minutes, the id of your My Drive for ${POLICY.cache.rootTtlMs / 60_000},`,
    );
  });

  it('carries the Limited Use statement the Chrome Web Store asks for', () => {
    expect(policy.replaceAll(/\[([^\]]+)\]\(https:[^)]+\)/g, '$1')).toContain(
      'The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy and the Google API Services User Data Policy, including the Limited Use requirements.',
    );
  });
});

describe('the store listing', () => {
  it('uploads at most five screenshots, each present in every language, both features shown', () => {
    expect(STORE_SCREENSHOTS.length).toBeLessThanOrEqual(CWS_MAX_SCREENSHOTS);
    expect(STORE_SCREENSHOTS.some((file) => file.startsWith('drive-path-'))).toBe(true);
    expect(STORE_SCREENSHOTS.some((file) => file.startsWith('full-page-'))).toBe(true);
    for (const code of LISTING_LOCALES) {
      for (const file of STORE_SCREENSHOTS) {
        expect(existsSync(path.join(ROOT, 'assets', code, file)), `${code}/${file}`).toBe(true);
      }
    }
  });

  it('justifies exactly the permissions the manifest asks for', () => {
    expect(Object.keys(PERMISSION_JUSTIFICATIONS).sort()).toEqual(manifestPermissions().sort());
    expect(Object.keys(OPTIONAL_HOST_PERMISSION_JUSTIFICATIONS)).toEqual([...DOCS_ORIGINS]);
    for (const origin of DOCS_ORIGINS) {
      expect(HOST_PERMISSIONS_AND_REMOTE_CODE).toContain(origin);
    }
  });

  it('keeps every Description plain and within the owner limit', () => {
    for (const code of LISTING_LOCALES) {
      const description = STORE_DESCRIPTIONS[code];
      expect([...description].length, code).toBeLessThanOrEqual(DESCRIPTION_MAX_CHARS);
      expect(LONG_DASH.test(description), code).toBe(false);
      expect(description, code).not.toMatch(/[*#`]/);
      // The button the reader is told to click has the extension's own wording in that language.
      expect(description, code).toContain(readLocaleMessage(code, 'pathShowButton'));
      expect(description, code).toContain(readLocaleMessage(code, 'cmdCaptureFullPage'));
    }
  });

  it('names what is read in the words of the tooltip and the settings', () => {
    for (const code of LISTING_LOCALES) {
      const details = /[(（].+[)）]/.exec(readLocaleMessage(code, 'pathShowTitle'))?.[0] ?? code;
      expect(readLocaleMessage(code, 'optionsDrivePathLead'), code).toContain(details);
      expect(STORE_DESCRIPTIONS[code], code).toContain(details);
    }
  });

  it('ends the Drive path, in every language, with Google as the only one it talks to', () => {
    for (const code of LISTING_LOCALES) {
      const drivePath = STORE_DESCRIPTIONS[code].split('\n\n')[1] ?? '';
      expect(drivePath.split(/(?<=[.。])\s*(?=.)/).at(-1), code).toContain('Google');
    }
  });

  it('keeps the Summary (extDescription) within the store limit', () => {
    for (const code of LISTING_LOCALES) {
      expect([...readLocaleMessage(code, 'extDescription')].length, code).toBeLessThanOrEqual(
        CWS_SUMMARY_MAX_CHARS,
      );
    }
  });

  it('quotes the extension own labels in the test instructions', () => {
    const quoted = [...TEST_INSTRUCTIONS.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    const labels = (
      [
        'optionsDocsAccess',
        'pathShowButton',
        'optionsSignOut',
        'cmdCaptureFullPage',
        'previewDownload',
        'previewCopy',
      ] as const
    ).map((key) => readLocaleMessage('en', key));
    expect(quoted).toEqual(labels);
  });

  it('fits every answer into its field in the dashboard', () => {
    const answers = {
      'single purpose': SINGLE_PURPOSE,
      ...PERMISSION_JUSTIFICATIONS,
      ...OPTIONAL_HOST_PERMISSION_JUSTIFICATIONS,
    };
    for (const [field, text] of Object.entries(answers)) {
      expect(text.length, field).toBeLessThanOrEqual(CWS_JUSTIFICATION_MAX_CHARS);
    }
    expect(TEST_INSTRUCTIONS.length).toBeLessThanOrEqual(CWS_TEST_INSTRUCTIONS_MAX_CHARS);
  });

  it('has no long dash in any text', () => {
    const texts = [
      SINGLE_PURPOSE,
      DATA_USAGE,
      DATA_TYPES.justification,
      TEST_INSTRUCTIONS,
      HOST_PERMISSIONS_AND_REMOTE_CODE,
      ...Object.values(PERMISSION_JUSTIFICATIONS),
    ];
    for (const text of texts) {
      expect(LONG_DASH.test(text)).toBe(false);
    }
  });
});

import { DEFAULT_LOCALE, type Locale } from './locales';

// Every store screenshot, one folder per UI language with the same file names: apps/tabinet/assets/en/
// for English, apps/tabinet/assets/<code>/ for the others (apps/tabinet/scripts/prepare-registration.ts,
// LOCALES=...).
const SHOTS = import.meta.glob<{ default: ImageMetadata }>('../../../apps/tabinet/assets/*/*.png', {
  eager: true,
});

/** The screenshot `name` with the extension in `locale`'s language, or the English one. */
export function screenshot(locale: Locale, name: string): ImageMetadata {
  const found =
    SHOTS[`../../../apps/tabinet/assets/${locale}/${name}.png`] ??
    SHOTS[`../../../apps/tabinet/assets/${DEFAULT_LOCALE}/${name}.png`];
  if (found === undefined) {
    throw new Error(`assets/${DEFAULT_LOCALE}/${name}.png is missing`);
  }
  return found.default;
}

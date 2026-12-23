/** Characters no file system accepts in a name, control characters included. */
// oxlint-disable-next-line no-control-regex -- control characters are exactly what is removed
const UNSAFE = /[\\/:*?"<>|\u0000-\u001f\u007f]+/g;

/** The longest slug kept from a page title, in characters. */
const MAX_SLUG_CHARS = 80;

/**
 * A page title as part of a file name: letters of any script kept, spaces and unsafe characters
 * turned into single hyphens, ASCII lowercased, at most 80 characters, never empty.
 */
export function titleSlug(title: string): string {
  const slug = title
    .normalize('NFKC')
    .replace(UNSAFE, ' ')
    .replace(/[\s#%&{}$!'`@+=,;~^[\]()]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  const cut = [...slug]
    .slice(0, MAX_SLUG_CHARS)
    .join('')
    .replace(/[-.]+$/, '');
  return cut === '' ? 'screenshot' : cut;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** yyyyMMdd-HHmm in local time. */
export function captureStamp(date: Date): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/**
 * `<title>-<yyyyMMdd-HHmm>.<ext>`, with `-1`, `-2`, ... before the extension when the page was
 * split into several images (`part` counts from 0).
 */
export function captureFilename(
  title: string,
  capturedAt: Date,
  extension: string,
  part: number,
  parts: number,
): string {
  const suffix = parts > 1 ? `-${part + 1}` : '';
  return `${titleSlug(title)}-${captureStamp(capturedAt)}${suffix}.${extension}`;
}

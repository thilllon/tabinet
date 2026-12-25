/**
 * The extension's own rendering code, bundled by scripts/screenshots.ts into the fixture page, so
 * the store screenshots show exactly what the content script draws (with a stub `chrome.i18n`).
 */
import { pathView } from '@/lib/path-format';
import { createHost, renderView } from '@/lib/path-mount';
import type { DocRef, PathAnswer } from '@/types';

/** Throws when the path does not end in its whole last name: the unit tests have no layout to tell. */
export function mountPath(anchor: Element, answer: PathAnswer, doc: DocRef): void {
  const { host, root } = createHost(anchor.ownerDocument);
  renderView(root, pathView(answer, doc), () => undefined);
  anchor.append(host);
  const last = root.querySelector('.row > :last-child');
  const end = host.getBoundingClientRect().right;
  if (
    last === null ||
    last.scrollWidth > last.clientWidth ||
    last.getBoundingClientRect().right > end + 1
  ) {
    throw new Error(`The label is cut off before the end of "${last?.textContent ?? ''}"`);
  }
}

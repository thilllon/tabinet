import { qualityFormat } from '@/lib/capture-quality';
import type { CaptureQuality } from '@/types';

/**
 * One stored PNG in the chosen quality, converted in the page (never captured again). PNG is the
 * stored file itself. JPEG has no transparency, so the image is laid on white first; a transparent
 * area would otherwise turn black.
 */
export async function encodeCapture(png: Blob, choice: CaptureQuality): Promise<Blob> {
  const format = qualityFormat(choice);
  if (format.mime === 'image/png') {
    return png;
  }
  const bitmap = await createImageBitmap(png);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (context === null) {
      throw new Error('no 2d context');
    }
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, bitmap.width, bitmap.height);
    context.drawImage(bitmap, 0, 0);
    return await canvas.convertToBlob({ type: format.mime, quality: format.quality });
  } finally {
    bitmap.close();
  }
}

/** Saves a Blob as a file through a Blob URL and `<a download>`: no `downloads` permission. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  // The download has started by then; the URL is no longer needed.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}

/** Chrome lets a page start ten downloads within a second, and drops the others without a word. */
const DOWNLOADS_AT_ONCE = 10;
const DOWNLOAD_PAUSE_MS = 1100;

/** Runs `download` for every image of a capture, at a pace at which Chrome takes them all. */
export async function downloadEach(parts: number, download: (part: number) => void): Promise<void> {
  for (let part = 0; part < parts; part += 1) {
    if (part > 0 && part % DOWNLOADS_AT_ONCE === 0) {
      await new Promise((resolve) => {
        setTimeout(resolve, DOWNLOAD_PAUSE_MS);
      });
    }
    download(part);
  }
}

/** Puts one PNG on the clipboard (the clipboard takes PNG only, whatever the quality chosen). */
export async function copyPng(png: Blob): Promise<void> {
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

import { type DeviceLayout, partHeights } from '@/lib/capture-plan';
import type { Stitcher } from '@/lib/capture-run';

/** A `data:<type>;base64,...` URL as a Blob, decoded here (no fetch). */
export function dataUrlToBlob(dataUrl: string): Blob {
  const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl);
  if (match === null) {
    throw new Error('not a data URL');
  }
  const [, type = 'application/octet-stream', base64, body = ''] = match;
  if (base64 === undefined) {
    return new Blob([decodeURIComponent(body)], { type });
  }
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type });
}

/** Decodes one screenshot for drawing. */
export async function decodeScreenshot(dataUrl: string): Promise<ImageBitmap> {
  return createImageBitmap(dataUrlToBlob(dataUrl));
}

/**
 * Stitches in the service worker with one OffscreenCanvas per output image, made when its first
 * row arrives and encoded to PNG (lossless) as soon as it is complete, so at most two images are
 * held at once however long the page.
 */
export function createCanvasStitcher(layout: DeviceLayout): Stitcher<ImageBitmap> {
  const canvases = new Map<number, OffscreenCanvas>();
  const done: Blob[] = [];

  const contextOf = (canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D => {
    const context = canvas.getContext('2d');
    if (context === null) {
      throw new Error('no 2d context');
    }
    return context;
  };
  /** Lets the memory go now rather than when the canvas is collected. */
  const release = (canvas: OffscreenCanvas): void => {
    canvas.width = 0;
    canvas.height = 0;
  };
  /** The canvas of one image, copied over when the page turned out taller or shorter. */
  const canvasOf = (part: number, height: number): OffscreenCanvas => {
    const now = canvases.get(part);
    if (now?.height === height) {
      return now;
    }
    const canvas = new OffscreenCanvas(layout.width, height);
    if (now !== undefined) {
      contextOf(canvas).drawImage(now, 0, 0);
      release(now);
    }
    canvases.set(part, canvas);
    return canvas;
  };
  const encodeNext = async (height: number): Promise<void> => {
    const part = done.length;
    const canvas = canvasOf(part, height);
    done.push(await canvas.convertToBlob({ type: 'image/png' }));
    canvases.delete(part);
    release(canvas);
  };

  return {
    draw(frame, slices, rows) {
      // A source rectangle past the image would be clipped and the rest stretched; cut it instead.
      const width = Math.min(layout.width, frame.width - layout.sourceX);
      if (width <= 0) {
        return;
      }
      for (const { part, sourceY, destY, height } of slices) {
        const expected = Math.min(layout.partHeight, rows - part * layout.partHeight);
        const canvas = canvasOf(
          part,
          Math.max(expected, destY + height, canvases.get(part)?.height ?? 0),
        );
        contextOf(canvas).drawImage(
          frame,
          layout.sourceX,
          sourceY,
          width,
          height,
          0,
          destY,
          width,
          height,
        );
      }
    },
    async complete(part) {
      while (done.length <= part) {
        await encodeNext(layout.partHeight);
      }
    },
    async finish(rows) {
      for (const height of partHeights(rows, layout).slice(done.length)) {
        await encodeNext(height);
      }
      return done;
    },
  };
}

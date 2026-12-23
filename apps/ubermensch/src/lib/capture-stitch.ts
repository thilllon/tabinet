import type { DeviceLayout } from '@/lib/capture-plan';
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
  const done = new Map<number, Blob>();
  let encodedUpTo = -1;

  const canvasFor = (part: number): OffscreenCanvasRenderingContext2D => {
    let canvas = canvases.get(part);
    if (canvas === undefined) {
      canvas = new OffscreenCanvas(layout.width, layout.parts[part]?.height ?? 1);
      canvases.set(part, canvas);
    }
    const context = canvas.getContext('2d');
    if (context === null) {
      throw new Error('no 2d context');
    }
    return context;
  };

  const encode = async (part: number): Promise<void> => {
    const canvas =
      canvases.get(part) ?? new OffscreenCanvas(layout.width, layout.parts[part]?.height ?? 1);
    done.set(part, await canvas.convertToBlob({ type: 'image/png' }));
    canvases.delete(part);
    // Let the memory go now rather than when the canvas is collected.
    canvas.width = 0;
    canvas.height = 0;
  };

  return {
    draw(frame, slices) {
      // A source rectangle past the image would be clipped and the rest stretched; cut it instead.
      const width = Math.min(layout.width, frame.width - layout.sourceX);
      if (width <= 0) {
        return;
      }
      for (const slice of slices) {
        canvasFor(slice.part).drawImage(
          frame,
          layout.sourceX,
          slice.sourceY,
          width,
          slice.height,
          0,
          slice.destY,
          width,
          slice.height,
        );
      }
    },
    async complete(part) {
      while (encodedUpTo < part) {
        encodedUpTo += 1;
        await encode(encodedUpTo);
      }
    },
    async finish() {
      while (encodedUpTo < layout.parts.length - 1) {
        encodedUpTo += 1;
        await encode(encodedUpTo);
      }
      return layout.parts.map((_part, index) => {
        const blob = done.get(index);
        if (blob === undefined) {
          throw new Error(`image ${index} was not encoded`);
        }
        return blob;
      });
    },
  };
}

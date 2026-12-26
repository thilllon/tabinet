import type { CaptureRequest } from '@/lib/messages';
import type { CaptureRecord } from '@/types';

/*
 * Full-page screenshots on their way from the service worker, which takes them, to their preview
 * tab, which keeps them from then on: in memory only, never in a file or a storage of ours, never
 * synced or sent. An extension message cannot carry images, so the preview asks with one, which
 * always gets an answer, and the images come over a channel of this capture's own.
 */

const held = new Map<string, CaptureRecord>();
/** Stops looking whether the preview of a capture that is still here gets closed. */
const watched = new Map<string, () => void>();

function channelOf(id: string): BroadcastChannel {
  return new BroadcastChannel(`ubermensch-capture-${id}`);
}

/** Worker: keeps the capture until its preview asks for it. */
export function holdCapture(record: CaptureRecord): void {
  held.set(record.id, record);
}

/** Worker: forgets a capture that no preview will ask for. */
export function dropCapture(id: string): void {
  held.delete(id);
  watched.get(id)?.();
  watched.delete(id);
}

/** Worker: forgets the capture, too, when its preview is closed before it asked. */
export async function dropWhenClosed(id: string, previewTabId: number): Promise<void> {
  if (!held.has(id)) {
    return;
  }
  const onRemoved = (tabId: number): void => {
    if (tabId === previewTabId) {
      dropCapture(id);
    }
  };
  // Only until then: it would wake the worker for every tab that is closed.
  chrome.tabs.onRemoved.addListener(onRemoved);
  watched.set(id, () => {
    chrome.tabs.onRemoved.removeListener(onRemoved);
  });
  await chrome.tabs.get(previewTabId).catch(() => {
    dropCapture(id); // closed already
  });
}

/** Worker: sends the capture to the preview that asked, once; false when it is not here. */
export function handOverCapture(id: string): boolean {
  const record = held.get(id);
  if (record === undefined) {
    return false;
  }
  const channel = channelOf(id);
  channel.postMessage(record);
  channel.close();
  dropCapture(id);
  return true;
}

/** Preview: asks the worker for the capture; `undefined` when it is gone. */
export async function takeCapture(id: string): Promise<CaptureRecord | undefined> {
  const channel = channelOf(id);
  try {
    const arrival = new Promise<unknown>((resolve) => {
      channel.onmessage = (event: MessageEvent<unknown>) => {
        resolve(event.data);
      };
    });
    const request: CaptureRequest = { type: 'ubermensch:take-capture', id };
    const coming: unknown = await chrome.runtime.sendMessage(request);
    const record = coming === true ? await arrival : undefined;
    return isCaptureRecord(record) ? record : undefined;
  } finally {
    channel.close();
  }
}

/** A record that came from another context, checked field by field. */
export function isCaptureRecord(value: unknown): value is CaptureRecord {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const parts: unknown = Reflect.get(value, 'parts');
  const heights: unknown = Reflect.get(value, 'heights');
  return (
    typeof Reflect.get(value, 'id') === 'string' &&
    typeof Reflect.get(value, 'title') === 'string' &&
    typeof Reflect.get(value, 'url') === 'string' &&
    typeof Reflect.get(value, 'capturedAt') === 'number' &&
    typeof Reflect.get(value, 'width') === 'number' &&
    typeof Reflect.get(value, 'isCut') === 'boolean' &&
    Array.isArray(parts) &&
    parts.length > 0 &&
    parts.every((part) => part instanceof Blob) &&
    Array.isArray(heights) &&
    heights.length === parts.length &&
    heights.every((height) => typeof height === 'number')
  );
}

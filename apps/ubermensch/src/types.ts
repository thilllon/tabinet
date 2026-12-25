/** The three editors whose title bar gets a folder path. */
export type DocKind = 'document' | 'spreadsheets' | 'presentation';

/** A Docs, Sheets or Slides file as its address names it. */
export interface DocRef {
  kind: DocKind;
  fileId: string;
  /** The `/u/<n>/` account index of the address, when it has one. */
  accountIndex?: number;
}

/** Which Google account the open page uses, as far as the page tells. */
export interface AccountHint {
  /** The `/u/<n>/` index. */
  index?: number;
  /** The signed-in address the page shows, when it could be read. */
  email?: string;
}

/** One file or folder as Drive API v3 returns it with `DRIVE_FILE_FIELDS`. */
export interface DriveFile {
  id: string;
  name: string;
  mimeType?: string;
  parents?: string[];
  driveId?: string;
  owners?: { displayName?: string }[];
}

/** One step of a path: the My Drive root, a shared drive, or a folder. */
export interface PathSegment {
  id: string;
  /** Empty for a shared drive, whose name cannot be read (src/lib/drive-api.ts). */
  name: string;
  kind: 'my-drive' | 'shared-drive' | 'folder';
}

/** Where a file lives, as far as the signed-in account can see. */
export type DrivePath =
  | {
      kind: 'path';
      /** Outermost first. */
      segments: PathSegment[];
      /** True when an ancestor above the first segment could not be read. */
      partial: boolean;
    }
  | {
      kind: 'hidden';
      /** The owner's display name, when Drive gave one. */
      owner?: string;
    };

export type PathErrorReason = 'network' | 'wrong-account' | 'cancelled' | 'unknown';

/** The worker's answer to a content script asking for a file's path. */
export type PathAnswer =
  | { state: 'not-configured' }
  | { state: 'needs-sign-in' }
  | { state: 'ready'; path: DrivePath }
  | { state: 'error'; reason: PathErrorReason };

/** A signed-in account's token, kept in `chrome.storage.session` only. */
export interface StoredToken {
  accessToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** The address Drive reported for the token. */
  email: string;
}

/** The four qualities a full-page screenshot can be saved in. */
export type CaptureQuality = 'png' | 'jpeg-high' | 'jpeg-medium' | 'jpeg-low';

/** Why a full-page screenshot could not be taken. */
export type CaptureFailure =
  | 'restricted'
  | 'file-access'
  | 'incognito'
  | 'pdf'
  | 'zoomed'
  | 'interrupted'
  | 'failed';

/** One full-page screenshot, kept in the memory of its preview tab. */
export interface CaptureRecord {
  id: string;
  /** The page's title and address when it was captured. */
  title: string;
  url: string;
  /** Epoch milliseconds. */
  capturedAt: number;
  /** Width of every image, in pixels. */
  width: number;
  /** One lossless PNG per image, top to bottom; more than one when the page was split. */
  parts: Blob[];
  /** The height of each image, in pixels. */
  heights: number[];
  /** Set when the page goes on below: how many screens of it were captured. */
  cutAfter: number | undefined;
}

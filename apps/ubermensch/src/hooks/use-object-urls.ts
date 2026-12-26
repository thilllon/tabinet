import { useEffect, useState } from 'react';

/** One Blob URL per Blob, revoked when the Blobs change or the component goes. */
export function useObjectUrls(blobs: readonly Blob[] | undefined): string[] {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    if (blobs === undefined) {
      setUrls([]);
      return undefined;
    }
    const made = blobs.map((blob) => URL.createObjectURL(blob));
    setUrls(made);
    return () => {
      made.forEach((url) => {
        URL.revokeObjectURL(url);
      });
    };
  }, [blobs]);
  return urls;
}

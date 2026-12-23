import { useEffect, useId, useState } from 'react';

import { CaptureActions } from '@/components/capture-actions';
import { QualitySelect } from '@/components/quality-select';
import { POLICY } from '@/constants';
import { useCaptureQuality } from '@/hooks/use-capture-quality';
import { useCaptureRecord } from '@/hooks/use-capture-record';
import { useEncodedCapture } from '@/hooks/use-encoded-capture';
import { useObjectUrls } from '@/hooks/use-object-urls';
import { copyPng, downloadBlob } from '@/lib/capture-encode';
import { captureFilename } from '@/lib/capture-filename';
import { qualityFormat } from '@/lib/capture-quality';
import { formatBytes, formatDateTime, formatInteger } from '@/lib/display-format';
import { t, uiLocale } from '@/lib/i18n';
import type { CaptureQuality } from '@/types';

interface Props {
  id: string;
}

type Notice = { kind: 'done' | 'error'; text: string } | undefined;

/**
 * The preview of one full-page screenshot: the image(s), the quality, Download and Copy. The
 * quality starts at the default from the settings; changing it here converts the stored PNGs
 * again and changes nothing stored.
 */
export function CapturePage({ id }: Props) {
  const record = useCaptureRecord(id);
  const { quality: storedQuality } = useCaptureQuality();
  const [chosen, setChosen] = useState<CaptureQuality | undefined>(undefined);
  const quality = chosen ?? storedQuality;
  const encoded = useEncodedCapture(record, quality);
  const urls = useObjectUrls(record?.parts);
  const [notice, setNotice] = useState<Notice>(undefined);
  const qualityId = useId();

  useEffect(() => {
    if (record !== null && record !== undefined) {
      document.title = t('previewDocTitle', record.title || record.url);
    }
  }, [record]);

  if (record === undefined) {
    return (
      <main className="mx-auto max-w-5xl px-6 py-10">
        <p className="text-muted-foreground">{t('previewLoading')}</p>
      </main>
    );
  }
  if (record === null) {
    return (
      <main className="mx-auto max-w-5xl px-6 py-10">
        <h1 className="mb-3 text-2xl font-semibold">{t('previewHeading')}</h1>
        <p role="alert">{t('previewGone')}</p>
      </main>
    );
  }

  const locale = uiLocale();
  const title = record.title || record.url;
  const parts = record.parts.length;
  const extension = quality === undefined ? 'png' : qualityFormat(quality).extension;
  const totalHeight = record.heights.reduce((sum, height) => sum + height, 0);
  const totalBytes = encoded.files?.reduce((sum, file) => sum + file.size, 0);

  const download = (part: number): void => {
    const file = encoded.files?.[part];
    if (file !== undefined) {
      downloadBlob(
        file,
        captureFilename(record.title, new Date(record.capturedAt), extension, part, parts),
      );
    }
  };
  const copy = (part: number): void => {
    const png = record.parts[part];
    if (png === undefined) {
      return;
    }
    setNotice(undefined);
    copyPng(png).then(
      () => {
        setNotice({ kind: 'done', text: t('previewCopied') });
      },
      (err: unknown) => {
        console.error('Übermensch: copying the screenshot failed', err);
        setNotice({ kind: 'error', text: t('previewCopyFailed') });
      },
    );
  };

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-8">
      <header className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <img src="/img/logo.svg" alt="" width={28} height={28} />
          <h1 className="text-2xl font-semibold">{t('previewHeading')}</h1>
        </div>
        <p className="truncate font-medium" title={title}>
          {title}
        </p>
        <a
          className="truncate text-sm text-primary underline-offset-4 hover:underline"
          href={record.url}
          target="_blank"
          rel="noreferrer"
          title={`${record.url}\n${t('previewSourceTitle')}`}
        >
          {record.url}
        </a>
        <p className="text-sm text-muted-foreground">
          {t('previewCapturedAt', formatDateTime(record.capturedAt, locale))}
          {' · '}
          {t(
            'previewDimensions',
            formatInteger(record.width, locale),
            formatInteger(totalHeight, locale),
          )}
        </p>
        {parts > 1 && <p className="text-sm">{t('previewSplit', formatInteger(parts, locale))}</p>}
        {record.truncated && (
          <p role="note" className="rounded-md bg-muted p-3 text-sm">
            {t('previewTruncated', formatInteger(POLICY.capture.maxFrames, locale))}
          </p>
        )}
        <p className="text-sm text-muted-foreground">{t('previewLocalNote')}</p>
      </header>

      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-4 rounded-lg border bg-card p-3">
        <div className="flex items-center gap-2">
          <label
            htmlFor={qualityId}
            className="text-sm font-medium"
            title={t('previewQualityTitle')}
          >
            {t('previewQuality')}
          </label>
          <QualitySelect
            id={qualityId}
            value={quality}
            title={t('previewQualityTitle')}
            onChange={setChosen}
          />
        </div>
        <output className="text-sm text-muted-foreground">
          {encoded.converting
            ? t('previewConverting')
            : totalBytes === undefined
              ? ''
              : t('previewFileSize', formatBytes(totalBytes, locale))}
        </output>
        <div className="ml-auto">
          <CaptureActions
            downloadLabel={parts > 1 ? t('previewDownloadAll') : t('previewDownload')}
            downloadTitle={parts > 1 ? t('previewDownloadAllTitle') : t('previewDownloadTitle')}
            copyLabel={t('previewCopy')}
            copyTitle={t('previewCopyTitle')}
            disabled={encoded.files === undefined}
            onDownload={() => {
              for (let part = 0; part < parts; part += 1) {
                download(part);
              }
            }}
            onCopy={
              parts > 1
                ? undefined
                : () => {
                    copy(0);
                  }
            }
          />
        </div>
      </div>

      {encoded.failed && (
        <p role="alert" className="text-sm text-destructive">
          {t('previewConvertFailed')}
        </p>
      )}
      {notice !== undefined && (
        <p
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={notice.kind === 'error' ? 'text-sm text-destructive' : 'text-sm'}
        >
          {notice.text}
        </p>
      )}

      {urls.map((url, part) => (
        <figure key={url} className="flex flex-col gap-2">
          {parts > 1 && (
            <figcaption className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                {t(
                  'previewPartHeading',
                  formatInteger(part + 1, locale),
                  formatInteger(parts, locale),
                )}
              </span>
              <CaptureActions
                downloadLabel={t('previewDownloadPart', formatInteger(part + 1, locale))}
                downloadTitle={t('previewDownloadPartTitle', formatInteger(part + 1, locale))}
                copyLabel={t('previewCopyPart', formatInteger(part + 1, locale))}
                copyTitle={t('previewCopyPartTitle', formatInteger(part + 1, locale))}
                disabled={encoded.files === undefined}
                onDownload={() => {
                  download(part);
                }}
                onCopy={() => {
                  copy(part);
                }}
              />
            </figcaption>
          )}
          <img
            src={url}
            width={record.width}
            height={record.heights[part]}
            alt={
              parts > 1
                ? t(
                    'previewPartAlt',
                    formatInteger(part + 1, locale),
                    formatInteger(parts, locale),
                    title,
                  )
                : t('previewImageAlt', title)
            }
            className="h-auto w-full rounded-md border"
          />
        </figure>
      ))}
    </main>
  );
}

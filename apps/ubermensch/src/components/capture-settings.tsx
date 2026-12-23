import { useId, useState } from 'react';

import { QualitySelect } from '@/components/quality-select';
import { Button } from '@/components/ui/button';
import { CAPTURE_COMMAND } from '@/constants';
import { useCaptureQuality } from '@/hooks/use-capture-quality';
import { useCommandShortcut } from '@/hooks/use-command-shortcut';
import { t } from '@/lib/i18n';
import { openShortcutSettings } from '@/lib/shortcuts';

/** The options page section of the full-page screenshot: default quality and the shortcut. */
export function CaptureSettings() {
  const { quality, setQuality } = useCaptureQuality();
  const shortcut = useCommandShortcut(CAPTURE_COMMAND);
  const [saveFailed, setSaveFailed] = useState(false);
  const qualityId = useId();

  return (
    <section className="flex flex-col gap-5 rounded-lg border bg-card p-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">{t('optionsCaptureHeading')}</h2>
        <p className="text-sm text-muted-foreground">{t('optionsCaptureLead')}</p>
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-4">
          <label
            htmlFor={qualityId}
            className="font-medium"
            title={t('optionsCaptureQualityTitle')}
          >
            {t('optionsCaptureQuality')}
          </label>
          <QualitySelect
            id={qualityId}
            value={quality}
            title={t('optionsCaptureQualityTitle')}
            onChange={(choice) => {
              void setQuality(choice).then((ok) => {
                setSaveFailed(!ok);
              });
            }}
          />
        </div>
        {saveFailed && (
          <p role="alert" className="text-sm text-destructive">
            {t('optionsSaveFailed')}
          </p>
        )}
      </div>

      <div className="flex items-center justify-between gap-4">
        <span className="font-medium" title={t('optionsShortcutTitle')}>
          {t('optionsShortcut')}
        </span>
        <div className="flex items-center gap-3">
          {shortcut !== undefined && (
            <kbd
              className="rounded-md border bg-muted px-2 py-1 font-mono text-sm"
              title={t('optionsShortcutTitle')}
            >
              {shortcut ?? t('optionsShortcutNotSet')}
            </kbd>
          )}
          <Button
            variant="outline"
            size="sm"
            title={t('optionsShortcutChangeTitle')}
            onClick={() => {
              void openShortcutSettings();
            }}
          >
            {t('optionsShortcutChange')}
          </Button>
        </div>
      </div>
    </section>
  );
}

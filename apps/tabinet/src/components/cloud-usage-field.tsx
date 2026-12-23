import { SettingsField } from '@/components/settings-field';
import { POLICY } from '@/constants';
import { cloudUsageText, usageAtLimit } from '@/lib/cloud-usage';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { Usage } from '@/types';

interface CloudUsageFieldProps {
  usage: Usage | null;
}

/**
 * The Cloud storage row (#261): `12.3 MB / 50 MB`, nothing until a usage is known. In red once the
 * account is full, the state in which new items stay on this device.
 */
export function CloudUsageField({ usage }: CloudUsageFieldProps) {
  if (usage === null) {
    return null;
  }
  const full = usageAtLimit(usage, POLICY.account.storageBytes);
  return (
    <SettingsField label={t('settingsAccountUsage')}>
      <span
        className={cn('text-sm tabular-nums', full && 'font-medium text-destructive')}
        title={t('settingsAccountUsageTitle')}
      >
        {cloudUsageText(usage, POLICY.account.storageBytes)}
      </span>
    </SettingsField>
  );
}

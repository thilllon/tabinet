import { CAPTURE_QUALITIES, isCaptureQuality, qualityLabelKey } from '@/lib/capture-quality';
import { t } from '@/lib/i18n';
import type { CaptureQuality } from '@/types';

interface Props {
  id: string;
  value: CaptureQuality | undefined;
  title: string;
  disabled?: boolean;
  onChange: (choice: CaptureQuality) => void;
}

/** The four qualities as a native select (the label is the caller's, tied by `id`). */
export function QualitySelect({ id, value, title, disabled, onChange }: Props) {
  return (
    <select
      id={id}
      value={value ?? ''}
      title={title}
      disabled={disabled === true || value === undefined}
      onChange={(event) => {
        if (isCaptureQuality(event.target.value)) {
          onChange(event.target.value);
        }
      }}
      className="h-8 rounded-md border bg-background px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 dark:bg-input/30"
    >
      {value === undefined && <option value="">...</option>}
      {CAPTURE_QUALITIES.map((choice) => (
        <option key={choice} value={choice}>
          {t(qualityLabelKey(choice))}
        </option>
      ))}
    </select>
  );
}

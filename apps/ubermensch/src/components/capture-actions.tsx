import { Button } from '@/components/ui/button';

interface Props {
  downloadLabel: string;
  downloadTitle: string;
  copyLabel?: string;
  copyTitle?: string;
  disabled: boolean;
  onDownload: () => void;
  onCopy?: () => void;
}

/** A Download button and, when given, a Copy button. */
export function CaptureActions({
  downloadLabel,
  downloadTitle,
  copyLabel,
  copyTitle,
  disabled,
  onDownload,
  onCopy,
}: Props) {
  return (
    <div className="flex items-center gap-2">
      <Button size="sm" title={downloadTitle} disabled={disabled} onClick={onDownload}>
        {downloadLabel}
      </Button>
      {onCopy !== undefined && copyLabel !== undefined && (
        <Button variant="outline" size="sm" title={copyTitle} onClick={onCopy}>
          {copyLabel}
        </Button>
      )}
    </div>
  );
}

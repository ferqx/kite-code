import { Button } from '@kite-ai/ui/desktop';
import type { MouseEventHandler, ReactNode } from 'react';

/** One visual row owns its separator and selection marker; trailing controls stay independent. */
export function NativeSettingsListRow({
  label,
  title,
  description,
  metadata,
  mark,
  status,
  actions,
  selected,
  controls,
  disabled,
  onOpen,
}: {
  label: string;
  title: string;
  description?: ReactNode;
  metadata?: ReactNode;
  mark?: ReactNode;
  status: ReactNode;
  actions?: ReactNode;
  selected: boolean;
  controls?: string;
  disabled?: boolean;
  onOpen?: MouseEventHandler<HTMLButtonElement>;
}) {
  const copy = (
    <>
      {mark}
      <span className="provider-instance-info">
        <strong>{title}</strong>
        {description && <span className="settings-catalogue-summary">{description}</span>}
        {metadata && <span>{metadata}</span>}
      </span>
      {status && <span className="settings-list-row-status">{status}</span>}
    </>
  );
  return (
    <li className="settings-list-row" data-selected={selected || undefined}>
      {onOpen ? (
        <Button
          type="button"
          className="settings-list-row-trigger"
          variant="ghost"
          aria-label={label}
          aria-expanded={selected}
          aria-controls={controls}
          disabled={disabled}
          onClick={onOpen}
        >
          {copy}
        </Button>
      ) : (
        <div className="settings-list-row-content">{copy}</div>
      )}
      {actions && <div className="settings-list-row-actions">{actions}</div>}
    </li>
  );
}

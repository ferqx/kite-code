import { ArrowLeft01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';

export function UtilityBackLink({
  href,
  label,
  disabled,
  onBack,
}: {
  href: string;
  label: string;
  disabled?: boolean;
  onBack(): void;
}) {
  return (
    <a
      className="utility-back-link"
      href={href}
      aria-disabled={disabled || undefined}
      onClick={(event) => {
        event.preventDefault();
        if (!disabled) onBack();
      }}
    >
      <HugeiconsIcon icon={ArrowLeft01Icon} size={14} aria-hidden="true" />
      {label}
    </a>
  );
}

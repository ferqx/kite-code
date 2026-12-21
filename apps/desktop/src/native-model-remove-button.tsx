import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  SettingsActionIcon,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useRef, useState } from 'react';

export function NativeModelRemoveButton({
  label,
  confirm = false,
  onRemove,
  disabled,
}: {
  label: string;
  confirm?: boolean;
  onRemove: () => void;
  disabled?: boolean;
}) {
  const copy = useTranslation('settings');
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const button = (
    <Button
      ref={trigger}
      type="button"
      variant="ghost"
      size="icon-sm"
      className="model-actions"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={confirm ? undefined : onRemove}
    >
      <SettingsActionIcon name="remove" />
    </Button>
  );
  if (!confirm) return button;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      {open && (
        <DropdownMenuContent
          align="end"
          container={trigger.current?.closest<HTMLElement>('.native-settings-detail') ?? undefined}
        >
          <DropdownMenuItem aria-label={label} onSelect={onRemove}>
            <SettingsActionIcon name="remove" />
            {copy('removeFromList')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  );
}

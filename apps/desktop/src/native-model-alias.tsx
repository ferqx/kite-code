import { Input } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useState } from 'react';

export function NativeModelAlias({
  name,
  alias,
  onChange,
  onEditing,
}: {
  name: string;
  alias?: string;
  onChange: (value: string | undefined) => void;
  onEditing?: (editing: boolean) => void;
}) {
  const copy = useTranslation('settings');
  const [draft, setDraft] = useState<string>();
  return (
    <Input
      className="model-alias-input"
      aria-label={copy('editModelAlias0', { 0: name })}
      autoComplete="off"
      maxLength={120}
      placeholder="—"
      title={alias || copy('emptyModelAlias')}
      value={draft ?? alias ?? ''}
      onFocus={() => onEditing?.(true)}
      onBlur={() => {
        setDraft(undefined);
        onEditing?.(false);
      }}
      onInput={(event) => {
        const value = Array.from(event.currentTarget.value)
          .filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
          .join('');
        setDraft(value);
        onChange(value.trim() || undefined);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
    />
  );
}

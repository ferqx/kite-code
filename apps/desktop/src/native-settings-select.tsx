import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@kite-ai/ui/desktop';
import { type ComponentProps, type ReactNode, useCallback, useMemo, useState } from 'react';

/** Keep setting menus inside the current dialog's theme and focus boundary. */
export function NativeSettingsSelect({
  value,
  onValueChange,
  options,
  placeholder,
  onOpenChange,
  contentClassName,
  deferMenu = false,
  ...props
}: Omit<ComponentProps<typeof SelectTrigger>, 'children' | 'value' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
  onOpenChange?: (open: boolean) => void;
  contentClassName?: string;
  /** A long list of identical selectors need not register every menu before use. */
  deferMenu?: boolean;
  options: readonly { value: string; label: string; disabled?: boolean; content?: ReactNode }[];
  placeholder?: string;
}) {
  const [visited, setVisited] = useState(false);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const triggerRef = useCallback(
    (node: HTMLButtonElement | null) => {
      setContainer(
        node?.closest<HTMLElement>('[role="dialog"]') ??
          node?.closest<HTMLElement>('.kite-client') ??
          null,
      );
      if (typeof props.ref === 'function') props.ref(node);
      else if (props.ref) props.ref.current = node;
    },
    [props.ref],
  );
  // Provider menus can contain many presets. Editing an unrelated field keeps their items stable.
  const items = useMemo(
    () =>
      options.map((option) => (
        <SelectItem
          key={option.value}
          value={option.value}
          textValue={option.label}
          disabled={option.disabled}
        >
          {option.content ?? option.label}
        </SelectItem>
      )),
    [options],
  );
  const selected = options.find((option) => option.value === value);
  return (
    <Select
      value={value}
      onOpenChange={(open) => {
        if (deferMenu && open) setVisited(true);
        onOpenChange?.(open);
      }}
      onValueChange={(next) => {
        // Updating a form's hidden select can emit an empty value while options change.
        if (options.some((option) => option.value === next && !option.disabled))
          onValueChange(next);
      }}
      disabled={props.disabled}
    >
      <SelectTrigger
        {...props}
        ref={triggerRef}
        onFocus={(event) => {
          if (deferMenu) setVisited(true);
          props.onFocus?.(event);
        }}
      >
        <SelectValue placeholder={placeholder}>{selected?.content ?? selected?.label}</SelectValue>
      </SelectTrigger>
      {(!deferMenu || visited) && (
        <SelectContent
          align="end"
          className={contentClassName}
          collisionBoundary={container ?? undefined}
          collisionPadding={8}
          container={container}
        >
          {items}
        </SelectContent>
      )}
    </Select>
  );
}

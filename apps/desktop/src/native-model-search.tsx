import {
  Button,
  ButtonGroup,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SettingsActionIcon,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useRef, useState } from 'react';

export type ListScope = 'all' | 'connected' | 'available' | 'enabled' | 'disabled';

export function NativeModelSearch({
  label,
  placeholder,
  clearLabel,
  query,
  onQuery,
  scope,
  onScope,
  directory = false,
}: {
  label: string;
  placeholder: string;
  clearLabel: string;
  query: string;
  onQuery(value: string): void;
  scope: ListScope;
  onScope(value: ListScope): void;
  directory?: boolean;
}) {
  const copy = useTranslation('settings');
  const inputRef = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const labels = {
    all: copy('filterAll'),
    connected: copy('providerDirectoryConnected'),
    available: copy('moreProviders'),
    enabled: copy('filterEnabled'),
    disabled: copy('filterDisabled'),
  };
  const options: ListScope[] = directory
    ? ['all', 'connected', 'available']
    : ['all', 'enabled', 'disabled'];
  const active = !!query.trim() || scope !== 'all';
  const title = copy('searchAndFilter');
  const boundary =
    trigger.current?.closest<HTMLElement>('.native-settings-detail,.native-settings-layout') ??
    undefined;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          className="model-filter-trigger"
          variant="ghost"
          size={directory ? 'sm' : 'icon'}
          data-active={active || undefined}
          aria-label={title}
          title={
            active
              ? [title, query.trim(), scope !== 'all' && labels[scope]].filter(Boolean).join(' · ')
              : title
          }
        >
          <SettingsActionIcon name="search" />
          {directory && (
            <span>{query.trim() || (scope === 'all' ? placeholder : labels[scope])}</span>
          )}
        </Button>
      </PopoverTrigger>
      {open && (
        <PopoverContent
          align={directory ? 'start' : 'end'}
          sideOffset={8}
          collisionPadding={12}
          collisionBoundary={boundary}
          container={
            boundary ??
            trigger.current?.closest<HTMLElement>('.desktop-settings') ??
            trigger.current?.parentElement
          }
          className="model-search-popup"
          aria-label={title}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            inputRef.current?.focus({ preventScroll: true });
          }}
        >
          <div className="provider-search">
            <SettingsActionIcon name="search" />
            <Input
              ref={inputRef}
              className={directory ? undefined : 'connection-models-search'}
              type="search"
              aria-label={label}
              placeholder={placeholder}
              value={query}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  setOpen(false);
                }
              }}
              onInput={(event) => onQuery(event.currentTarget.value)}
            />
            {query && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={clearLabel}
                onClick={() => {
                  onQuery('');
                  inputRef.current?.focus();
                }}
              >
                <SettingsActionIcon name="clear" />
              </Button>
            )}
          </div>

          <div className="model-filter-heading">
            <SettingsActionIcon name="filter" />
            {copy('filterList')}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!active}
              onClick={() => {
                onQuery('');
                onScope('all');
                inputRef.current?.focus();
              }}
            >
              {copy('resetModelFilters')}
            </Button>
          </div>
          <ButtonGroup className="model-filter-options" aria-label={copy('filterList')}>
            {options.map((option) => (
              <Button
                type="button"
                key={option}
                variant="ghost"
                size="sm"
                aria-pressed={scope === option}
                onClick={() => onScope(option)}
              >
                {labels[option]}
              </Button>
            ))}
          </ButtonGroup>
        </PopoverContent>
      )}
    </Popover>
  );
}

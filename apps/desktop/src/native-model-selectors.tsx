import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  SettingsActionIcon,
} from '@kite-ai/ui/desktop';
import { currentLanguage, displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { NativeModelSettingsFacts } from './native-bridge';
import { chatEffortLevels } from './native-model-preference-bridge';
import type { NativeModelSettingsState } from './native-model-settings';
import { NativeSettingsSelect } from './native-settings-select';

type Model = NativeModelSettingsFacts['models'][number];
type Field = { state: NativeModelSettingsState; model: Model; name: string };
type Level = (typeof chatEffortLevels)[number];
const labels: Record<Level, string> = {
  get low() {
    return displayText('settings', 'low');
  },
  get medium() {
    return displayText('settings', 'medium');
  },
  get high() {
    return displayText('settings', 'high');
  },
  get xhigh() {
    return displayText('settings', 'extraHigh');
  },
  max: 'Max',
  ultar: 'Ultar',
};
const presets = [32768, 65536, 131072, 262144, 524288, 1048576];

function tokenLabel(value: number) {
  if (value % 1048576 === 0) return `${value / 1048576}M`;
  if (value % 1024 === 0) return `${value / 1024}K`;
  return value.toLocaleString(currentLanguage());
}

function tokenCount(raw: string) {
  const match = /^(\d+)\s*([km]?)$/i.exec(raw.trim());
  if (!match) return Number.NaN;
  const suffix = match[2]!.toLowerCase();
  return Number(match[1]) * (suffix === 'm' ? 1048576 : suffix === 'k' ? 1024 : 1);
}

function save({ state, model }: Field, contextWindowTokens: number | null) {
  if (!state.canToggle || !state.facts) return false;
  return !!state.write({
    method: 'settings.models.contextWindow',
    generation: state.generation,
    observationId: state.facts.observationId,
    modelId: model.id,
    contextWindowTokens,
  });
}

export function NativeModelContextSelect(props: Field) {
  const { model, state, name } = props;
  return (
    <NativeContextWindowSelect
      name={name}
      amount={model.contextWindowTokens ?? model.contextWindowDefaultTokens}
      inherited={model.contextWindowDefaultTokens}
      editable={!!model.contextWindowEditable}
      disabled={!state.canToggle}
      failure={state.windowError?.modelId === model.id ? state.windowError : undefined}
      onSave={(value) => save(props, value)}
    />
  );
}

export function NativeContextWindowSelect({
  name,
  amount,
  inherited,
  editable,
  disabled,
  failure,
  onSave,
}: {
  name: string;
  amount?: number;
  inherited?: number;
  editable: boolean;
  disabled: boolean;
  failure?: { value: number | null };
  onSave: (value: number | null) => boolean;
}) {
  const settingsCopy = useTranslation('settings');

  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const custom = draft !== undefined;
  const restoreFocus = useRef(false);
  const editing = useRef(false);
  const error = invalid
    ? settingsCopy('enterAPositiveIntegerOrShorthand')
    : failure && !custom
      ? settingsCopy('contextTooShortForThisInput')
      : undefined;
  useLayoutEffect(() => {
    if (custom) {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [custom]);

  if (!amount || !inherited || !editable)
    return <span className="model-setting-fixed">{amount ? tokenLabel(amount) : '—'}</span>;

  const choose = (value: number) => value === amount || onSave(value === inherited ? null : value);
  const finish = (confirm: boolean, focus: boolean) => {
    if (!editing.current) return;
    if (confirm && draft?.trim()) {
      const value = tokenCount(draft);
      if (!Number.isSafeInteger(value) || value < 1) {
        setInvalid(true);
        if (focus) input.current?.focus();
        return;
      }
      if (!choose(value)) return;
    }
    editing.current = false;
    setInvalid(false);
    restoreFocus.current = focus;
    setDraft(undefined);
  };
  const options = [...new Set([...presets, inherited, amount])]
    .sort((a, b) => a - b)
    .map((value) => ({
      value: String(value),
      label: tokenLabel(value),
      content:
        value === inherited ? (
          <>
            {tokenLabel(value)}
            <small className="model-context-origin">{settingsCopy('originalValue')}</small>
          </>
        ) : undefined,
    }));
  return (
    <>
      <div className="model-context-field">
        {custom ? (
          <div className="model-context-input">
            <Input
              data-model-window-input=""
              ref={input}
              autoComplete="off"
              spellCheck={false}
              value={draft}
              aria-label={settingsCopy('customizeContextLengthFor0', { 0: String(name) })}
              aria-invalid={invalid}
              aria-describedby={error ? id : undefined}
              disabled={disabled}
              onInput={(event) => {
                setInvalid(false);
                setDraft(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || !['Escape', 'Enter'].includes(event.key))
                  return;
                event.stopPropagation();
                event.preventDefault();
                finish(event.key === 'Enter', true);
              }}
              onBlur={(event) => {
                if (!event.currentTarget.parentElement?.contains(event.relatedTarget))
                  finish(true, false);
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={disabled}
              aria-label={settingsCopy('confirmContextLengthFor0', { 0: String(name) })}
              title={settingsCopy('confirmLength')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => finish(true, true)}
            >
              <SettingsActionIcon name="confirm" />
            </Button>
          </div>
        ) : (
          <NativeSettingsSelect
            ref={trigger}
            className="model-setting-select model-capacity"
            deferMenu
            aria-label={settingsCopy('contextLengthFor0', { 0: String(name) })}
            title={`${amount.toLocaleString(currentLanguage())} tokens`}
            aria-invalid={!!error}
            aria-describedby={error ? id : undefined}
            disabled={disabled}
            value={String(amount)}
            options={[...options, { value: 'custom', label: settingsCopy('custom') }]}
            contentClassName="model-context-options"
            onValueChange={(value) => {
              if (value === 'custom') {
                editing.current = true;
                setDraft(String(failure?.value ?? amount));
              } else choose(Number(value));
            }}
          />
        )}
      </div>
      {error && (
        <small className="model-setting-error" role="alert" id={id}>
          {error}
        </small>
      )}
    </>
  );
}

export function NativeProviderEffortSelect({
  state,
  name,
  connectionId,
  disabled,
}: {
  state: NativeModelSettingsState;
  name: string;
  connectionId: string;
  disabled: boolean;
}) {
  const settingsCopy = useTranslation('settings');

  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const preference = state.facts?.providerEfforts?.find(
    (entry) => entry.connectionId === connectionId,
  );
  if (!preference) return null;
  const available = chatEffortLevels;
  const levels = preference.choices ?? available;
  const writable = state.canToggle && !disabled;
  const all = levels.length === available.length;
  const full = levels.map((level) => labels[level]).join('、');
  const summary = !levels.length
    ? '—'
    : levels.length <= 2
      ? full
      : all
        ? settingsCopy('all0Levels', { 0: String(levels.length) })
        : settingsCopy('item0LevelsSelected', { 0: String(levels.length) });
  const select = (next: readonly Level[]) => {
    if (!writable || !state.facts || !next.length) return;
    state.write({
      method: 'settings.models.providerEfforts',
      generation: state.generation,
      observationId: state.facts.observationId,
      connectionId,
      choices: next.length === available.length ? null : [...next],
    });
  };
  return (
    <DropdownMenu modal={false} open={open && writable} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          ref={trigger}
          className="model-setting-select model-effort-select"
          variant="outline"
          aria-label={settingsCopy('reasoningEffortFor0', { 0: String(name) })}
          title={settingsCopy('availableForAllModelsFromThis', { 0: String(full) })}
          disabled={!writable}
        >
          <SettingsActionIcon name="reasoning" className="effort-icon" />
          <span className="provider-effort-label">{settingsCopy('reasoningEffort')}</span>
          <span>{summary}</span>
          <SettingsActionIcon name="expand" />
        </Button>
      </DropdownMenuTrigger>
      {open && (
        <DropdownMenuContent
          className="model-effort-menu"
          align="end"
          aria-label={settingsCopy('availableReasoningLevelsFor0', { 0: String(name) })}
          container={
            trigger.current?.closest<HTMLElement>('.desktop-settings') ??
            trigger.current?.parentElement
          }
        >
          {available.map((level) => {
            const checked = levels.includes(level);
            const only = checked && levels.length === 1;
            return (
              <DropdownMenuCheckboxItem
                key={level}
                checked={checked}
                disabled={only}
                title={only ? settingsCopy('keepAtLeastOneLevel') : undefined}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(value) =>
                  select(
                    available.filter((item) =>
                      item === level ? value === true : levels.includes(item),
                    ),
                  )
                }
              >
                {labels[level]}
              </DropdownMenuCheckboxItem>
            );
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={all}
            onSelect={(event) => {
              event.preventDefault();
              select(available);
            }}
          >
            {settingsCopy('selectAll')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  );
}

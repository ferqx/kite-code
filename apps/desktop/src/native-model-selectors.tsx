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
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { NativeModelSettingsFacts } from './native-bridge';
import { chatEffortLevels } from './native-model-preference-bridge';
import type { NativeModelSettingsState } from './native-model-settings';
import { NativeSettingsSelect } from './native-settings-select';

type Model = NativeModelSettingsFacts['models'][number];
type Field = { state: NativeModelSettingsState; model: Model; name: string };
type Level = (typeof chatEffortLevels)[number];
const labels: Record<Level, string> = {
  low: '轻度',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: 'Max',
  ultar: 'Ultar',
};
const presets = [32768, 65536, 131072, 262144, 524288, 1048576];

function tokenLabel(value: number) {
  if (value % 1048576 === 0) return `${value / 1048576}M`;
  if (value % 1024 === 0) return `${value / 1024}K`;
  return value.toLocaleString('en-US');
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
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const custom = draft !== undefined;
  const restoreFocus = useRef(false);
  const editing = useRef(false);
  const error = invalid
    ? '请输入正整数或 128K、1M 等简写。'
    : failure && !custom
      ? '上下文太短，无法容纳输入。请增大长度。'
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
            <small className="model-context-origin">原始值</small>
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
              aria-label={`自定义 ${name} 的上下文长度`}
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
              aria-label={`确认 ${name} 的上下文长度`}
              title="确认长度"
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
            aria-label={`${name} 的上下文长度`}
            title={`${amount.toLocaleString('en-US')} tokens`}
            aria-invalid={!!error}
            aria-describedby={error ? id : undefined}
            disabled={disabled}
            value={String(amount)}
            options={[...options, { value: 'custom', label: '自定义…' }]}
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
        ? `全部 ${levels.length} 档`
        : `已选 ${levels.length} 档`;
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
          aria-label={`${name} 的思考强度`}
          title={`此提供商的全部模型可选：${full}`}
          disabled={!writable}
        >
          <span className="provider-effort-label">思考强度</span>
          <span>{summary}</span>
          <SettingsActionIcon name="expand" />
        </Button>
      </DropdownMenuTrigger>
      {open && (
        <DropdownMenuContent
          className="model-effort-menu"
          align="end"
          aria-label={`${name} 可选的思考强度`}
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
                title={only ? '至少保留一档' : undefined}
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
            全选
          </DropdownMenuItem>
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  );
}

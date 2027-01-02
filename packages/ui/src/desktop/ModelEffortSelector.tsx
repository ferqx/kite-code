import {
  AiCloud01Icon,
  AiMagicIcon,
  Cancel01Icon,
  ChatGptIcon,
  DeepseekIcon,
  InformationCircleIcon,
  Search01Icon,
  SquareTerminalIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  type CSSProperties,
  memo,
  type ReactNode,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Badge } from './components/ui/badge';
import { Button } from './components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { Input } from './components/ui/input';
import { PillSelectTrigger } from './components/ui/pill-select-trigger';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from './components/ui/popover';
import { ScrollArea } from './components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip';
import { effortNames, GemSlider } from './GemSlider';
import { useTranslation } from './i18n';
import { useReadGate } from './ReadGate';

const effortValues = ['low', 'medium', 'high', 'xhigh', 'max', 'ultar'] as const;
export type ThinkingEffort = (typeof effortValues)[number];

/** A manual model switch may lower the current effort, but never upgrade it to fill a gap. */
export function effortForModelSwitch<T extends string>(
  current: T | undefined,
  choices: readonly string[] | undefined,
): T | ThinkingEffort | undefined {
  if (!current || !choices || choices.includes(current)) return current;
  const index = (effortValues as readonly string[]).indexOf(current);
  for (let i = index - 1; i >= 0; i--) {
    const level = effortValues[i]!;
    if (choices.includes(level)) return level;
  }
  return undefined;
}

/** Resolve the value displayed and submitted by desktop callers, including legacy configured values. */
export function resolveThinkingEffort<T extends string>(
  effort: T | null | undefined,
  choices?: readonly string[],
): T | ThinkingEffort {
  return (
    effort ??
    (choices === undefined || choices.includes('medium')
      ? 'medium'
      : (effortValues.find((value) => choices.includes(value)) ?? 'medium'))
  );
}
export interface ModelOption {
  readonly id?: string;
  readonly provider: string;
  readonly name: string;
  readonly originalName?: string;
  readonly reasoningEffort?: string;
  readonly reasoningEffortChoices?: readonly (ThinkingEffort | 'none' | 'minimal')[];
  readonly roleBadges?: readonly string[];
}
export interface ModelEffortSelectorProps {
  mode?: 'combined' | 'model' | 'effort';
  model?: { readonly id?: string; readonly provider: string; readonly name: string };
  models: readonly ModelOption[];
  renderProviderIcon?: (provider: string) => ReactNode;
  onModelChange: (provider: string, name: string, id?: string) => void;
  reasoningEffort?: string;
  onReasoningEffortChange?: (effort: ThinkingEffort) => void;
  modelSelectionHint?: string;
  roleSummary?: string;
  /** Optional inherited target selectable in the model list to clear an explicit choice. */
  inherit?: {
    readonly label: string;
    readonly selected?: boolean;
    readonly onSelect: () => void;
  };
  /** Portal container for hosts that keep menus inside their own dialog boundary. */
  container?: HTMLElement | null;
  /** Accessible name prefix when several selectors share a page. */
  label?: string;
  /** Preferred popover side; collisions may still flip it. */
  side?: 'top' | 'bottom';
  disabled?: boolean;
  scopeKey?: string;
}

function providerIcon(provider: string) {
  switch (provider.toLowerCase()) {
    case 'openai':
    case 'chatgpt':
    case 'chatgpt / codex':
      return ChatGptIcon;
    case 'deepseek':
      return DeepseekIcon;
    case 'ollama':
    case 'codex':
      return SquareTerminalIcon;
    default:
      return AiCloud01Icon;
  }
}

function searchable(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s._:/-]/g, '');
}

// Count aliases before filtering. Searching an exact ID must not hide its disambiguator.
function groupModels(models: readonly ModelOption[], query: string) {
  const groups = new Map<string, { names: Map<string, number>; items: ModelOption[] }>();
  const terms = query.trim().split(/\s+/).map(searchable).filter(Boolean);
  for (const model of models) {
    let group = groups.get(model.provider);
    if (!group) {
      group = { names: new Map(), items: [] };
      groups.set(model.provider, group);
    }
    group.names.set(model.name, (group.names.get(model.name) ?? 0) + 1);
    if (terms.length) {
      const text = [model.provider, model.name, model.originalName, model.id]
        .map((part) => searchable(part ?? ''))
        .join(' ');
      if (!terms.every((term) => text.includes(term))) continue;
    }
    group.items.push(model);
  }
  return {
    groups: [...groups].filter(([, group]) => group.items.length),
    providerCount: groups.size,
  };
}

const modelKey = (model: ModelOption) => JSON.stringify([model.provider, model.id ?? model.name]);

const ModelList = memo(function ModelList({
  models,
  renderProviderIcon,
  selected,
  query,
  onQuery,
  onChoose,
  inherit,
  blocked,
  hint,
  roleSummary,
}: {
  models: readonly ModelOption[];
  renderProviderIcon: ModelEffortSelectorProps['renderProviderIcon'];
  selected?: ModelOption;
  query: string;
  onQuery: (query: string) => void;
  onChoose: (model: ModelOption, keyboard: boolean) => void;
  inherit: ModelEffortSelectorProps['inherit'];
  blocked: boolean;
  hint?: string;
  roleSummary?: string;
}) {
  const copy = useTranslation('common');
  const settings = useTranslation('settings');
  const listId = useId();
  const search = useRef<HTMLInputElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const activeRow = useRef<HTMLButtonElement>(null);
  const [navigation, setNavigation] = useState<{ query: string; key?: string }>();
  const { groups, providerCount } = groupModels(models, query);
  const matches = groups.flatMap(([, group]) => group.items);
  const navigating = navigation?.query === query;
  const index = navigating
    ? navigation.key
      ? matches.findIndex((model) => modelKey(model) === navigation.key)
      : 0
    : selected
      ? matches.indexOf(selected)
      : -1;
  const active = matches[index];
  const activeKey = active && modelKey(active);
  const activeId = active && `${listId}-${index}`;

  // Keep the scroll local to the list, including when it opens inside a scrolled task dialog.
  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box) return;
    if (!activeKey || !activeRow.current || index <= 0) {
      box.scrollTop = 0;
      return;
    }
    const row = activeRow.current.getBoundingClientRect();
    const area = box.getBoundingClientRect();
    if (row.top < area.top || row.bottom > area.bottom)
      box.scrollTop += row.top - area.top - (area.height - row.height) / 2;
  }, [activeKey, index]);

  function filter(text: string) {
    setNavigation(text ? { query: text } : undefined);
    onQuery(text);
  }

  return (
    <>
      <div className="model-search">
        <HugeiconsIcon icon={Search01Icon} aria-hidden="true" />
        <Input
          ref={search}
          role="combobox"
          aria-label={settings('searchModelsProvidersOrIDs')}
          placeholder={settings('searchProvidersOrModels')}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={activeId}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => filter(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              if (!event.repeat && active) onChoose(active, true);
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (!matches.length) return;
              const delta = event.key === 'ArrowDown' ? 1 : -1;
              const next =
                index < 0 && delta < 0
                  ? matches.length - 1
                  : (index + delta + matches.length) % matches.length;
              setNavigation({ query, key: modelKey(matches[next]!) });
            }
          }}
        />
        {query && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={settings('clearFilters')}
            onClick={() => {
              filter('');
              search.current?.focus({ preventScroll: true });
            }}
          >
            <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
          </Button>
        )}
        {hint && (
          <TooltipProvider delayDuration={200}>
            <Tooltip disableHoverableContent>
              <TooltipTrigger asChild>
                <Button
                  className="model-selection-hint"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={hint}
                >
                  <HugeiconsIcon icon={InformationCircleIcon} aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" align="end" sideOffset={6} collisionPadding={12}>
                {hint}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
      </div>
      {roleSummary && (
        <p className="model-role-summary" role="note">
          {roleSummary}
        </p>
      )}
      {inherit && !query && (
        <button
          type="button"
          className="selection-option model-effort-option model-effort-inherit"
          data-selection-indicator="end"
          aria-pressed={inherit.selected ?? false}
          disabled={blocked}
          onClick={inherit.onSelect}
        >
          <span className="truncate" title={inherit.label}>
            {inherit.label}
          </span>
          {inherit.selected && (
            <span className="selection-option-indicator">
              <HugeiconsIcon icon={Tick02Icon} aria-label={copy('selected')} />
            </span>
          )}
        </button>
      )}
      <ScrollArea
        nativeScrollbars
        fade="y"
        viewportRef={viewport}
        className="model-list-scroll"
        style={
          { '--model-count': models.length, '--provider-count': providerCount } as CSSProperties
        }
        viewportProps={{ tabIndex: -1 }}
        data-model-scroll
      >
        <div id={listId} role="listbox" aria-label={copy('modelName')}>
          {groups.map(([provider, { names, items }]) => (
            <fieldset key={provider} aria-label={provider} className="model-group">
              <div className="model-group-heading" aria-hidden="true">
                {renderProviderIcon?.(provider) ?? <HugeiconsIcon icon={providerIcon(provider)} />}
                <span className="truncate" title={provider}>
                  {provider}
                </span>
              </div>
              {items.map((model) => {
                const duplicate = model.id && names.get(model.name)! > 1;
                return (
                  <button
                    key={modelKey(model)}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    id={active === model ? activeId : undefined}
                    ref={active === model ? activeRow : undefined}
                    className="selection-option model-effort-option"
                    data-selection-indicator="end"
                    data-highlighted={(active === model && navigating) || undefined}
                    aria-selected={selected === model}
                    aria-label={model.id ? `${copy('selectModel')} ${model.id}` : undefined}
                    aria-description={model.id ? model.name : undefined}
                    disabled={blocked}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setNavigation(undefined);
                      onChoose(model, false);
                    }}
                  >
                    <span className="truncate" title={model.originalName ?? model.name}>
                      {model.name}
                    </span>
                    {duplicate && (
                      <small className="truncate" title={model.id}>
                        {' '}
                        · {model.id}
                      </small>
                    )}
                    {model.roleBadges?.map((badge) => (
                      <Badge className="model-role-badge" key={badge}>
                        {badge}
                      </Badge>
                    ))}
                    {selected === model && (
                      <span className="selection-option-indicator">
                        <HugeiconsIcon icon={Tick02Icon} aria-label={copy('currentModel')} />
                      </span>
                    )}
                  </button>
                );
              })}
            </fieldset>
          ))}
        </div>
        {!matches.length && (
          <p className="model-search-empty" role="status">
            {query ? settings('noMatchingModels') : settings('noModelsAvailable')}
          </p>
        )}
      </ScrollArea>
    </>
  );
});

export function ModelEffortSelector(props: ModelEffortSelectorProps) {
  const copy = useTranslation('common');
  const readGate = useReadGate();
  const mode = props.mode ?? 'combined';
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const compactIcon = useRef<SVGSVGElement>(null);
  const openingWidth = useRef(0);
  // The composer button grows to the left. Keep the slider under the pointer as
  // labels change, while still following the composer on scroll and resize.
  const composerAnchor = useRef({
    get contextElement() {
      return trigger.current ?? undefined;
    },
    getBoundingClientRect() {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return new DOMRect();
      // The same button switches to an icon while a question is pending.
      // Recenter on it and measure the text button afresh when it returns.
      if (compactIcon.current?.getClientRects().length) {
        openingWidth.current = 0;
        return rect;
      }
      openingWidth.current ||= rect.width;
      const width = openingWidth.current;
      return new DOMRect(rect.right - width, rect.top, width, rect.height);
    },
  });
  const selected = props.models.find((model) =>
    props.model?.id !== undefined
      ? model.id === props.model.id
      : model.provider === props.model?.provider && model.name === props.model.name,
  );
  const canAdjustEffort = !!selected && !!props.onReasoningEffortChange;
  const configuredEffort = resolveThinkingEffort(
    props.reasoningEffort ?? selected?.reasoningEffort,
    selected?.reasoningEffortChoices,
  );
  const effortIndex = (effortValues as readonly string[]).indexOf(configuredEffort);
  const names = effortNames();
  const effortLabel =
    names[effortIndex] ?? (configuredEffort === 'none' ? copy('off') : configuredEffort);
  const choices = effortValues.filter(
    (value) =>
      selected?.reasoningEffortChoices === undefined ||
      selected.reasoningEffortChoices.includes(value),
  );
  const allowedPositions = choices.map((value) => effortValues.indexOf(value));
  const position = allowedPositions.indexOf(effortIndex);
  const fraction =
    allowedPositions.length > 1 && position >= 0
      ? position / (allowedPositions.length - 1)
      : effortIndex / (effortValues.length - 1);
  const gemTone =
    effortIndex < 0
      ? undefined
      : ({
          '--gem-hue': configuredEffort === choices.at(-1) ? 270 : 202 + 30 * fraction,
        } as CSSProperties);
  const disabled = !!props.disabled || (mode === 'effort' && (!canAdjustEffort || !choices.length));
  const blocked = disabled || readGate;
  const modelLabel = props.model?.name ?? props.inherit?.label ?? copy('selectModel');
  const combined = mode === 'combined' && canAdjustEffort;
  // Center the large star at (11, 13) in both the compact button and the effort heading.
  const effortIcon = {
    icon: AiMagicIcon,
    className: combined ? 'model-effort-icon' : undefined,
    viewBox: '-2 0 26 26',
    strokeWidth: 1.65,
    'aria-hidden': true,
  } as const;
  const scope = useRef(props.scopeKey);
  useLayoutEffect(() => {
    if (disabled || scope.current !== props.scopeKey) setOpen(false);
    scope.current = props.scopeKey;
  }, [props.scopeKey, disabled]);

  // Changing effort leaves the list intact, but a later selection must use the latest effort.
  const modelChange = useRef(props.onModelChange);
  useLayoutEffect(() => {
    modelChange.current = props.onModelChange;
  }, [props.onModelChange]);
  const chooseModel = useCallback(
    (model: ModelOption, keyboard: boolean) => {
      if (blocked) return;
      if (model !== selected) modelChange.current(model.provider, model.name, model.id);
      if (mode === 'model' || keyboard) setOpen(false);
    },
    [blocked, mode, selected],
  );

  function toggle(next: boolean) {
    if (next && blocked) return;
    if (next) {
      openingWidth.current = 0;
      setQuery('');
    }
    setOpen(next);
  }
  function chooseEffort(value: ThinkingEffort) {
    if (!blocked && choices.includes(value)) props.onReasoningEffortChange?.(value);
  }

  if (mode === 'effort') {
    return (
      <DropdownMenu open={open} onOpenChange={toggle}>
        <DropdownMenuTrigger asChild>
          <PillSelectTrigger
            className="model-effort-trigger"
            data-effort-trigger
            aria-label={selected ? copy('effortValue', { value: effortLabel }) : copy('effort')}
            disabled={disabled}
          >
            {selected ? effortLabel : '—'}
          </PillSelectTrigger>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          side={props.side}
          container={props.container}
          collisionBoundary={props.container ?? undefined}
          aria-label={copy('effort')}
        >
          <DropdownMenuRadioGroup value={configuredEffort}>
            {choices.map((level) => (
              <DropdownMenuRadioItem
                key={level}
                value={level}
                disabled={blocked}
                indicatorPosition="end"
                onSelect={() => chooseEffort(level)}
              >
                {names[effortValues.indexOf(level)]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return (
    <Popover open={open} onOpenChange={toggle}>
      {mode === 'combined' && <PopoverAnchor virtualRef={composerAnchor} />}
      <PopoverTrigger asChild>
        <PillSelectTrigger
          ref={trigger}
          className="model-trigger model-effort-trigger"
          style={combined ? gemTone : undefined}
          data-model-trigger
          aria-label={
            copy('namedModel', { name: props.label || copy('modelName'), model: modelLabel }) +
            (combined ? copy('andEffort', { value: effortLabel }) : '')
          }
          title={props.model ? `${props.model.provider} / ${props.model.name}` : undefined}
          disabled={disabled}
          leading={
            mode === 'combined' ? <HugeiconsIcon ref={compactIcon} {...effortIcon} /> : undefined
          }
          suffix={
            combined ? <span className="model-effort-summary">{effortLabel}</span> : undefined
          }
        >
          {modelLabel}
        </PillSelectTrigger>
      </PopoverTrigger>
      <PopoverContent
        variant="selection"
        side={props.side ?? 'top'}
        align="center"
        sideOffset={6}
        collisionPadding={12}
        collisionBoundary={props.container ?? undefined}
        container={props.container}
        className="model-effort-popover"
        aria-label={mode === 'combined' ? copy('modelsEffort') : copy('modelName')}
        onEscapeKeyDown={(event) => {
          if (event.isComposing || event.keyCode === 229 || query) {
            event.preventDefault();
            if (!event.isComposing && event.keyCode !== 229) setQuery('');
          }
        }}
      >
        <ModelList
          models={props.models}
          renderProviderIcon={props.renderProviderIcon}
          selected={selected}
          blocked={blocked}
          query={query}
          onQuery={setQuery}
          hint={props.modelSelectionHint}
          roleSummary={props.roleSummary}
          inherit={
            props.inherit && {
              ...props.inherit,
              onSelect: () => {
                if (blocked) return;
                if (!props.inherit!.selected) props.inherit!.onSelect();
                setOpen(false);
              },
            }
          }
          onChoose={chooseModel}
        />
        <div className="model-effort-reveal">
          {combined && (
            <div className="model-effort-panel" style={gemTone}>
              <div className="model-effort-heading">
                <HugeiconsIcon {...effortIcon} />
                <span>{copy('effort')}</span>
                <output className="effort-value" aria-live="polite">
                  {effortLabel}
                </output>
              </div>
              {choices.length > 1 ? (
                <GemSlider
                  disabled={blocked}
                  value={position >= 0 ? effortIndex : undefined}
                  valueText={effortLabel}
                  allowedValues={allowedPositions}
                  onValueChange={(value) => chooseEffort(effortValues[value]!)}
                />
              ) : choices.length === 1 && choices[0] !== configuredEffort ? (
                <Button type="button" variant="ghost" onClick={() => chooseEffort(choices[0]!)}>
                  {names[allowedPositions[0]!]}
                </Button>
              ) : null}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

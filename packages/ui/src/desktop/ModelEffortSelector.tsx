import { Tick02Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Badge } from './components/ui/badge';
import { Button } from './components/ui/button';
import { Command, CommandGroup, CommandItem, CommandList } from './components/ui/command';
import { PillSelectTrigger } from './components/ui/pill-select-trigger';
import { Popover, PopoverContent, PopoverTrigger } from './components/ui/popover';
import { ScrollArea } from './components/ui/scroll-area';
import { Separator } from './components/ui/separator';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './components/ui/tabs';
import { effortNames, GemSlider } from './GemSlider';
import { useTranslation } from './i18n';
import { cn } from './lib/utils';
import { useReadGate } from './ReadGate';

const effortValues = ['low', 'medium', 'high', 'xhigh', 'max', 'ultar'] as const;
export type ThinkingEffort = (typeof effortValues)[number];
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
  onModelChange: (provider: string, name: string, id?: string) => void;
  reasoningEffort?: string;
  onReasoningEffortChange?: (effort: ThinkingEffort) => void;
  modelSelectionHint?: string;
  roleSummary?: string;
  /** Optional inherited target selectable in the model column to clear an explicit choice. */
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

function popoverSize(element: HTMLElement) {
  const style = getComputedStyle(element);
  return { width: Number.parseFloat(style.width), height: Number.parseFloat(style.height) };
}
function focusProviderTab(element: HTMLElement | null) {
  const tab = element?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
  if (!tab) return false;
  tab.focus({ preventScroll: true });
  const viewport = tab.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
  if (viewport) {
    const item = tab.getBoundingClientRect();
    const area = viewport.getBoundingClientRect();
    if (item.top < area.top) viewport.scrollTop += item.top - area.top;
    else if (item.bottom > area.bottom) viewport.scrollTop += item.bottom - area.bottom;
  }
  return true;
}

export function ModelEffortSelector(props: ModelEffortSelectorProps) {
  const copy = useTranslation('common');

  const readGate = useReadGate();
  const mode = props.mode ?? 'combined';
  const [open, setOpen] = useState(false);
  const scope = useRef(props.scopeKey);
  useLayoutEffect(() => {
    if (scope.current !== props.scopeKey) setOpen(false);
    scope.current = props.scopeKey;
  }, [props.scopeKey]);
  const [view, setView] = useState<'effort' | 'models'>(mode === 'model' ? 'models' : 'effort');
  const [activeProvider, setActiveProvider] = useState('');
  const modelSwitch = useRef<HTMLButtonElement>(null);
  const modelView = useRef<HTMLDivElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const previousSize = useRef<
    { width: number; height: number; view: 'effort' | 'models' } | undefined
  >(undefined);
  const resizeAnimation = useRef<Animation | null>(null);
  const providers = [...new Set(props.models.map((model) => model.provider))];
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
  const effortLabel =
    effortIndex >= 0
      ? effortNames()[effortIndex]!
      : configuredEffort === 'none'
        ? copy('off')
        : configuredEffort;
  const choices = effortValues.filter(
    (value) =>
      selected?.reasoningEffortChoices === undefined ||
      selected.reasoningEffortChoices.includes(value),
  );
  const allowedPositions = choices.map((value) => effortValues.indexOf(value));
  const disabled = props.disabled || (mode === 'effort' && (!canAdjustEffort || !choices.length));
  const provider = providers.includes(activeProvider) ? activeProvider : providers[0];
  const modelLabel =
    props.model?.name ??
    (mode !== 'effort' && props.inherit ? props.inherit.label : copy('selectModel'));

  function changeView(next: 'effort' | 'models') {
    if (next === view) return;
    const element = popover.current;
    previousSize.current =
      element &&
      typeof element.animate === 'function' &&
      !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        ? { ...popoverSize(element), view: next }
        : undefined;
    resizeAnimation.current?.cancel();
    setView(next);
  }

  useLayoutEffect(() => {
    const from = previousSize.current;
    previousSize.current = undefined;
    const element = popover.current;
    if (!from || from.view !== view || !element) return;
    const to = popoverSize(element);
    if (![from.width, from.height, to.width, to.height].every(Number.isFinite)) return;
    const animation = element.animate(
      [
        { width: `${from.width}px`, height: `${from.height}px` },
        { width: `${to.width}px`, height: `${to.height}px` },
      ],
      { duration: 180, easing: 'cubic-bezier(0.2, 0, 0.2, 1)' },
    );
    resizeAnimation.current = animation;
    const release = () => {
      if (resizeAnimation.current === animation) resizeAnimation.current = null;
    };
    animation.onfinish = release;
    animation.oncancel = release;
    return () => {
      animation.cancel();
      release();
    };
  }, [view]);

  useEffect(() => {
    if (view !== 'models') return;
    focusProviderTab(modelView.current);
  }, [view]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  function focusModelSwitch() {
    requestAnimationFrame(() => modelSwitch.current?.focus({ preventScroll: true }));
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next && (disabled || readGate)) return;
        setOpen(next);
        if (next) {
          setView(
            mode === 'model' || (!selected && !props.model && props.inherit) ? 'models' : 'effort',
          );
          setActiveProvider(props.model?.provider ?? providers[0] ?? '');
        }
      }}
    >
      <PopoverTrigger asChild>
        <PillSelectTrigger
          className="model-trigger model-effort-trigger"
          data-model-trigger={mode !== 'effort' || undefined}
          data-effort-trigger={mode === 'effort' || undefined}
          aria-label={
            mode === 'effort'
              ? copy('effortValue', { value: effortLabel ?? '' })
              : copy('namedModel', { name: props.label || copy('modelName'), model: modelLabel }) +
                (mode === 'combined' && canAdjustEffort && effortLabel
                  ? copy('andEffort', { value: effortLabel })
                  : '')
          }
          title={
            mode !== 'effort' && props.model
              ? `${props.model.provider} / ${props.model.name}`
              : undefined
          }
          disabled={disabled}
          suffix={
            mode === 'combined' && canAdjustEffort && effortLabel ? (
              <span className="model-effort-summary">{effortLabel}</span>
            ) : undefined
          }
        >
          {mode === 'effort' ? effortLabel : modelLabel}
        </PillSelectTrigger>
      </PopoverTrigger>
      <PopoverContent
        ref={popover}
        variant="selection"
        side={props.side ?? 'top'}
        align="center"
        sideOffset={6}
        collisionPadding={12}
        collisionBoundary={props.container ?? undefined}
        container={props.container}
        className={cn('model-effort-popover', view === 'models' && 'model-effort-popover-models')}
        aria-label={
          mode === 'combined'
            ? copy('modelsEffort')
            : mode === 'model'
              ? copy('modelName')
              : copy('effort')
        }
        onOpenAutoFocus={(event) => {
          if (
            (mode === 'model' || (!selected && !props.model && props.inherit)) &&
            focusProviderTab(modelView.current)
          )
            event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (mode === 'combined' && view === 'models' && (props.model || !props.inherit)) {
            event.preventDefault();
            changeView('effort');
            focusModelSwitch();
          }
        }}
      >
        {view === 'effort' ? (
          <div className="model-effort-panel">
            <div className="flex min-w-0 flex-col items-center gap-2">
              {canAdjustEffort && effortLabel && (
                <output
                  className="effort-value"
                  data-maximum={effortIndex === 5}
                  aria-live="polite"
                >
                  {effortLabel}
                </output>
              )}
              {mode === 'combined' && (
                <PillSelectTrigger
                  ref={modelSwitch}
                  className="model-effort-switch"
                  indicator="right"
                  onClick={() => {
                    setActiveProvider(props.model?.provider ?? providers[0] ?? '');
                    changeView('models');
                  }}
                  aria-label={copy('currentSelection', {
                    model: props.model
                      ? props.model.provider + ' / ' + props.model.name
                      : copy('none'),
                  })}
                >
                  {props.model ? `${props.model.provider} / ${props.model.name}` : modelLabel}
                </PillSelectTrigger>
              )}
            </div>
            {canAdjustEffort && (
              <div className="mt-1">
                {choices.length > 1 ? (
                  <GemSlider
                    value={allowedPositions.includes(effortIndex) ? effortIndex : undefined}
                    valueText={effortLabel}
                    allowedValues={allowedPositions}
                    onValueChange={(value) => {
                      if (!disabled && !readGate)
                        props.onReasoningEffortChange?.(effortValues[value]!);
                    }}
                  />
                ) : choices.length === 1 ? (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      if (!disabled && !readGate) props.onReasoningEffortChange?.(choices[0]!);
                    }}
                  >
                    {effortNames()[allowedPositions[0]!]}
                  </Button>
                ) : null}
              </div>
            )}
            {!selected && <p className="model-effort-unavailable">{copy('needModel')}</p>}
          </div>
        ) : (
          <Tabs
            ref={modelView}
            orientation="vertical"
            value={provider}
            onValueChange={setActiveProvider}
            className="model-effort-columns"
          >
            <div className="flex min-h-0 min-w-0 flex-col gap-0.5 p-1">
              <span className="px-2 py-1.5 text-muted-foreground">{copy('provider')}</span>
              <ScrollArea
                nativeScrollbars
                type="auto"
                className="min-h-0 flex-1"
                data-provider-scroll
              >
                <TabsList aria-label={copy('providersList')} className="model-effort-providers">
                  {providers.map((item) => (
                    <TabsTrigger key={item} value={item} className="model-effort-provider">
                      <span className="truncate" title={item}>
                        {item}
                      </span>
                    </TabsTrigger>
                  ))}
                </TabsList>
              </ScrollArea>
            </div>
            <Separator orientation="vertical" />
            <div className="flex min-h-0 min-w-0 flex-col gap-0.5 p-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-1 gap-y-0.5 px-2 py-1.5 text-muted-foreground">
                <span className="shrink-0">{copy('modelName')}</span>
                {props.modelSelectionHint && (
                  <span className="model-selection-hint">{props.modelSelectionHint}</span>
                )}
              </div>
              {props.roleSummary && (
                <p className="model-role-summary" role="note">
                  {props.roleSummary}
                </p>
              )}
              {props.inherit && (
                <button
                  type="button"
                  className="model-effort-option model-effort-inherit"
                  data-current={props.inherit.selected || undefined}
                  aria-pressed={props.inherit.selected ?? false}
                  disabled={disabled}
                  onClick={() => {
                    if (disabled || readGate) return;
                    if (!props.inherit!.selected) props.inherit!.onSelect();
                    setOpen(false);
                  }}
                >
                  <span className="model-effort-option-name">
                    <span className="truncate" title={props.inherit.label}>
                      {props.inherit.label}
                    </span>
                  </span>
                  {props.inherit.selected && (
                    <HugeiconsIcon icon={Tick02Icon} aria-label={copy('selected')} />
                  )}
                </button>
              )}
              {providers.map((item) => (
                <TabsContent key={item} value={item} tabIndex={-1} className="m-0 min-h-0 flex-1">
                  <Command
                    label={copy('providerModels', { name: item })}
                    className="rounded-none outline-none"
                    tabIndex={0}
                    shouldFilter={false}
                    defaultValue={
                      props.model?.provider === item
                        ? (props.model.id ?? props.model.name)
                        : undefined
                    }
                  >
                    <ScrollArea
                      nativeScrollbars
                      type="auto"
                      className="min-h-0 flex-1"
                      data-model-scroll
                    >
                      <CommandList
                        label={copy('providerModels', { name: item })}
                        className="max-h-none overflow-visible"
                      >
                        <CommandGroup className="px-0 py-0.5">
                          {props.models
                            .filter((model) => model.provider === item)
                            .map((model) => (
                              <CommandItem
                                key={model.id ?? model.name}
                                value={model.id ?? model.name}
                                aria-label={
                                  model.id ? copy('selectModel') + ' ' + model.id : undefined
                                }
                                onSelect={() => {
                                  if (disabled || readGate) return;
                                  props.onModelChange(model.provider, model.name, model.id);
                                  if (mode === 'model') setOpen(false);
                                  else {
                                    changeView('effort');
                                    focusModelSwitch();
                                  }
                                }}
                                className="model-effort-option"
                                data-current={selected === model || undefined}
                              >
                                <span className="model-effort-option-name">
                                  <span
                                    className="truncate"
                                    title={model.originalName ?? model.name}
                                  >
                                    {model.name}
                                    {model.id &&
                                      props.models.filter(
                                        (entry) =>
                                          entry.provider === model.provider &&
                                          entry.name === model.name,
                                      ).length > 1 && (
                                        <small className="text-muted-foreground">
                                          {' '}
                                          · {model.id}
                                        </small>
                                      )}
                                  </span>
                                  {model.roleBadges?.map((badge) => (
                                    <Badge className="model-role-badge" key={badge}>
                                      {badge}
                                    </Badge>
                                  ))}
                                </span>
                                {selected === model && (
                                  <HugeiconsIcon
                                    icon={Tick02Icon}
                                    aria-label={copy('currentModel')}
                                  />
                                )}
                              </CommandItem>
                            ))}
                        </CommandGroup>
                      </CommandList>
                    </ScrollArea>
                  </Command>
                </TabsContent>
              ))}
            </div>
          </Tabs>
        )}
      </PopoverContent>
    </Popover>
  );
}

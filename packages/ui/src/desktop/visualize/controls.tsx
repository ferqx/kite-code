import {
  ArrowDown01Icon,
  BarChartIcon,
  Cancel01Icon,
  DragDropVerticalIcon,
  RefreshIcon,
  SidebarLeft01Icon,
  TextIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import {
  type VisualParams,
  type VisualRevision,
  validVisualParams,
  visualFields,
  visualNames,
} from '@kite-ai/client/visualize';
import { type MouseEvent, useId, useRef, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { displayText, useTranslation } from '../i18n';

import { InspectorPopup } from './inspector-popup';

export const tones = { ink: '#343434', jade: '#167a61', blue: '#2965bc', rose: '#b2345e' };
const labels: Record<string, string> = {
  get layout() {
    return displayText('content', 'layout');
  },
  get side() {
    return displayText('content', 'modelPosition');
  },
  get radius() {
    return displayText('content', 'cornerRadius');
  },
  get space() {
    return displayText('content', 'padding');
  },
  get sendSize() {
    return displayText('content', 'sendButton');
  },
  get accent() {
    return displayText('content', 'accentColor');
  },
  get showModel() {
    return displayText('content', 'showModel');
  },
  get enterSend() {
    return displayText('content', 'enterToSend');
  },
  get placeholder() {
    return displayText('content', 'placeholder');
  },
  get width() {
    return displayText('content', 'sidebarWidth');
  },
  get groupBy() {
    return displayText('content', 'chatGrouping');
  },
  get density() {
    return displayText('content', 'listDensity');
  },
  get search() {
    return displayText('content', 'search');
  },
  get pin() {
    return displayText('content', 'pin');
  },
  get times() {
    return displayText('content', 'showTime');
  },
  get view() {
    return displayText('content', 'chartType');
  },
  get mark() {
    return displayText('content', 'showValues');
  },
  get unit() {
    return displayText('content', 'unit');
  },
};
const words: Record<string, string> = {
  get regular() {
    return displayText('content', 'standard');
  },
  get compact() {
    return displayText('content', 'compact');
  },
  get tall() {
    return displayText('content', 'twoLines');
  },
  get project() {
    return displayText('content', 'project');
  },
  get date() {
    return displayText('content', 'date');
  },
  get none() {
    return displayText('content', 'none');
  },
  get left() {
    return displayText('content', 'left');
  },
  get right() {
    return displayText('content', 'right');
  },
  get ink() {
    return displayText('content', 'monochrome');
  },
  get jade() {
    return displayText('content', 'teal');
  },
  get blue() {
    return displayText('content', 'blue');
  },
  get rose() {
    return displayText('content', 'rose');
  },
  get bar() {
    return displayText('content', 'barChart');
  },
  get line() {
    return displayText('content', 'lineChart');
  },
};
export function Tool({
  label,
  icon,
  active,
  disabled,
  onClick,
}: {
  label: string;
  icon: IconSvgElement;
  active?: boolean;
  disabled?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      className="kv-tool"
      title={label}
      aria-label={label}
      type="button"
      disabled={disabled}
      aria-pressed={active}
      onClick={onClick}
    >
      <HugeiconsIcon icon={icon} size={17} />
    </button>
  );
}
export function Mode({
  field,
  params,
  patch,
  label,
}: {
  field: string;
  params: VisualParams;
  patch: (diff: VisualParams) => void;
  label?: string;
}) {
  const rule = visualFields[field];
  if (!Array.isArray(rule)) return null;
  return (
    <fieldset className="kv-mode" aria-label={label ?? labels[field]}>
      {rule.map((value: string) => (
        <button
          type="button"
          key={value}
          aria-pressed={params[field] === value}
          onClick={() =>
            patch({ [field]: value, ...(field === 'side' ? { showModel: true } : {}) })
          }
        >
          {words[value]}
        </button>
      ))}
    </fieldset>
  );
}

const iconFor = { composer: TextIcon, sidebar: SidebarLeft01Icon, chart: BarChartIcon };
export const titleOf = (row: VisualRevision, rows: readonly VisualRevision[]) =>
  row.template === 'chart' ||
  rows.some((r) => r.template === row.template && r.objectId !== row.objectId)
    ? row.title
    : visualNames[row.template];
function summary(row: VisualRevision, parent?: VisualRevision) {
  const p = row.params;
  const changes = parent ? Object.keys(p).filter((k) => parent.params[k] !== p[k]) : [];
  if (changes.length)
    return changes
      .map((k) => {
        const value = p[k]!;
        if (typeof value === 'number') return `${labels[k]} ${value} px`;
        if (typeof value === 'boolean')
          return (
            (value ? displayText('content', 'on') : displayText('content', 'close')) + labels[k]
          );
        if (k === 'placeholder') return displayText('content', 'updatePlaceholder');
        return (k === 'side' ? displayText('content', 'modelOn') : '') + (words[value] ?? value);
      })
      .join(' · ');
  if (row.template === 'sidebar')
    return [
      `${p.width} px`,
      displayText('content', 'groupBy', { 0: String(words[String(p.groupBy)]) }),
      words[String(p.density)],
    ].join(' · ');
  if (row.template === 'chart')
    return [
      words[String(p.view)],
      displayText('content', 'items', { 0: String(row.data.length) }),
      p.unit,
    ]
      .filter(Boolean)
      .join(' · ');
  return [
    words[String(p.layout)],
    displayText('content', 'radiusPx', { 0: String(p.radius) }),
    displayText('content', 'controlsModelOn', { 0: String(words[String(p.side)]) }),
  ].join(' · ');
}
function History({
  current,
  rows,
  choose,
}: {
  current: VisualRevision;
  rows: readonly VisualRevision[];
  choose: (row: VisualRevision) => void;
}) {
  const localize = useTranslation('content');

  const [object, pick] = useState(current.objectId);
  const groups = [...new Map(rows.map((r) => [r.objectId, r])).values()];
  const prefix = useId();
  const items = rows.filter((v) => v.objectId === object).sort((a, b) => b.version - a.version);
  return (
    <>
      {groups.length > 1 ? (
        <div className="kv-tabs" role="tablist" aria-label={localize('designObject')}>
          {groups.map((row, i) => {
            const icon = iconFor[row.template];
            return (
              <button
                type="button"
                role="tab"
                key={row.objectId}
                aria-selected={row.objectId === object}
                tabIndex={row.objectId === object ? 0 : -1}
                id={prefix + i}
                aria-controls={`${prefix}list`}
                onClick={() => pick(row.objectId)}
                title={row.title}
                onKeyDown={(e) => {
                  const next = (
                    {
                      ArrowRight: i + 1,
                      ArrowLeft: i - 1,
                      Home: 0,
                      End: groups.length - 1,
                    } as Record<string, number>
                  )[e.key];
                  if (next === undefined) return;
                  e.preventDefault();
                  const target = (next + groups.length) % groups.length;
                  pick(groups[target]!.objectId);
                  document.getElementById(prefix + target)?.focus({ preventScroll: true });
                }}
              >
                <HugeiconsIcon icon={icon} size={15} />
                {titleOf(row, rows)}
              </button>
            );
          })}
        </div>
      ) : (
        <strong className="kv-caption">{current.title}</strong>
      )}
      <div
        className="kv-list"
        id={`${prefix}list`}
        role="tabpanel"
        aria-label={groups.length === 1 ? current.title : undefined}
        aria-labelledby={
          groups.length > 1 ? prefix + groups.findIndex((g) => g.objectId === object) : undefined
        }
        key={object}
      >
        {items.map((row) => {
          const parent = rows.find((r) => r.id === row.parentId),
            style = rows.find((r) => r.id === row.referenceId);
          return (
            <button
              type="button"
              key={row.id}
              className="selection-option"
              aria-current={row.id === current.id}
              onClick={() => choose(row)}
            >
              <span>
                {localize('draft')} {row.version} {localize('draftSuffix')}
                {parent && (
                  <small>
                    {localize('basedOnDraft')} {parent.version} {localize('draftSuffix')}
                  </small>
                )}
              </span>
              {row.id === current.id && <HugeiconsIcon icon={Tick02Icon} size={15} />}
              <small>{summary(row, parent)}</small>
              {style && (
                <small>
                  {localize('reference')}
                  {titleOf(style, rows)}
                  {localize('draft')} {style.version} {localize('draftSuffix')}
                </small>
              )}
            </button>
          );
        })}
      </div>
    </>
  );
}
export function Versions({
  row,
  rows,
  side,
  choose,
  open,
  toggle,
  container,
}: {
  row: VisualRevision;
  rows: readonly VisualRevision[];
  side: string;
  choose: (row: VisualRevision) => void;
  open: boolean;
  toggle: (v: boolean) => void;
  container?: HTMLDialogElement | null;
}) {
  const localize = useTranslation('content');

  const label = side
    ? localize('switchVersion', { 0: String(side) })
    : localize('switchVersionHere');
  const content = useRef<HTMLDivElement>(null);
  return (
    <div className="kv-selector">
      <Popover open={open} onOpenChange={toggle}>
        <PopoverTrigger
          className="kv-version"
          aria-label={label}
          title={localize('draftTitle', { 0: String(row.title), 1: String(row.version) })}
        >
          <span>
            {titleOf(row, rows)} {localize('draftNumberPrefix')} {row.version}{' '}
            {localize('draftSuffix')}
          </span>
          <HugeiconsIcon icon={ArrowDown01Icon} size={14} />
        </PopoverTrigger>
        <PopoverContent
          ref={content}
          variant="selection"
          align="start"
          container={container}
          className="kv-versions"
          aria-label={label}
          onOpenAutoFocus={(event) => {
            const active = content.current?.querySelector<HTMLElement>(
              '.kv-list [aria-current=true]',
            );
            if (active) {
              event.preventDefault();
              active.focus({ preventScroll: true });
            }
          }}
        >
          <History
            current={row}
            rows={rows}
            choose={(selected) => {
              toggle(false);
              choose(selected);
            }}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}
export const modeField = (row: VisualRevision) =>
  row.template === 'composer' ? 'layout' : row.template === 'sidebar' ? 'density' : 'view';
export function Inspector({
  row,
  anchor,
  expanded,
  params,
  patch,
  reset,
  close,
}: {
  row: VisualRevision;
  anchor: HTMLButtonElement;
  expanded: boolean;
  params: VisualParams;
  patch: (diff: VisualParams) => void;
  reset: () => void;
  close: () => void;
}) {
  const localize = useTranslation('content');

  const title = localize('adjust', { 0: String(visualNames[row.template]) });
  const [editing, setEditing] = useState<{ field: string; text: string }>();
  return (
    <InspectorPopup title={title} anchor={anchor} expanded={expanded} close={close}>
      <div className="kv-handle">
        <HugeiconsIcon icon={DragDropVerticalIcon} size={16} />
        <strong>{title}</strong>
        <Tool label={localize('resetParameters')} icon={RefreshIcon} onClick={reset} />
        <Tool label={localize('collapseParameters')} icon={Cancel01Icon} onClick={close} />
      </div>
      <div className="kv-grid">
        {Object.entries(params)
          .filter(([field]) => field !== modeField(row))
          .map(([key, value]) => {
            const rule = visualFields[key]!;
            const label = labels[key];
            if (typeof value === 'boolean')
              return (
                <label key={key}>
                  <span>{label}</span>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-checked={value}
                    checked={value}
                    onChange={(e) => patch({ [key]: e.target.checked })}
                  />
                </label>
              );
            if (typeof value === 'number')
              return (
                <label className="kv-range" key={key}>
                  <span>{label}</span>
                  <input
                    aria-label={label}
                    type="range"
                    min={rule[0]}
                    max={rule[1]}
                    value={value}
                    onChange={(e) => patch({ [key]: Number(e.target.value) })}
                  />
                  <output>{value} px</output>
                </label>
              );
            if (key === 'accent')
              return (
                <div key={key}>
                  <span>{label}</span>
                  <div className="kv-tones">
                    {Object.entries(tones).map(([k, color]) => (
                      <button
                        type="button"
                        aria-label={words[k]}
                        title={words[k]}
                        key={k}
                        style={{ background: color }}
                        aria-pressed={k === value}
                        onClick={() => patch({ accent: k })}
                      >
                        {k === value && (
                          <HugeiconsIcon icon={Tick02Icon} size={14} strokeWidth={2} />
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              );
            if (rule === 'text')
              return (
                <label key={key}>
                  <span>{label}</span>
                  <input
                    type="text"
                    value={editing?.field === key ? editing.text : value}
                    maxLength={key === 'unit' ? 12 : 42}
                    onChange={(e) => {
                      const text = e.target.value.replace(/[<>]/g, '');
                      setEditing({ field: key, text });
                      if (validVisualParams(row.template, { ...params, [key]: text }))
                        patch({ [key]: text });
                    }}
                    onBlur={() => setEditing(undefined)}
                  />
                </label>
              );
            return (
              <div key={key}>
                <span>{label}</span>
                <Mode field={key} params={params} patch={patch} />
              </div>
            );
          })}
      </div>
    </InspectorPopup>
  );
}

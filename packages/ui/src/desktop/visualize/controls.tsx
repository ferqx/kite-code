import {
  type VisualParams,
  type VisualRevision,
  validVisualParams,
  visualFields,
  visualNames,
} from '@kite-ai/client/visualize';
import {
  ArrowCounterClockwiseIcon,
  CaretDownIcon,
  ChartBarIcon,
  CheckIcon,
  DotsSixVerticalIcon,
  type Icon,
  SidebarSimpleIcon,
  TextTIcon,
  XIcon,
} from '@phosphor-icons/react';
import { type MouseEvent, useId, useRef, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { InspectorPopup } from './inspector-popup';

export const tones = { ink: '#343434', jade: '#167a61', blue: '#2965bc', rose: '#b2345e' };
const labels: Record<string, string> = {
  layout: '布局',
  side: '模型位置',
  radius: '圆角',
  space: '内边距',
  sendSize: '发送按钮',
  accent: '强调色',
  showModel: '显示模型',
  enterSend: '回车发送',
  placeholder: '占位文字',
  width: '侧栏宽度',
  groupBy: '会话分组',
  density: '列表密度',
  search: '搜索入口',
  pin: '置顶',
  times: '显示时间',
  view: '图表类型',
  mark: '显示数值',
  unit: '单位',
};
const words: Record<string, string> = {
  regular: '标准',
  compact: '紧凑',
  tall: '双行',
  project: '项目',
  date: '日期',
  none: '无',
  left: '左侧',
  right: '右侧',
  ink: '黑白',
  jade: '青绿',
  blue: '蓝色',
  rose: '玫红',
  bar: '柱状图',
  line: '折线图',
};
export function Tool({
  label,
  icon: Shape,
  active,
  disabled,
  onClick,
}: {
  label: string;
  icon: Icon;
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
      <Shape size={17} />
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

const iconFor = { composer: TextTIcon, sidebar: SidebarSimpleIcon, chart: ChartBarIcon };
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
        if (typeof value === 'boolean') return (value ? '开启' : '关闭') + labels[k];
        if (k === 'placeholder') return '更新占位文字';
        return (k === 'side' ? '模型在' : '') + (words[value] ?? value);
      })
      .join(' · ');
  if (row.template === 'sidebar')
    return [`${p.width} px`, `${words[String(p.groupBy)]}分组`, words[String(p.density)]].join(
      ' · ',
    );
  if (row.template === 'chart')
    return [words[String(p.view)], `${row.data.length} 项`, p.unit].filter(Boolean).join(' · ');
  return [words[String(p.layout)], `圆角 ${p.radius} px`, `模型在${words[String(p.side)]}`].join(
    ' · ',
  );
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
  const [object, pick] = useState(current.objectId);
  const groups = [...new Map(rows.map((r) => [r.objectId, r])).values()];
  const prefix = useId();
  const items = rows.filter((v) => v.objectId === object).sort((a, b) => b.version - a.version);
  return (
    <>
      {groups.length > 1 ? (
        <div className="kv-tabs" role="tablist" aria-label="设计对象">
          {groups.map((row, i) => {
            const Shape = iconFor[row.template];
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
                <Shape size={15} />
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
                第 {row.version} 稿{parent && <small>基于第 {parent.version} 稿</small>}
              </span>
              {row.id === current.id && <CheckIcon size={15} />}
              <small>{summary(row, parent)}</small>
              {style && (
                <small>
                  参考{titleOf(style, rows)}第 {style.version} 稿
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
  const label = side ? `切换${side}版本` : '切换此处版本';
  const content = useRef<HTMLDivElement>(null);
  return (
    <div className="kv-selector">
      <Popover open={open} onOpenChange={toggle}>
        <PopoverTrigger
          className="kv-version"
          aria-label={label}
          title={`${row.title} · 第 ${row.version} 稿`}
        >
          <span>
            {titleOf(row, rows)} · 第 {row.version} 稿
          </span>
          <CaretDownIcon size={14} />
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
  const title = `调整${visualNames[row.template]}`;
  const [editing, setEditing] = useState<{ field: string; text: string }>();
  return (
    <InspectorPopup title={title} anchor={anchor} expanded={expanded} close={close}>
      <div className="kv-handle">
        <DotsSixVerticalIcon size={16} />
        <strong>{title}</strong>
        <Tool label="恢复原始参数" icon={ArrowCounterClockwiseIcon} onClick={reset} />
        <Tool label="收起参数" icon={XIcon} onClick={close} />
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
                        {k === value && <CheckIcon size={14} weight="bold" />}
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

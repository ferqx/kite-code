import type { VisualParams, VisualRevision } from '@kite-ai/client/visualize';
import {
  ArrowUpIcon,
  CaretDownIcon,
  FileTextIcon,
  ImageIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  PushPinSimpleIcon,
  XIcon,
} from '@phosphor-icons/react';
import { type CSSProperties, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { exportPreview } from './export';
import { frameDocument } from './frame-style';

export type VisualTrial = {
  text?: string;
  sent?: string;
  model?: string;
  file?: string;
  query?: string;
  active?: string;
  pins?: string[];
  items?: string[];
  point?: number | null;
};
type Props = {
  row: VisualRevision;
  params: VisualParams;
  trial: VisualTrial;
  update: (change: VisualTrial) => void;
};
const samples = ['构图参考.png', '产品简报.pdf', '访谈摘录.txt'];
function Composer({ params: p, trial, update }: Props) {
  const [open, setOpen] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const text = trial.text ?? '';
  const ready = !!text.trim() || !!trial.file;
  const send = () => {
    if (!ready) return;
    update({
      text: '',
      sent: [trial.file, text.trim()].filter(Boolean).join(' · '),
      file: undefined,
    });
    setOpen(false);
    editor.current?.focus();
  };
  const model = p.showModel && (
    <label className="mode">
      <select
        aria-label="选择模型"
        value={trial.model ?? 'Kite 平衡'}
        onChange={(e) => update({ model: e.target.value })}
      >
        {['Kite 快速', 'Kite 平衡', 'Kite 深度'].map((name) => (
          <option key={name}>{name}</option>
        ))}
      </select>
      <CaretDownIcon size={13} />
    </label>
  );
  return (
    <div className="surface composition" data-accent={p.accent}>
      <div className="trial">
        {trial.sent && (
          <div className="bubble" data-private="">
            {trial.sent}
          </div>
        )}
        {trial.file && (
          <button
            className="file"
            type="button"
            aria-label="移除附件"
            onClick={() => update({ file: undefined })}
          >
            <FileTextIcon size={16} />
            {trial.file}
            <XIcon size={14} />
          </button>
        )}
        <div
          className="box"
          data-enter={p.enterSend ? '' : undefined}
          data-left={p.side === 'left' ? '' : undefined}
          data-tall={p.layout === 'tall' ? '' : undefined}
          style={
            {
              '--space': `${p.space}px`,
              '--send': `${p.sendSize}px`,
              '--radius': `${p.radius}px`,
            } as CSSProperties
          }
        >
          {p.side === 'left' && model}
          <textarea
            ref={editor}
            aria-label="试用输入框"
            rows={1}
            maxLength={2000}
            placeholder={String(p.placeholder)}
            value={text}
            onChange={(e) => update({ text: e.target.value })}
            onFocus={() => setOpen(false)}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.nativeEvent.isComposing &&
                !e.shiftKey &&
                (p.enterSend || e.ctrlKey || e.metaKey)
              ) {
                e.preventDefault();
                send();
              }
            }}
          />
          <fieldset
            aria-label="添加附件"
            className="attach"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
            }}
          >
            <button
              type="button"
              className="round"
              aria-label="添加示例附件"
              title="添加示例附件"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              <PlusIcon size={19} />
            </button>
            <div className="addmenu" hidden={!open}>
              {samples.map((name, i) => (
                <button
                  type="button"
                  key={name}
                  onClick={() => {
                    update({ file: name });
                    setOpen(false);
                    editor.current?.focus();
                  }}
                >
                  {i === 0 ? <ImageIcon /> : <FileTextIcon />}
                  {name}
                </button>
              ))}
            </div>
          </fieldset>
          {p.side === 'right' && model}
          <button
            type="button"
            className="round go"
            aria-label="发送"
            title="发送"
            disabled={!ready}
            onClick={send}
          >
            <ArrowUpIcon size={19} weight="bold" />
          </button>
        </div>
      </div>
    </div>
  );
}
const entries = [
  { title: '调整消息输入框', project: 'Kite', time: '刚刚', date: '今天' },
  { title: '侧边栏交互探索', project: 'Kite', time: '10:42', date: '今天' },
  { title: '移动端排版检查', project: '工作台', time: '09:16', date: '今天' },
  { title: '整理访谈记录', project: '工作台', time: '昨天', date: '昨天' },
  { title: '搜索结果排序', project: 'Kite', time: '昨天', date: '昨天' },
];
function Sidebar({ params: p, trial, update }: Props) {
  const pins = trial.pins ?? [entries[0]!.title];
  const query = p.search ? (trial.query ?? '') : '';
  const groups = new Map<string, string[]>();
  const items = [
    ...(trial.items ?? []).map((title) => ({ title, project: 'Kite', date: '今天', time: '刚刚' })),
    ...entries,
  ];
  for (const row of items) {
    if (!row.title.toLowerCase().includes(query.trim().toLowerCase())) continue;
    const group =
      p.pin && pins.includes(row.title)
        ? '置顶'
        : p.groupBy === 'date'
          ? row.date
          : p.groupBy === 'project'
            ? row.project
            : '';
    const groupItems = groups.get(group) ?? [];
    groupItems.push(row.title);
    groups.set(group, groupItems);
  }
  return (
    <div className="surface navigation" data-accent={p.accent}>
      <section
        className="rail"
        aria-label="会话侧边栏"
        data-dense={p.density === 'compact' ? '' : undefined}
        style={{ width: Number(p.width) }}
      >
        <header>
          会话
          <button
            type="button"
            title="新会话"
            aria-label="新会话"
            onClick={() => {
              const title = `新会话 ${(trial.items?.length ?? 0) + 1}`;
              update({
                items: [title, ...(trial.items ?? [])].slice(0, 30),
                active: title,
                query: '',
              });
            }}
          >
            <PlusIcon size={18} />
          </button>
        </header>
        {p.search && (
          <label className="search">
            <MagnifyingGlassIcon size={16} />
            <input
              aria-label="搜索会话"
              placeholder="搜索会话"
              value={query}
              maxLength={60}
              onChange={(e) => update({ query: e.target.value })}
            />
          </label>
        )}
        {!groups.size && <div className="empty">没有匹配的会话</div>}
        {[...groups]
          .sort(([a], [b]) => Number(b === '置顶') - Number(a === '置顶'))
          .map(([group, titles]) => (
            <div key={group}>
              {group && <h3>{group}</h3>}
              {titles.map((title) => {
                const pinned = pins.includes(title);
                const active = title === (trial.active ?? entries[1]!.title);
                return (
                  <div
                    className="item"
                    data-active={active ? '' : undefined}
                    key={title}
                    style={{ borderRadius: Number(p.radius) }}
                  >
                    <button
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => update({ active: title })}
                    >
                      {title}
                    </button>
                    {p.times && <time>{items.find((v) => v.title === title)?.time}</time>}
                    {p.pin && (
                      <button
                        type="button"
                        className="pin"
                        aria-label={(pinned ? '取消置顶' : '置顶') + title}
                        title={pinned ? '取消置顶' : '置顶'}
                        aria-pressed={pinned}
                        onClick={() =>
                          update({
                            pins: pinned ? pins.filter((v) => v !== title) : [title, ...pins],
                          })
                        }
                      >
                        <PushPinSimpleIcon size={14} weight={pinned ? 'fill' : 'regular'} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
      </section>
    </div>
  );
}
function Chart({ row, params: p, trial, update }: Props) {
  const data = row.data;
  const low = Math.min(0, ...data.map((x) => x.value)),
    high = Math.max(0, ...data.map((x) => x.value));
  const y = (value: number) => 24 + 120 * ((high - value) / (high - low || 1));
  const chosen = trial.point != null ? data[trial.point] : undefined;
  const unit = String(p.unit);
  const line = p.view === 'line';
  const points = data
    .map((entry, index) => `${((index + 0.5) * 100) / data.length},${y(entry.value)}`)
    .join(' ');
  const format = (value: number) => value.toLocaleString('zh-CN', { maximumSignificantDigits: 10 });
  return (
    <div className="surface chart" data-accent={p.accent} data-unit={unit}>
      <header>
        <strong>{row.title}</strong>
        <small>{chosen ? `${chosen.label} · ${format(chosen.value)} ${unit}` : unit}</small>
      </header>
      <div className="plot">
        <div
          className="series"
          style={
            { '--count': data.length, minWidth: data.length * (p.mark ? 90 : 54) } as CSSProperties
          }
        >
          <svg aria-hidden="true" viewBox="0 0 100 168" preserveAspectRatio="none">
            <line
              x1="0"
              x2="100"
              y1={y(0)}
              y2={y(0)}
              vectorEffect="non-scaling-stroke"
              stroke="currentColor"
              opacity=".2"
            />
            {line && (
              <polyline
                points={points}
                vectorEffect="non-scaling-stroke"
                stroke="currentColor"
                strokeWidth="2"
                fill="none"
                strokeLinejoin="round"
              />
            )}
          </svg>
          {data.map((item, i) => {
            const value = format(item.value);
            const label = `${item.label} · ${value} ${unit}`;
            return (
              <button
                type="button"
                key={`${item.label}-${i}`}
                title={label}
                aria-label={label}
                aria-pressed={trial.point === i}
                onClick={() => update({ point: trial.point === i ? null : i })}
              >
                <span className="track">
                  <i
                    className={line ? 'dot' : undefined}
                    style={
                      line
                        ? { top: y(item.value) }
                        : {
                            top: Math.min(y(0), y(item.value)),
                            height: Math.max(1, Math.abs(y(item.value) - y(0))),
                          }
                    }
                  />
                  {(p.mark || trial.point === i) && (
                    <b style={{ top: y(item.value) + (item.value < 0 ? 6 : -23) }}>{value}</b>
                  )}
                </span>
                {item.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
export function VisualFrame(props: Props & { onEscape: () => void; onInteract: () => void }) {
  const [body, setBody] = useState<HTMLElement>();
  // Detaching a cached conversation discards its iframe document. The initial
  // same-origin blank document is already available at ref attachment, before
  // paint. Seed it with the same fixed policy and styles as the offline copy.
  const attach = useCallback((frame: HTMLIFrameElement | null) => {
    if (!frame) return;
    const doc = frame.contentDocument;
    if (doc?.URL !== 'about:blank' || !doc.body) throw Error('visual_frame_unavailable');
    const template = new DOMParser().parseFromString(frameDocument, 'text/html');
    doc.documentElement.lang = template.documentElement.lang;
    doc.head.replaceChildren(
      ...Array.from(template.head.children, (el) => doc.importNode(el, true)),
    );
    setBody(doc.body);
  }, []);
  const { onInteract, onEscape } = props;
  useLayoutEffect(() => {
    if (!body) return;
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        onEscape();
      }
    }
    body.addEventListener('pointerdown', onInteract, true);
    body.addEventListener('keydown', key);
    return () => {
      body.removeEventListener('pointerdown', onInteract, true);
      body.removeEventListener('keydown', key);
    };
  }, [body, onInteract, onEscape]);
  useLayoutEffect(() => {
    if (!body) return;
    const sync = () => {
      body.toggleAttribute('data-dark', document.documentElement.dataset.theme === 'dark');
      // CSS custom properties do not cross the frame boundary. Keep only the
      // client's scrollbar tokens here, with local defaults for offline export.
      const host = body.ownerDocument.defaultView?.frameElement;
      if (!host) return;
      const theme = getComputedStyle(host);
      for (const key of ['--ui-scrollbar-width', '--scrollbar-thumb', '--scrollbar-thumb-hover']) {
        body.ownerDocument.documentElement.style.setProperty(key, theme.getPropertyValue(key));
      }
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, [body]);
  const { row } = props;
  return (
    <>
      <iframe
        title={`${row.title} · 第 ${row.version} 稿`}
        className="kv-frame"
        ref={attach}
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
      />
      {body &&
        createPortal(
          <div key={row.id} style={{ height: '100%' }}>
            {row.template === 'composer' ? (
              <Composer {...props} />
            ) : row.template === 'sidebar' ? (
              <Sidebar {...props} />
            ) : (
              <Chart {...props} />
            )}
          </div>,
          body,
        )}
    </>
  );
}

// Render a clean copy instead of cloning the live iframe. Trial text, attachment choices,
// local searches and host event handlers must never be serialized into a download.
export function standaloneVisual(row: VisualRevision, params: VisualParams, point: number | null) {
  const doc = new DOMParser().parseFromString(frameDocument, 'text/html');
  // In the client the toolbar and preview share a single canvas outside the iframe.
  doc.documentElement.setAttribute('data-standalone', '');
  doc.body.toggleAttribute('data-dark', document.documentElement.dataset.theme === 'dark');
  const container = document.createElement('div');
  const root = createRoot(container);
  const Preview =
    row.template === 'composer' ? Composer : row.template === 'sidebar' ? Sidebar : Chart;
  try {
    flushSync(() =>
      root.render(<Preview row={row} params={params} trial={{ point }} update={() => {}} />),
    );
    if (!container.firstElementChild) throw Error('preview_not_ready');
    const preview = container.firstElementChild;
    // The model choice is set by the component as a property, not markup.
    for (const select of preview.querySelectorAll('select'))
      select.selectedOptions[0]?.setAttribute('selected', '');
    doc.body.append(doc.importNode(preview, true));
  } finally {
    root.unmount();
  }
  return doc;
}

export async function exportVisual(
  row: VisualRevision,
  params: VisualParams,
  point: number | null,
) {
  return exportPreview(row, standaloneVisual(row, params, point));
}

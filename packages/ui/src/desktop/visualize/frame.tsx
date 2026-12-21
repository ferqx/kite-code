import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowUp02Icon,
  Cancel01Icon,
  File01Icon,
  Image02Icon,
  Search01Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { VisualParams, VisualRevision } from '@kite-ai/client/visualize';
import { PushPinSimpleIcon } from '@phosphor-icons/react';
import { type CSSProperties, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { currentLanguage, displayText, useLanguage, useTranslation } from '../i18n';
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
  items?: number[];
  point?: number | null;
};
type Props = {
  row: VisualRevision;
  params: VisualParams;
  trial: VisualTrial;
  update: (change: VisualTrial) => void;
};
const samples = () => [
  displayText('content', 'referencePng'),
  displayText('content', 'productBriefPdf'),
  displayText('content', 'interviewTxt'),
];
function Composer({ params: p, trial, update }: Props) {
  const localize = useTranslation('content');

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
        aria-label={localize('selectModel')}
        value={trial.model ?? localize('kiteBalanced')}
        onChange={(e) => update({ model: e.target.value })}
      >
        {[localize('kiteFast'), localize('kiteBalanced'), localize('kiteDeep')].map((name) => (
          <option key={name}>{name}</option>
        ))}
      </select>
      <HugeiconsIcon icon={ArrowDown01Icon} aria-hidden="true" size={13} />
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
            aria-label={localize('removeAttachment')}
            onClick={() => update({ file: undefined })}
          >
            <HugeiconsIcon icon={File01Icon} aria-hidden="true" size={16} />
            {trial.file}
            <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" size={14} />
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
            aria-label={localize('tryComposer')}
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
            aria-label={localize('attach')}
            className="attach"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
            }}
          >
            <button
              type="button"
              className="round"
              aria-label={localize('addSampleAttachment')}
              title={localize('addSampleAttachment')}
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              <HugeiconsIcon icon={Add01Icon} aria-hidden="true" size={19} />
            </button>
            <div className="addmenu" hidden={!open}>
              {samples().map((name, i) => (
                <button
                  type="button"
                  key={name}
                  onClick={() => {
                    update({ file: name });
                    setOpen(false);
                    editor.current?.focus();
                  }}
                >
                  {i === 0 ? (
                    <HugeiconsIcon icon={Image02Icon} aria-hidden="true" />
                  ) : (
                    <HugeiconsIcon icon={File01Icon} aria-hidden="true" />
                  )}
                  {name}
                </button>
              ))}
            </div>
          </fieldset>
          {p.side === 'right' && model}
          <button
            type="button"
            className="round go"
            aria-label={localize('send')}
            title={localize('send')}
            disabled={!ready}
            onClick={send}
          >
            <HugeiconsIcon icon={ArrowUp02Icon} aria-hidden="true" size={19} strokeWidth={2} />
          </button>
        </div>
      </div>
    </div>
  );
}
const entries = [
  { id: 'adjustComposer', project: 'kite', time: 'now', date: 'today' },
  { id: 'sidebarInteractions', project: 'kite', time: '10:42', date: 'today' },
  { id: 'mobileLayoutReview', project: 'workbench', time: '09:16', date: 'today' },
  { id: 'organizeInterviews', project: 'workbench', time: 'yesterday', date: 'yesterday' },
  { id: 'sortSearchResults', project: 'kite', time: 'yesterday', date: 'yesterday' },
] as const;

function Sidebar({ params: p, trial, update }: Props) {
  const localize = useTranslation('content');
  const pins = trial.pins ?? [entries[0].id];
  const query = p.search ? (trial.query ?? '') : '';
  const items = [
    ...(trial.items ?? []).map((number) => ({
      id: 'new-' + number,
      title: localize('frameNewChat', { 0: String(number) }),
      project: 'kite' as const,
      date: 'today' as const,
      time: localize('justNow'),
    })),
    ...entries.map((row) => ({
      ...row,
      title: localize(row.id),
      time:
        row.time === 'now'
          ? localize('justNow')
          : row.time === 'yesterday'
            ? localize('yesterday')
            : row.time,
    })),
  ];
  const headings = {
    pinned: localize('pin'),
    today: localize('today'),
    yesterday: localize('yesterday'),
    workbench: localize('workbench'),
    kite: 'Kite',
    all: '',
  };
  const groups = new Map<keyof typeof headings, typeof items>();
  for (const row of items) {
    if (!row.title.toLowerCase().includes(query.trim().toLowerCase())) continue;
    const group =
      p.pin && pins.includes(row.id)
        ? 'pinned'
        : p.groupBy === 'date'
          ? row.date
          : p.groupBy === 'project'
            ? row.project
            : 'all';
    const groupItems = groups.get(group) ?? [];
    groupItems.push(row);
    groups.set(group, groupItems);
  }
  return (
    <div className="surface navigation" data-accent={p.accent}>
      <section
        className="rail"
        aria-label={localize('chatSidebar')}
        data-dense={p.density === 'compact' ? '' : undefined}
        style={{ width: Number(p.width) }}
      >
        <header>
          {localize('trajectoryDetailsChat')}
          <button
            type="button"
            title={localize('newChat')}
            aria-label={localize('newChat')}
            onClick={() => {
              const number = (trial.items?.[0] ?? 0) + 1;
              update({
                items: [number, ...(trial.items ?? [])].slice(0, 30),
                active: 'new-' + number,
                query: '',
              });
            }}
          >
            <HugeiconsIcon icon={Add01Icon} aria-hidden="true" size={18} />
          </button>
        </header>
        {p.search && (
          <label className="search">
            <HugeiconsIcon icon={Search01Icon} aria-hidden="true" size={16} />
            <input
              aria-label={localize('searchChats')}
              placeholder={localize('searchChats')}
              value={query}
              maxLength={60}
              onChange={(e) => update({ query: e.target.value })}
            />
          </label>
        )}
        {!groups.size && <div className="empty">{localize('noMatchingChats')}</div>}
        {[...groups]
          .sort(([a], [b]) => Number(b === 'pinned') - Number(a === 'pinned'))
          .map(([group, rows]) => (
            <div key={group}>
              {headings[group] && <h3>{headings[group]}</h3>}
              {rows.map(({ id, title, time }) => {
                const pinned = pins.includes(id);
                const active = id === (trial.active ?? entries[1].id);
                return (
                  <div
                    className="item"
                    data-active={active ? '' : undefined}
                    key={id}
                    style={{ borderRadius: Number(p.radius) }}
                  >
                    <button
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => update({ active: id })}
                    >
                      {title}
                    </button>
                    {p.times && <time>{time}</time>}
                    {p.pin && (
                      <button
                        type="button"
                        className="pin"
                        aria-label={(pinned ? localize('unpin') : localize('pin')) + title}
                        title={pinned ? localize('unpin') : localize('pin')}
                        aria-pressed={pinned}
                        onClick={() =>
                          update({
                            pins: pinned ? pins.filter((v) => v !== id) : [id, ...pins],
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
  const format = (value: number) =>
    value.toLocaleString(currentLanguage(), { maximumSignificantDigits: 10 });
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
  const localize = useTranslation('content');

  const language = useLanguage();
  const [body, setBody] = useState<HTMLElement>();
  // Detaching a cached conversation discards its iframe document. The initial
  // same-origin blank document is already available at ref attachment, before
  // paint. Seed it with the same fixed policy and styles as the offline copy.
  const attach = useCallback((frame: HTMLIFrameElement | null) => {
    if (!frame) return;
    const doc = frame.contentDocument;
    if (doc?.URL !== 'about:blank' || !doc.body) throw Error('visual_frame_unavailable');
    const template = new DOMParser().parseFromString(frameDocument, 'text/html');
    doc.documentElement.lang = currentLanguage();
    doc.head.replaceChildren(
      ...Array.from(template.head.children, (el) => doc.importNode(el, true)),
    );
    setBody(doc.body);
  }, []);
  useLayoutEffect(() => {
    if (body) body.ownerDocument.documentElement.lang = language;
  }, [body, language]);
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
        title={localize('draftTitle', { 0: String(row.title), 1: String(row.version) })}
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
  doc.documentElement.lang = currentLanguage();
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

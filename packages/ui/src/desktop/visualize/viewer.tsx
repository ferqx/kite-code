import {
  ArrowDown01Icon,
  ArrowExpand01Icon,
  ArrowShrink01Icon,
  ArrowUp01Icon,
  Cancel01Icon,
  LayoutTwoColumnIcon,
  SlidersHorizontalIcon,
} from '@hugeicons/core-free-icons';
import {
  type VisualParams,
  type VisualRevision,
  validVisualParams,
} from '@kite-ai/client/visualize';
import {
  Component,
  type CSSProperties,
  type PointerEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from '../i18n';

import { Inspector, Mode, modeField, Tool, Versions } from './controls';
import { ExportMenu, type VisualImageWriter } from './export-menu';
import { VisualFrame, type VisualTrial } from './frame';

type Side = 'left' | 'right';
type Snapshot = { params: VisualParams; trial: VisualTrial };
export type VisualViewerState = {
  right: string;
  left?: string;
  collapsed?: boolean;
  split: number;
  snapshots: Record<string, Snapshot>;
};
type Popup = { side: Side; kind: 'history' | 'download' };
type ViewerProps = {
  current: VisualRevision;
  rows: readonly VisualRevision[];
  memory?: Map<string, VisualViewerState>;
  writeImage?: VisualImageWriter;
};
// A failed optional preview must leave the original Tool message usable.
export class VisualViewer extends Component<ViewerProps, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? null : <ViewerContents {...this.props} />;
  }
}

function ViewerContents({ current, rows, memory, writeImage }: ViewerProps) {
  const localize = useTranslation('content');

  const [state, setState] = useState<VisualViewerState>(
    () => memory?.get(current.id) ?? { right: current.id, split: 50, snapshots: {} },
  );
  const [expanded, expand] = useState(false);
  const [popup, open] = useState<Popup>();
  const [inspector, inspect] = useState<{ side: Side; anchor: HTMLButtonElement }>();
  const [error, fail] = useState('');
  const [dragging, setDragging] = useState(false);
  const [stacked, stack] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const panes = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; box: DOMRect; stacked: boolean } | undefined>(undefined);
  const scroll = useRef<{ element: HTMLElement; top: number } | undefined>(undefined);
  const item = (id?: string | null) => (id ? rows.find((row) => row.id === id) : undefined);
  const right = item(state.right) ?? current;
  const left = item(state.left);
  const compare = !!left;
  const change = (diff: Partial<VisualViewerState>) => setState((s) => ({ ...s, ...diff }));
  const snapshot = (side: Side, row: VisualRevision) =>
    state.snapshots[side + row.id] ?? { params: row.params, trial: {} };
  const save = (side: Side, row: VisualRevision, value: Snapshot) =>
    setState((s) => ({ ...s, snapshots: { ...s.snapshots, [side + row.id]: value } }));
  useLayoutEffect(() => {
    memory?.set(current.id, state);
  }, [memory, current.id, state]);

  // Promote this exact subtree. Its trial inputs, browsing position and iframe documents survive.
  useLayoutEffect(() => {
    const el = dialog.current!,
      slot = el.parentElement!;
    const viewport = slot.closest<HTMLElement>('.conversation-viewport');
    if (expanded) {
      if (el.matches(':modal')) return;
      if (viewport) scroll.current = { element: viewport, top: viewport.scrollTop };
      slot.style.height = `${slot.getBoundingClientRect().height}px`;
      el.removeAttribute('open');
      el.showModal();
      el.querySelector<HTMLElement>('.kv-expand button')?.focus({ preventScroll: true });
    } else {
      const modal = el.matches(':modal');
      if (modal) el.close();
      if (!el.open) el.open = true;
      slot.style.removeProperty('height');
      if (modal) {
        el.querySelector<HTMLElement>('.kv-expand button')?.focus({ preventScroll: true });
        const saved = scroll.current;
        if (saved) saved.element.scrollTop = saved.top;
        scroll.current = undefined;
      }
    }
  }, [expanded]);
  useLayoutEffect(() => {
    const area = panes.current;
    if (!area) return;
    const update = () => stack(area.clientWidth < 560);
    const observer = new ResizeObserver(update);
    update();
    observer.observe(area);
    return () => observer.disconnect();
  }, []);
  function toggleCompare() {
    const alternative =
      item(right.parentId) ??
      rows
        .filter((r) => r.id !== right.id && r.objectId === right.objectId)
        .sort((a, b) => b.version - a.version)[0] ??
      rows.find((r) => r.id !== right.id);
    open(undefined);
    if (compare && inspector?.side === 'left') inspect(undefined);
    fail('');
    change({ left: compare ? undefined : alternative?.id, collapsed: false });
  }
  const onEscape = () => {
    if (popup) open(undefined);
    else if (inspector) {
      inspect(undefined);
      inspector.anchor.focus({ preventScroll: true });
    } else if (expanded) expand(false);
    else if (compare) toggleCompare();
  };
  function updateSplit(value: number) {
    const rect = panes.current!.getBoundingClientRect();
    const minimum = Math.min(
      45,
      Math.max(15, (100 * (stacked ? 172 : 222)) / Math.max(1, stacked ? rect.height : rect.width)),
    );
    change({ split: Math.round(Math.max(minimum, Math.min(100 - minimum, value)) * 10) / 10 });
  }
  function startDrag(e: PointerEvent<HTMLHRElement>) {
    if (e.button !== 0 || !panes.current) return;
    e.preventDefault();
    drag.current = { pointer: e.pointerId, box: panes.current.getBoundingClientRect(), stacked };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  }
  function move(e: PointerEvent<HTMLHRElement>) {
    const active = drag.current;
    if (!active || active.pointer !== e.pointerId) return;
    const b = active.box;
    updateSplit(
      100 * (active.stacked ? (e.clientY - b.top) / b.height : (e.clientX - b.left) / b.width),
    );
  }
  function panel(row: VisualRevision, side: Side) {
    const { params, trial } = snapshot(side, row);
    const prefix = compare ? (side === 'left' ? localize('left') : localize('right')) : '';
    const patch = (diff: VisualParams) =>
      save(side, row, { params: { ...params, ...diff }, trial });
    const valid = validVisualParams(row.template, params);
    const opened = popup?.side === side ? popup.kind : undefined;
    return (
      <section className="kv-pane" key={side} data-side={side} aria-label={prefix + row.title}>
        <div className="kv-bar">
          <Versions
            row={row}
            rows={rows}
            side={prefix}
            choose={(version) => {
              fail('');
              change({ [side]: version.id, collapsed: false });
            }}
            open={opened === 'history'}
            container={expanded ? dialog.current : undefined}
            toggle={(active) => open(active ? { side, kind: 'history' } : undefined)}
          />
          {!state.collapsed && <Mode field={modeField(row)} params={params} patch={patch} />}
          <div className="kv-actions">
            {!state.collapsed && (
              <div className="kv-anchor">
                <Tool
                  label={localize('adjustParameters', { 0: String(prefix) })}
                  icon={SlidersHorizontalIcon}
                  active={inspector?.side === side}
                  onClick={(event) => {
                    open(undefined);
                    inspect(
                      inspector?.side === side ? undefined : { side, anchor: event.currentTarget },
                    );
                  }}
                />
                {inspector?.side === side && (
                  <Inspector
                    row={row}
                    anchor={inspector.anchor}
                    expanded={expanded}
                    params={params}
                    patch={patch}
                    reset={() =>
                      save(side, row, { params: row.params, trial: { ...trial, point: null } })
                    }
                    close={() => inspect(undefined)}
                  />
                )}
              </div>
            )}
            {!compare && rows.length > 1 && (
              <Tool
                label={localize('compareVersions')}
                icon={LayoutTwoColumnIcon}
                onClick={toggleCompare}
              />
            )}
            {!state.collapsed && (
              <ExportMenu
                key={row.id}
                row={row}
                params={params}
                point={trial.point ?? null}
                label={localize('exportDesign', { 0: String(prefix) })}
                open={opened === 'download'}
                toggle={(active) => open(active ? { side, kind: 'download' } : undefined)}
                container={expanded ? dialog.current : undefined}
                disabled={!valid}
                writeImage={writeImage}
                fail={fail}
              />
            )}
            {!compare && windowTools()}
          </div>
        </div>
        <div className="kv-preview" hidden={state.collapsed}>
          <VisualFrame
            row={row}
            params={params}
            trial={trial}
            update={(diff) => save(side, row, { params, trial: { ...trial, ...diff } })}
            onEscape={onEscape}
            onInteract={() => open(undefined)}
          />
        </div>
      </section>
    );
  }
  function windowTools() {
    return (
      <>
        <span className="kv-expand">
          <Tool
            label={expanded ? localize('exitZoom') : localize('enlargePreview')}
            icon={expanded ? ArrowShrink01Icon : ArrowExpand01Icon}
            onClick={() => {
              open(undefined);
              change({ collapsed: false });
              expand(!expanded);
            }}
          />
        </span>
        {!expanded && !compare && (
          <Tool
            label={state.collapsed ? localize('expandPreview') : localize('collapsePreview')}
            icon={state.collapsed ? ArrowDown01Icon : ArrowUp01Icon}
            onClick={() => {
              open(undefined);
              inspect(undefined);
              change({ collapsed: !state.collapsed });
            }}
          />
        )}
      </>
    );
  }
  return (
    <div className="kv-slot">
      <dialog
        ref={dialog}
        aria-label={localize('visualDesign')}
        className="kv-viewer"
        data-expanded={expanded || undefined}
        onCancel={(e) => {
          e.preventDefault();
          onEscape();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            onEscape();
          }
        }}
      >
        <div
          className="kv-canvas"
          data-chart={left?.template === 'chart' || right.template === 'chart' || undefined}
        >
          {compare && (
            <div className="kv-compare">
              <strong>{localize('compareVersions')}</strong>
              <div className="kv-actions">
                {windowTools()}
                <Tool
                  label={localize('endComparison')}
                  icon={Cancel01Icon}
                  onClick={toggleCompare}
                />
              </div>
            </div>
          )}
          <div
            className="kv-panes"
            ref={panes}
            data-pair={compare || undefined}
            data-stacked={stacked || undefined}
            data-dragging={dragging || undefined}
            data-tall={left?.template === 'sidebar' || right.template === 'sidebar' || undefined}
            data-collapsed={state.collapsed || undefined}
            style={{ '--split': `${state.split}%` } as CSSProperties}
          >
            {left && panel(left, 'left')}
            {left && (
              <hr
                className="kv-split"
                tabIndex={0}
                aria-label={localize('resizeComparison')}
                aria-orientation={stacked ? 'horizontal' : 'vertical'}
                aria-valuemin={15}
                aria-valuemax={85}
                aria-valuenow={Math.round(state.split)}
                onDoubleClick={() => updateSplit(50)}
                onKeyDown={(e) => {
                  const values: Record<string, number> = {
                    Home: 0,
                    End: 100,
                    ArrowLeft: state.split - 5,
                    ArrowRight: state.split + 5,
                    ArrowUp: state.split - 5,
                    ArrowDown: state.split + 5,
                  };
                  if (Object.hasOwn(values, e.key)) {
                    e.preventDefault();
                    updateSplit(values[e.key]!);
                  }
                }}
                onPointerDown={startDrag}
                onPointerMove={move}
                onLostPointerCapture={() => {
                  drag.current = undefined;
                  setDragging(false);
                }}
              />
            )}
            {panel(right, 'right')}
          </div>
        </div>
        {error && (
          <div role="alert" className="kv-error">
            {error}
          </div>
        )}
      </dialog>
    </div>
  );
}

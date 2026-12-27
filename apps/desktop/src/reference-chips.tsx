import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { BrowserAnnotationDrafts } from './browser-annotation-drafts';
import type { ContentReference } from './content-references';
import { type OutputDraftFile, officeSelectionLabel } from './output-files-bridge';
import { ReferenceLabel } from './reference-label';
import { placeReferenceMark, placeReferencePanel, type ReferenceMark } from './reference-layout';
import {
  captureQuote,
  type QuoteSource,
  quoteHighlightRanges,
  resolveQuote,
} from './reference-selection';
import './reference-chips.css';

type ReferenceAnchor = DOMRect & { preview?: HTMLElement; tracking?: boolean; hidden?: boolean };
type Popup = {
  rect: ReferenceAnchor;
  item: ContentReference;
  stage: 'offer' | 'edit' | 'unavailable';
  existing: boolean;
};
export function ReferenceChips({
  owner,
  scope,
  files,
  removeFile,
  attachmentIds,
  unavailable,
  disabled,
  onLocate,
}: {
  owner: BrowserAnnotationDrafts;
  scope: string;
  files: readonly OutputDraftFile[];
  removeFile: (id: string) => void;
  attachmentIds?: readonly string[];
  disabled?: boolean;
  unavailable?: ReadonlySet<string>;
  onLocate?: (item: ContentReference) => void;
}) {
  const t = useTranslation('activity');
  const refs = owner.visibleReferences(scope);
  const [popup, show] = useState<Popup>();
  const [error, setError] = useState('');
  const [marks, setMarks] = useState<ReferenceMark[]>([]);
  const root = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const active = useRef(popup);
  active.current = popup;
  const locked = disabled || owner.blocked(scope);
  const view = useCallback(
    () =>
      root.current?.closest('.client-main-panel')?.querySelector('.conversation-viewport') ??
      document.querySelector('.conversation-viewport'),
    [],
  );
  const fileName = (s: ContentReference['source']) =>
    s.kind === 'local'
      ? s.name
      : s.kind === 'output'
        ? files.find((f) => f.id === s.fileId)?.name
        : undefined;
  const name = ({ source: s }: ContentReference) =>
    s.kind === 'message'
      ? s.quote
      : (s.kind === 'output' && unavailable?.has(s.fileId)
          ? t('referenceUnavailable') + ' · '
          : '') + officeSelectionLabel(s.selection);
  const focusPrompt = () =>
    root.current
      ?.closest('form')
      ?.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')
      ?.focus({ preventScroll: true });
  const edit = useCallback(
    (item: ContentReference, rect: ReferenceAnchor) => {
      if (rect.tracking) {
        show((previous) =>
          previous?.stage === 'edit' &&
          previous.item.id === item.id &&
          previous.rect.preview === rect.preview
            ? { ...previous, rect }
            : previous,
        );
        return;
      }
      if ((active.current?.stage === 'edit' && !panel.current?.hidden) || locked) return;
      setError('');
      show({ item, rect, stage: 'edit', existing: true });
    },
    [locked],
  );
  useLayoutEffect(
    () =>
      owner.registerEditor(scope, (id, anchor) => {
        const item = owner.references(scope).find((r) => r.id === id);
        if (item) edit(item, anchor);
      }),
    [owner, scope, edit],
  );
  useLayoutEffect(() => {
    if (locked) {
      show(undefined);
      return;
    }
    const container = view();
    container?.setAttribute('data-message-references', '');
    const readSelection = (tripleClick: boolean) => {
      const viewport = view();
      const selection = document.getSelection();
      if (!viewport || !selection) return;
      const captured = captureQuote(viewport, selection);
      if (tripleClick && captured) {
        // Chromium can end the final paragraph beyond the prompt, painting
        // even its placeholder. Use the verified message endpoint for copying too.
        const live = selection.getRangeAt(0);
        if (!viewport.contains(live.endContainer))
          live.setEnd(captured.range.endContainer, captured.range.endOffset);
      }
      return captured;
    };
    const select = (tripleClick = false) => {
      if (
        active.current?.stage === 'edit' &&
        (!panel.current?.hidden || window.getSelection()?.isCollapsed)
      )
        return;
      const captured = readSelection(tripleClick);
      if (!captured) {
        show(undefined);
        return;
      }
      const { source, range } = captured;
      const existing = owner
        .references(scope)
        .find(
          (r) =>
            r.source.kind === 'message' &&
            r.source.messageId === source.messageId &&
            r.source.start === source.start &&
            r.source.end === source.end,
        );
      show({
        stage: 'offer',
        existing: !!existing,
        item: existing ?? {
          id: crypto.randomUUID(),
          comment: '',
          source,
          ...(attachmentIds ? { after: attachmentIds } : {}),
        },
        rect: range.getBoundingClientRect(),
      });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && active.current) {
        e.stopPropagation();
        show(undefined);
      }
      if (e.shiftKey && e.key.startsWith('Arrow')) select();
    };
    let tripleFrame = 0;
    const beginSelection = (e: MouseEvent) => {
      cancelAnimationFrame(tripleFrame);
      const target = e.target;
      if (!(target instanceof Element) || panel.current?.contains(target)) return;
      if (active.current?.stage === 'offer') show(undefined);
      if (e.button !== 0 || e.shiftKey || !container?.contains(target)) return;
      if (e.detail === 3) {
        // The user may hold the third press for several frames before mouseup.
        tripleFrame = requestAnimationFrame(() => readSelection(true));
        return;
      }
      // The non-selectable gaps between messages leave the old range intact.
      const selection = document.getSelection();
      if (
        selection &&
        !selection.isCollapsed &&
        container.contains(selection.anchorNode) &&
        getComputedStyle(target).userSelect === 'none'
      )
        selection.removeAllRanges();
    };
    const mouse = (e: MouseEvent) => {
      cancelAnimationFrame(tripleFrame);
      if (e.button === 0 && !panel.current?.contains(e.target as Node)) select(e.detail === 3);
    };
    const keyboard = (e: KeyboardEvent) => {
      if (
        e.key === 'Tab' &&
        active.current?.stage === 'offer' &&
        !panel.current?.contains(e.target as Node)
      ) {
        e.preventDefault();
        panel.current?.querySelector('button')?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', keyboard, true);
    document.addEventListener('mousedown', beginSelection, true);
    document.addEventListener('mouseup', mouse);
    document.addEventListener('keyup', onKey, true);
    return () => {
      cancelAnimationFrame(tripleFrame);
      container?.removeAttribute('data-message-references');
      document.removeEventListener('keydown', keyboard, true);
      document.removeEventListener('mousedown', beginSelection, true);
      document.removeEventListener('mouseup', mouse);
      document.removeEventListener('keyup', onKey, true);
    };
  }, [owner, scope, locked, view, attachmentIds]);
  const stage = popup?.stage;
  const draft = popup?.stage === 'edit' && !popup.existing ? popup.item.source : undefined;
  const adjustPanel = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    const viewport = view();
    if (!viewport) return;
    if (!refs.length && !stage) {
      setMarks((old) => (old.length ? [] : old));
      return;
    }
    let frame = 0;
    let ranges: Range[] = [];
    let painted: Range[] | undefined;
    const syncSelection = () => {
      const selection = document.getSelection();
      if (
        stage === 'offer' &&
        selection?.isCollapsed &&
        panel.current &&
        !panel.current.contains(document.activeElement)
      ) {
        panel.current.hidden = true;
        show(undefined);
      }
      if (typeof Highlight === 'undefined') return;
      const visible = quoteHighlightRanges(ranges, selection);
      if (visible === painted) return;
      painted = visible;
      if (visible.length) CSS.highlights.set('kite-quotation', new Highlight(...visible));
      else CSS.highlights.delete('kite-quotation');
    };
    // Chromium can move the selection during a drag or collapse it after
    // mouseup before it delivers selectionchange. Check again before paint.
    let settle = 0;
    const beforePaint = (event?: MouseEvent) => {
      if (event && (!(event.buttons & 1) || !ranges.length)) return;
      cancelAnimationFrame(settle);
      settle = requestAnimationFrame(syncSelection);
    };
    const paint = () => {
      frame = 0;
      const box = viewport.getBoundingClientRect();
      ranges = [];
      const points: typeof marks = [];
      const locate = (s: QuoteSource) => {
        const range = resolveQuote(viewport, s);
        if (range) ranges.push(range);
        return range;
      };
      refs.forEach((r, i) => {
        if (r.source.kind !== 'message') return;
        const range = locate(r.source);
        if (range) placeReferenceMark(range, box, points, i);
      });
      if (draft?.kind === 'message') locate(draft);
      syncSelection();
      adjustPanel.current();
      setMarks((old) => (JSON.stringify(old) === JSON.stringify(points) ? old : points));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(viewport, { childList: true, subtree: true, characterData: true });
    // The composer can resize the viewport and move the text as the first
    // reference chip appears. Keep its badge on the same line in that paint.
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      flushSync(paint);
    });
    resize.observe(viewport);
    const scroll = () => {
      if (active.current?.stage === 'offer') show(undefined);
      schedule();
    };
    document.addEventListener('scroll', scroll, true);
    document.addEventListener('selectionchange', syncSelection);
    document.addEventListener('mousedown', beforePaint);
    document.addEventListener('mousemove', beforePaint);
    window.addEventListener('resize', schedule);
    paint();
    if (stage) beforePaint();
    return () => {
      cancelAnimationFrame(settle);
      cancelAnimationFrame(frame);
      resize.disconnect();
      observer.disconnect();
      document.removeEventListener('scroll', scroll, true);
      document.removeEventListener('selectionchange', syncSelection);
      document.removeEventListener('mousedown', beforePaint);
      document.removeEventListener('mousemove', beforePaint);
      window.removeEventListener('resize', schedule);
      globalThis.CSS?.highlights?.delete('kite-quotation');
    };
  }, [refs, stage, draft, view]);
  const rect = popup?.rect;
  useLayoutEffect(() => {
    if (!rect || !panel.current) return;
    const element = panel.current;
    const viewport = view();
    const adjust = () => {
      const current = active.current;
      if (!current) return;
      const message = current.item.source.kind === 'message';
      const bounds =
        (message ? viewport : rect.preview)?.getBoundingClientRect() ??
        new DOMRect(0, 0, innerWidth, innerHeight);
      if (stage === 'offer') element.hidden = false;
      if (rect.preview) {
        element.hidden =
          !!rect.hidden || !rect.preview.isConnected || !bounds.width || !bounds.height;
        if (element.hidden) return;
      }
      let anchor = rect;
      if (stage === 'edit' && viewport && current.item.source.kind === 'message') {
        const badge = current.existing
          ? document.getElementById('kite-ref-' + current.item.id)
          : null;
        const ranges = resolveQuote(viewport, current.item.source)?.getClientRects();
        const visible = Array.from(ranges ?? []).find(
          (r) => r.width && r.bottom > bounds.top && r.top < bounds.bottom,
        );
        // Keep unfinished input when scrolling away. Restore it at the live
        // text or badge when the source comes back into view.
        element.hidden = !visible;
        if (!visible) return;
        anchor = badge?.getBoundingClientRect() ?? visible;
      }
      placeReferencePanel(element, anchor, bounds, stage === 'edit' && current.existing);
    };
    adjustPanel.current = adjust;
    adjust();
    if (stage === 'edit' && !rect.tracking)
      element.querySelector('textarea')?.focus({ preventScroll: true });
    const observer = new ResizeObserver(adjust);
    observer.observe(element);
    if (viewport) observer.observe(viewport);
    if (rect.preview) observer.observe(rect.preview);
    window.addEventListener('resize', adjust);
    return () => {
      adjustPanel.current = () => {};
      observer.disconnect();
      window.removeEventListener('resize', adjust);
    };
  }, [rect, stage, view]);
  useLayoutEffect(() => {
    if (marks.length) adjustPanel.current();
  }, [marks]);
  function save() {
    if (!popup || locked) return;
    const item = popup.item.comment.trim() ? popup.item : { ...popup.item, comment: '' };
    // The selection already captured the text. A virtualized message can
    // unmount while the comment editor is open without invalidating it.
    try {
      const next = popup.existing
        ? refs.map((r) => (r.id === item.id ? item : r))
        : [...refs, item];
      owner.replaceReferences(scope, next);
      window.getSelection()?.removeAllRanges();
      show(undefined);
      focusPrompt();
    } catch {
      setError(t('referenceInvalid'));
    }
  }
  function remove(item: ContentReference) {
    const remaining = refs.filter((r) => r.id !== item.id);
    owner.replaceReferences(scope, remaining);
    const s = item.source;
    if (
      s.kind === 'output' &&
      !remaining.some((r) => r.source.kind === 'output' && r.source.fileId === s.fileId)
    )
      removeFile(s.fileId);
    if (popup?.item.id === item.id) show(undefined);
    focusPrompt();
  }
  function locate(item: ContentReference, button: HTMLButtonElement) {
    const source = item.source;
    show(undefined);
    const missing = () =>
      show({ item, existing: true, stage: 'unavailable', rect: button.getBoundingClientRect() });
    if (source.kind !== 'message') {
      if (!onLocate || (source.kind === 'output' && unavailable?.has(source.fileId)))
        return missing();
      onLocate(item);
      return;
    }
    const viewport = view(),
      range = viewport && resolveQuote(viewport, source);
    if (!viewport || !range) return missing();
    const target = range.getClientRects()[0] ?? range.getBoundingClientRect();
    viewport.scrollBy({
      top: target.top - viewport.getBoundingClientRect().top - viewport.clientHeight / 3,
      behavior: 'instant',
    });
    requestAnimationFrame(() => {
      const badge = root.current?.ownerDocument.getElementById('kite-ref-' + item.id);
      badge?.focus({ preventScroll: true });
    });
  }
  return (
    <>
      <span hidden ref={root} />
      {refs.map((item, i) => (
        <div className="kite-ref-item" key={item.id} style={{ order: i * 2 + 1 }}>
          <button
            type="button"
            title={fileName(item.source) ?? t('referenceLocate')}
            aria-label={
              fileName(item.source)
                ? [i + 1, fileName(item.source), name(item)].join(' ')
                : undefined
            }
            className="kite-ref-chip"
            disabled={locked}
            onClick={(e) => locate(item, e.currentTarget)}
          >
            <ReferenceLabel number={i + 1} label={name(item)} />
          </button>
          <button
            type="button"
            className="kite-ref-dismiss"
            disabled={locked}
            title={t('referenceRemove')}
            aria-label={`${t('referenceRemove')} ${i + 1}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => remove(item)}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="m4 4 8 8m0-8-8 8" />
            </svg>
          </button>
        </div>
      ))}
      {typeof document !== 'undefined' &&
        createPortal(
          <>
            {marks.map(
              ({ x, y, i, width }) =>
                refs[i] && (
                  <button
                    className="kite-ref-mark"
                    id={'kite-ref-' + refs[i]!.id}
                    key={refs[i]!.id}
                    style={{ left: x, top: y, width }}
                    type="button"
                    disabled={locked}
                    onClick={(e) => edit(refs[i]!, e.currentTarget.getBoundingClientRect())}
                  >
                    {i + 1}
                  </button>
                ),
            )}
            {popup && (
              <div
                ref={panel}
                className="kite-ref-popup"
                role="dialog"
                onKeyDown={(e) => e.stopPropagation()}
              >
                {popup.stage === 'offer' ? (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setError('');
                      window.getSelection()?.removeAllRanges();
                      show({ ...popup, stage: 'edit' });
                    }}
                  >
                    {t('referenceAdd')}
                  </button>
                ) : (
                  <>
                    <div className="kite-ref-row">
                      {popup.stage === 'unavailable' ? (
                        <div role="alert">{t('referenceUnavailable')}</div>
                      ) : (
                        <textarea
                          rows={1}
                          placeholder={t('referenceComment')}
                          aria-label={t('referenceComment')}
                          value={popup.item.comment}
                          onFocus={(e) => {
                            e.target.style.height = `${Math.min(110, e.target.scrollHeight)}px`;
                          }}
                          onChange={(e) => {
                            e.target.style.height = 'auto';
                            e.target.style.height = `${Math.min(110, e.target.scrollHeight)}px`;
                            show({ ...popup, item: { ...popup.item, comment: e.target.value } });
                          }}
                          onKeyDown={(e) => {
                            if (
                              !e.nativeEvent.isComposing &&
                              e.keyCode !== 229 &&
                              e.key === 'Enter' &&
                              !e.shiftKey
                            ) {
                              e.preventDefault();
                              if (!e.repeat) save();
                            }
                          }}
                        />
                      )}
                      <div className="kite-ref-actions">
                        {popup.existing && (
                          <button
                            type="button"
                            className="kite-ref-remove"
                            onClick={() => remove(popup.item)}
                            title={t('referenceRemove')}
                            aria-label={t('referenceRemove')}
                          >
                            <svg
                              width="18"
                              height="18"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M3 6h18M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7" />
                            </svg>
                          </button>
                        )}
                        <button
                          type="button"
                          className="kite-ref-cancel"
                          onClick={() => show(undefined)}
                        >
                          {t('referenceCancel')}
                        </button>
                        {popup.stage === 'edit' && (
                          <button type="button" className="kite-ref-save" onClick={save}>
                            {t('referenceSave')}
                          </button>
                        )}
                      </div>
                    </div>
                    {popup.stage === 'edit' && error && <div role="alert">{error}</div>}
                  </>
                )}
              </div>
            )}
          </>,
          document.body,
        )}
    </>
  );
}

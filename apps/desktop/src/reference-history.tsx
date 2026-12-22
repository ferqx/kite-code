import { Popover, PopoverContent, PopoverTrigger } from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useRef, useState } from 'react';
import { ReferenceLabel } from './reference-label';
export function referenceCopyText(text: string, span?: readonly [number, number]) {
  if (!span) return undefined;
  const history = readReferenceHistory(text, span);
  if (!history) return undefined;
  return history.body.trim() ? history.body : null;
}
/** Only a range supplied by a matching submission can be rendered as a reference. */
export function readReferenceHistory(text: string, span?: readonly [number, number]) {
  if (!span || typeof DOMParser === 'undefined') return;
  const [start, end] = span;
  const xml = text.slice(start, end);
  if (
    !xml.startsWith('<reference ') ||
    !xml.endsWith('</reference>') ||
    xml.includes('<!') ||
    xml.includes('<?')
  )
    return;
  const doc = new DOMParser().parseFromString(`<items>${xml}</items>`, 'application/xml');
  if (doc.documentElement.nodeName !== 'items' || doc.querySelector('parsererror')) return;
  const items = [];
  for (const item of doc.documentElement.children) {
    if (
      item.tagName !== 'reference' ||
      [...item.children].some((n) => n.children.length || !['quote', 'comment'].includes(n.tagName))
    )
      return;
    const attr = (key: string) => item.getAttribute(key);
    const quote = item.querySelector('quote')?.textContent ?? '';
    const comment = item.querySelector('comment')?.textContent ?? '';
    const file = attr('file')?.split(/[\\/]/).pop();
    const sheet = attr('sheet');
    const range = attr('range');
    let label = quote;
    if (sheet) label = range ? `${sheet}!${range}` : displayText('activity', 'sheet', [sheet]);
    else if (attr('slide')) label = displayText('activity', 'page', [Number(attr('slide'))]);
    else if (attr('previewPage'))
      label = displayText('activity', 'previewPageText', [Number(attr('previewPage'))]);
    else if (attr('page')) {
      const selection = quote
        ? displayText('activity', 'selectedText')
        : attr('renderedRects')
          ? displayText('activity', 'selectedArea')
          : '';
      label = displayText('activity', 'pdfPage', [Number(attr('page')), selection]);
    } else if (file)
      label = attr('start')
        ? displayText('activity', 'selectedText')
        : displayText('activity', 'fileChangeRequest');
    items.push({
      label,
      file,
      quote,
      comment,
    });
  }
  if (items.length) return { body: text.slice(0, Math.max(0, start - 2)) + text.slice(end), items };
  return undefined;
}
type HistoryItem = NonNullable<ReturnType<typeof readReferenceHistory>>['items'][number];

// Keep the editable prompt separate from the comments already stored in the reference block.
export function referenceComments(items: readonly HistoryItem[]) {
  return items
    .flatMap(({ comment }, index) => {
      if (!comment.trim()) return [];
      return [items.length > 1 ? `【${index + 1}】${comment}` : comment];
    })
    .join('\n');
}

export function ReferenceHistory({ items }: { items: readonly HistoryItem[] }) {
  const t = useTranslation('activity');
  const title = t(items.length === 1 ? 'referenceCountOne' : 'referenceCount', [items.length]);
  const [mode, setMode] = useState<'hover' | 'pinned' | null>(null);
  const restoreFocus = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  function leave() {
    cancel();
    if (mode === 'hover') timer.current = window.setTimeout(() => setMode(null), 180);
  }
  return (
    <Popover
      open={!!mode}
      onOpenChange={(open) => {
        cancel();
        if (open) restoreFocus.current = true;
        setMode(open ? 'pinned' : null);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className="reference-history"
          onPointerEnter={(event) => {
            cancel();
            if (!mode && event.pointerType === 'mouse' && !event.buttons)
              timer.current = window.setTimeout(() => setMode('hover'), 250);
          }}
          onPointerLeave={leave}
          onClick={(event) => {
            if (mode === 'hover') {
              event.preventDefault();
              cancel();
              restoreFocus.current = true;
              setMode('pinned');
            }
          }}
        >
          <ReferenceLabel label={title} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        collisionPadding={8}
        className="reference-history-content"
        aria-label={title}
        onOpenAutoFocus={(event) => {
          if (mode === 'hover') event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          if (!restoreFocus.current) event.preventDefault();
          restoreFocus.current = false;
        }}
        onPointerEnter={cancel}
        onPointerLeave={leave}
      >
        {items.map(({ label, quote, file }, index) => (
          <div className="reference-history-row" key={index}>
            <span>{index + 1}.</span>
            <div>
              <div>{file ? [file, label].join(' · ') : t('referenceSelectedText')}</div>
              {quote && <div className="reference-excerpt">{quote}</div>}
            </div>
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}

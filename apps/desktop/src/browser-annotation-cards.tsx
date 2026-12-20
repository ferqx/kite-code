import { Button, Textarea, useErrorFeedback } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useState } from 'react';
import type { BrowserAnnotationDrafts, BrowserNoteDraft } from './browser-annotation-drafts';

function NoteCard({
  item,
  owner,
  scope,
}: {
  item: BrowserNoteDraft;
  owner: BrowserAnnotationDrafts;
  scope: string;
}) {
  const uiText = useTranslation('activity');
  const report = useErrorFeedback();

  const [editing, setEditing] = useState(false),
    [text, setText] = useState(item.note);
  const locked = owner.locked(scope, item.id) || item.status === 'preparing';
  function removeAnnotation() {
    if (!owner.remove(scope, item.id)) report?.(uiText('removalFailed'));
  }
  return (
    <article className="browser-note-card">
      <div className="browser-note-thumb">
        {item.frame.data ? (
          <>
            <img
              alt={uiText('historicalSnapshotOfTheSelectedElement')}
              src={`data:image/jpeg;base64,${item.frame.data}`}
            />
            <span
              className="agent-browser-region is-selected"
              style={{
                left: `${(item.element.box.x / item.frame.width) * 100}%`,
                top: `${(item.element.box.y / item.frame.height) * 100}%`,
                width: `${(item.element.box.width / item.frame.width) * 100}%`,
                height: `${(item.element.box.height / item.frame.height) * 100}%`,
              }}
            />
          </>
        ) : (
          <span>{uiText('snapshotNotRestored')}</span>
        )}
      </div>
      <div>
        <strong title={item.element.name}>
          {item.element.role} · {item.element.name || item.element.ref}
        </strong>
        <small title={item.source.url}>
          {item.source.title || item.source.url} {uiText('historicalSnapshot')}
        </small>
        {editing ? (
          <Textarea
            aria-label={uiText('editAnnotation')}
            maxLength={2000}
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
          />
        ) : (
          <p>{item.note || uiText('focusOnThisElement')}</p>
        )}
        {item.status === 'preparing' && <small role="status">{uiText('preparingSnapshot')}</small>}
        {item.error && <small role="status">{item.error}</small>}
        <div className="browser-note-actions">
          {editing ? (
            <>
              <Button
                size="xs"
                type="button"
                disabled={locked}
                onClick={() => {
                  if (owner.edit(scope, item.id, text)) setEditing(false);
                }}
              >
                {uiText('save')}
              </Button>
              <Button size="xs" type="button" onClick={() => setEditing(false)}>
                {uiText('cancel')}
              </Button>
            </>
          ) : (
            <Button
              size="xs"
              type="button"
              disabled={locked}
              onClick={() => {
                setText(item.note);
                setEditing(true);
              }}
            >
              {uiText('edit')}
            </Button>
          )}
          <Button size="xs" type="button" disabled={locked} onClick={removeAnnotation}>
            {uiText('delete')}
          </Button>
        </div>
      </div>
    </article>
  );
}
export function BrowserAnnotationCards({
  owner,
  scope,
  error,
}: {
  owner: BrowserAnnotationDrafts;
  scope: string;
  error?: string;
}) {
  const uiText = useTranslation('activity');

  const notes = owner.get(scope);
  if (!notes.length && !error) return null;
  return (
    <div className="browser-note-context">
      <details>
        <summary>⌖ {uiText('annotationCount', { count: notes.length })}</summary>
        <div className="browser-note-list">
          {notes.map((item) => (
            <NoteCard key={item.id} item={item} owner={owner} scope={scope} />
          ))}
        </div>
      </details>
      {owner.pending(scope) && (
        <p role="status">
          {owner.pending(scope) === 'unknown'
            ? uiText('originalDeliveryUnconfirmedTheAnnotationIsRetained')
            : uiText('submittingAnnotation')}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

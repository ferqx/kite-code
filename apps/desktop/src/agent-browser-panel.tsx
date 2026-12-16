import type { Json } from '@kite-ai/client';
import {
  BrowserAnnotationIcon,
  Button,
  Input,
  NativeButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SelectField,
  Spinner,
  Textarea,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  type AgentBrowserObservationOwner,
  createAgentBrowserObservationOwner,
} from './agent-browser-observation-owner';
import type { AgentBrowserAction, AgentBrowserObservation } from './agent-browser-observer';
import {
  type AgentBrowserView,
  agentBrowserErrorMessage,
  agentBrowserHit,
  agentBrowserPoint,
} from './agent-browser-view';
import { type BrowserNoteInput, browserNoteInput } from './browser-annotation-drafts';
import type { NativeExtensionScope } from './extensions-bridge';
import type { NativeBridge, NativeCallerMetadata } from './native-bridge';
import './agent-browser-panel.css';

const labels: Record<AgentBrowserView['state'], string> = {
  get starting() {
    return displayText('activity', 'starting');
  },
  get agent() {
    return displayText('activity', 'agentInControl');
  },
  get pausing() {
    return displayText('activity', 'pausingTheAgentAfterTheCurrentAction');
  },
  get human() {
    return displayText('activity', 'youHaveControl');
  },
  get closing() {
    return displayText('activity', 'closing');
  },
  get closed() {
    return displayText('activity', 'closed');
  },
  get outcome_unknown() {
    return displayText('activity', 'actionResultUnconfirmed');
  },
  get unavailable() {
    return displayText('activity', 'browserUnavailable');
  },
};

export function AgentBrowserPanel({
  bridge,
  scope,
  canRead,
  canInvoke,
  visible = true,
  submissions = [],
  onAnnotate,
  annotationOnly = false,
  expectedBrowserId,
  annotationToolbarHost,
}: {
  bridge: NativeBridge;
  scope: NativeExtensionScope;
  canRead: boolean;
  canInvoke: boolean;
  visible?: boolean;
  submissions?: readonly NativeCallerMetadata[];
  onAnnotate: (capture: BrowserNoteInput) => void;
  annotationOnly?: boolean;
  expectedBrowserId?: string;
  annotationToolbarHost?: HTMLElement | null;
}) {
  const uiText = useTranslation('activity');

  const externalTools = annotationOnly && annotationToolbarHost !== undefined;
  const [annotationToolsOpen, setAnnotationToolsOpen] = useState(false);
  const identity = JSON.stringify([scope, expectedBrowserId ?? null]);
  const annotationStarted = useRef('');
  const annotationCapture = useRef<
    { identity: string; seq?: string; pending: boolean } | undefined
  >(undefined);
  const [captureRevision, setCaptureRevision] = useState(0);
  const host = useRef<HTMLElement>(null);
  const fillNoticeId = useId();
  const elementSelectId = useId();
  const fillInputId = useId();
  const noteEditor = useRef<HTMLTextAreaElement>(null);
  const observer = useRef<AgentBrowserObservationOwner | undefined>(undefined);
  const [state, setState] = useState<AgentBrowserObservation & { scopeKey?: string }>({
    fresh: false,
    loading: true,
    available: false,
    pending: false,
  });
  const [note, setNote] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const [frozenState, setFrozenState] = useState<{ identity: string; view: AgentBrowserView }>();
  const setFrozen = (view: AgentBrowserView | undefined) =>
    setFrozenState(view ? { identity, view } : undefined);
  const frozen = frozenState?.identity === identity ? frozenState.view : undefined;
  const [hoverRef, setHoverRef] = useState('');
  const [noteRef, setNoteRef] = useState('');
  const [text, setText] = useState('');
  const [addressDraft, setAddressDraft] = useState<{
    key: string;
    value: string;
    baseUrl: string;
  }>();
  const [editingAddress, setEditingAddress] = useState(false);
  const composingAddress = useRef(false);
  const [message, setMessage] = useState<'' | Parameters<typeof uiText>[0]>('');
  const updateVisibility = useRef<((visible?: boolean) => void) | undefined>(undefined);
  const [observing, setObserving] = useState(false);
  const [decoded, setDecoded] = useState('');
  const current = useRef({ identity, visible, canInvoke, scope, submissions });
  current.current = { identity, visible, canInvoke, scope, submissions };
  useEffect(() => {
    setAnnotationToolsOpen(false);
    setMoreOpen(false);
    setNote('');
    setFrozenState(undefined);
    setHoverRef('');
    setNoteRef('');
    setText('');
    setAddressDraft(undefined);
    setEditingAddress(false);
    composingAddress.current = false;
    setMessage('');
    setDecoded('');
    annotationStarted.current = '';
    if (!canRead) {
      setObserving(false);
      setState({ fresh: false, loading: false, available: false, pending: false });
      return;
    }
    const owner = createAgentBrowserObservationOwner(
      bridge,
      current.current.scope,
      (value) => {
        if (current.current.identity === identity) setState({ ...value, scopeKey: identity });
      },
      current.current.canInvoke,
      current.current.submissions,
    );
    observer.current = owner;
    let intersects = typeof IntersectionObserver === 'undefined';
    const update = (visible = current.current.visible) => {
      const next = visible && intersects && document.visibilityState !== 'hidden';
      owner.setVisible(next);
      setObserving(next);
    };
    updateVisibility.current = update;
    const intersection =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver((entries) => {
            intersects = entries.some((entry) => entry.isIntersecting);
            update();
          });
    owner.start(false);
    update();
    if (host.current) intersection?.observe(host.current);
    const visibilityChanged = () => update();
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      document.removeEventListener('visibilitychange', visibilityChanged);
      intersection?.disconnect();
      owner.stop();
      if (observer.current === owner) {
        observer.current = undefined;
        updateVisibility.current = undefined;
      }
    };
    // Scope identity, not a fresh object each render, owns the observation.
  }, [bridge, identity, canRead]);
  useEffect(() => {
    observer.current?.setCanInvoke(canInvoke);
    // Intersection/visibility admission is rechecked by a visibility event as well.
    updateVisibility.current?.(visible);
  }, [visible, canInvoke]);
  useEffect(() => {
    if (!visible) {
      annotationStarted.current = '';
      annotationCapture.current = undefined;
      setAnnotationToolsOpen(false);
      setMoreOpen(false);
      setEditingAddress(false);
    }
  }, [visible]);
  const view =
    !expectedBrowserId || state.view?.browserId === expectedBrowserId ? state.view : undefined;
  const shown = frozen ?? view;
  const frame = shown?.frame;
  useEffect(() => {
    // Capture admission can settle without a new view; that settlement rechecks freezing.
    void captureRevision;
    // The toolbar can already have a fresh shared view before this panel is visible.
    if (!annotationOnly || !visible || !observing || annotationStarted.current === identity) return;
    if (frozen) {
      annotationStarted.current = identity;
      return;
    }
    if (
      state.scopeKey === identity &&
      state.fresh &&
      view &&
      ['agent', 'human'].includes(view.state)
    ) {
      if (annotationCapture.current?.identity !== identity) {
        const request = { identity, seq: view.frame?.seq, pending: true };
        annotationCapture.current = request;
        void observer.current
          ?.invoke('capture', { browserId: view.browserId, generation: view.generation })
          .then((accepted) => {
            if (annotationCapture.current !== request) return;
            request.pending = accepted;
            if (!accepted) request.seq = undefined;
            setCaptureRevision((revision) => revision + 1);
          });
        return;
      }
      if (annotationCapture.current.pending && annotationCapture.current.seq === view.frame?.seq)
        return;
    }
    if (state.scopeKey === identity && state.fresh && view?.frame && decoded === view.frame.data) {
      annotationStarted.current = identity;
      setFrozenState({ identity, view: structuredClone(view) });
    }
  }, [
    annotationOnly,
    visible,
    observing,
    identity,
    frozen,
    state.scopeKey,
    state.fresh,
    view,
    decoded,
    captureRevision,
  ]);
  const noteTarget = frozen?.annotations.find((item) => item.ref === noteRef);
  const highlighted = shown?.annotations.find((item) => item.ref === (noteRef || hoverRef));
  useEffect(() => {
    if (!frozen || !visible) return;
    const exitSelection = (event: KeyboardEvent) => {
      if (current.current.visible && event.key === 'Escape') {
        setFrozenState(undefined);
        setNoteRef('');
        setHoverRef('');
        setNote('');
      }
    };
    document.addEventListener('keydown', exitSelection);
    return () => document.removeEventListener('keydown', exitSelection);
  }, [frozen, visible]);
  useEffect(() => {
    if (noteRef && (!externalTools || annotationToolsOpen)) noteEditor.current?.focus();
  }, [noteRef, externalTools, annotationToolsOpen]);
  const actionable = !!view && state.fresh && canInvoke && !state.pending;
  const human = actionable && view.state === 'human';
  const addressKey = JSON.stringify([identity, view?.browserId, view?.generation]);
  const address =
    addressDraft?.key === addressKey && (editingAddress || addressDraft.baseUrl === view?.url)
      ? addressDraft.value
      : (view?.url ?? '');
  const selected = state.fresh ? view?.selectedAnnotation : undefined;
  const previousSelection = useRef(false);
  useEffect(() => {
    if (previousSelection.current && state.fresh && !view?.selectedAnnotation) {
      setMessage('thePageChangedAndTheReferenceExpired');
      setText('');
    }
    if (state.fresh) previousSelection.current = !!view?.selectedAnnotation;
  }, [state.fresh, view?.selectedAnnotation]);
  const invoke = (action: AgentBrowserAction, input: Record<string, Json> = {}) => {
    if (annotationOnly) return;
    if (!view || !actionable) return;
    setMessage('');
    void observer.current?.invoke(action, {
      browserId: view.browserId,
      generation: view.generation,
      ...input,
    });
  };
  const pointerControl = (
    <Button
      className="agent-browser-pointer"
      title={frozen ? uiText('exitPickerEsc') : uiText('pickElement')}
      aria-label={frozen ? uiText('exitPointingEsc') : uiText('pointToElement')}
      variant={frozen ? 'outline' : 'ghost'}
      aria-pressed={!!frozen}
      disabled={!frozen && (!state.fresh || !frame || decoded !== frame.data)}
      onClick={() => {
        if (frozen) {
          setFrozen(undefined);
          setHoverRef('');
          setNoteRef('');
          setNote('');
        } else if (view?.frame && decoded === view.frame.data) {
          setFrozen(structuredClone(view));
          setNoteRef('');
          setHoverRef('');
          setNote('');
        }
      }}
    >
      <span aria-hidden="true">⌖ </span>
      <span className="agent-browser-control-label">
        {frozen ? uiText('exitPickerEsc') : uiText('pickElement')}
      </span>
    </Button>
  );
  const noteForm =
    frozen && frame && noteTarget ? (
      <form
        className={
          externalTools ? 'agent-browser-note agent-browser-note-tools' : 'agent-browser-note'
        }
        style={
          externalTools
            ? undefined
            : {
                left: `clamp(3%, ${(noteTarget.box.x / frame.width) * 100}%, max(3%, calc(100% - 328px)))`,
              }
        }
        onSubmit={(event) => {
          event.preventDefault();
          try {
            onAnnotate(browserNoteInput(frozen, noteTarget, note));
            setNoteRef('');
            setNote('');
            setMessage('addedToAnnotationDraftsItWillBe');
          } catch {
            setMessage('couldNotAddAnnotationCheckImageReadiness');
          }
        }}
      >
        <strong>
          {noteTarget.role} · {noteTarget.name || noteTarget.ref}
        </strong>
        <Textarea
          ref={noteEditor}
          aria-label={uiText('annotationDetails')}
          placeholder={uiText('describeWhatTheAgentShouldFocusOn')}
          maxLength={2000}
          rows={3}
          value={note}
          onChange={(event) => setNote(event.currentTarget.value)}
        />
        <div>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setNoteRef('');
              setNote('');
            }}
          >
            {uiText('cancel')}
          </Button>
          <Button type="submit" variant="outline">
            {uiText('addToPrompt')}
          </Button>
        </div>
      </form>
    ) : null;
  const statusContent = (
    <>
      <div
        className={`agent-browser-status${state.view?.frame && !externalTools ? ' sr-only' : ''}`}
        role="status"
      >
        <strong>
          {view ? (
            labels[view.state]
          ) : state.loading ? (
            <Spinner aria-label={uiText('readingBrowserState')} />
          ) : state.available ? (
            uiText('noAgentBrowserInThisChatYet')
          ) : (
            uiText('thisConnectionDoesNotProvideAnAgent')
          )}
        </strong>
        <span title={uiText('readOnlySnapshotOfThisPageClosing')}>
          {view?.title || uiText('managedBrowser')}
        </span>
      </div>
      {state.error && <p role="alert">{state.error}</p>}
      {view?.error && <p role="alert">{agentBrowserErrorMessage(view.error)}</p>}
    </>
  );
  const freshnessNotice = !state.fresh && frame && (
    <p role="status">{uiText('thisViewHasNotBeenRecheckedActions')}</p>
  );
  const operationStatus = (
    <>
      {state.pending && (
        <div role="status">
          {uiText('checkingTheOriginalActionItWillNot')}
          <Button variant="ghost" onClick={() => observer.current?.checkOriginal()}>
            {uiText('checkOriginalAction')}
          </Button>
        </div>
      )}
      {message && (
        <p
          role="status"
          className={message === 'addedToAnnotationDraftsItWillBe' ? 'sr-only' : undefined}
        >
          {uiText(message)}
        </p>
      )}
    </>
  );
  return (
    <section
      className="agent-browser-panel"
      aria-label={annotationOnly ? uiText('annotateFrozenSnapshot') : uiText('agentBrowser')}
      ref={host}
    >
      {externalTools &&
        visible &&
        annotationToolbarHost &&
        createPortal(
          <Popover open={annotationToolsOpen && visible} onOpenChange={setAnnotationToolsOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={uiText('pageAnnotationTools')}
                title={uiText('pageAnnotationTools')}
              >
                <BrowserAnnotationIcon />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              data-slot="popover-content"
              align="end"
              className="agent-browser-annotation-tools"
              onOpenAutoFocus={(event) => {
                if (noteRef) {
                  event.preventDefault();
                  noteEditor.current?.focus();
                }
              }}
              onCloseAutoFocus={(event) => {
                if (!current.current.visible) event.preventDefault();
              }}
              onEscapeKeyDown={() => {
                if (!current.current.visible) return;
                setFrozen(undefined);
                setNoteRef('');
                setHoverRef('');
                setNote('');
              }}
            >
              {statusContent}
              {view && pointerControl}
              {frozen && (
                <p className="agent-browser-help">
                  {uiText('frozenViewAgentStillRunningSelectExisting')}
                  {view?.seq !== frozen.seq ? uiText('pageUpdatedShowingEarlierView') : ''}
                </p>
              )}
              {noteForm}
              {freshnessNotice}
              {operationStatus}
            </PopoverContent>
          </Popover>,
          annotationToolbarHost,
        )}
      {!externalTools && statusContent}
      {view && (
        <>
          {!externalTools && (
            <div className="agent-browser-toolbar">
              {pointerControl}
              {!annotationOnly && (
                <>
                  {view.state === 'agent' && (
                    <Button
                      className="agent-browser-control"
                      data-control="handoff"
                      aria-label={uiText('pauseAndTakeOver')}
                      title={uiText('pauseAndTakeOver')}
                      variant="ghost"
                      disabled={!actionable}
                      onClick={() => invoke('handoff')}
                    >
                      <span className="agent-browser-control-label">
                        {uiText('pauseAndTakeOver')}
                      </span>
                    </Button>
                  )}
                  {view.state === 'human' && (
                    <Button
                      className="agent-browser-control"
                      data-control="resume"
                      aria-label={uiText('returnControlToAgent')}
                      title={uiText('returnControlToAgent')}
                      variant="ghost"
                      disabled={!actionable}
                      onClick={() => invoke('resume')}
                    >
                      <span className="agent-browser-control-label">
                        {uiText('returnControlToAgent')}
                      </span>
                    </Button>
                  )}
                  <form
                    className="agent-browser-location"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (composingAddress.current || !human || frozen) return;
                      try {
                        const destination = new URL(address.trim());
                        if (
                          !['http:', 'https:'].includes(destination.protocol) ||
                          destination.username ||
                          destination.password
                        )
                          throw Error('invalid_url');
                        invoke('input', { command: { action: 'navigate', url: destination.href } });
                      } catch {
                        setMessage('enterACompleteHttpOrHttpsUrl');
                      }
                    }}
                  >
                    <Input
                      aria-label={uiText('openUrl')}
                      aria-describedby={!human ? 'agent-browser-address-help' : undefined}
                      title={view.url}
                      maxLength={8192}
                      placeholder="https://…"
                      value={address}
                      onChange={(event) =>
                        setAddressDraft({
                          key: addressKey,
                          value: event.currentTarget.value,
                          baseUrl: view.url,
                        })
                      }
                      onFocus={() => setEditingAddress(true)}
                      onBlur={() => setEditingAddress(false)}
                      onCompositionStart={() => {
                        composingAddress.current = true;
                      }}
                      onCompositionEnd={() => {
                        composingAddress.current = false;
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.stopPropagation();
                          setAddressDraft(undefined);
                          event.currentTarget.blur();
                        }
                        if (
                          event.key === 'Enter' &&
                          (event.nativeEvent.isComposing ||
                            composingAddress.current ||
                            event.keyCode === 229)
                        )
                          event.preventDefault();
                      }}
                    />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      type="submit"
                      aria-label={uiText('go')}
                      title={
                        frozen
                          ? uiText('exitPointingFirst')
                          : state.pending
                            ? uiText('checkingOriginalAction')
                            : human
                              ? uiText('go')
                              : uiText('pauseAndTakeControlFirst')
                      }
                      disabled={!human || !!frozen || !address.trim()}
                    >
                      ↵
                    </Button>
                  </form>
                  <Popover open={moreOpen && visible} onOpenChange={setMoreOpen}>
                    <PopoverTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={uiText('moreBrowserActions')}
                        title={uiText('moreBrowserActions')}
                      >
                        ⋯
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="agent-browser-more">
                      <p className="agent-browser-help">{labels[view.state]}</p>
                      {view.state === 'human' && (
                        <>
                          <p className="agent-browser-help">
                            {uiText('clickingANumberedAreaOnlySelectsA')}
                          </p>
                          <label htmlFor={elementSelectId}>
                            {uiText('pageElement')}
                            <SelectField
                              id={elementSelectId}
                              aria-label={uiText('pageElement')}
                              disabled={!human}
                              value={selected?.ref ?? ''}
                              onValueChange={(value) =>
                                invoke('select', {
                                  seq: view.seq,
                                  ref: value || null,
                                })
                              }
                              options={[
                                { value: '', label: uiText('selectAnElement') },
                                ...view.annotations.map((item) => ({
                                  value: item.ref,
                                  label: `${item.number}. ${item.name || item.role} (${item.ref})`,
                                })),
                              ]}
                            />
                          </label>
                          {selected && (
                            <div className="agent-browser-selection">
                              <strong>
                                {uiText('selected')}
                                {selected.name || selected.role}
                              </strong>
                              <span>
                                {selected.ref} · {selected.role}
                              </span>
                              <Button
                                variant="outline"
                                disabled={!human}
                                onClick={() =>
                                  invoke('input', {
                                    command: { action: 'click', ref: selected.ref, seq: view.seq },
                                  })
                                }
                              >
                                {uiText('clickSelectedElement')}
                              </Button>
                              <label htmlFor={fillInputId}>
                                {uiText('fillIn')}
                                <Input
                                  id={fillInputId}
                                  aria-label={uiText('fillIn')}
                                  aria-describedby={fillNoticeId}
                                  maxLength={16384}
                                  value={text}
                                  onChange={(event) => setText(event.currentTarget.value)}
                                />
                              </label>
                              <p id={fillNoticeId} className="agent-browser-help">
                                {uiText('textEnteredHereIsRecordedInChat')}
                              </p>
                              <Button
                                variant="outline"
                                disabled={!human}
                                onClick={() =>
                                  invoke('input', {
                                    command: {
                                      action: 'fill',
                                      ref: selected.ref,
                                      seq: view.seq,
                                      value: text,
                                    },
                                  })
                                }
                              >
                                {uiText('fillSelectedElement')}
                              </Button>
                            </div>
                          )}
                          <div className="agent-browser-toolbar">
                            <Button
                              variant="outline"
                              disabled={!human}
                              onClick={() =>
                                invoke('input', {
                                  command: { action: 'scroll', direction: 'up', amount: 500 },
                                })
                              }
                            >
                              {uiText('scrollUp')}
                            </Button>
                            <Button
                              variant="outline"
                              disabled={!human}
                              onClick={() =>
                                invoke('input', {
                                  command: { action: 'scroll', direction: 'down', amount: 500 },
                                })
                              }
                            >
                              {uiText('scrollDown')}
                            </Button>
                          </div>
                        </>
                      )}
                      <Button
                        variant="ghost"
                        disabled={
                          !actionable ||
                          !['starting', 'agent', 'human', 'outcome_unknown'].includes(view.state)
                        }
                        onClick={() => invoke('close')}
                      >
                        {uiText('endBrowserSession')}
                      </Button>
                    </PopoverContent>
                  </Popover>
                </>
              )}
            </div>
          )}
          {!human && editingAddress && (
            <p id="agent-browser-address-help" className="sr-only">
              {uiText('choosePauseAndTakeControlAndWait')}
            </p>
          )}
          {frame && shown ? (
            <div className="agent-browser-viewport">
              <div className="agent-browser-canvas">
                <NativeButton
                  type="button"
                  className={`agent-browser-frame${frozen ? ' is-pointing' : ''}`}
                  style={{ maxWidth: `calc((100dvh - 108px) * ${frame.width / frame.height})` }}
                  aria-label={
                    frozen
                      ? uiText('selectAnElementToAnnotateInThe')
                      : uiText('browserViewTakeControlToSelectAn')
                  }
                  disabled={(!frozen && !human) || decoded !== frame.data}
                  onMouseMove={(event) => {
                    if (!frozen) return;
                    const image = event.currentTarget.querySelector('img');
                    const point = image
                      ? agentBrowserPoint(
                          frame,
                          image.getBoundingClientRect(),
                          event.clientX,
                          event.clientY,
                        )
                      : undefined;
                    setHoverRef(point ? (agentBrowserHit(shown, point)?.ref ?? '') : '');
                  }}
                  onMouseLeave={() => setHoverRef('')}
                  onClick={(event) => {
                    const image = event.currentTarget.querySelector('img');
                    if (!image || decoded !== frame.data) return;
                    const point = agentBrowserPoint(
                      frame,
                      image.getBoundingClientRect(),
                      event.clientX,
                      event.clientY,
                    );
                    const target = point ? agentBrowserHit(shown, point) : undefined;
                    if (!target) {
                      setMessage('noReferenceableElementHereOnlyElementsIn');
                      return;
                    }
                    if (frozen) {
                      setNoteRef(target.ref);
                      setNote('');
                      if (externalTools) setAnnotationToolsOpen(true);
                    } else if (!annotationOnly)
                      invoke('select', { seq: view.seq, ref: target.ref });
                  }}
                >
                  <img
                    src={`data:image/jpeg;base64,${frame.data}`}
                    alt={
                      frozen ? uiText('frozenPageSnapshotForAnnotations') : uiText('livePageView')
                    }
                    draggable={false}
                    onLoad={(event) => {
                      const data = event.currentTarget.src.slice(23);
                      setDecoded(data);
                    }}
                    onError={() => {
                      setDecoded('');
                      setMessage('couldNotDecodeTheFrameSelectionUnavailable');
                    }}
                  />
                  {highlighted && frozen && (
                    <span
                      className="agent-browser-region is-selected"
                      style={{
                        left: `${(highlighted.box.x / frame.width) * 100}%`,
                        top: `${(highlighted.box.y / frame.height) * 100}%`,
                        width: `${(highlighted.box.width / frame.width) * 100}%`,
                        height: `${(highlighted.box.height / frame.height) * 100}%`,
                      }}
                    />
                  )}
                </NativeButton>
                {!externalTools && frozen && (
                  <p className="agent-browser-help agent-browser-frozen-hint">
                    {uiText('frozenViewAgentStillRunningSelectExisting')}
                    {view.seq !== frozen.seq ? uiText('pageUpdatedShowingEarlierView') : ''}
                  </p>
                )}
                {!externalTools && noteForm}
              </div>
            </div>
          ) : !externalTools ? (
            <p className="agent-browser-empty">{uiText('noViewAvailableYet')}</p>
          ) : null}
          {!externalTools && freshnessNotice}
        </>
      )}
      {!externalTools && operationStatus}
    </section>
  );
}

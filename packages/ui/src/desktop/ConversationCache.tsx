import {
  Activity,
  memo,
  type ReactElement,
  type RefObject,
  useCallback,
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ConversationActivityContext,
  ConversationTimerContext,
  type RetainedConversationResource,
} from '../conversation-activity';
import {
  CONVERSATION_CACHE_ENTRY_BYTES,
  CONVERSATION_CACHE_ENTRY_NODES,
  ConversationCacheCost,
} from './conversation-cache-cost';
import {
  type ConversationViewportPreview,
  captureConversationViewportPreview,
  conversationViewportSurface,
} from './conversation-viewport-preview';

export interface ConversationCacheScope {
  /** Different windows, connections and Stores must not share retained trees. */
  scope: string;
  /** Reset or directory membership changes retire inactive trees. */
  revision: string;
  /** Supplied by the host after its current reads and observation are admitted. */
  readActive: boolean;
  /** A visible, confirmed Run can advance while history is still loading. */
  timerActive?: boolean;
  /** Keep the active gallery visible during same-session read recalibration only. */
  retainGallery?: boolean;
  /** Current local folding may remain available while host reads recalibrate. */
  interactive?: boolean;
  /** This exact target can resume its verified local tree during host revalidation. */
  restoreInteractive?: boolean;
  /** The host has admitted read-only reuse of this exact target's visible text. */
  warmViewport?: boolean;
}
export type ConversationCacheAdmission = (
  key: string,
  scope: ConversationCacheScope,
) => boolean | 'viewport';
type ResumeContent = (content: ReactElement, resume: number, replaying: boolean) => ReactElement;

const MAX_INACTIVE = 8;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_NODES = 20_000;

type Entry = {
  container: HTMLDivElement;
  resources: Set<RetainedConversationResource>;
  content?: ReactElement;
  onChanged?: () => void;
  used: number;
  cost: ConversationCacheCost;
  preview?: ConversationViewportPreview;
  previewRevision?: string;
};

function createEntry(document: Document): Entry {
  const container = document.createElement('div');
  container.className = 'conversation-cache-container';
  return { container, resources: new Set(), used: 0, cost: new ConversationCacheCost(container) };
}

function retainPreview(entry: Entry) {
  const lightweight = createEntry(entry.container.ownerDocument);
  lightweight.preview = entry.preview;
  lightweight.previewRevision = entry.previewRevision;
  lightweight.used = entry.used;
  return lightweight;
}

function createEntryChanged(
  retire: (key: string, entry: Entry) => void,
  key: string,
  entry: Entry,
) {
  // Long-lived child callbacks must not retain a previous render's entire Map
  // through a shared lexical context after another entry has been retired.
  if (!entry.onChanged) entry.onChanged = () => retire(key, entry);
  return entry.onChanged;
}

function admittedCost(entry: Entry, measureMissing?: boolean) {
  const cost = entry.cost.snapshot(measureMissing);
  return cost &&
    cost.bytes <= CONVERSATION_CACHE_ENTRY_BYTES &&
    cost.nodes <= CONVERSATION_CACHE_ENTRY_NODES
    ? cost
    : undefined;
}

/** This sibling commits before portal descendants restore their layout effects. */
function CacheHost({
  container,
  preview,
  onCommit,
  onPreviewInvalid,
}: {
  container?: HTMLDivElement;
  preview?: ConversationViewportPreview;
  onCommit: (host: HTMLDivElement) => void;
  onPreviewInvalid?: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = host.current!;
    onCommit(element);
    if (element.firstChild !== (container ?? preview?.container ?? null))
      element.replaceChildren(...(container ? [container] : []));
    const already = container ? element.children[1] : element.firstElementChild;
    if (preview) {
      const bounds = conversationViewportSurface(element)?.getBoundingClientRect();
      if (
        !bounds ||
        Math.abs(bounds.width - preview.width) > 1 ||
        Math.abs(bounds.height - preview.height) > 1
      ) {
        already?.remove();
        onPreviewInvalid?.();
      } else if (already !== preview.container) {
        already?.remove();
        element.append(preview.container);
      }
    } else already?.remove();
  });
  useLayoutEffect(() => {
    const view = container?.ownerDocument.defaultView;
    if (!container || !view?.requestAnimationFrame) return;
    // Resolve retained hover/opacity before descendants restore, then allow new animations.
    container.setAttribute('data-restoring', 'true');
    let frame = view.requestAnimationFrame(() => {
      frame = view.requestAnimationFrame(() => container.removeAttribute('data-restoring'));
    });
    return () => {
      view.cancelAnimationFrame(frame);
      container.removeAttribute('data-restoring');
    };
  }, [container]);
  return <div className="conversation-cache-host" ref={host} />;
}

const CacheEntry = memo(function CacheEntry({
  active,
  replaying,
  readActive,
  timerActive,
  retainGallery,
  localActive,
  interactive,
  hidingForPreview,
  resources,
  cost,
  onChanged,
  resumeContent,
  children,
}: {
  active: boolean;
  replaying: boolean;
  readActive: boolean;
  timerActive: boolean;
  retainGallery: boolean;
  localActive: boolean;
  interactive: boolean;
  hidingForPreview: boolean;
  resources: Set<RetainedConversationResource>;
  cost: ConversationCacheCost;
  onChanged: () => void;
  resumeContent?: ResumeContent;
  children?: ReactElement;
}) {
  const activation = useRef({ active, resume: 0 });
  const resumed = active && !activation.current.active;
  const resume = activation.current.resume + (resumed ? 1 : 0);
  const fieldset = useRef<HTMLFieldSetElement>(null);
  const positions = useRef(new Map<HTMLElement, { top: number; left: number }>());
  useLayoutEffect(() => {
    const element = fieldset.current;
    for (const [target, position] of positions.current) {
      if (!element?.contains(target)) positions.current.delete(target);
      else if (resumed) {
        target.scrollTop = position.top;
        target.scrollLeft = position.left;
      }
    }
    // Count committed activations. A speculative render does not advance the
    // reading identity, and switching pages needs no render-phase update.
    activation.current = { active, resume };
  });
  const retain = useCallback(
    (resource: RetainedConversationResource) => {
      resources.add(resource);
      const unregister = cost.retain(resource);
      return () => {
        if (unregister()) resources.delete(resource);
      };
    },
    [resources, cost],
  );
  const changed = useRef(onChanged);
  useLayoutEffect(() => {
    changed.current = onChanged;
  });
  // This owner remains mounted while Activity disconnects its descendants' effects.
  useLayoutEffect(() => {
    cost.start(() => changed.current());
    return () => {
      cost.stop();
      for (const resource of resources) resource.release();
      resources.clear();
    };
  }, [resources, cost]);
  const activeState = useRef(active);
  activeState.current = active;
  const retention = useMemo(() => ({ retain, isPaused: () => !activeState.current }), [retain]);
  const permitted = active && interactive;
  const readsPermitted = active && readActive;
  const allowsLocalAction = (target: EventTarget | null) =>
    localActive &&
    target instanceof fieldset.current!.ownerDocument.defaultView!.Element &&
    !!target.closest('button[aria-expanded], button[data-copy-state], summary');
  // The transcript handles its own scroll and disclosure restoration. Hosts
  // with arbitrary descendants can still observe resume through the Context.
  const contextualResume = resumeContent ? 0 : resume;
  const activity = useMemo(
    () => ({
      readActive: readsPermitted,
      retainGallery,
      localActive,
      resume: contextualResume,
      retention,
    }),
    [readsPermitted, retainGallery, localActive, contextualResume, retention],
  );
  const content = useMemo(
    () => (children && resumeContent ? resumeContent(children, resume, replaying) : children),
    [children, resumeContent, resume, replaying],
  );
  return (
    <fieldset
      className="conversation-cache-entry"
      ref={fieldset}
      data-viewport-preview={hidingForPreview || undefined}
      inert={hidingForPreview || undefined}
      onScrollCapture={(event) => {
        const target = event.target;
        const Element = event.currentTarget.ownerDocument.defaultView!.HTMLElement;
        // Conversation already owns the outer viewport's follow/manual policy.
        if (
          !active ||
          !(target instanceof Element) ||
          target.classList.contains('conversation-viewport')
        )
          return;
        if (target.scrollTop || target.scrollLeft)
          positions.current.set(target, { top: target.scrollTop, left: target.scrollLeft });
        else positions.current.delete(target);
      }}
      aria-disabled={(!permitted && !localActive) || undefined}
      aria-busy={(active && !readActive) || undefined}
      onClickCapture={(event) => {
        if (!permitted && !allowsLocalAction(event.target)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onKeyDownCapture={(event) => {
        if (
          !permitted &&
          !allowsLocalAction(event.target) &&
          (event.key === 'Enter' || event.key === ' ')
        ) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <Activity mode={active ? 'visible' : 'hidden'}>
        <ConversationActivityContext value={activity}>
          <ConversationTimerContext value={timerActive}>{content}</ConversationTimerContext>
        </ConversationActivityContext>
      </Activity>
    </fieldset>
  );
});

/** Keep the same portal container and React tree; inactive containers stay detached. */
export function ConversationCache({
  identity,
  loading,
  visible,
  cache,
  admission,
  presented = true,
  showViewportPreview = false,
  deferRestore = false,
  onViewportPreviewInvalid,
  resumeContent,
  children,
}: {
  identity: string;
  loading: boolean;
  visible: boolean;
  cache: ConversationCacheScope;
  admission?: RefObject<ConversationCacheAdmission | undefined>;
  presented?: boolean;
  showViewportPreview?: boolean;
  /** Paint the admitted viewport before waking a retained tree during tab input. */
  deferRestore?: boolean;
  onViewportPreviewInvalid?: () => void;
  resumeContent?: ResumeContent;
  children: ReactElement;
}) {
  const [state, setState] = useState(() => ({
    scope: cache.scope,
    revision: cache.revision,
    entries: new Map<string, Entry>(),
  }));
  const activeEntry = useRef<Entry | undefined>(undefined);
  const interactiveRetention = cache.restoreInteractive !== undefined;
  const ownerDocument = useRef<Document | undefined>(undefined);
  const clock = useRef(0);
  if (state.scope !== cache.scope) {
    setState({ scope: cache.scope, revision: cache.revision, entries: new Map() });
  } else if (state.revision !== cache.revision) {
    setState({
      ...state,
      revision: cache.revision,
      entries: new Map([...state.entries].filter(([key]) => visible && key === identity)),
    });
  } else if (visible && !state.entries.has(identity)) {
    setState({
      ...state,
      entries: new Map(state.entries).set(identity, createEntry(document)),
    });
  } else if (visible) {
    const candidate = state.entries.get(identity)!;
    if (
      candidate.content &&
      activeEntry.current !== candidate &&
      !admittedCost(candidate, interactiveRetention)
    ) {
      setState({
        ...state,
        entries: new Map(state.entries).set(identity, retainPreview(candidate)),
      });
    }
  }
  const active = visible ? state.entries.get(identity) : undefined;
  const restored = useDeferredValue(deferRestore ? active : undefined);
  const [invalidPreview, setInvalidPreview] = useState<Entry>();
  const restoring = deferRestore && active !== restored && active !== invalidPreview;
  // Sample the previously painted view at activation. Capturing the first
  // cold frame must not replace the currently visible tree with its own copy.
  const returningPreview = useMemo(
    () =>
      deferRestore && active?.previewRevision === cache.revision ? active?.preview : undefined,
    [deferRestore, active, cache.revision],
  );
  const preview = cache.warmViewport
    ? showViewportPreview && active?.previewRevision === cache.revision
      ? active?.preview
      : restoring
        ? returningPreview
        : undefined
    : undefined;
  const activeTree = preview && (loading || restoring) ? undefined : active;
  const resumeLocalTree = !!(cache.restoreInteractive && activeTree?.content);
  useLayoutEffect(() => {
    if (invalidPreview && (!restoring || invalidPreview !== active) && restored === active)
      setInvalidPreview(undefined);
  }, [invalidPreview, restored, active, restoring]);
  useLayoutEffect(() => {
    if (showViewportPreview && !preview) onViewportPreviewInvalid?.();
  }, [showViewportPreview, preview, onViewportPreviewInvalid]);
  useLayoutEffect(() => {
    if (!admission) return;
    admission.current = (key, next) => {
      if (next.scope !== state.scope || next.revision !== state.revision) return false;
      const entry = state.entries.get(key);
      if (!entry || entry === activeEntry.current) return false;
      if (next.restoreInteractive !== undefined && !next.restoreInteractive) return false;
      if (next.warmViewport && entry.preview && entry.previewRevision === next.revision)
        return 'viewport';
      return !!entry.content && !!admittedCost(entry, next.restoreInteractive);
    };
    return () => {
      admission.current = undefined;
    };
  }, [admission, state]);
  const retireChanged = useCallback(
    (key: string, entry: Entry) => {
      if (
        activeEntry.current === entry ||
        !entry.content ||
        (interactiveRetention && admittedCost(entry, true))
      )
        return;
      setState((previous) => {
        if (previous.entries.get(key) !== entry || activeEntry.current === entry) return previous;
        const entries = new Map(previous.entries);
        if (entry.preview && entry.previewRevision === previous.revision)
          entries.set(key, retainPreview(entry));
        else entries.delete(key);
        return { ...previous, entries };
      });
    },
    [interactiveRetention],
  );
  const entries = useRef(state.entries);
  useLayoutEffect(() => {
    if (!active || !cache.warmViewport) {
      if (active) active.preview = undefined;
      return;
    }
    if (!presented || loading || showViewportPreview || active !== activeTree) return;
    const element = active.container;
    const view = element.ownerDocument.defaultView!;
    let frame: number | undefined;
    const schedule = () => {
      if (frame !== undefined) return;
      frame = view.requestAnimationFrame(() => {
        frame = undefined;
        if (activeEntry.current === active) {
          const preview = captureConversationViewportPreview(element);
          if (preview) {
            active.preview = preview;
            active.previewRevision = state.revision;
          }
        }
      });
    };
    const observer = new view.MutationObserver(schedule);
    observer.observe(element, { childList: true, characterData: true, subtree: true });
    element.addEventListener('scroll', schedule, true);
    schedule();
    return () => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      observer.disconnect();
      element.removeEventListener('scroll', schedule, true);
    };
  }, [
    active,
    activeTree,
    cache.warmViewport,
    presented,
    loading,
    showViewportPreview,
    state.revision,
  ]);
  useLayoutEffect(() => {
    const document = ownerDocument.current!;
    const releaseHiddenMedia = () => {
      if (!document.hidden) return;
      for (const entry of entries.current.values()) {
        for (const resource of entry.resources)
          if (resource.releaseOnWindowHide) {
            entry.cost.remove(resource);
            entry.resources.delete(resource);
            resource.release();
          }
      }
    };
    document.addEventListener('visibilitychange', releaseHiddenMedia);
    return () => document.removeEventListener('visibilitychange', releaseHiddenMedia);
  }, []);
  useLayoutEffect(() => {
    if (active && !loading && (cache.restoreInteractive === undefined || presented)) {
      active.content = children;
      active.used = ++clock.current;
    }
    const inactive = [...state.entries].filter(([, entry]) => entry !== active);
    const retained = new Map(state.entries);
    let bytes = 0,
      nodes = 0;
    const candidates = inactive
      .flatMap(([key, entry]) => {
        const full = entry.content && admittedCost(entry, interactiveRetention);
        const preview = entry.previewRevision === state.revision ? entry.preview : undefined;
        const cost = full
          ? { bytes: full.bytes + (preview?.bytes ?? 0), nodes: full.nodes + (preview?.nodes ?? 0) }
          : preview;
        if (!cost) {
          retained.delete(key);
          return [];
        }
        if (!full && entry.content) {
          // Release the oversized tree and every resource, keeping only the inert text.
          retained.set(key, retainPreview(entry));
        }
        bytes += cost.bytes;
        nodes += cost.nodes;
        return [{ key, used: entry.used, cost }];
      })
      .sort((a, b) => a.used - b.used);
    while (candidates.length > MAX_INACTIVE || bytes > MAX_BYTES || nodes > MAX_NODES) {
      const { key, cost } = candidates.shift()!;
      retained.delete(key);
      bytes -= cost.bytes;
      nodes -= cost.nodes;
    }
    if (
      retained.size !== state.entries.size ||
      [...retained].some(([key, entry]) => entry !== state.entries.get(key))
    )
      setState({ ...state, entries: retained });
  });
  return (
    <>
      <CacheHost
        container={restoring && preview ? undefined : active?.container}
        preview={preview}
        onPreviewInvalid={() => {
          if (restoring && active) setInvalidPreview(active);
          onViewportPreviewInvalid?.();
        }}
        onCommit={(host) => {
          activeEntry.current = active;
          entries.current = state.entries;
          ownerDocument.current = host.ownerDocument;
        }}
      />
      {[...state.entries].map(([key, entry]) =>
        createPortal(
          <CacheEntry
            active={entry === activeTree}
            replaying={entry === activeTree && loading && !!entry.content}
            resumeContent={resumeContent}
            resources={entry.resources}
            cost={entry.cost}
            onChanged={createEntryChanged(retireChanged, key, entry)}
            readActive={entry === activeTree && cache.readActive}
            timerActive={entry === activeTree && (cache.timerActive ?? cache.readActive)}
            retainGallery={entry === activeTree && !loading && !!cache.retainGallery}
            localActive={
              entry === activeTree &&
              (resumeLocalTree || (!!cache.restoreInteractive && presented && !loading))
            }
            interactive={
              entry === activeTree && !loading && (cache.interactive ?? cache.readActive)
            }
            hidingForPreview={entry === active && !!preview}
          >
            {entry === active && !loading
              ? children
              : (entry.content ?? (entry === active ? children : undefined))}
          </CacheEntry>,
          entry.container,
          JSON.stringify([state.scope, key]),
        ),
      )}
    </>
  );
}

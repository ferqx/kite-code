import type { OutputFileTarget, OutputLibraryPage } from '@kite-ai/client';
import {
  Button,
  OutputLibrary,
  type OutputLibraryCategory,
  type OutputLibraryItem,
  outputLibraryFileKey,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NativeBridge } from './native-bridge';
import { outputLibraryImageMediaType } from './output-files-bridge';
import { OutputLibraryThumbnailCache } from './output-library-thumbnail-cache';
import './native-output-library.css';

export type LibraryView = {
  search: string;
  category: OutputLibraryCategory;
};

type LibraryQuery = LibraryView & { scope: string };

type LibraryContents = {
  query: LibraryQuery;
  revision: number;
  items: OutputLibraryItem[];
};

const thumbnailQueue = new WeakMap<NativeBridge, Promise<void>>();
const thumbnailKey = (file: OutputLibraryItem) =>
  JSON.stringify([
    outputLibraryFileKey(file),
    outputLibraryImageMediaType(file),
    file.size,
    file.contentHash,
  ]);

function LibraryThumbnail({
  bridge,
  generation,
  file,
  cache,
  readable,
}: {
  bridge: NativeBridge;
  generation: number;
  file: OutputLibraryItem;
  cache: OutputLibraryThumbnailCache;
  readable: boolean;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const key = thumbnailKey(file);
  const { storeId, sessionId, fileId, locator } = file;
  const kind = locator.kind;
  const locatorId = locator.kind === 'legacy-operation' ? locator.executionId : locator.key;
  const [src, setSrc] = useState(() => cache.peek(key));
  useEffect(() => {
    const element = anchor.current;
    if (!element) return;
    if (src) {
      cache.get(key);
      return;
    }
    if (!readable) return;
    let active = true;
    const version = cache.version;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        const previous = thumbnailQueue.get(bridge) ?? Promise.resolve();
        const next = previous
          .then(async () => {
            if (!active || cache.version !== version) return;
            const cached = cache.get(key);
            if (cached) {
              setSrc(cached);
              return;
            }
            const locator: OutputFileTarget['locator'] =
              kind === 'legacy-operation'
                ? { kind, executionId: locatorId }
                : { kind, key: locatorId };
            const result = await bridge.request({
              method: 'outputs.library.thumbnail',
              generation,
              target: { storeId, sessionId, fileId, locator },
            });
            if (
              cache.version === version &&
              result &&
              'src' in result &&
              /^data:image\/(png|webp);base64,/.test(result.src)
            ) {
              cache.set(key, result.src);
              if (active) setSrc(result.src);
            }
          })
          .catch(() => {});
        thumbnailQueue.set(bridge, next);
      },
      { root: element.closest('.output-library-scroll'), rootMargin: '96px 0px' },
    );
    observer.observe(element);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [bridge, generation, storeId, sessionId, fileId, kind, locatorId, cache, key, src, readable]);
  return (
    <span className="output-library-thumbnail" ref={anchor} aria-hidden="true">
      {src && <img src={src} alt="" decoding="async" />}
    </span>
  );
}

export function NativeOutputLibrary(props: {
  bridge: NativeBridge;
  storeId?: string;
  generation: number;
  revision: number;
  available: boolean;
  view: LibraryView;
  activeFile?: OutputLibraryItem;
  onView: (value: LibraryView) => void;
  onOpen: (file: OutputLibraryItem) => void;
  onRemoved: (file: OutputLibraryItem, generation: number) => void;
  onError: (message: string) => void;
}) {
  const localize = useTranslation('content');

  const { bridge, generation, storeId, revision, available, view } = props;
  const { category } = view;
  const search = view.search.trim();
  const scope = JSON.stringify([generation, storeId]);
  // A → B → A still needs a fresh admission for the final A.
  const query = useMemo(() => ({ scope, category, search }), [scope, category, search]);
  const scrollport = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Cache belongs to this bridge, generation and Store.
  const thumbnailCache = useMemo(() => new OutputLibraryThumbnailCache(), [bridge, scope]);
  const currentScope = useRef<string | undefined>(undefined);
  const actions = useRef(new Set<string>());
  const [pendingActions, setPendingActions] = useState<ReadonlySet<string>>(new Set());
  const [removed, setRemoved] = useState<{ scope: string; keys: ReadonlySet<string> }>();
  const [failure, setFailure] = useState<{
    query: LibraryQuery;
    revision: number;
    attempt: number;
  }>();
  const [retry, setRetry] = useState(0);
  const [contents, setContents] = useState<LibraryContents>();
  const loadedQuery = useRef<LibraryQuery | undefined>(undefined);
  const current = available && contents?.query === query ? contents : undefined;
  const failed = failure?.query === query && failure.revision === revision;
  const retrying = failed && failure.attempt !== retry;
  const busy = available && (retrying || (!failed && current?.revision !== revision));
  // A completed page is a read-only placeholder only within the same live connection.
  const visible =
    current ?? (available && !failed && contents?.query.scope === scope ? contents : undefined);
  const stale = !!visible && !current;
  const displayedQuery = visible?.query;

  useLayoutEffect(() => {
    if (scrollport.current && displayedQuery) scrollport.current.scrollTop = 0;
  }, [displayedQuery]);

  useEffect(() => {
    if (!available) thumbnailCache.clear();
    return () => thumbnailCache.clear();
  }, [available, thumbnailCache]);

  useEffect(() => {
    if (!available || !storeId) {
      loadedQuery.current = undefined;
      setContents(undefined);
      return;
    }
    let active = true;
    const read = async () => {
      let next: OutputLibraryPage['next'];
      const items: OutputLibraryItem[] = [];
      const identities = new Set<string>();
      const cursors = new Set<string>();
      do {
        const result = await bridge.request({
          method: 'outputs.library',
          generation,
          storeId,
          search,
          category,
          before: next,
        });
        if (!active) return;
        if (
          !result ||
          !('kind' in result) ||
          !('page' in result) ||
          result.kind !== 'outputs.library' ||
          result.page.storeId !== storeId
        )
          throw Error('output_library_unavailable');
        for (const file of result.page.items) {
          const id = outputLibraryFileKey(file);
          if (!identities.has(id)) items.push(file);
          identities.add(id);
        }
        next = result.page.next;
        if (next) {
          const cursor = JSON.stringify(next);
          if (cursors.has(cursor)) throw Error('output_library_unavailable');
          cursors.add(cursor);
        }
      } while (next);
      loadedQuery.current = query;
      setContents({ query, revision, items });
      setFailure(undefined);
    };
    // A collection can publish several files in succession. Let the existing
    // list stay visible while a single refresh admits the updated items.
    const delay = loadedQuery.current === query ? 120 : search ? 160 : 0;
    const timer = setTimeout(() => {
      void read().catch(() => {
        if (active) setFailure({ query, revision, attempt: retry });
      });
    }, delay);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [bridge, generation, storeId, revision, available, query, search, category, retry]);

  useEffect(() => {
    currentScope.current = scope;
    setPendingActions(new Set());
    return () => {
      currentScope.current = undefined;
    };
  }, [scope]);

  async function runFileAction(file: OutputLibraryItem, action: 'save' | 'remove') {
    const key = outputLibraryFileKey(file);
    const actionKey = JSON.stringify([scope, key]);
    if (!available || stale || currentScope.current !== scope || actions.current.has(actionKey))
      return;
    actions.current.add(actionKey);
    setPendingActions((value) => new Set(value).add(key));
    const { storeId, sessionId, fileId, locator } = file;
    const target = { storeId, sessionId, fileId, locator };
    try {
      const result = await bridge.request({
        method: action === 'save' ? 'outputs.library.save' : 'outputs.library.remove',
        generation,
        target,
      });
      if (currentScope.current !== scope) return;
      if (action === 'save' && result && 'kind' in result && result.kind === 'outputs.saved')
        return;
      if (
        action !== 'remove' ||
        !result ||
        !('kind' in result) ||
        result.kind !== 'outputs.library.removed' ||
        !('removed' in result)
      )
        throw Error('output_library_action_failed');
      if (!result.removed) return;
      thumbnailCache.delete(thumbnailKey(file));
      const row = document.activeElement?.closest<HTMLElement>('[data-output-library-file]');
      if (row?.dataset.outputLibraryFile === key) {
        const next = row.nextElementSibling ?? row.previousElementSibling;
        const focus =
          next?.querySelector<HTMLButtonElement>('.output-library-row-menu') ??
          scrollport.current?.parentElement?.querySelector<HTMLInputElement>(
            '.output-library-search input',
          );
        focus?.focus({ preventScroll: true });
      }
      setRemoved((value) => ({
        scope,
        keys: new Set(value?.scope === scope ? value.keys : []).add(key),
      }));
      props.onRemoved(file, generation);
    } catch {
      if (currentScope.current !== scope) return;
      if (action === 'remove') setRetry((value) => value + 1);
      props.onError(
        action === 'save'
          ? localize('cannotSaveACopyRetry')
          : localize('deletionUnconfirmedCheckListBeforeRetrying'),
      );
    } finally {
      actions.current.delete(actionKey);
      if (currentScope.current === scope)
        setPendingActions((value) => {
          const next = new Set(value);
          next.delete(key);
          return next;
        });
    }
  }

  function changeView(value: LibraryView) {
    if (value.search === view.search && value.category === view.category) return;
    props.onView(value);
  }

  const items = useMemo(
    () =>
      (removed?.scope === scope
        ? visible?.items.filter((file) => !removed.keys.has(outputLibraryFileKey(file)))
        : visible?.items) ?? [],
    [removed, scope, visible],
  );
  const notice = !available ? (
    <p role="status">{localize('libraryDisconnectedReloadsOnReconnect')}</p>
  ) : failed ? (
    <>
      <p role="status">{localize('cannotReadLibraryRetry')}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={retrying}
        aria-busy={retrying || undefined}
        onClick={() => {
          setRetry((value) => value + 1);
        }}
      >
        {localize('retry')}
      </Button>
    </>
  ) : undefined;
  return (
    <OutputLibrary
      {...view}
      activeFile={props.activeFile}
      scrollRef={scrollport}
      results={
        visible && {
          items,
          filtered: !!visible.query.search || visible.query.category !== 'all',
          stale,
        }
      }
      busy={busy}
      notice={notice}
      onSearch={(value) => changeView({ ...view, search: value })}
      onCategory={(value) => changeView({ ...view, category: value })}
      onClearFilters={() => changeView({ search: '', category: 'all' })}
      onOpen={props.onOpen}
      pendingActions={pendingActions}
      onFileAction={(file, action) => void runFileAction(file, action)}
      renderThumbnail={(file) =>
        outputLibraryImageMediaType(file) &&
        visible && (
          <LibraryThumbnail
            key={JSON.stringify([scope, thumbnailKey(file)])}
            bridge={bridge}
            generation={generation}
            file={file}
            cache={thumbnailCache}
            readable={!busy && !failed}
          />
        )
      }
    />
  );
}

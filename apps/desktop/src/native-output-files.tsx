import type { OutputFilesPage, OutputFileTarget } from '@kite-ai/client';
import {
  ConversationTurnElementContext,
  type OutputFileSummary,
  OutputFiles,
  type OutputFilesProps,
  OutputReferences,
  type SessionFileTabRequest,
  type SessionFileTarget,
  useConversationReadActive,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { canOpenPreviewInDefaultApp } from './file-preview-actions';
import type { NativeBridge } from './native-bridge';
import { NativeFilePreview } from './native-file-preview';
import { NativeOutputReadCache } from './native-output-read-cache';
import { useReplyFiles } from './native-reply-files';
import {
  type LocalOfficeRequest,
  type NativeOpeningOutputs,
  type NativeOutputDisplayState,
  type NativeOutputSource,
  nativeOutputSourceKey,
  type OfficeEditContext,
  type OfficeRequestOutcome,
} from './output-files-bridge';
import { RestorableLocalFilePreview } from './restorable-local-file-preview';

function target(file: OutputFileTarget): OutputFileTarget {
  return {
    storeId: file.storeId,
    sessionId: file.sessionId,
    fileId: file.fileId,
    locator: file.locator,
  };
}
export function nativeOutputRunId(
  turnId: string,
  storeId: string | undefined,
  sessionId: string | undefined,
): string | undefined {
  try {
    const value: unknown = JSON.parse(turnId);
    if (
      Array.isArray(value) &&
      value.length === 4 &&
      value[0] === 'native-run' &&
      value[1] === storeId &&
      value[2] === sessionId &&
      typeof value[3] === 'string'
    )
      return value[3];
  } catch {}
  return undefined;
}
export function useNativeOutputFiles(input: {
  onEditReference?: (id: string, anchor: DOMRect) => void;
  quotes?: readonly import('./content-references').ContentReference[];
  quoteFiles?: readonly import('./output-files-bridge').OutputDraftFile[];
  bridge?: NativeBridge;
  generation: number;
  storeId?: string;
  sessionId?: string;
  revision: number;
  viewSelection?: number;
  historyEpoch?: number;
  pendingReading?: { storeId: string; sessionId: string };
  display?: NativeOutputDisplayState;
  openingOutputs?: NativeOpeningOutputs;
  /** The current, verified history baseline may read saved outputs before catchup ends. */
  readBaselineOutputs?: boolean;
  referencesVisible?: boolean;
  deferSourceRead?: boolean;
  available?: boolean;
  localPreviewAvailable?: boolean;
  localPreviewRefreshing?: boolean;
  onError?: (message: string) => void;
  onEdit: (file: OutputFileSummary, context?: OfficeEditContext) => Promise<void>;
  onRequestEdit?: (
    file: OutputFileSummary,
    context: OfficeEditContext,
    prompt: string,
    toDraft?: boolean,
  ) => Promise<OfficeRequestOutcome>;
  onRequestLocalEdit?: (
    target: Extract<SessionFileTarget, { kind: 'local-preview' }>,
    request: LocalOfficeRequest & { draft?: import('./output-files-bridge').OfficeInlineRequest },
  ) => Promise<OfficeRequestOutcome>;
  turnLabel: (runId: string) => string;
}) {
  const [focus, setFocus] = useState<{
    source: import('./content-references').ReferenceSource;
    revision: number;
  }>();
  function marks(target: Exclude<SessionFileTarget, { kind: 'plan-file-preview' }>) {
    const data: import('./use-office-marks').OfficeMarks = {
      kind: 'reference-marks',
      onEdit: (number, anchor) => {
        const item = input.quotes?.[number - 1];
        if (item && data.items.some((i) => i.number === number))
          input.onEditReference?.(item.id, anchor);
      },
      sourceHash: '',
      items: [],
    };
    input.quotes?.forEach(({ source }, i) => {
      if (source.kind === 'message') return;
      if (source.kind === 'local') {
        if (!('handleId' in target) || target.source?.identity !== source.origin.identity) return;
        data.sourceHash = source.sourceHash;
      } else {
        const file = input.quoteFiles?.find((f) => f.id === source.fileId);
        if (
          !file?.context ||
          'handleId' in target ||
          file.target.sessionId !== target.sessionId ||
          file.target.fileId !== target.fileId ||
          JSON.stringify(target.locator) !== JSON.stringify(file.target.locator)
        )
          return;
        data.sourceHash = file.context.sourceHash;
      }
      data.items.push({ selection: source.selection, number: i + 1 });
      if (focus?.source === source) {
        data.focus = i + 1;
        data.revision = focus.revision;
      }
    });
    return data.items.length ? data : undefined;
  }
  const [request, setRequest] = useState<{
    scope: string;
    rootKey?: string;
    value: SessionFileTabRequest;
    ownerRunId?: string;
  }>();
  const scopeKey = JSON.stringify([input.generation, input.storeId, input.sessionId]);
  // A pending session can retain covered display while Main prepares its active selection.
  const displayStoreId = input.storeId ?? input.pendingReading?.storeId;
  const displaySessionId = input.sessionId ?? input.pendingReading?.sessionId;
  const display = input.display?.storeId === displayStoreId ? input.display : undefined;
  const displayRoot = display?.roots.find((root) => root.sessionId === displaySessionId);
  const validOpening = (opening: NativeOpeningOutputs | undefined, sessionId?: string) =>
    input.available !== false &&
    opening &&
    opening.storeId === displayStoreId &&
    opening.rootSessionId === displaySessionId &&
    opening.sessionId === sessionId &&
    opening.epoch === display?.epoch &&
    opening.rootRevision === displayRoot?.revision
      ? opening
      : undefined;
  const opening = validOpening(input.openingOutputs, displaySessionId);
  const openingPages = useMemo(
    () => new Map(opening?.pages.map((page) => [openingPageKey(page.sessionId, page.runId), page])),
    [opening],
  );
  const authority = JSON.stringify([
    input.generation,
    displayStoreId,
    display?.subjectId,
    display?.epoch,
    // Without Main's live invalidation coverage, sharing is limited to this selection.
    displayRoot ? undefined : scopeKey,
    input.available === false,
  ]);
  const key = JSON.stringify([scopeKey, authority]);
  const displayKey = displayRoot
    ? JSON.stringify([
        JSON.stringify([input.generation, displayStoreId, displaySessionId]),
        authority,
      ])
    : key;
  const retained = useRef<
    | {
        bridge?: NativeBridge;
        authority: string;
        cache: NativeOutputReadCache;
      }
    | undefined
  >(undefined);
  const retired = useRef<NativeOutputReadCache[]>([]);
  if (retained.current?.bridge !== input.bridge || retained.current?.authority !== authority) {
    if (retained.current) {
      retained.current.cache.cover([]);
      retired.current.push(retained.current.cache);
    }
    retained.current = { bridge: input.bridge, authority, cache: new NativeOutputReadCache() };
  }
  const cache = retained.current.cache;
  const activation = cache.select(key);
  // Authority changes retire the display. Data changes only revalidate its read windows.
  const rootKey = JSON.stringify([displayKey, displayRoot?.revision]);
  cache.cover(
    input.available === false
      ? []
      : !displayRoot
        ? [rootKey]
        : display!.roots.map((root) =>
            JSON.stringify([
              JSON.stringify([
                JSON.stringify([input.generation, displayStoreId, root.sessionId]),
                authority,
              ]),
              root.revision,
            ]),
          ),
  );
  useLayoutEffect(() => {
    for (const previous of retired.current.splice(0)) previous.publish();
    cache.publish();
  });
  const reader = {
    bridge: input.bridge,
    generation: input.generation,
    storeId: input.storeId,
    cache,
    rootKey,
    available: input.available,
  };
  const sourcesKey = `sources/${rootKey}`;
  const sourceRevision = displayRoot?.sourcesRevision ?? input.revision;
  const revisions = new Map<string, number>();
  const aggregateRevisions = new Map<string, number>();
  for (const file of displayRoot?.files ?? []) {
    revisions.set(JSON.stringify([file.sessionId, file.runId]), file.revision);
    aggregateRevisions.set(
      file.sessionId,
      Math.max(file.revision, aggregateRevisions.get(file.sessionId) ?? 0),
    );
  }
  const fileRevision = (sessionId?: string, runId?: string) => {
    if (!displayRoot) return input.revision;
    if (!sessionId) return displayRoot.filesRevision;
    return Math.max(
      displayRoot.filesRevision,
      runId === undefined
        ? (aggregateRevisions.get(sessionId) ?? 0)
        : (revisions.get(JSON.stringify([sessionId, undefined])) ?? 0),
      runId === undefined ? 0 : (revisions.get(JSON.stringify([sessionId, runId])) ?? 0),
    );
  };
  const currentKey = useRef(key);
  currentKey.current = key;
  const [sourceState, setSourceState] = useState<{
    key: string;
    cache: NativeOutputReadCache;
    sources: NativeOutputSource[];
  }>();
  const [failedSourceRead, setFailedSourceRead] = useState<{
    key: string;
    cache: NativeOutputReadCache;
  }>();
  const sourceReadKey = JSON.stringify([rootKey, sourceRevision, activation]);
  const currentSourceRead = useRef(sourceReadKey);
  useLayoutEffect(() => {
    currentSourceRead.current = sourceReadKey;
  }, [sourceReadKey]);
  const observedSources =
    input.available === false
      ? undefined
      : sourceState?.key === rootKey && sourceState.cache === cache
        ? sourceState.sources
        : cache.peek<Versioned<NativeOutputSource[]>>(sourcesKey)?.value;
  const sources = observedSources ?? [];
  const sourcesByParent = useMemo(() => {
    const grouped = new Map<string, { source: NativeOutputSource; key: string }[]>();
    const candidates = new Map(
      (observedSources ?? []).map((source) => [nativeOutputSourceKey(source), source]),
    );
    for (const page of opening?.pages ?? []) {
      if (!page.child) continue;
      const source = {
        ...page.child,
        sessionId: page.sessionId,
        runId: page.runId,
        parentRunId: page.turnRunId,
      };
      const key = nativeOutputSourceKey(source);
      if (!candidates.has(key)) candidates.set(key, source);
    }
    for (const [key, source] of candidates) {
      const parent = grouped.get(source.parentRunId) ?? [];
      parent.push({ source, key });
      grouped.set(source.parentRunId, parent);
    }
    return grouped;
  }, [observedSources, opening]);
  const sourcesChecked =
    observedSources !== undefined ||
    (failedSourceRead?.key === sourceReadKey && failedSourceRead.cache === cache);
  useEffect(() => {
    if (
      input.available === false ||
      input.deferSourceRead ||
      !input.bridge ||
      !input.storeId ||
      !input.sessionId
    )
      return;
    const cached = cache.get<Versioned<NativeOutputSource[]>>(sourcesKey);
    if (cached?.revision === sourceRevision) {
      setSourceState({ key: rootKey, cache, sources: cached.value });
      return;
    }
    let cancelled = false;
    let failures = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const current = () =>
      !cancelled && currentSourceRead.current === sourceReadKey && cache.valid(rootKey);
    const read = async () => {
      if (!current()) return;
      try {
        const result = await input.bridge!.request({
          method: 'outputs.sources',
          generation: input.generation,
          scope: { storeId: input.storeId!, sessionId: input.sessionId! },
        });
        if (!current()) return;
        if (
          !result ||
          !('kind' in result) ||
          !('scope' in result) ||
          !('sources' in result) ||
          result.kind !== 'outputs.sources' ||
          result.scope.storeId !== input.storeId ||
          result.scope.sessionId !== input.sessionId
        )
          throw Error('output_sources_scope_changed');
        cache.set(sourcesKey, { revision: sourceRevision, value: result.sources });
        setSourceState({ key: rootKey, cache, sources: result.sources });
      } catch (error) {
        if (!current()) return;
        if (outputReadRevoked(error)) {
          cache.delete(sourcesKey);
          setSourceState({ key: rootKey, cache, sources: [] });
        }
        setFailedSourceRead({ key: sourceReadKey, cache });
        retry = setTimeout(
          () => {
            void read();
          },
          500 * 2 ** Math.min(failures++, 4),
        );
      }
    };
    void read();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [
    input.bridge,
    input.generation,
    input.storeId,
    input.sessionId,
    rootKey,
    cache,
    input.available,
    input.deferSourceRead,
    sourceRevision,
    sourceReadKey,
    sourcesKey,
  ]);
  useEffect(() => {
    if (request && request.scope !== key)
      setRequest((previous) => (previous?.scope === key ? previous : undefined));
  }, [key, request]);
  const sequence = useRef(0);
  const uploadView = JSON.stringify([key, input.viewSelection, input.historyEpoch]);
  const currentUploadView = useRef(uploadView);
  const openingUploads = useRef(new Set<string>());
  const uploadHandles = useRef(new Map<string, string>());
  useLayoutEffect(() => {
    if (currentUploadView.current === uploadView) return;
    currentUploadView.current = uploadView;
    uploadHandles.current.clear();
  }, [uploadView]);
  const operationHandlers = useRef({ onEdit: input.onEdit, onError: input.onError });
  useLayoutEffect(() => {
    operationHandlers.current = { onEdit: input.onEdit, onError: input.onError };
  });
  const readable = !!(
    input.bridge &&
    input.storeId &&
    input.sessionId &&
    input.available !== false
  );
  const canOperate = () => readable && currentKey.current === key && cache.valid(rootKey);
  const actions = {
    onOpen: (file: OutputFileSummary) => {
      if (!canOperate()) return;
      setRequest({
        scope: key,
        rootKey,
        ownerRunId: file.ownerRunId,
        value: { target: target(file), title: file.name, requestId: ++sequence.current },
      });
    },
    onOpenInApp: async (file: OutputFileSummary) => {
      if (!canOperate()) return;
      // SVGs can contain active content. Use Kite's offline renderer on both entry points.
      if (/\.svg$/i.test(file.name)) return actions.onOpen(file);
      try {
        await input.bridge?.request({
          method: 'outputs.openInApp',
          generation: input.generation,
          target: target(file),
        });
      } catch (error) {
        if (!canOperate()) return;
        const code = error instanceof Error ? error.message : undefined;
        operationHandlers.current.onError?.(
          code === 'output_open_in_app_unsupported'
            ? displayText('content', 'cannotOpenDirectlyUseSaveAs')
            : code === 'output_open_in_app_failed'
              ? displayText('content', 'couldNotOpenFileCheckDefaultApp')
              : displayText('content', 'cannotOpenInDesktopAppRetry'),
        );
      }
    },
    onSave: (file: OutputFileSummary) => {
      if (!canOperate()) return;
      void input.bridge
        ?.request({ method: 'outputs.save', generation: input.generation, target: target(file) })
        .catch(() =>
          operationHandlers.current.onError?.(displayText('content', 'saveFailedRetry')),
        );
    },
    onReveal: async (file: OutputFileSummary) => {
      if (!canOperate()) return;
      try {
        await input.bridge?.request({
          method: 'outputs.reveal',
          generation: input.generation,
          target: target(file),
        });
      } catch {
        if (canOperate())
          operationHandlers.current.onError?.(displayText('content', 'cannotRevealFileRetry'));
      }
    },
    onEdit: (file: OutputFileSummary, context?: OfficeEditContext) => {
      if (!canOperate()) return;
      void operationHandlers.current
        .onEdit(file, context)
        .catch(() =>
          operationHandlers.current.onError?.(displayText('content', 'cannotAttachFileRetry')),
        );
    },
  };
  const cachedWindow = (window: string) =>
    cache.valid(rootKey) ? cache.peek<Versioned<FilePage>>(`window/${window}`)?.value : undefined;
  const hasCards = (window: string) => !!cachedWindow(window)?.items.length;
  const turnOutputFacts = (
    sessionId: string | undefined,
    turnId: string,
    childOpening?: NativeOpeningOutputs,
  ) => {
    const runId = nativeOutputRunId(turnId, displayStoreId, sessionId ?? displaySessionId);
    if (!runId) return [];
    const child = sessionId !== undefined && sessionId !== displaySessionId;
    const related = child
      ? sources.filter((source) => source.sessionId === sessionId && source.runId === runId)
      : (sourcesByParent.get(runId) ?? []).map(({ source }) => source);
    return [
      input.bridge,
      cache,
      rootKey,
      readable,
      !child && input.readBaselineOutputs === true,
      sourcesChecked,
      child ? validOpening(childOpening, sessionId) : opening,
      fileRevision(sessionId, runId),
      JSON.stringify(
        related.map((source) => [
          source,
          fileRevision(source.sessionId, source.runId),
          !child && input.turnLabel(source.runId),
        ]),
      ),
    ];
  };
  return {
    turnOutputFacts,
    openDelivery: (file: OutputFileSummary) =>
      canOpenPreviewInDefaultApp(file.name) ? actions.onOpenInApp(file) : actions.onOpen(file),
    // Without related child sources, all ordinary turns share these output invalidations.
    plainTurnFacts: sourcesByParent.size
      ? undefined
      : [
          cache,
          rootKey,
          readable,
          input.readBaselineOutputs === true,
          sourcesChecked,
          opening,
          displayRoot?.filesRevision ?? input.revision,
          JSON.stringify(displayRoot?.files),
        ],
    libraryFileTarget: (file: OutputFileSummary) => {
      if (!readable || !cache.valid(rootKey) || file.storeId !== input.storeId)
        return 'unavailable';
      if (file.sessionId !== input.sessionId) {
        if (!sourcesChecked) return 'pending';
        if (
          !sources.some(
            (source) => source.sessionId === file.sessionId && source.runId === file.ownerRunId,
          )
        )
          return 'unavailable';
      }
      return target(file);
    },
    openUpload: async (file: NativeUploadTarget | NativeLocalAttachmentTarget) => {
      const { bridge, generation, viewSelection, historyEpoch } = input;
      if (
        !bridge ||
        viewSelection === undefined ||
        historyEpoch === undefined ||
        input.available === false ||
        currentUploadView.current !== uploadView
      )
        return;
      const pending = JSON.stringify([uploadView, file.key]);
      if (openingUploads.current.has(pending)) return;
      openingUploads.current.add(pending);
      const requestId = ++sequence.current;
      try {
        const result = await bridge.request({
          method: 'input.file.preview',
          generation,
          viewSelection,
          historyEpoch,
          messageId: file.messageId,
          ...('referenceId' in file
            ? { referenceId: file.referenceId }
            : { fileIndex: file.fileIndex }),
        });
        if (
          !result ||
          !('kind' in result) ||
          result.kind !== 'input.file.preview' ||
          !('handleId' in result)
        )
          throw Error('local_preview_unavailable');
        if (
          currentUploadView.current !== uploadView ||
          sequence.current !== requestId ||
          result.storeId !== input.storeId ||
          result.sessionId !== input.sessionId ||
          result.name !== file.name ||
          ('referenceId' in file && result.mediaType !== file.mediaType)
        ) {
          if (uploadHandles.current.get(file.key) !== result.handleId)
            void bridge
              .request({ method: 'localPreview.release', generation, handleId: result.handleId })
              .catch(() => {});
          return;
        }
        uploadHandles.current.set(file.key, result.handleId);
        setRequest({
          scope: key,
          value: {
            target: {
              kind: 'local-preview',
              ...('referenceId' in file ? { uploaded: true as const } : {}),
              handleId: result.handleId,
              storeId: result.storeId,
              sessionId: result.sessionId,
              name: result.name,
              mediaType: result.mediaType,
              ...(result.sourceIdentity
                ? {
                    source: {
                      ...('referenceId' in file
                        ? { kind: 'upload' as const, referenceId: file.referenceId }
                        : { kind: 'attachment' as const, fileIndex: file.fileIndex }),
                      messageId: file.messageId,
                      identity: result.sourceIdentity,
                      lease: { generation, viewSelection, historyEpoch },
                    },
                  }
                : {}),
            },
            title: result.name,
            requestId,
          },
        });
      } catch {
        if (currentUploadView.current === uploadView && sequence.current === requestId) {
          operationHandlers.current.onError?.(
            displayText('content', 'checkTheAttachmentAndRetryPreview'),
          );
        }
      } finally {
        openingUploads.current.delete(pending);
      }
    },
    closeFile: (file: SessionFileTarget) => {
      if ('handleId' in file) {
        if (file.uploaded) {
          for (const [key, id] of uploadHandles.current)
            if (id === file.handleId) uploadHandles.current.delete(key);
        }
        void input.bridge
          ?.request({
            method: 'localPreview.release',
            generation: input.generation,
            handleId: file.handleId,
          })
          .catch(() => {});
      }
    },
    locateReference: (
      source: import('./content-references').ReferenceSource,
      files: readonly import('./output-files-bridge').OutputDraftFile[],
    ) => {
      if (!canOperate() || !input.storeId || !input.sessionId) return;
      setFocus((last) => ({ source, revision: (last?.revision ?? 0) + 1 }));
      if (source.kind === 'output') {
        const file = files.find((f) => f.id === source.fileId);
        if (file)
          setRequest({
            scope: key,
            rootKey,
            ownerRunId: file.ownerRunId,
            value: { target: file.target, title: file.name, requestId: ++sequence.current },
          });
      } else if (source.kind === 'local') {
        const file = {
          kind: 'local-preview' as const,
          storeId: input.storeId,
          sessionId: input.sessionId,
          handleId: crypto.randomUUID(),
          name: source.name,
          mediaType: '',
          ...(source.origin.kind === 'upload' ? { uploaded: true as const } : {}),
          source: {
            ...source.origin,
            lease: { generation: -1, viewSelection: -1, historyEpoch: -1 },
          },
        };
        setRequest({
          scope: key,
          value: { target: file, title: file.name, requestId: ++sequence.current },
        });
      }
    },
    openPreview: (file: Exclude<SessionFileTarget, OutputFileTarget>) => {
      if (file.storeId !== input.storeId || file.sessionId !== input.sessionId) return;
      setRequest({
        scope: key,
        value: { target: file, title: file.name, requestId: ++sequence.current },
      });
    },
    request:
      request &&
      request.scope === key &&
      request.value.target.storeId === input.storeId &&
      (request.value.target.sessionId === input.sessionId ||
        (!('handleId' in request.value.target) &&
          ((request.rootKey === rootKey && observedSources === undefined) ||
            sources.some(
              (source) =>
                source.sessionId === request.value.target.sessionId &&
                source.runId === request.ownerRunId,
            ))))
        ? request.value
        : undefined,
    references: (
      <OutputReferenceReaders
        {...reader}
        sessionId={input.sessionId}
        turnLabel={input.turnLabel}
        sources={sources}
        fileRevision={fileRevision}
        actions={actions}
        readEnabled={input.referencesVisible}
      />
    ),
    renderTurnOutputs: ({
      turnId,
      finalReplyText,
    }: {
      turnId: string;
      finalReplyText?: string;
    }) => {
      const runId = nativeOutputRunId(turnId, displayStoreId, displaySessionId);
      if (!runId) return null;
      const childSources = sourcesByParent.get(runId) ?? [];
      const windows = [
        outputWindowKey(rootKey, displaySessionId, runId),
        ...childSources.map(({ source, key }) =>
          outputWindowKey(rootKey, source.sessionId, source.runId, key),
        ),
      ];
      return (
        <TurnOutputSlot
          key={`${displayKey}/${turnId}`}
          readable={readable}
          readBaselineOutputs={input.readBaselineOutputs}
          hasCards={() =>
            windows.some(hasCards) ||
            (opening?.pages.some((page) => page.turnRunId === runId && page.items.length > 0) ??
              false)
          }
        >
          <OutputFileReader
            {...reader}
            sessionId={displaySessionId}
            runId={runId}
            finalReplyText={finalReplyText}
            opening={opening}
            openingPage={openingPages.get(openingPageKey(displaySessionId, runId))}
            fileRevision={fileRevision(displaySessionId, runId)}
            actions={actions}
          />
          {childSources.map(({ source, key }) => (
            <OutputFileReader
              key={key}
              {...reader}
              sessionId={source.sessionId}
              runId={source.runId}
              sourceKey={key}
              opening={opening}
              openingPage={openingPages.get(openingPageKey(source.sessionId, source.runId))}
              fileRevision={fileRevision(source.sessionId, source.runId)}
              sourceLabel={displayText('content', 'fromSubagent', {
                0: String(source.name),
                1: String(input.turnLabel(source.runId)),
              })}
              actions={actions}
            />
          ))}
        </TurnOutputSlot>
      );
    },
    renderChildTurnOutputs: (
      sessionId: string,
      { turnId, finalReplyText }: { turnId: string; finalReplyText?: string },
      childOpening?: NativeOpeningOutputs,
    ) => {
      const runId = nativeOutputRunId(turnId, displayStoreId, sessionId);
      if (!runId) return null;
      const source = sources.find(
        (source) => source.sessionId === sessionId && source.runId === runId,
      );
      const opening = validOpening(childOpening, sessionId);
      const openingPage = opening?.pages.find(
        (page) => page.sessionId === sessionId && page.runId === runId,
      );
      if (!source && !openingPage && sourcesChecked) return null;
      const sourceKey = source && nativeOutputSourceKey(source);
      const window = outputWindowKey(rootKey, sessionId, runId, sourceKey);
      return (
        <TurnOutputSlot
          key={`${displayKey}/${sessionId}/${runId}`}
          readable={readable}
          hasCards={() => (openingPage?.items.length ?? 0) > 0 || (!!source && hasCards(window))}
        >
          {(source || openingPage) && (
            <OutputFileReader
              {...reader}
              sessionId={sessionId}
              runId={runId}
              finalReplyText={finalReplyText}
              sourceKey={sourceKey}
              opening={opening}
              openingPage={openingPage}
              fileRevision={fileRevision(sessionId, runId)}
              actions={actions}
            />
          )}
        </TurnOutputSlot>
      );
    },
    renderFile: ({
      target: source,
      visible = true,
    }: {
      target: Exclude<SessionFileTarget, { kind: 'plan-file-preview' }>;
      visible?: boolean;
    }) =>
      'handleId' in source ? (
        <RestorableLocalFilePreview
          marks={marks(source)}
          key={source.handleId}
          bridge={input.bridge}
          generation={input.generation}
          target={source}
          refreshing={input.localPreviewRefreshing}
          scope={
            input.available !== false &&
            input.localPreviewAvailable !== false &&
            input.storeId === source.storeId &&
            input.sessionId === source.sessionId &&
            input.viewSelection !== undefined &&
            input.historyEpoch !== undefined
              ? {
                  generation: input.generation,
                  viewSelection: input.viewSelection,
                  historyEpoch: input.historyEpoch,
                }
              : undefined
          }
          visible={visible}
          scopeUnavailable={
            input.available === false &&
            input.storeId === source.storeId &&
            input.sessionId === source.sessionId &&
            !input.pendingReading
          }
          onError={(message) => operationHandlers.current.onError?.(message)}
          onRequestEdit={
            input.onRequestLocalEdit
              ? (request, resolvedTarget) => input.onRequestLocalEdit!(resolvedTarget, request)
              : undefined
          }
        />
      ) : (
        <NativeFilePreview
          marks={marks(source)}
          bridge={input.bridge}
          generation={input.generation}
          target={source}
          onEdit={actions.onEdit}
          onRequestEdit={input.onRequestEdit}
          onSave={(file) =>
            input.bridge?.request({
              method: 'outputs.save',
              generation: input.generation,
              target: target(file),
            })
          }
          onError={(message) => operationHandlers.current.onError?.(message)}
        />
      ),
  };
}
// Share an observer for the existing turn boxes within this reading viewport.
const turnObservers = new WeakMap<Element, IntersectionObserver>();
const turnReaders = new WeakMap<Element, (nearby: boolean) => void>();
const TurnOutputReadContext = createContext<boolean | undefined>(undefined);

function TurnOutputSlot({
  children,
  readable,
  readBaselineOutputs = false,
  hasCards,
}: {
  children: ReactNode;
  readable: boolean;
  readBaselineOutputs?: boolean;
  hasCards: () => boolean;
}) {
  const turn = useContext(ConversationTurnElementContext);
  // Undefined until the first visit. Afterwards retain the cards while new reads follow visibility.
  const [nearby, setNearby] = useState<boolean>();
  const conversationActive = useConversationReadActive();
  const readActive = readable && (conversationActive || readBaselineOutputs);
  useEffect(() => {
    if (!readActive) return;
    const target = turn?.current;
    const viewport = target?.closest('.conversation-viewport');
    const Observer = target?.ownerDocument.defaultView?.IntersectionObserver;
    if (!target || !viewport || !Observer) {
      setNearby(true);
      return;
    }
    let observer = turnObservers.get(viewport);
    if (!observer) {
      observer = new Observer(
        (entries) => {
          for (const entry of entries) turnReaders.get(entry.target)?.(entry.isIntersecting);
        },
        { root: viewport, rootMargin: '300px 0px' },
      );
      turnObservers.set(viewport, observer);
    }
    turnReaders.set(target, (visible) => {
      setNearby((previous) => (visible || previous !== undefined ? visible : undefined));
    });
    observer.observe(target);
    return () => {
      observer.unobserve(target);
      turnReaders.delete(target);
    };
  }, [readActive, turn]);
  return nearby !== undefined || hasCards() ? (
    <TurnOutputReadContext value={readActive && nearby === true}>{children}</TurnOutputReadContext>
  ) : null;
}
const openingPageKey = (sessionId?: string, runId?: string) => JSON.stringify([sessionId, runId]);
function outputWindowKey(rootKey: string, sessionId?: string, runId?: string, sourceKey?: string) {
  return JSON.stringify([rootKey, sessionId, runId, sourceKey]);
}
type FilePage = Pick<OutputFilesPage, 'items' | 'nextCursor' | 'revision'>;
type Versioned<T> = { revision: number; value: T };

function outputReadRevoked(error: unknown) {
  if (!(error instanceof Error)) return false;
  switch (error.message) {
    case 'output_scope_denied':
    case 'output_scope_unavailable':
    case 'output_source_unavailable':
      return true;
    default:
      return false;
  }
}

type OutputReadState = {
  page?: FilePage;
  loading: boolean;
  more: () => void;
};
type OutputReaderInput = {
  finalReplyText?: string;
  cache: NativeOutputReadCache;
  rootKey: string;
  available?: boolean;
  readEnabled?: boolean;
  fileRevision: number;
  bridge?: NativeBridge;
  generation: number;
  storeId?: string;
  sessionId?: string;
  runId?: string;
  sourceKey?: string;
  sourceLabel?: string;
  opening?: NativeOpeningOutputs;
  openingPage?: NativeOpeningOutputs['pages'][number];
  onState?: (key: string, state: OutputReadState) => void;
  actions: Omit<OutputFilesProps, 'items'>;
};

// A parent retains "more" across reads. Keep that callback's closure limited to
// the current page so it cannot link prior reference maps and session trees.
function useOutputPaging(page: FilePage | undefined, scrollPaging: boolean) {
  const pageRef = useRef(page);
  pageRef.current = page;
  const [read, setRead] = useState<{ cursor: string }>();
  const requestedPage = useRef<FilePage | undefined>(undefined);
  const more = useCallback(() => {
    if (!page?.nextCursor || pageRef.current !== page) return;
    if (scrollPaging && requestedPage.current === page) return;
    requestedPage.current = page;
    setRead({ cursor: page.nextCursor });
  }, [page, scrollPaging]);
  return { pageRef, read, setRead, more };
}

function OutputFileReader(input: OutputReaderInput) {
  const active = useConversationReadActive();
  const turnActive = useContext(TurnOutputReadContext);
  const readActive = input.readEnabled !== false && (turnActive ?? active);
  const readScopeValid = () => input.cache.valid(input.rootKey);
  const scopeValid = useSyncExternalStore(input.cache.subscribe, readScopeValid, readScopeValid);
  const windowKey = outputWindowKey(input.rootKey, input.sessionId, input.runId, input.sourceKey);
  const cacheKey = `window/${windowKey}`;
  const [saved, savePage] = useState(() => ({
    key: windowKey,
    cache: input.cache,
    page: input.cache.peek<Versioned<FilePage>>(cacheKey)?.value,
    revoked: false,
  }));
  const current = saved.cache === input.cache && saved.key === windowKey ? saved : undefined;
  const opening = useMemo<FilePage | undefined>(
    () =>
      input.opening && input.openingPage
        ? {
            items: input.openingPage.items,
            nextCursor: input.openingPage.nextCursor,
            revision: input.opening.snapshotCursor,
          }
        : undefined,
    [input.opening, input.openingPage],
  );
  const page =
    !scopeValid || input.available === false || current?.revoked
      ? undefined
      : (current?.page ?? input.cache.peek<Versioned<FilePage>>(cacheKey)?.value ?? opening);
  const setPage = useCallback(
    (page: FilePage | undefined, revoked = false) =>
      savePage({ key: windowKey, cache: input.cache, page, revoked }),
    [windowKey, input.cache],
  );
  const seedRevision = input.opening?.fileRevision;
  useLayoutEffect(() => {
    if (
      opening &&
      scopeValid &&
      input.available !== false &&
      !current?.revoked &&
      seedRevision !== undefined &&
      seedRevision >= input.fileRevision &&
      !input.cache.peek(cacheKey)
    )
      input.cache.set(cacheKey, { revision: input.fileRevision, value: opening });
  }, [
    opening,
    scopeValid,
    input.available,
    input.fileRevision,
    input.cache,
    cacheKey,
    seedRevision,
    current?.revoked,
  ]);
  const [loading, setLoading] = useState(false);
  const scrollPaging = input.onState !== undefined;
  const { pageRef, read, setRead, more } = useOutputPaging(page, scrollPaging);
  const [retryRevision, setRetryRevision] = useState(0);
  const readFailures = useRef(0);
  const lastRevision = useRef<string | undefined>(undefined);
  const readKey = JSON.stringify([
    windowKey,
    input.fileRevision,
    retryRevision,
    read?.cursor,
    readActive,
  ]);
  const currentRead = useRef(readKey);
  useLayoutEffect(() => {
    currentRead.current = readKey;
  }, [readKey]);
  useEffect(() => {
    if (
      input.available === false ||
      !scopeValid ||
      !readActive ||
      !input.bridge ||
      !input.storeId ||
      !input.sessionId
    )
      return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let retryContinuation = false;
    const current = () =>
      !cancelled && currentRead.current === readKey && input.cache.valid(input.rootKey);
    const revision = `${windowKey}/${input.fileRevision}/${retryRevision}`;
    const continuation = lastRevision.current === revision;
    const readCursor =
      continuation && (!scrollPaging || read?.cursor === pageRef.current?.nextCursor)
        ? read?.cursor
        : undefined;
    lastRevision.current = revision;
    if (!readCursor && retryRevision === 0) {
      const cached = input.cache.get<Versioned<FilePage>>(cacheKey);
      if (cached?.revision === input.fileRevision && (scrollPaging || !cached.value.nextCursor)) {
        setPage(cached.value);
        setLoading(false);
        return;
      }
    }
    setLoading(true);
    const query = (beforeKey?: string) =>
      input.cache.read(JSON.stringify(['page', revision, beforeKey]), async () => {
        const result = await input.bridge!.request({
          method: 'outputs.query',
          generation: input.generation,
          scope: { storeId: input.storeId!, sessionId: input.sessionId! },
          runId: input.runId,
          limit: 50,
          beforeKey,
        });
        if (
          !result ||
          !('kind' in result) ||
          !('page' in result) ||
          result.kind !== 'outputs.page' ||
          result.page.scope.storeId !== input.storeId ||
          result.page.scope.sessionId !== input.sessionId ||
          !outputPageMatches(result.page, {
            storeId: input.storeId,
            sessionId: input.sessionId,
            runId: input.runId,
          })
        )
          throw Error('output_scope_changed');
        const { items, nextCursor, revision } = result.page;
        if (beforeKey && beforeKey === nextCursor) throw Error('output_cursor_repeated');
        return { items, nextCursor, revision } satisfies FilePage;
      });
    void query(readCursor)
      .then(async (head) => {
        if (!current()) return;
        const previous = pageRef.current;
        if (readCursor && previous && previous.revision !== head.revision) {
          // Never merge a continuation from a different storage snapshot.
          setRetryRevision((value) => value + 1);
          return;
        }
        let incoming = head;
        if (!readCursor) {
          // Rebuild the loaded window atomically. Retaining an old tail can resurrect
          // a superseded delivery that the authoritative head no longer contains.
          // The inline list shows the complete current snapshot without a manual
          // continuation. The summary panel keeps its existing scroll paging.
          const wanted = scrollPaging ? Math.max(50, previous?.items.length ?? 0) : Infinity;
          const items = [...head.items];
          const keys = new Set(items.map(outputTargetKey));
          const seen = new Set<string>();
          while (incoming.nextCursor && items.length < wanted) {
            if (!current()) return;
            const cursor = incoming.nextCursor;
            if (seen.has(cursor)) throw Error('output_cursor_repeated');
            seen.add(cursor);
            const next = await query(cursor);
            if (!current()) return;
            if (next.revision !== incoming.revision) throw Error('output_snapshot_changed');
            for (const item of next.items) {
              const key = outputTargetKey(item);
              if (keys.has(key)) continue;
              keys.add(key);
              items.push(item);
            }
            incoming = { ...incoming, nextCursor: next.nextCursor, items };
          }
        }
        if (!current()) return;
        const updated =
          previous && readCursor
            ? {
                ...incoming,
                items: [
                  ...previous.items,
                  ...incoming.items.filter(
                    (item) =>
                      !previous.items.some((old) => outputTargetKey(old) === outputTargetKey(item)),
                  ),
                ],
              }
            : incoming;
        input.cache.set(cacheKey, { revision: input.fileRevision, value: updated });
        setPage(updated);
        readFailures.current = 0;
      })
      .catch((error: unknown) => {
        if (!current()) return;
        const revoked = outputReadRevoked(error);
        if (revoked) {
          input.cache.delete(cacheKey);
          setPage(undefined, true);
        }
        const retryCursor = scrollPaging && !revoked ? readCursor : undefined;
        retryContinuation = retryCursor !== undefined;
        retry = setTimeout(
          () => {
            if (retryCursor) setRead({ cursor: retryCursor });
            else setRetryRevision((value) => value + 1);
          },
          500 * 2 ** Math.min(readFailures.current++, 4),
        );
      })
      .finally(() => {
        if (current() && !retryContinuation) setLoading(false);
      });
    return () => {
      clearTimeout(retry);
      cancelled = true;
    };
  }, [
    input.bridge,
    input.generation,
    input.storeId,
    input.sessionId,
    input.runId,
    input.fileRevision,
    windowKey,
    readKey,
    input.rootKey,
    cacheKey,
    input.cache,
    input.available,
    readActive,
    retryRevision,
    read,
    pageRef,
    setRead,
    setPage,
    scopeValid,
    scrollPaging,
  ]);
  const { onState } = input;
  useLayoutEffect(() => {
    onState?.(windowKey, { page, loading, more });
  }, [onState, windowKey, page, loading, more]);
  const ordered = useReplyFiles(input, page);
  if (input.onState) return null;
  const items = input.sourceLabel
    ? ordered.map((file) => ({ ...file, sourceLabel: input.sourceLabel }))
    : ordered;
  return (
    <OutputFiles
      items={items}
      onOpen={input.actions.onOpen}
      onOpenInApp={input.actions.onOpenInApp}
      onSave={input.actions.onSave}
      onReveal={input.actions.onReveal}
    />
  );
}

function outputTargetKey(file: OutputFileTarget) {
  return JSON.stringify([
    file.storeId,
    file.sessionId,
    file.fileId,
    file.locator.kind,
    file.locator.kind === 'legacy-operation' ? file.locator.executionId : file.locator.key,
  ]);
}
function outputPageMatches(
  page: OutputFilesPage,
  input: Pick<OutputReaderInput, 'storeId' | 'sessionId' | 'runId'>,
) {
  return (
    page.items.every(
      (file) =>
        file.storeId === input.storeId &&
        file.sessionId === input.sessionId &&
        (!input.runId || file.ownerRunId === input.runId),
    ) &&
    page.collections.every((collection) => !input.runId || collection.ownerRunId === input.runId)
  );
}

export interface NativeUploadTarget {
  key: string;
  messageId: string;
  referenceId: string;
  name: string;
  mediaType: string;
}

export interface NativeLocalAttachmentTarget {
  key: string;
  messageId: string;
  fileIndex: number;
  name: string;
}

/** Each source retains its own cursor/revision; combining references never changes ownership. */
function OutputReferenceReaders(
  input: Omit<OutputReaderInput, 'fileRevision'> & {
    sources: readonly NativeOutputSource[];
    turnLabel: (runId: string) => string;
    fileRevision: (sessionId?: string, runId?: string) => number;
  },
) {
  const localize = useTranslation('content');

  useSyncExternalStore(input.cache.subscribe, input.cache.snapshot, input.cache.snapshot);
  const scopeValid = input.cache.valid(input.rootKey);
  const [states, setStates] = useState(() => new Map<string, OutputReadState>());
  const publish = useCallback((key: string, state: OutputReadState) => {
    setStates((previous) => new Map(previous).set(key, state));
  }, []);
  const readers = [
    ...(input.sessionId
      ? [
          {
            sessionId: input.sessionId,
            runId: undefined,
            sourceLabel: undefined,
            sourceKey: undefined,
          },
        ]
      : []),
    ...input.sources.map((source) => ({
      sessionId: source.sessionId,
      runId: source.runId,
      sourceLabel: localize('fromSubagent', {
        0: String(source.name),
        1: String(input.turnLabel(source.runId)),
      }),
      sourceKey: nativeOutputSourceKey(source),
    })),
  ].map((source) => ({
    ...source,
    key: outputWindowKey(input.rootKey, source.sessionId, source.runId, source.sourceKey),
  }));
  const unique = [...new Map(readers.map((source) => [source.key, source])).values()];
  const membership = JSON.stringify(unique.map((source) => source.key));
  useEffect(() => {
    const retained = new Set<string>(JSON.parse(membership));
    setStates((previous) =>
      [...previous.keys()].every((key) => retained.has(key))
        ? previous
        : new Map([...previous].filter(([key]) => retained.has(key))),
    );
  }, [membership]);
  const active = unique.flatMap((source) => {
    const state = states.get(source.key);
    return state ? [{ source, state }] : [];
  });
  const items = [
    ...new Map(
      active.flatMap(({ source, state }) =>
        (state.page?.items ?? []).map(
          (file) =>
            [
              outputTargetKey(file),
              source.sourceLabel ? { ...file, sourceLabel: source.sourceLabel } : file,
            ] as const,
        ),
      ),
    ).values(),
  ];
  const next = active.find(({ state }) => state.page?.nextCursor);
  const references = {
    onOpen: input.actions.onOpen,
    onReveal: input.actions.onReveal,
    items: scopeValid && input.available !== false ? items : [],
    onMore: scopeValid && input.available !== false ? next?.state.more : undefined,
    moreDisabled: active.length < unique.length || active.some(({ state }) => state.loading),
  };
  return (
    <>
      {unique.map((source) => (
        <OutputFileReader
          key={source.key}
          cache={input.cache}
          rootKey={input.rootKey}
          available={input.available}
          bridge={input.bridge}
          generation={input.generation}
          storeId={input.storeId}
          actions={input.actions}
          readEnabled={input.readEnabled}
          sessionId={source.sessionId}
          runId={source.runId}
          sourceKey={source.sourceKey}
          fileRevision={input.fileRevision(source.sessionId, source.runId)}
          onState={publish}
        />
      ))}
      <OutputReferences {...references} />
    </>
  );
}

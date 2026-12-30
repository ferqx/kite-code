import { expect } from 'bun:test';
import type { Message } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { controlCacheAccounting } from '../../../../packages/ui/test/conversation-cache-accounting.fixture';
import type {
  NativeBridge,
  NativeEvent,
  NativeRequest,
  NativeResult,
  NativeState,
} from '../../src/native-bridge';
import { backgroundItem } from '../background-item.fixture';
import { installImagePreviewWorker } from '../image-preview-worker.fixture';
import { loadNativeDesktop } from '../native-desktop.fixture';
import { nextDesktopPresentation, prepareDesktopDom } from '../native-page-dom.fixture';

const { createRoot, NativeDesktop } = await loadNativeDesktop();

export const final = '项目包含 Core、Desktop 与共享 UI。';
export const summary = 'PRIVATE_COMPRESSION_SUMMARY';
export const raw = 'ORIGINAL_TOOL_RECEIPT';
export const planMarkdown = '# 原方案\n\n本次读取的版本。';
const planReceipt = JSON.stringify({ plan: { body: planMarkdown } });
export const elapsedTrigger = 'button.agent-turn-summary';
type Reader = 'runs' | 'tools';
export function fixture(
  failTools = false,
  failRuns = false,
  withImage = false,
  options: {
    permissionUnavailable?: boolean;
    missingRuns?: boolean;
    missingTools?: boolean;
    lateChild?: boolean;
    historyCatchup?: boolean;
    unavailableModel?: boolean;
    drafts?: Readonly<Record<string, string>>;
    recentTail?: boolean;
    foldedReads?: boolean;
    permissionDuringCatchup?: boolean;
    openMessageFile?: () => Promise<NativeResult>;
    localPreviewRequest?: (request: NativeRequest) => Promise<NativeResult>;
    planningStop?: 'skip' | 'manual';
    skillStop?: boolean;
    openingWindow?: 'active' | 'completed';
    interruptedReply?:
      | 'alone'
      | 'empty'
      | 'resumed'
      | 'retried'
      | 'unrelated'
      | 'ordinary'
      | 'retrying'
      | 'cancelled-retries'
      | 'live';
  } = {},
) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const accounting = controlCacheAccounting(dom.window);
  const flushCacheCosts = () => act(async () => accounting.flush());
  const restore = prepareDesktopDom(dom);
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });

  const restoreWorker = withImage ? installImagePreviewWorker() : () => {};
  const base = backgroundItem();
  const work = { rootWorkCommandId: 'original', rootWorkSeq: '1' };
  const retryChain =
    options.interruptedReply === 'retrying' || options.interruptedReply === 'cancelled-retries';
  const activeReply =
    options.interruptedReply === 'live' || options.interruptedReply === 'retrying';
  const stopped = options.planningStop || options.interruptedReply === 'cancelled-retries';
  const attempts = retryChain
    ? Array.from({ length: 6 }, (_, index) => ({
        ...base.execution,
        ...work,
        id: 'attempt-' + index,
        runId: 'old-run',
        kind: 'model' as const,
        status: 'failed' as const,
        result: { code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:stream_incomplete', incomplete: true },
        ...(index
          ? {
              modelRetry: {
                previousExecutionId: 'attempt-' + (index - 1),
                attempt: index + 1,
                maxAttempts: null,
                reason: 'stream_incomplete' as const,
              },
            }
          : {}),
      }))
    : [];
  if (options.interruptedReply === 'cancelled-retries') {
    // An intermediate transport failure can have no visible output at all.
    const next = attempts[3]!;
    attempts.splice(3, 0, { ...next, id: 'empty-retry', modelRetry: { ...next.modelRetry! } });
    next.modelRetry!.previousExecutionId = 'empty-retry';
    for (const [index, attempt] of attempts.entries())
      if (attempt.modelRetry) attempt.modelRetry.attempt = index + 1;
  }
  const nextSeq = retryChain
    ? '11'
    : options.recentTail
      ? '410'
      : options.interruptedReply
        ? '8'
        : '6';
  const session = { ...base.rootSession, nextSeq };
  const stoppedRun = {
    ...base.run!,
    id: 'old-run',
    sessionId: 'root',
    status: 'cancelled' as const,
    isActive: false,
    finishedAt: 3000,
    reason: 'cancel_requested',
  };
  const earlierRun = {
    ...stoppedRun,
    id: 'archived-run',
    originCommandId: 'archived-input',
    status: 'completed' as const,
    reason: null,
    createdAt: 1000,
    finishedAt: 3_601_000,
  };
  let selected = options.openingWindow ? 'other' : 'root',
    revision = 1,
    viewSelection = 1,
    historyEpoch = 0,
    holdSelection = false;
  let newWindowAvailable = !options.openingWindow;
  let windowStatus = options.openingWindow;
  let windowCursor = 6;
  let holdOpeningWindow = false;
  const historyReads: (() => void)[] = [];
  let historyTarget = 1;
  let releaseSelection: (() => void) | undefined;
  let omitSelectionFromNextState = false;
  let failHistory = false;
  let connectionUnavailable = false;
  let holdMessages = false,
    releaseMessages: (() => void) | undefined;
  const imageData =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6VQAAAABJRU5ErkJggg==';
  const imageBytes = Buffer.from(imageData, 'base64');
  const imageReference = {
    id: 'image-artifact',
    storeId: 'store',
    sessionId: 'root',
    subjectId: 'owner',
    scope: { kind: 'session' as const, id: 'root' },
    hash: new Bun.CryptoHasher('sha256').update(imageBytes).digest('hex'),
    size: String(imageBytes.length),
    mediaType: 'image/png' as const,
  };
  const urls: string[] = [],
    revoked: string[] = [];
  const createUrl = URL.createObjectURL,
    revokeUrl = URL.revokeObjectURL;
  if (withImage) {
    URL.createObjectURL = () => {
      const url = `blob:history-image-${urls.length}`;
      urls.push(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      revoked.push(url);
    };
  }
  const ordinaryToolNumbers = options.missingTools || options.skillStop ? [] : [1, 2];
  const requests: NativeRequest[] = [];
  let releasePlanText: (() => void) | undefined;
  const planBytes = Buffer.from(planReceipt);
  const planText = {
    bytes: String(planBytes.length),
    sha256: new Bun.CryptoHasher('sha256').update(planBytes).digest('hex'),
  };
  const pending: Record<Reader, (() => void)[]> = { runs: [], tools: [] };
  const pendingChildren: (() => void)[] = [];
  const listeners = new Set<(event: NativeEvent) => void>();
  let currentPermission: 'accept_edits' | 'auto' | 'full' = 'auto';
  let permissionRevision = 0;
  let refreshing = false;
  const directory = () => ({
    storeId: 'store',
    sessions: [
      ...(newWindowAvailable ? [session] : []),
      {
        ...session,
        id: 'other',
        rootSessionId: 'other',
        title: 'Other session',
        nextSeq: '2',
      },
    ],
    workspaces: [{ id: 'w', name: 'Workspace', rootUri: 'file:///workspace' }],
  });
  const state = (): NativeState => ({
    generation: 1,
    backgroundUnavailable: connectionUnavailable,
    historyEpoch,
    ...(options.openingWindow ? { directory: directory() } : {}),
    creationSubmissions: [],
    inputSubmissions: [],
    permissionSubmissions: [],
    interactionSubmissions: [],
    ...(selected === 'root' &&
    (options.interruptedReply === 'resumed' || options.interruptedReply === 'live')
      ? {
          executionObservation: {
            generation: 1,
            storeId: 'store',
            sessionId: selected,
            workspaceId: session.workspaceId,
            viewSelection,
            historyEpoch,
            observedCursor: '1',
            phase: 'fresh',
            session,
            runs: [],
            executions: [
              {
                ...base.execution,
                ...work,
                id: 'interrupted-model',
                runId: 'old-run',
                kind: 'model',
                status: 'failed',
                result: { code: 'model_attempt_interrupted', incomplete: true },
              },
              {
                ...base.execution,
                ...work,
                id: 'replacement-model',
                runId: 'old-run',
                kind: 'model',
                status: activeReply ? 'running' : 'succeeded',
                result: null,
                modelRetry: {
                  previousExecutionId: 'interrupted-model',
                  attempt: 2,
                  maxAttempts: null,
                },
              },
            ],
          },
        }
      : {}),
    selection: {
      storeId: 'store',
      viewGeneration: revision,
      viewSelection,
      canReadModelOutput: false,
      ...(options.openingWindow && selected === 'root'
        ? {
            canReadHistoryPreviews: true,
            canReadConversationWindow: true,
            historyCursor: String(windowCursor),
          }
        : {}),
      ...(options.historyCatchup && selected === 'root'
        ? {
            canReadHistoryPreviews: true,
            historyCursor: '1',
            historyTargetCursor: String(historyTarget),
          }
        : {}),
      ...((options.skillStop || options.recentTail) && selected === 'root'
        ? { canReadHistoryPreviews: true, historyCursor: '1' }
        : {}),
      ...(refreshing && { viewLoading: true }),
      permissionUnavailable: refreshing || connectionUnavailable || options.permissionUnavailable,
      ...(options.permissionDuringCatchup && !connectionUnavailable
        ? {
            permissionModeFacts: {
              observationId: permissionRevision + 1,
              mode: {
                storeId: 'store',
                sessionId: selected,
                scopeSessionId: selected,
                mode: currentPermission,
                revision: String(permissionRevision),
                defaultMode: 'auto',
                defaultRevision: '0',
              },
            },
          }
        : {}),
      session: {
        ...session,
        id: selected,
        rootSessionId: selected,
        nextSeq: selected === 'root' ? (options.lateChild ? '7' : nextSeq) : '2',
      },
      runs:
        selected === 'root' && options.openingWindow
          ? [
              {
                ...stoppedRun,
                status: windowStatus === 'active' ? 'running' : 'completed',
                isActive: windowStatus === 'active',
                finishedAt: windowStatus === 'active' ? null : 3000,
                reason: null,
              },
            ]
          : selected === 'root' && options.recentTail
            ? [
                earlierRun,
                {
                  ...stoppedRun,
                  status: 'completed',
                  reason: null,
                  createdAt: 1000,
                  finishedAt: 50563,
                },
              ]
            : options.skillStop && selected === 'root'
              ? [stoppedRun]
              : [],
      executions:
        retryChain && selected === 'root'
          ? attempts
          : options.interruptedReply && selected === 'root'
            ? [
                {
                  ...base.execution,
                  ...work,
                  id: 'interrupted-model',
                  result:
                    options.interruptedReply === 'resumed' ||
                    options.interruptedReply === 'live' ||
                    options.interruptedReply === 'empty' ||
                    options.interruptedReply === 'ordinary'
                      ? { code: 'model_attempt_interrupted', incomplete: true }
                      : options.interruptedReply === 'retried'
                        ? {
                            code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:stream_incomplete',
                            incomplete: true,
                          }
                        : null,
                  runId: 'old-run',
                  kind: 'model',
                  status: 'failed',
                },
                ...(options.interruptedReply === 'retried'
                  ? [
                      {
                        ...base.execution,
                        ...work,
                        id: 'replacement-model',
                        result: null,
                        runId: 'old-run',
                        kind: 'model' as const,
                        status: 'succeeded' as const,
                        modelRetry: {
                          previousExecutionId: 'interrupted-model',
                          attempt: 2,
                          maxAttempts: null,
                          reason: 'stream_incomplete' as const,
                        },
                      },
                    ]
                  : []),
              ]
            : [],
      interactions: [],
      interactionsAfterId: null,
    },
  });
  const message = (id: string, role: Message['role'], seq: string, content: string): Message => ({
    id,
    role,
    seq,
    content,
    status: 'complete',
    runId: 'old-run',
    sessionId: 'root',
  });
  const messages: Message[] = [
    message('user', 'user', '1', '了解当前项目'),
    {
      ...message('compression', 'assistant', '2', summary),
      sourceIds: ['compression-model'],
      compression: { id: 'compression', trigger: 'automatic', status: 'completed' },
    },
    ...[1, 2].map((number) => ({
      ...message(
        `tool-${number}`,
        'tool',
        String(number + 2),
        JSON.stringify({ path: `file-${number}.ts`, content: raw }),
      ),
      sourceIds: [`execution-${number}`],
    })),
    message(
      'final',
      'assistant',
      '5',
      options.openMessageFile
        ? `${final}\n\n[缺失文件](missing.txt) [代码文件](src/main.ts:28)`
        : final,
    ),
  ];
  if (options.foldedReads) {
    messages[1] = {
      ...message('read-model', 'assistant', '2', ''),
      toolCalls: [1, 2].map((i) => ({ id: `call-${i}`, name: 'files.read', arguments: '{}' })),
    };
    for (const i of [1, 2]) messages[i + 1] = { ...messages[i + 1]!, toolCallId: `call-${i}` };
  }
  if (options.recentTail)
    for (const [index, saved] of messages.entries()) {
      messages[index] = {
        ...saved,
        seq: String(403 + index),
        ...(saved.role === 'user' ? { content: '结论如何' } : {}),
        ...(saved.id === 'final' ? { createdAt: 50500 } : {}),
      };
    }
  if (options.recentTail)
    messages.unshift({
      ...message('archived-process', 'assistant', '402', ''),
      runId: earlierRun.id,
      toolCalls: [{ id: 'archived-call', name: 'files.read', arguments: '{}' }],
    });
  if (options.lateChild) {
    messages[3] = { ...messages[3]!, seq: '5' };
    messages[4] = { ...messages[4]!, seq: '6' };
    messages.splice(3, 0, {
      ...message('spawn-receipt', 'tool', '4', 'CHILD_RECEIPT_MUST_STAY_HIDDEN'),
      sourceIds: ['spawn-execution'],
    });
  }
  if (options.planningStop) {
    messages.splice(
      1,
      4,
      {
        ...message('plan-calls', 'assistant', '2', ''),
        toolCalls: [{ id: 'read-plan', name: 'planning.read', arguments: '{}' }],
      },
      {
        ...message('tool-1', 'tool', '3', options.planningStop === 'skip' ? '' : planReceipt),
        toolCallId: 'read-plan',
        sourceIds: ['execution-1'],
        ...(options.planningStop === 'skip' ? { deferredText: planText } : {}),
      },
      {
        ...message('review-call', 'assistant', '4', ''),
        toolCalls: [{ id: 'review-plan', name: 'planning.review', arguments: '{}' }],
      },
      {
        ...message('tool-2', 'tool', '5', options.planningStop === 'skip' ? '审阅已结束' : ''),
        toolCallId: 'review-plan',
        sourceIds: ['execution-2'],
      },
    );
  }
  if (retryChain) {
    messages.pop();
    for (const [index, attempt] of attempts.filter((row) => row.id !== 'empty-retry').entries()) {
      messages.push({
        ...message(
          'partial_' + attempt.id,
          'assistant',
          String(5 + index),
          '第' + (index + 1) + '份回答',
        ),
        status: 'incomplete',
        sourceIds: [attempt.id],
      });
    }
  } else if (options.interruptedReply) {
    messages[messages.length - 1] = {
      ...messages.at(-1)!,
      id: 'partial_interrupted-model',
      status: 'incomplete',
      sourceIds: ['interrupted-model'],
    };
    if (options.interruptedReply !== 'alone') {
      if (options.interruptedReply === 'ordinary')
        messages.push({ ...message('new-user', 'user', '6', '普通下一轮'), runId: 'new-run' });
      messages.push({
        ...message(
          'replacement',
          'assistant',
          '7',
          options.interruptedReply === 'empty' ? '' : '确认后的新回复。',
        ),
        sourceIds: ['replacement-model'],
        ...(options.interruptedReply === 'live'
          ? { id: 'partial_replacement-model', status: 'incomplete' as const }
          : {}),
        ...(options.interruptedReply === 'ordinary' ? { runId: 'new-run' } : {}),
      });
    }
  }
  if (options.openingWindow === 'active')
    messages[messages.length - 1] = { ...messages.at(-1)!, status: 'incomplete' };
  if (options.skillStop) {
    messages[1] = message('process', 'assistant', '2', '先核对原来保存的工具结果。');
    messages[2] = { ...messages[2]!, content: '原技能读取失败。' };
    messages.splice(3, 1);
  }
  if (withImage) messages[0]!.images = [{ name: 'selected.png', reference: imageReference }];
  const copied: string[] = [];
  const bridge: NativeBridge = {
    watch(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async request(request): Promise<NativeResult> {
      requests.push(request);
      switch (request.method) {
        case 'outputs.sources':
          return { kind: 'outputs.sources', scope: request.scope, sources: [] };
        case 'outputs.query':
          return {
            kind: 'outputs.page',
            page: {
              scope: request.scope,
              revision: '1',
              items: [],
              collections: [],
            },
          };
        case 'background.open': {
          if (!options.lateChild) return null;
          const item = backgroundItem(1, true);
          item.sourceTool = {
            id: 'spawn-execution',
            definitionId: 'task.spawn',
            definitionVersion: '1',
          };
          item.execution.parentExecutionId = 'spawn-execution';
          item.run!.id = 'old-run';
          item.childSession!.title = 'Verified child';
          return new Promise((resolve) =>
            pendingChildren.push(() =>
              resolve({
                kind: 'background.page',
                readId: request.readId,
                viewGeneration: 1,
                storeId: 'store',
                rootSessionId: selected,
                viewSelection,
                observationId: 1,
                startIndex: 0,
                nextIndex: 1,
                total: 1,
                complete: true,
                entries: [item],
              }),
            ),
          );
        }
        case 'attach':
          return state();
        case 'state': {
          const value = state();
          if (!omitSelectionFromNextState) return value;
          omitSelectionFromNextState = false;
          return { ...value, selection: undefined };
        }
        case 'permission.mode': {
          expect(request.observationId).toBe(permissionRevision + 1);
          currentPermission = request.mode;
          return {
            kind: 'permission.mode',
            commandId: 'permission-change',
            state: 'applied',
            receipt: {
              status: 'applied',
              mode: request.mode,
              makeDefault: request.makeDefault,
              revision: String(++permissionRevision),
              defaultRevision: '0',
            },
          };
        }
        case 'select': {
          selected = request.sessionId;
          revision++;
          viewSelection++;
          if (holdSelection) {
            holdSelection = false;
            const value = state();
            return new Promise((resolve) => {
              releaseSelection = () => resolve(value);
            });
          }
          return state();
        }
        case 'directory':
          return directory();
        case 'messages': {
          if (failHistory) throw Error('history_unavailable');
          if (options.openingWindow && request.sessionId === 'root' && request.window) {
            const continuation = request.beforeSeq !== undefined;
            const page = {
              messages: continuation ? messages.slice(0, -1) : [messages.at(-1)!],
              highWaterSeq: request.upperSeq!,
              nextAfterSeq: null,
              window: {
                snapshotCursor: String(windowCursor),
                nextBeforeSeq: continuation ? null : messages.at(-1)!.seq,
                ...(continuation ? {} : { openingInputs: [messages[0]!] }),
                runs: [...(state().selection?.runs ?? [])],
                tools: continuation
                  ? ordinaryToolNumbers.map((number) => ({
                      messageId: `tool-${number}`,
                      executionId: `execution-${number}`,
                      definitionId: 'files.read',
                      definitionVersion: '4',
                      status: 'succeeded' as const,
                      resultRevision: '1',
                      target: `file-${number}.ts`,
                    }))
                  : [],
                executions: [],
                reviews: [],
              },
            };
            if (!continuation) {
              if (!holdOpeningWindow) return page;
              holdOpeningWindow = false;
            }
            return new Promise((resolve) => historyReads.push(() => resolve(page)));
          }
          if (options.recentTail && request.sessionId === 'root') {
            const page = { messages, nextAfterSeq: null, highWaterSeq: request.upperSeq! };
            if (request.afterSeq !== '0') return page;
            return new Promise((resolve) =>
              historyReads.push(() =>
                resolve({
                  ...page,
                  messages: [
                    {
                      ...message('archived-input', 'user', '1', '较早的问题'),
                      runId: earlierRun.id,
                    },
                    {
                      ...message('archived-reply', 'assistant', '2', '较早的回复'),
                      runId: earlierRun.id,
                    },
                    ...page.messages,
                  ],
                }),
              ),
            );
          }
          if (options.historyCatchup && request.sessionId === 'root') {
            const changes = request.changes;
            return new Promise((resolve) => {
              historyReads.push(() =>
                resolve({
                  messages: changes
                    ? [{ ...messages.at(-1)!, content: `streamed reply ${changes.upperCursor}` }]
                    : messages,
                  nextAfterSeq: null,
                  highWaterSeq: '6',
                  ...(changes
                    ? { changes: { ...changes, nextCursor: changes.upperCursor, removedIds: [] } }
                    : {}),
                }),
              );
            });
          }
          const page = {
            messages:
              selected === 'root'
                ? messages
                : [
                    {
                      ...message('other-message', 'assistant', '1', 'Other ready'),
                      sessionId: 'other',
                      runId: null,
                    },
                  ],
            nextAfterSeq: null,
            highWaterSeq: request.upperSeq!,
          };
          if (holdMessages) {
            holdMessages = false;
            return new Promise((resolve) => {
              releaseMessages = () => resolve(page);
            });
          }
          return page;
        }
        case 'messageFile.open':
          return options.openMessageFile?.() ?? null;
        case 'outputs.openInApp':
          return null;
        case 'localPreview.open':
        case 'localPreview.check':
        case 'localPreview.release':
          return options.localPreviewRequest?.(request) ?? null;
        case 'messages.text':
          expect(request.messageId).toBe('tool-1');
          return new Promise((resolve) => {
            releasePlanText = () =>
              resolve({
                kind: 'messages.text',
                storeId: 'store',
                sessionId: 'root',
                messageId: request.messageId,
                seq: '3',
                ...planText,
                offset: '0',
                nextOffset: planText.bytes,
                data: planBytes.toString('base64'),
              });
          });
        case 'input.image.open':
          return {
            kind: 'input.image.open',
            readId: request.readId,
            hash: imageReference.hash,
            size: imageBytes.length,
            mediaType: 'image/png',
          };
        case 'input.image.read':
          return {
            kind: 'input.image.chunk',
            readId: request.readId,
            offset: 0,
            nextOffset: imageBytes.length,
            data: imageData,
            done: true,
          };
        case 'draft.read':
          return {
            id: selected,
            storeId: 'store',
            workspaceId: 'w',
            rootSessionId: selected,
            revision: 1,
            content: options.drafts?.[selected] ?? '',
          };
        case 'conversation.branch':
          return {
            kind: 'conversation.branch',
            storeId: 'store',
            workspaceId: 'w',
            repository: false,
            branches: [],
            label: '本地目录',
          };
        case 'conversation.models.read':
        case 'input.models.read':
          return {
            kind: 'settings.models',
            observationId: 1,
            scope: 'user',
            storeId: 'store',
            canWrite: false,
            ...(options.unavailableModel && selected === 'root'
              ? { selectedModelId: 'removed-model' }
              : {}),
            errors: [],
            models: [],
          };
        case 'fileTargets.list':
        case 'fileChanges.list':
          return {
            kind: request.method === 'fileTargets.list' ? 'fileTargets.page' : 'fileChanges.page',
            readId: request.readId,
            scope: {
              generation: 1,
              storeId: 'store',
              sessionId: selected,
              workspaceId: 'w',
              viewSelection: request.viewSelection,
              historyEpoch: request.historyEpoch,
            },
            entries: [],
          };
        case 'toolMessages.runs':
        case 'toolMessages.list': {
          const captured = selected,
            reader = request.method === 'toolMessages.runs' ? 'runs' : 'tools';
          return new Promise<NativeResult>((resolve, reject) =>
            pending[reader].push(() => {
              if ((reader === 'tools' && failTools) || (reader === 'runs' && failRuns)) {
                reject(Error('history_tool_metadata_unavailable'));
                return;
              }
              const scope = {
                generation: 1,
                storeId: 'store',
                sessionId: captured,
                workspaceId: 'w',
                viewSelection: request.viewSelection,
                historyEpoch: request.historyEpoch,
              };
              resolve(
                reader === 'runs'
                  ? {
                      kind: 'toolMessages.runs',
                      readId: request.readId,
                      scope,
                      runs: options.missingRuns
                        ? []
                        : [
                            {
                              id: 'old-run',
                              originStoreId: 'store',
                              sessionId: captured,
                              status: stopped
                                ? 'cancelled'
                                : withImage || activeReply
                                  ? 'running'
                                  : 'completed',
                              isActive: withImage || activeReply,
                              createdAt: 1000,
                              finishedAt: withImage || activeReply ? null : 3000,
                              reason: stopped ? 'cancel_requested' : null,
                            },
                          ],
                    }
                  : {
                      kind: 'toolMessages.page',
                      readId: request.readId,
                      scope,
                      entries: [
                        ...(options.skillStop
                          ? [
                              {
                                messageId: 'tool-1',
                                executionId: 'execution-1',
                                definitionId: 'skills.load',
                                definitionVersion: '1',
                                status: 'failed' as const,
                                resultRevision: '1',
                                target: 'document-before-commit',
                              },
                            ]
                          : []),
                        ...ordinaryToolNumbers.map((number) => ({
                          messageId: `tool-${number}`,
                          executionId: `execution-${number}`,
                          definitionId: options.planningStop
                            ? number === 1
                              ? 'planning.read'
                              : 'planning.review'
                            : options.lateChild
                              ? `custom.reader-${number}`
                              : 'files.read',
                          definitionVersion: options.planningStop
                            ? '1'
                            : options.lateChild
                              ? '99'
                              : '4',
                          status: (options.planningStop === 'manual' && number === 2
                            ? 'cancelled'
                            : 'succeeded') as 'cancelled' | 'succeeded',
                          resultRevision: '1',
                          ...(options.planningStop
                            ? number === 1
                              ? { target: 'plan.md', planReadFile: true }
                              : options.planningStop === 'skip'
                                ? { planReviewSkipped: true }
                                : {}
                            : { target: `file-${number}.ts` }),
                        })),
                        ...(options.lateChild
                          ? [
                              {
                                messageId: 'spawn-receipt',
                                executionId: 'spawn-execution',
                                definitionId: 'task.spawn',
                                definitionVersion: '1',
                                status: 'succeeded' as const,
                                resultRevision: '1',
                              },
                            ]
                          : []),
                      ],
                    },
              );
            }),
          );
        }
        default:
          return null;
      }
    },
  };
  Object.assign(dom.window, {
    kiteNative: {
      ...bridge,
      async writeClipboardText(text: string) {
        copied.push(text);
      },
    },
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 1200 && !ready(); i++)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    expect(ready()).toBe(true);
  };
  const release = (reader: Reader) =>
    act(async () => {
      for (const resolve of pending[reader].splice(0)) resolve();
    });
  return {
    host,
    copied,
    requests,
    urls,
    revoked,
    until,
    release,
    releasePlanText: () => act(async () => releasePlanText?.()),
    async refreshSelection(value: boolean) {
      const reads = requests.filter((request) => request.method === 'state').length;
      await act(async () => {
        refreshing = value;
        revision++;
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
      await until(() => requests.filter((request) => request.method === 'state').length > reads);
    },
    async setConnectionUnavailable(value: boolean) {
      await act(async () => {
        connectionUnavailable = value;
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
    },
    releaseChildren: () =>
      act(async () => {
        for (const release of pendingChildren.splice(0)) release();
      }),
    async select(title: string, beforePaint?: () => void) {
      await flushCacheCosts();
      await act(async () => {
        const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
          (candidate) => candidate.textContent === title,
        );
        expect(button).toBeDefined();
        button!.click();
        if (beforePaint) {
          await new Promise<number>((resolve) => dom.window.requestAnimationFrame(resolve));
          beforePaint();
        }
        await nextDesktopPresentation(dom);
      });
    },
    pending: (reader: Reader) => pending[reader].length,
    async advanceHistoryTarget() {
      const reads = requests.filter((request) => request.method === 'state').length;
      await act(async () => {
        historyTarget++;
        revision++;
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
      await until(() => requests.filter((request) => request.method === 'state').length > reads);
    },
    releaseHistoryRead: () => act(async () => historyReads.shift()?.()),
    pendingHistoryReads: () => historyReads.length,
    prepareUpdatedWindow(text: string, status: 'completed' | 'active') {
      windowStatus = status;
      windowCursor++;
      holdOpeningWindow = true;
      messages[messages.length - 1] = {
        ...messages.at(-1)!,
        content: text,
        status: status === 'active' ? 'incomplete' : 'complete',
      };
    },
    async publishWindowConversation() {
      await act(async () => {
        newWindowAvailable = true;
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
      await until(() =>
        [...host.querySelectorAll('button')].some((button) => button.textContent === 'Original'),
      );
    },
    fail(reader: Reader, value = true) {
      if (reader === 'runs') failRuns = value;
      else failTools = value;
    },
    holdNextSelection() {
      holdSelection = true;
    },
    releaseSelection: () => act(async () => releaseSelection?.()),
    async publishDirectoryOnlyState() {
      omitSelectionFromNextState = true;
      await act(async () => {
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
      await until(() => !omitSelectionFromNextState);
    },
    async stream(text: string) {
      releaseMessages = undefined;
      await act(async () => {
        messages[messages.length - 1] = { ...messages.at(-1)!, content: text };
        revision++;
        holdMessages = true;
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
      await until(() => !!releaseMessages);
    },
    releaseMessages: () => act(async () => releaseMessages?.()),
    async recalibrateHistory() {
      await act(async () => {
        historyEpoch++;
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
      await until(() => pending.runs.length > 0 && pending.tools.length > 0);
    },
    async failHistory() {
      const before = requests.filter((request) => request.method === 'messages').length;
      await act(async () => {
        failHistory = true;
        revision++;
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
      await until(
        () => requests.filter((request) => request.method === 'messages').length > before,
      );
    },
    async render(waitForMetadata = true, selectOriginal = true) {
      await act(async () => root.render(<NativeDesktop />));
      if (selectOriginal)
        await act(async () => {
          [...host.querySelectorAll<HTMLButtonElement>('button')]
            .find((button) => button.textContent === 'Original')
            ?.click();
        });
      if (waitForMetadata) await until(() => pending.runs.length > 0 && pending.tools.length > 0);
      else await until(() => requests.some((request) => request.method === 'messages'));
    },
    async close() {
      await act(async () => root.unmount());
      releaseSelection?.();
      releaseMessages?.();
      releasePlanText?.();
      for (const release of historyReads.splice(0)) release();
      for (const reader of ['runs', 'tools'] as const)
        for (const resolve of pending[reader].splice(0)) resolve();
      for (const resolve of pendingChildren.splice(0)) resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      accounting.restore();
      dom.window.close();
      restore();
      Object.assign(globalThis, prior);
      URL.createObjectURL = createUrl;
      URL.revokeObjectURL = revokeUrl;
      restoreWorker();
    },
  };
}

export function expectReadableDuringMetadata(host: HTMLElement) {
  expect(host.querySelector('.conversation-loading')).toBeNull();
  expect(host.textContent).toContain(final);
  // Previously admitted or failed readings stay available during recalibration.
  expect(host.textContent).not.toContain(summary);
  expect(host.textContent).not.toContain(raw);
}

export function expectInitialStructurePending(host: HTMLElement) {
  expect(host.querySelector('.conversation-loading')).not.toBeNull();
  expect(host.querySelector('.conversation-viewport')?.getAttribute('aria-busy')).toBe('true');
  expect(host.querySelector('.message')).toBeNull();
  expect(host.querySelector('.agent-turn')).toBeNull();
  expect(host.querySelector('.welcome')).toBeNull();
  expect(host.querySelector('.new-conversation-welcome')).toBeNull();
  expect(host.textContent).not.toContain(final);
  expect(host.textContent).not.toContain(summary);
  expect(host.textContent).not.toContain(raw);
}

import { expect, test } from 'bun:test';
import type { Message } from '@kite-ai/client';
import type { Message as DisplayMessage } from '@kite-ai/ui/desktop';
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
import { NativeTranscriptDisplay } from '../../src/native-transcript-display';
import { backgroundItem } from '../background-item.fixture';
import { installImagePreviewWorker } from '../image-preview-worker.fixture';
import { nextDesktopPresentation, prepareDesktopDom } from '../native-page-dom.fixture';

const bootstrap = new JSDOM('<div></div>', { pretendToBeVisual: true });
const globals = {
  window: globalThis.window,
  document: globalThis.document,
  navigator: globalThis.navigator,
};
Object.assign(globalThis, {
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
});
const { createRoot } = await import('react-dom/client');
const { NativeDesktop } = await import('../../src/native');
Object.assign(globalThis, globals);
bootstrap.window.close();

const final = '项目包含 Core、Desktop 与共享 UI。';
const summary = 'PRIVATE_COMPRESSION_SUMMARY';
const raw = 'ORIGINAL_TOOL_RECEIPT';
const planMarkdown = '# 原方案\n\n本次读取的版本。';
const planReceipt = JSON.stringify({ plan: { body: planMarkdown } });
const elapsedTrigger = 'button.agent-turn-summary';
type Reader = 'runs' | 'tools';
function fixture(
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
    permissionDuringCatchup?: boolean;
    openMessageFile?: () => Promise<NativeResult>;
    planningStop?: 'skip' | 'manual';
    skillStop?: boolean;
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
  const nextSeq = options.recentTail ? '410' : '6';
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
  let selected = 'root',
    revision = 1,
    viewSelection = 1,
    historyEpoch = 0,
    holdSelection = false;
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
  const state = (): NativeState => ({
    generation: 1,
    backgroundUnavailable: connectionUnavailable,
    historyEpoch,
    creationSubmissions: [],
    inputSubmissions: [],
    permissionSubmissions: [],
    interactionSubmissions: [],
    selection: {
      storeId: 'store',
      viewGeneration: revision,
      viewSelection,
      canReadModelOutput: false,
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
      permissionUnavailable: connectionUnavailable || options.permissionUnavailable,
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
        selected === 'root' && options.recentTail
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
      executions: [],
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
          return {
            storeId: 'store',
            sessions: [
              session,
              {
                ...session,
                id: 'other',
                rootSessionId: 'other',
                title: 'Other session',
                nextSeq: '2',
              },
            ],
            workspaces: [{ id: 'w', name: 'Workspace', rootUri: 'file:///workspace' }],
          };
        case 'messages': {
          if (failHistory) throw Error('history_unavailable');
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
            defaultModelId: null,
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
                              status: options.planningStop
                                ? 'cancelled'
                                : withImage
                                  ? 'running'
                                  : 'completed',
                              isActive: withImage,
                              createdAt: 1000,
                              finishedAt: withImage ? null : 3000,
                              reason: options.planningStop ? 'cancel_requested' : null,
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

function expectReadableDuringMetadata(host: HTMLElement) {
  expect(host.querySelector('.conversation-loading')).toBeNull();
  expect(host.textContent).toContain(final);
  // Previously admitted or failed readings stay available during recalibration.
  expect(host.textContent).not.toContain(summary);
  expect(host.textContent).not.toContain(raw);
}

function expectInitialStructurePending(host: HTMLElement) {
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

test('message file failures use the current conversation Toast and retire old file feedback after revisiting', async () => {
  const finish: ((error: Error) => void)[] = [];
  const f = fixture(false, false, false, {
    openMessageFile: () => new Promise((_resolve, reject) => finish.push(reject)),
  });
  const link = (text: string) =>
    [...f.host.querySelectorAll<HTMLElement>('.agent-turn-final .file-link')].find(
      (button) =>
        button.textContent?.trim() === text && button.getAttribute('aria-disabled') !== 'true',
    );
  const toast = () => document.querySelector<HTMLElement>('.native-toast-card');
  const opens = () => f.requests.filter((request) => request.method === 'messageFile.open');
  const click = async (text: string) => {
    await f.until(() => !!link(text));
    await act(async () => link(text)!.click());
  };
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await click('缺失文件');
    expect(toast()).toBeNull();
    expect(opens()).toEqual([
      {
        method: 'messageFile.open',
        generation: 1,
        historyEpoch: 0,
        viewSelection: expect.any(Number),
        messageId: 'final',
        path: 'missing.txt',
        editor: 'auto',
      },
    ]);
    await act(async () => finish.shift()!(Error('file_editor_target_unavailable')));
    expect(toast()?.textContent).toContain('无法打开文件，请确认文件仍存在且可读取。');
    expect(f.host.querySelector('.native-file-preview')).toBeNull();
    await act(async () =>
      toast()!.querySelector<HTMLButtonElement>('[aria-label="关闭提示"]')!.click(),
    );

    await click('缺失文件');
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    await f.select('Original');
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!link('缺失文件'));
    await act(async () => finish.shift()!(Error('file_editor_target_unavailable')));
    expect(toast()).toBeNull();

    await click('代码文件（第 28 行）');
    expect(opens()).toHaveLength(3);
    expect(opens()[2]).toMatchObject({ messageId: 'final', path: 'src/main.ts', line: 28 });
    expect(opens()[2]!.viewSelection).not.toBe(opens()[1]!.viewSelection);
    await act(async () =>
      finish.shift()!(
        Object.assign(Error('fixture editor error'), { code: 'file_editor_open_failed' }),
      ),
    );
    expect(toast()?.textContent).toContain('所选应用未能打开文件，请检查应用或在常规设置中更换。');
    expect(f.host.querySelector('.native-file-preview')).toBeNull();
    expect(opens()).toHaveLength(3);
  } finally {
    await f.close();
  }
});

test('retained transcript does not cover changed complete reply bytes, message sources or a new owner boundary', () => {
  const display = new NativeTranscriptDisplay();
  const saved = { messages: [] };
  const fresh: { messages: DisplayMessage[] } = {
    messages: [{ id: 'fresh', role: 'assistant', text: 'new verified reply', settled: true }],
  };
  const original: Message = {
    id: 'message',
    sessionId: 'root',
    seq: '1',
    role: 'assistant',
    status: 'complete',
    runId: 'run',
    content: 'saved preview',
    sourceIds: ['original-source'],
  };
  const input = {
    bridge: {},
    boundary: 'generation/store',
    key: 'root/epoch',
    messages: [original],
    replies: [{ identity: 'original-body', text: 'old complete bytes' }],
    transcript: saved,
    loading: false,
    unavailable: false,
    complete: true,
  };
  display.project(input);
  expect(display.project({ ...input, loading: true, transcript: fresh }).messages).toBe(
    saved.messages,
  );
  expect(
    display.project({
      ...input,
      loading: true,
      replies: [{ identity: 'original-body', text: 'new complete bytes 雪🙂' }],
      transcript: fresh,
    }),
  ).toBe(fresh);
  expect(
    display.project({
      ...input,
      loading: true,
      messages: [{ ...original, sourceIds: ['different-source'] }],
      transcript: fresh,
    }),
  ).toBe(fresh);
  expect(
    display.project({
      ...input,
      loading: true,
      boundary: 'new-generation/store',
      transcript: fresh,
    }),
  ).toBe(fresh);
});

test('a selection already activated by attach rebuilds its readers without another selection request', async () => {
  const f = fixture();
  try {
    await f.render(true, false);
    expect(f.requests.filter((request) => request.method === 'select')).toHaveLength(0);
    expect(f.requests.some((request) => request.method === 'draft.read')).toBe(true);
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.textContent?.includes(final));
    expectReadableDuringMetadata(f.host);
    await f.select('Other session');
    expect(f.requests.filter((request) => request.method === 'select')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('sent image thumbnails retain verified nodes and URLs through streaming and cached session switches', async () => {
  const f = fixture(false, false, true);
  try {
    await f.render();
    expectInitialStructurePending(f.host);
    expect(f.urls).toHaveLength(0);
    await f.release('runs');
    expectInitialStructurePending(f.host);
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.native-user-image img'));
    const card = f.host.querySelector('.native-user-image')!;
    const image = card.querySelector('img')!;
    const viewport = f.host.querySelector('.conversation-viewport')!;
    expect(f.urls).toHaveLength(1);
    for (let index = 1; index <= 3; index++) {
      await f.stream(`streamed reply ${index}`);
      expect(f.host.querySelector('.native-user-image')).toBe(card);
      expect(card.querySelector('img')).toBe(image);
      expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
      expect(f.revoked).toHaveLength(0);
      await f.releaseMessages();
      await f.until(() => !!f.host.textContent?.includes(`streamed reply ${index}`));
      expect(f.host.querySelector('.native-user-image')).toBe(card);
      expect(card.querySelector('img')).toBe(image);
      expect(f.urls).toHaveLength(1);
    }
    expect(f.requests.filter((request) => request.method === 'input.image.open')).toHaveLength(1);
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    expect(f.host.querySelector('.native-user-image')).toBeNull();
    expect(f.revoked).toHaveLength(0);
    await f.select('Original');
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    expect(f.host.querySelector('.conversation-viewport') === viewport).toBe(true);
    expect(f.urls).toHaveLength(1);
    expect(f.host.querySelector('.native-user-image img') === image).toBe(true);
    expect(image.getAttribute('src')).toBe(f.urls[0]!);
    expect(f.requests.filter((request) => request.method === 'input.image.open')).toHaveLength(1);
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.native-user-image img'));
    expect(f.urls).toHaveLength(1);
    expect(f.host.querySelector('.native-user-image img') === image).toBe(true);
    expect(image.getAttribute('src')).toBe(f.urls[0]!);
    expect(f.revoked).toHaveLength(0);
    expect(f.requests.filter((request) => request.method === 'input.image.open')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

for (const first of ['runs', 'tools'] as const) {
  test(`cold Native history publishes its completed collapsed Turn only after ${first} and the remaining structural facts arrive`, async () => {
    const f = fixture();
    try {
      await f.render();
      expect(f.pending('runs')).toBe(1);
      expect(f.pending('tools')).toBe(1);
      expectInitialStructurePending(f.host);
      await f.release(first);
      expect(f.pending(first === 'runs' ? 'tools' : 'runs')).toBe(1);
      expectInitialStructurePending(f.host);
      await f.release(first === 'runs' ? 'tools' : 'runs');
      await f.until(() => !!f.host.querySelector('[data-turn-status="completed"]'));
      expect(f.host.querySelector('.conversation-loading')).toBeNull();
      expect(f.host.querySelectorAll('.agent-turn')).toHaveLength(1);
      expect(f.host.querySelector(elapsedTrigger)?.getAttribute('aria-expanded')).toBe('false');
      expect(f.host.querySelector(elapsedTrigger)?.textContent).toBe('用时 2 秒');
      expect(f.host.textContent).toContain(final);
      const reply = f.host.querySelector('.agent-turn-final')!;
      const viewport = f.host.querySelector('.conversation-viewport')!;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(f.host.querySelector('.agent-turn-final')).toBe(reply);
      expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
      expect(f.host.querySelector('.context-compacted')).toBeNull();
      expect(f.host.textContent).not.toContain('状态待核对');
      expect(f.host.querySelector('.conversation-trace-trigger')).toBeNull();
      expect(f.host.querySelector('.conversation-trace-steps')).toBeNull();
      expect(f.host.textContent).not.toContain(summary);
      expect(f.host.textContent).not.toContain(raw);
      await act(async () => f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!.click());
      expect(f.host.querySelector('.agent-turn-final')).toBe(reply);
      expect(f.host.querySelector('.context-compacted')?.textContent).toBe('已压缩上下文');
      expect(f.host.querySelector('.conversation-trace-trigger')?.textContent).toBe('读取了文件');
      await act(async () =>
        f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
      );
      expect(
        [...f.host.querySelectorAll('.tool-step-target')].map((node) => node.textContent),
      ).toEqual(['file-1.ts', 'file-2.ts']);
    } finally {
      await f.close();
    }
  });
}

for (const missing of ['runs', 'tools'] as const) {
  test(`a successful structural read with missing ${missing} publishes the original messages without waiting forever`, async () => {
    const f = fixture(false, false, false, {
      missingRuns: missing === 'runs',
      missingTools: missing === 'tools',
    });
    try {
      await f.render();
      expectInitialStructurePending(f.host);
      await f.release('runs');
      expectInitialStructurePending(f.host);
      await f.release('tools');
      await f.until(() => !!f.host.textContent?.includes(final));
      expect(f.host.querySelector('.conversation-loading')).toBeNull();
      expect(f.host.querySelector('.welcome')).toBeNull();
      expect(f.pending('runs')).toBe(0);
      expect(f.pending('tools')).toBe(0);
      expect(f.host.textContent).not.toContain(summary);
      expect(f.host.textContent).not.toContain(raw);
    } finally {
      await f.close();
    }
  });
}

test('a genuine permission failure bypasses pending structural readers and keeps saved history readable', async () => {
  const f = fixture(false, false, false, { permissionUnavailable: true });
  try {
    await f.render(false);
    await f.until(() => !!f.host.textContent?.includes(final));
    expectReadableDuringMetadata(f.host);
    expect(f.pending('runs')).toBe(0);
    expect(f.pending('tools')).toBe(0);
    expect(f.requests.some((request) => request.method === 'toolMessages.runs')).toBe(false);
    expect(f.requests.some((request) => request.method === 'toolMessages.list')).toBe(false);
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('ordinary Native connection loss is visible while saved reading stays in place and recovery clears the notice', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.textContent?.includes(final));
    const original = f.host.querySelector('[data-message-id="final"]');
    expect(original).not.toBeNull();
    expect(f.host.textContent).not.toContain('连接暂不可用');
    await f.setConnectionUnavailable(true);
    await f.until(() => !!f.host.textContent?.includes('连接暂不可用，当前状态待核实。'));
    expect(f.host.querySelector('.session-header [role="status"]')?.textContent).toBe(
      '连接暂不可用，当前状态待核实。',
    );
    expect(f.host.querySelector('[data-message-id="final"]')).toBe(original);
    expect(f.host.textContent).toContain(final);
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
    await f.setConnectionUnavailable(false);
    await f.until(() => !f.host.textContent?.includes('连接暂不可用'));
    expect(f.host.querySelector('[data-message-id="final"]')).toBe(original);
  } finally {
    await f.close();
  }
});

test('a cold Native view shows the verified baseline while newer streaming reads remain pending', async () => {
  const f = fixture(false, false, false, { historyCatchup: true });
  try {
    await f.render(false);
    await f.until(() => f.pendingHistoryReads() === 1);
    expect(f.host.textContent).not.toContain(final);
    await f.advanceHistoryTarget();
    await f.releaseHistoryRead();
    await f.until(() => f.pendingHistoryReads() === 1);
    await f.until(() => !!f.host.textContent?.includes(final));
    const viewport = f.host.querySelector('.conversation-viewport');
    expect(viewport).not.toBeNull();
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
    await f.advanceHistoryTarget();
    await f.releaseHistoryRead();
    await f.until(() => f.pendingHistoryReads() === 1);
    expect(f.host.textContent).toContain('streamed reply 2');
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.requests.some((request) => request.method === 'select')).toBe(false);
    await f.select('Other session');
    await f.releaseHistoryRead();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    expect(f.host.textContent).not.toContain('streamed reply 3');
  } finally {
    await f.close();
  }
});

test('the permission selector accepts a verified mode change while reply history catches up', async () => {
  const f = fixture(false, false, false, { historyCatchup: true, permissionDuringCatchup: true });
  try {
    await f.render(false);
    await f.until(() => f.pendingHistoryReads() === 1);
    await f.advanceHistoryTarget();
    await f.releaseHistoryRead();
    await f.until(() => f.pendingHistoryReads() === 1 && !!f.host.textContent?.includes(final));
    await f.until(
      () =>
        f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')?.disabled === false,
    );
    const trigger = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
    const viewport = f.host.querySelector('.conversation-viewport');
    const document = f.host.ownerDocument;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(
        new document.defaultView!.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
    });
    const option = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (item) => /工作区内修改|Request Approval/.test(item.textContent ?? ''),
    );
    expect(option).toBeDefined();
    await act(async () => option!.click());
    expect(f.requests.filter((request) => request.method === 'permission.mode')).toEqual([
      expect.objectContaining({ mode: 'accept_edits', observationId: 1, makeDefault: false }),
    ]);
    expect(f.pendingHistoryReads()).toBe(1);
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
    expect(f.host.querySelector('[data-permission-trigger]')).toBe(trigger);
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('a readable cold baseline expands its saved trace and fills in the original tool facts when verified', async () => {
  const f = fixture(false, false, false, { historyCatchup: true });
  try {
    await f.render(false);
    await f.until(() => f.pendingHistoryReads() === 1);
    await f.advanceHistoryTarget();
    await f.releaseHistoryRead();
    await f.until(() => f.pendingHistoryReads() === 1);
    await f.releaseHistoryRead();
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    await f.release('runs');
    await f.until(() => !!f.host.querySelector(elapsedTrigger));

    const reply = f.host.querySelector('.agent-turn-final');
    const elapsed = f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!;
    expect(reply?.textContent).toContain('streamed reply 2');
    expect(elapsed.disabled).toBe(false);
    await act(async () => elapsed.click());
    expect(elapsed.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('.agent-turn-content')?.getAttribute('aria-busy')).toBe('true');
    expect(f.host.querySelector('.conversation-trace-trigger')?.textContent ?? '').not.toContain(
      '读取了文件',
    );

    await f.release('tools');
    expect(f.host.querySelector(elapsedTrigger)).toBe(elapsed);
    expect(elapsed.disabled).toBe(false);
    expect(elapsed.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('.agent-turn-content')?.hasAttribute('aria-busy')).toBe(false);
    expect(f.host.querySelector('.conversation-trace-trigger')?.textContent).toBe('读取了文件');
    expect(f.host.querySelector('.agent-turn-final')).toBe(reply);
  } finally {
    await f.close();
  }
});

test('recent history gives the last saved turn its disclosure, footer and tool priority before older messages arrive', async () => {
  const f = fixture(false, false, false, { recentTail: true });
  try {
    await f.render(false);
    await f.until(() => f.pending('tools') === 1 && f.pendingHistoryReads() === 1);
    const read = f.requests.find((request) => request.method === 'toolMessages.list');
    expect(read).toMatchObject({ messageIds: ['tool-2', 'tool-1'] });
    await f.until(() => !!f.host.querySelector(elapsedTrigger));
    const reply = f.host.querySelector('.agent-turn-final');
    const elapsed = f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!;
    expect(elapsed.textContent).toContain('用时 49 秒');
    expect(
      [...f.host.querySelectorAll('.agent-turn-summary')].map((row) => row.textContent),
    ).toEqual(['用时 49 秒']);
    expect(reply?.querySelector('.message-meta')).not.toBeNull();
    expect(f.host.querySelector('.user-message-body')?.textContent).toBe('结论如何');
    await act(async () => elapsed.click());
    const trace = f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
    await act(async () => trace.click());
    expect(trace.getAttribute('aria-expanded')).toBe('true');
    const tool = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    expect(tool.disabled).toBe(false);
    await act(async () => tool.click());
    expect(f.host.textContent).toContain('正在读取工具结果');
    expect(f.host.textContent).not.toContain(raw);
    await f.release('tools');
    expect(f.host.querySelector(elapsedTrigger)).toBe(elapsed);
    expect(f.host.querySelector('.conversation-trace-trigger')).toBe(trace);
    expect(trace.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.textContent).toContain('file-2.ts');
    expect(f.pendingHistoryReads()).toBe(1);
    await f.releaseHistoryRead();
    await act(async () => {
      const viewport = f.host.querySelector('.conversation-viewport')!;
      viewport.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    await f.until(() => !!f.host.querySelector('[data-message-id="archived-reply"]'));
    expect(f.host.querySelector('[data-message-id="final"]')?.closest('.agent-turn-final')).toBe(
      reply,
    );
    const order = f.host.querySelector('.reading-column')!.textContent!;
    expect(order.indexOf('较早的问题')).toBeLessThan(order.indexOf('用时 1 小时'));
    expect(order.indexOf('用时 1 小时')).toBeLessThan(order.indexOf('较早的回复'));
    expect(order.indexOf('较早的回复')).toBeLessThan(order.indexOf('结论如何'));
  } finally {
    await f.close();
  }
});

for (const outcome of ['receipt', 'read failure', 'slow read', 'catchup'] as const) {
  test(`cold stopped history with a saved tool uses one bounded first presentation: ${outcome}`, async () => {
    const f = fixture(outcome === 'read failure', false, false, {
      skillStop: true,
      historyCatchup: outcome === 'catchup',
    });
    const pending = () => !!f.host.querySelector('[data-presentation-pending]');
    const failedSkill = () =>
      f.host.querySelector('.agent-turn')?.textContent?.includes('技能加载失败');
    try {
      await f.render(false);
      if (outcome === 'catchup') {
        await f.until(() => f.pendingHistoryReads() === 1);
        await f.advanceHistoryTarget();
        await f.releaseHistoryRead();
        await f.until(() => f.pendingHistoryReads() === 1);
      }
      await f.until(
        () => f.pending('tools') === 1 && !!f.host.querySelector('[data-turn-status="cancelled"]'),
      );
      expect(f.host.querySelector('.history-panel')?.hasAttribute('inert')).toBe(true);
      expect(pending()).toBe(true);
      expect(failedSkill()).toBe(false);
      if (outcome !== 'slow read') await f.release('tools');
      await f.until(() => !pending());
      expect(f.host.textContent).toContain('先核对原来保存的工具结果。');
      expect(f.host.textContent).toContain('你已停止');
      expect(failedSkill()).toBe(outcome === 'receipt' || outcome === 'catchup');
      if (outcome === 'catchup') {
        expect(f.pendingHistoryReads()).toBe(1);
        expect(
          f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
        ).toBe(true);
      }
      const viewport = f.host.querySelector('.conversation-viewport');
      if (outcome === 'slow read') {
        expect(f.pending('tools')).toBe(1);
        await f.release('tools');
        expect(failedSkill()).toBe(true);
        expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
        expect(pending()).toBe(false);
      }
    } finally {
      await f.close();
    }
  });
}

for (const planningStop of ['skip', 'manual'] as const) {
  test(`a saved plan ${planningStop} settles with the correct stop notice and a scoped file preview`, async () => {
    const f = fixture(false, false, false, { planningStop });
    try {
      await f.render();
      await f.release('runs');
      expect(f.host.textContent).not.toContain('你已停止');
      await f.release('tools');
      await f.until(() => !!f.host.querySelector('.agent-turn-summary-static'));
      expect(f.host.querySelectorAll(elapsedTrigger)).toHaveLength(0);
      expect(f.host.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe('open');
      expect(f.host.textContent?.includes('你已停止')).toBe(planningStop === 'manual');
      let file = f.host.querySelector<HTMLButtonElement>('.tool-step-target button');
      if (!file) {
        await act(async () =>
          f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
        );
        file = f.host.querySelector<HTMLButtonElement>('.tool-step-target button');
      }
      expect(file?.textContent).toBe('plan.md');
      expect(f.host.textContent).not.toContain(planMarkdown);
      expect(f.requests.filter((request) => request.method === 'messages.text')).toHaveLength(0);
      await act(async () => file!.click());
      if (planningStop === 'skip') {
        await f.until(() => !!f.host.querySelector('#session-tabs [aria-label="读取文件"]'));
        expect(f.host.querySelector('#session-tabs pre')).toBeNull();
        await f.releasePlanText();
      }
      await f.until(() => f.host.querySelector('#session-tabs pre')?.textContent === planMarkdown);
      expect(f.host.querySelectorAll('#session-tabs [role="tab"][title="plan.md"]')).toHaveLength(
        1,
      );
      const close = f.host.querySelector<HTMLButtonElement>(
        'button[aria-label="关闭标签页：plan.md"]',
      );
      expect(close).not.toBeNull();
      await act(async () => close!.click());
      expect(f.host.querySelector('#session-tabs pre')).toBeNull();
      expect(f.host.contains(file)).toBe(true);
    } finally {
      await f.close();
    }
  });
}

test('a history scan failure ends cold structural waiting and preserves the saved original messages', async () => {
  const f = fixture();
  try {
    await f.render();
    expectInitialStructurePending(f.host);
    await f.failHistory();
    await f.until(() => !!f.host.textContent?.includes(final));
    expectReadableDuringMetadata(f.host);
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
    expect(f.requests.some((request) => request.method === 'submit')).toBe(false);
  } finally {
    await f.close();
  }
});

test('a failed cold historical tool check keeps history readable and publishes exact tool cards only after successful retry', async () => {
  const f = fixture(true);
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    expect(f.host.textContent).not.toContain('重新核对工具状态');
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    expect(f.host.textContent).not.toContain('部分工具状态尚无法核实');
    await act(async () => f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!.click());
    expect(f.host.querySelector('.context-compacted')?.textContent).toBe('已压缩上下文');
    expect(f.host.textContent).not.toContain(raw);
    // No complete Tool metadata has ever been admitted in this cold scope.
    // Keep ordinary history readable without inventing a partial Tool card.
    expect(f.host.querySelector('.tool-activity-summary')).toBeNull();
    f.fail('tools', false);
    await f.until(() => f.pending('tools') > 0);
    const pendingReads = f.requests.filter(
      (request) => request.method === 'toolMessages.list',
    ).length;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1200));
    });
    expect(f.requests.filter((request) => request.method === 'toolMessages.list')).toHaveLength(
      pendingReads,
    );
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.conversation-trace-trigger'));
    expect(f.host.querySelector('.conversation-trace-trigger')?.textContent).toBe('读取了文件');
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    expect(
      [...f.host.querySelectorAll('.tool-step-target')].map((node) => node.textContent),
    ).toEqual(['file-1.ts', 'file-2.ts']);
    expect(f.host.textContent).toContain(final);
    expect(f.host.textContent).not.toContain(raw);
  } finally {
    await f.close();
  }
});

test('a failed historical Run check retains readable messages and reconciles automatically', async () => {
  const f = fixture(false, true);
  try {
    await f.render();
    await f.release('tools');
    expectInitialStructurePending(f.host);
    await f.release('runs');
    await f.until(() => f.pending('runs') > 0);
    expect(f.host.textContent).not.toContain('重新核对本轮状态');
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    expect(f.host.querySelector('.context-compacted')?.textContent).toBe('已压缩上下文');
    expect(f.host.textContent).not.toContain('无法核对本轮状态，已保留原消息');
    expect(f.host.textContent).not.toContain(summary);
    expect(f.host.textContent).not.toContain(raw);
    f.fail('runs', false);
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    await f.release('runs');
  } finally {
    await f.close();
  }
});

test('reentering cached history restores the original DOM and local controls before fresh tool checks', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await act(async () => f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!.click());
    await f.until(() => !!f.host.querySelector('.conversation-trace-trigger'));
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    expect(f.host.querySelector('.conversation-trace-trigger')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    const originalViewport = f.host.querySelector('.conversation-viewport')!,
      originalReply = f.host.querySelector('.agent-turn-final')!,
      originalTools = f.host.querySelector('.tool-activity')!;
    await f.select('Other session');
    await f.until(
      () => !!f.host.querySelector('.conversation-viewport')?.textContent?.includes('Other ready'),
    );
    expect(originalViewport.isConnected).toBe(false);
    await f.select('Original');
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    expect(f.host.querySelector('.conversation-loading') === null).toBe(true);
    expect(f.host.querySelector('.conversation-viewport') === originalViewport).toBe(true);
    expect(f.host.querySelector('.agent-turn-final') === originalReply).toBe(true);
    expect(f.host.querySelector('.tool-activity') === originalTools).toBe(true);
    expect(
      f.host.querySelector('.conversation-trace')?.getAttribute('data-restored-expanded'),
    ).toBe('true');
    expect(
      f.host.querySelector('fieldset.conversation-cache-entry')?.hasAttribute('aria-disabled'),
    ).toBe(false);
    const copy = f.host.querySelector<HTMLButtonElement>('.agent-turn-final .message-copy')!;
    expect(copy.getAttribute('aria-disabled')).toBeNull();
    const beforeLocalActions = f.requests.length;
    await act(async () => copy.click());
    expect(f.copied.at(-1)).toContain(final);
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    expect(f.host.querySelector('.conversation-trace-trigger')?.getAttribute('aria-expanded')).toBe(
      'false',
    );
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    expect(f.host.querySelector('.conversation-trace-trigger')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(f.requests.slice(beforeLocalActions)).toEqual([]);
    expect(f.host.querySelector('.agent-turn-final')).toBe(originalReply);
    expect(f.host.textContent).toContain(final);
    await f.release('tools');
    expect(f.host.querySelector('.conversation-viewport') === originalViewport).toBe(true);
    expect(f.host.querySelector('.agent-turn-final') === originalReply).toBe(true);
    await f.release('runs');
    expect(f.host.querySelector('.conversation-viewport') === originalViewport).toBe(true);
    expect(f.host.querySelector('.agent-turn-final') === originalReply).toBe(true);
    await f.until(() => !!f.host.querySelector('.conversation-trace-trigger'));
    expect(f.host.querySelector('.conversation-trace-trigger')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(
      f.host.querySelector('.conversation-trace')?.getAttribute('data-restored-expanded'),
    ).toBeNull();
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    expect(
      f.host.querySelector('.conversation-trace')?.getAttribute('data-restored-expanded'),
    ).toBeNull();
    expect(f.host.querySelector('.context-compacted')?.textContent).toBe('已压缩上下文');
    expect(f.host.textContent).not.toContain('状态待核对');
    expect(f.host.textContent).not.toContain(summary);
    expect(f.host.textContent).not.toContain(raw);
    expect(f.host.textContent).toContain(final);
  } finally {
    await f.close();
  }
});

test('cached ownership never delays changed complete messages while both metadata readers remain held', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.agent-turn-final'));
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    await f.select('Original');
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    await f.stream('New complete saved reply while metadata remains held');
    await f.releaseMessages();
    await f.until(
      () => !!f.host.textContent?.includes('New complete saved reply while metadata remains held'),
    );
    expect(f.pending('runs')).toBeGreaterThan(0);
    expect(f.pending('tools')).toBeGreaterThan(0);
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).not.toContain(final);
    expect(f.host.textContent).not.toContain(summary);
    expect(f.host.textContent).not.toContain(raw);
    await f.release('runs');
    await f.release('tools');
  } finally {
    await f.close();
  }
});

test('a fresh metadata failure discards stale grouping and reconciles automatically', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.agent-turn-final'));
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    await f.select('Original');
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    f.fail('tools');
    await f.release('tools');
    expect(f.host.textContent).not.toContain('重新核对工具状态');
    expectReadableDuringMetadata(f.host);
    expect(f.host.textContent).not.toContain('部分工具状态尚无法核实');
    expect(f.host.querySelector('.agent-turn-final')).toBeNull();
    await f.release('runs');
    f.fail('tools', false);
    await f.until(() => f.pending('tools') > 0);
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.agent-turn-final'));
    expect(f.host.textContent).not.toContain('部分工具状态尚无法核实');
    expect(f.host.textContent).toContain(final);
  } finally {
    await f.close();
  }
});

test('same-session history epoch recalibration keeps admitted readable content visible while fresh metadata is held', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector(elapsedTrigger));
    expect(f.host.textContent).toContain(final);
    await f.recalibrateHistory();
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    expect(f.host.querySelector(elapsedTrigger)?.getAttribute('aria-expanded')).toBe('false');
    await f.release('tools');
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    await f.release('runs');
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    expect(f.host.querySelector(elapsedTrigger)?.getAttribute('aria-expanded')).toBe('false');
  } finally {
    await f.close();
  }
});

test('repeatedly opening the current conversation preserves its nodes and reading state without selecting or reading again', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await act(async () => f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!.click());
    await f.until(() => !!f.host.querySelector('.conversation-trace-trigger'));
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    // Opening the saved turn starts a deferred output read independently of navigation.
    await f.until(() =>
      f.requests.some(
        (request) => request.method === 'outputs.query' && request.runId === 'old-run',
      ),
    );
    expect(
      f.requests.filter((request) => request.method === 'outputs.query' && !request.runId),
    ).toEqual([]);
    const viewport = f.host.querySelector<HTMLElement>('.conversation-viewport')!,
      reply = f.host.querySelector('.message.assistant[data-final-reply="true"]'),
      compression = f.host.querySelector('.context-compacted'),
      input = f.host.querySelector('[role="textbox"][contenteditable]');
    viewport.scrollTop = 23;
    const requests = f.requests.length;
    for (let index = 0; index < 3; index++) await f.select('Original');
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.session-row[aria-current="page"]')!.dispatchEvent(
        new f.host.ownerDocument.defaultView!.KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
        }),
      ),
    );
    expect(f.requests.slice(requests)).toEqual([]);
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
    expect(f.host.querySelector('.message.assistant[data-final-reply="true"]')).toBe(reply);
    expect(f.host.querySelector('.context-compacted')).toBe(compression);
    expect(f.host.querySelector('[role="textbox"][contenteditable]')).toBe(input);
    expect(viewport.scrollTop).toBe(23);
    expect(f.host.querySelector('.conversation-trace-trigger')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
  } finally {
    await f.close();
  }
});

test('reopening the same history while metadata loads does not restart its pending readers', async () => {
  const f = fixture();
  try {
    await f.render();
    const requests = f.requests.length;
    await f.select('Original');
    await f.select('Original');
    expect(f.requests.slice(requests)).toEqual([]);
    expect(f.pending('runs')).toBe(1);
    expect(f.pending('tools')).toBe(1);
    expectInitialStructurePending(f.host);
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector(elapsedTrigger));
    expect(f.host.textContent).toContain(final);
  } finally {
    await f.close();
  }
});

test('repeatedly selecting an in-flight target reuses the original selection request', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await act(async () => f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!.click());
    await f.until(() => !!f.host.querySelector('.conversation-trace-trigger'));
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    const reply = f.host.querySelector('.agent-turn-final')!,
      process = f.host.querySelector('.conversation-trace')!;
    f.holdNextSelection();
    await f.select('Other session');
    expectInitialStructurePending(f.host);
    expect(reply.isConnected).toBe(false);
    expect(process.isConnected).toBe(false);
    expect(f.host.querySelector('.session-row[aria-current="page"]')?.textContent).toBe(
      'Other session',
    );
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
    const requests = f.requests.filter((request) => request.method === 'select').length;
    await f.select('Other session');
    await f.select('Other session');
    expect(f.requests.filter((request) => request.method === 'select')).toHaveLength(requests);
    await f.releaseSelection();
    await f.until(
      () => !!f.host.querySelector('.conversation-viewport')?.textContent?.includes('Other ready'),
    );
  } finally {
    await f.close();
  }
});

test('cached history restores original nodes and local controls while the selection request gates writes', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.agent-turn-final'));
    const viewport = f.host.querySelector('.conversation-viewport')!,
      reply = f.host.querySelector('.agent-turn-final')!;
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    expect(viewport.isConnected).toBe(false);

    f.holdNextSelection();
    await f.select('Original');
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
    expect(f.host.querySelector('.agent-turn-final')).toBe(reply);
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    expect(f.host.textContent).not.toContain('Other ready');
    expect(
      f.host.querySelector('fieldset.conversation-cache-entry')?.getAttribute('aria-disabled'),
    ).toBeNull();
    const copy = reply.querySelector<HTMLButtonElement>('.message-copy')!;
    expect(copy.getAttribute('aria-disabled')).toBeNull();
    const submit = f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')!;
    expect(submit.disabled).toBe(true);
    const beforeActions = f.requests.length;
    await act(async () => {
      copy.click();
      submit.click();
      submit.form!.dispatchEvent(
        new f.host.ownerDocument.defaultView!.Event('submit', {
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(f.copied.at(-1)).toContain(final);
    expect(f.requests.slice(beforeActions)).toEqual([]);

    await f.releaseSelection();
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
    expect(f.host.querySelector('.agent-turn-final')).toBe(reply);
    await f.release('runs');
    await f.release('tools');
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
    expect(f.host.querySelector('.agent-turn-final')).toBe(reply);
    expect(f.host.textContent).not.toContain('Other ready');
  } finally {
    await f.close();
  }
});

test('a cached conversation with an unavailable model restores its own composer in the same commit', async () => {
  const f = fixture(false, false, false, {
    unavailableModel: true,
    permissionDuringCatchup: true,
    drafts: { root: 'Original unsent draft', other: 'Other unsent draft' },
  });
  try {
    const prompt = () => f.host.querySelector<HTMLTextAreaElement>('.composer .prompt-editor');
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.agent-turn-final') && !prompt()?.readOnly);
    const targetViewport = f.host.querySelector('.conversation-viewport');
    const permissionLabel = f.host.querySelector('[data-permission-trigger]')!.textContent;
    expect(prompt()?.value).toBe('Original unsent draft');

    await f.select('Other session');
    await f.until(() => prompt()?.value === 'Other unsent draft');
    f.holdNextSelection();
    const beforeSelection = f.requests.length;
    await f.select('Original', () => {
      expect(f.requests.slice(beforeSelection)).toContainEqual(
        expect.objectContaining({ method: 'select', sessionId: 'root' }),
      );
    });

    expect(f.host.querySelector('.conversation-viewport')).toBe(targetViewport);
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    const targetEditor = prompt();
    expect(targetEditor?.value).toBe('Original unsent draft');
    expect(targetEditor?.readOnly).toBe(true);
    const permission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]');
    expect(permission?.textContent).toBe(permissionLabel);
    expect(permission?.getAttribute('aria-busy')).toBeNull();
    expect(permission?.getAttribute('data-read-gated')).toBe('true');
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);

    await f.releaseSelection();
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    expect(prompt()).toBe(targetEditor);
    await f.release('runs');
    await f.release('tools');
    await f.until(() => prompt()?.readOnly === false);
    expect(prompt()).toBe(targetEditor);
    expect(targetEditor?.value).toBe('Original unsent draft');

    await f.publishDirectoryOnlyState();
    expect(f.host.querySelector('.session-row[aria-current="page"]')?.textContent).toBe('Original');
    expect(f.host.querySelector('.conversation-viewport')).toBe(targetViewport);
    expect(prompt()).toBe(targetEditor);
    expect(targetEditor?.value).toBe('Original unsent draft');
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('a late cached selection cannot replace a newer selected conversation', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.agent-turn-final'));
    const originalViewport = f.host.querySelector('.conversation-viewport')!;
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    const otherViewport = f.host.querySelector('.conversation-viewport')!,
      otherReply = f.host.querySelector('.message.assistant')!;

    f.holdNextSelection();
    await f.select('Original');
    expect(f.host.querySelector('.conversation-viewport')).toBe(originalViewport);
    expect(f.host.textContent).not.toContain('Other ready');
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    expect(f.host.querySelector('.conversation-viewport')).toBe(otherViewport);
    expect(f.host.querySelector('.message.assistant')).toBe(otherReply);
    expect(originalViewport.isConnected).toBe(false);
    const beforeLateSelection = f.requests.length;
    await f.releaseSelection();
    expect(f.host.querySelector('.conversation-viewport')).toBe(otherViewport);
    expect(f.host.querySelector('.message.assistant')).toBe(otherReply);
    expect(f.host.textContent).toContain('Other ready');
    expect(f.host.textContent).not.toContain(final);
    expect(f.requests.slice(beforeLateSelection)).toEqual([]);
    expect(f.host.querySelector('.session-row[aria-current="page"]')?.textContent).toBe(
      'Other session',
    );
  } finally {
    await f.close();
  }
});

test('metadata recovery pauses while hidden and stops on success without exposing retry controls', async () => {
  const f = fixture(true);
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    const reads = () =>
      f.requests.filter((request) => request.method === 'toolMessages.list').length;
    const before = reads();
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(reads()).toBe(before);
    f.fail('tools', false);
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await f.until(() => f.pending('tools') > 0);
    await f.release('tools');
    const completed = reads();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(reads()).toBe(completed);
    expect(f.host.textContent).not.toContain('重新核对工具状态');
    expect(f.host.textContent).toContain(final);
  } finally {
    await f.close();
  }
});

test('leaving a failed metadata scope cancels its automatic recovery', async () => {
  const f = fixture(true);
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    const before = f.requests.filter((request) => request.method === 'toolMessages.list').length;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(f.requests.filter((request) => request.method === 'toolMessages.list')).toHaveLength(
      before,
    );
    expect(f.host.textContent).not.toContain('重新核对工具状态');
  } finally {
    await f.close();
  }
});

test('late verified child directory updates its direct row without replacing expanded ordinary tool readers on either side', async () => {
  const f = fixture(false, false, false, { lateChild: true });
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await act(async () => f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!.click());
    const toolDisclosure = '[data-direct-trace-tool] button.tool-activity-summary';
    await f.until(() => f.host.querySelectorAll(toolDisclosure).length === 2);
    const disclosures = [...f.host.querySelectorAll<HTMLButtonElement>(toolDisclosure)];
    expect(disclosures.map((button) => button.querySelector('.tool-label')?.textContent)).toEqual([
      'custom.reader-1',
      'custom.reader-2',
    ]);
    expect(f.host.querySelectorAll('.conversation-trace > button')).toHaveLength(0);
    for (const button of disclosures) {
      await act(async () => button.click());
    }
    await f.until(() => !!f.host.querySelector('.child-agent-activity'));
    const child = f.host.querySelector('.child-agent-activity')!;
    expect(child.closest('.conversation-trace')).toBeNull();
    expect(child.textContent).toContain('子 Agent');
    expect(child.querySelector<HTMLButtonElement>('button')!.disabled).toBe(true);
    expect(child.querySelector('[aria-expanded]')).toBeNull();
    expect(f.host.textContent).not.toContain('CHILD_RECEIPT_MUST_STAY_HIDDEN');
    const ordinary = () => [
      ...f.host.querySelectorAll<HTMLElement>(
        '.agent-turn .tool-activity:not(.child-agent-activity)',
      ),
    ];
    expect(ordinary()).toHaveLength(2);
    const rows = ordinary();
    await f.until(() => rows.every((row) => !!row.querySelector('.tool-activity-content')));
    const bodies = rows.map((row) => row.querySelector('.tool-activity-content'));
    expect(bodies.every(Boolean)).toBe(true);
    const viewport = f.host.querySelector<HTMLElement>('.conversation-viewport')!;
    Object.defineProperties(viewport, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 200 },
    });
    await act(async () => {
      viewport.scrollTop = 71;
      viewport.dispatchEvent(new viewport.ownerDocument.defaultView!.Event('scroll'));
    });
    await f.releaseChildren();
    await f.until(() => !!child.textContent?.includes('Verified child'));
    expect(f.host.querySelector('.child-agent-activity')).toBe(child);
    expect(ordinary()).toEqual(rows);
    expect(rows.map((row) => row.querySelector('.tool-activity-content'))).toEqual(bodies);
    expect(viewport.scrollTop).toBe(71);
    expect(f.host.textContent).not.toContain('CHILD_RECEIPT_MUST_STAY_HIDDEN');
  } finally {
    await f.close();
  }
});

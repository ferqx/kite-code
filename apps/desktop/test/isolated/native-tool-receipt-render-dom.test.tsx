import { expect, test } from 'bun:test';
import type { Message } from '@kite-ai/client';
import { shellOutputPreview } from '@kite-ai/trajectory';
import { JSDOM } from 'jsdom';
import { act } from 'react';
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

const sentinel = 'RAW_TOOL_RECEIPT_SENTINEL';
const mailBody = '请核对待处理事项。';
const original = JSON.stringify({
  path: sentinel,
  input: { path: sentinel },
  outcome: 'succeeded',
  nested: { preserved: true },
});
type Mode =
  | 'web-search'
  | 'web-search-legacy'
  | 'web-search-wrong-owner'
  | 'web-search-missing'
  | 'web-search-wrong-evidence'
  | 'web-search-read-failure'
  | 'web-search-trace'
  | 'web-search-many'
  | 'write-diff'
  | 'write-error-diff'
  | 'write-unavailable-diff'
  | 'write-readonly-error-diff'
  | 'write-readonly-unavailable-diff'
  | 'edit-diff'
  | 'group-diff'
  | 'empty-file-diff'
  | 'failed-diff'
  | 'unknown-diff'
  | 'known'
  | 'empty'
  | 'failed'
  | 'shell-deferred'
  | 'shell-saved-preview'
  | 'future'
  | 'future-unknown'
  | 'unsupported'
  | 'mixed'
  | 'image'
  | 'image-batch'
  | 'generated'
  | 'mail'
  | 'mail-unverified'
  | 'mail-failed'
  | 'mail-unknown';
function fixture(mode: Mode, testDiagnostics = false) {
  const webSearch = mode.startsWith('web-search');
  const isDiff = mode.endsWith('-diff');
  const groupedDiff = mode === 'group-diff' || mode === 'empty-file-diff';
  const isImage = mode === 'image' || mode === 'image-batch' || mode === 'generated';
  const inTurn =
    mode === 'web-search-trace' ||
    groupedDiff ||
    mode === 'edit-diff' ||
    mode === 'mixed' ||
    isImage;
  const diffIds = groupedDiff ? ['receipt', 'receipt-edit'] : ['receipt'];
  const confirmedDiff = isDiff && !['failed-diff', 'unknown-diff'].includes(mode);
  const isMail = mode.startsWith('mail');
  const savedShell = mode === 'shell-saved-preview';
  const deferredShell = mode === 'shell-deferred' || savedShell;
  const shellOutput = `首段输出\n${'output head\n'.repeat(4000)}${sentinel}\n${'output tail\n'.repeat(4000)}尾段输出\n`;
  const shellDetails = {
    rawReceiptMarker: sentinel,
    ref: {
      extensionId: 'builtin.shell',
      key: 'shell-fixture',
      sessionId: 'root',
      originStoreId: 'store',
      executionId: 'job',
    },
    execution: {
      id: 'job',
      sessionId: 'root',
      originStoreId: 'store',
      kind: 'job',
      definitionId: 'shell.command',
      definitionVersion: '1',
      status: 'succeeded',
      result: { outcome: 'succeeded', content: 'Shell succeeded', details: { exitCode: 0 } },
    },
    stdout: shellOutput,
    stderr: '',
    stdoutBytes: String(Buffer.byteLength(shellOutput)),
    stderrBytes: '0',
    truncated: true,
    droppedBytes: '123',
  };
  const expectedShellOutput = shellOutputPreview(
    shellDetails,
    'job',
    savedShell ? 20000 : undefined,
  )!.text;
  const shellReceipt = Buffer.from(savedShell ? expectedShellOutput : JSON.stringify(shellDetails));
  const shellHash = new Bun.CryptoHasher('sha256').update(shellReceipt).digest('hex');
  const receiptContent = deferredShell
    ? shellReceipt.toString('utf8', 0, 2048)
    : isMail
      ? '{"accepted":true,"delivery":"queued"}'
      : original;
  const imageCount = mode === 'image-batch' ? 10 : 1;
  const imageData =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6VQAAAABJRU5ErkJggg==';
  const imageBytes = Buffer.from(imageData, 'base64');
  const imageHash = new Bun.CryptoHasher('sha256').update(imageBytes).digest('hex');
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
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

  const restoreWorker = isImage ? installImagePreviewWorker() : () => {};
  const session = {
    ...backgroundItem().rootSession,
    nextSeq: mode === 'mixed' ? '5' : groupedDiff ? '4' : '3',
  };
  let selected = 'root',
    revision = 1,
    published = false;
  let generating = false;
  const following: Message[] = [];
  const imageRun = { ...backgroundItem().run!, id: 'grouped-run' };
  let fileOpenable = !mode.includes('readonly');
  let shellOutputUnavailable = false;
  let shellFailure: { output: string; reason: string } | undefined;
  const listeners = new Set<(event: NativeEvent) => void>();
  const requests: NativeRequest[] = [];
  const pending: (() => void)[] = [];
  const pendingTargets: (() => void)[] = [];
  const pendingBodies: (() => void)[] = [];
  const firstSearchRead = Promise.withResolvers<void>();
  let viewSelection = 1;
  let refreshing = false;
  let pagedCommand = false;
  let shellSession = false;
  let recheckSearch: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  const state = (): NativeState => ({
    generation: 1,
    creationSubmissions: [],
    inputSubmissions: [],
    permissionSubmissions: [],
    interactionSubmissions: [],
    selection: {
      storeId: 'store',
      viewGeneration: revision,
      viewSelection,
      viewLoading: refreshing,
      permissionUnavailable: refreshing,
      canReadWebSearchEvidence: webSearch && mode !== 'web-search-legacy',
      canReadModelOutput: false,
      session: {
        ...session,
        id: selected,
        rootSessionId: selected,
        nextSeq: selected === 'root' && !published ? '1' : generating ? '2' : session.nextSeq,
      },
      runs: generating ? [imageRun] : [],
      executions: generating
        ? [
            {
              id: 'execution',
              sessionId: 'root',
              originStoreId: 'store',
              runId: imageRun.id,
              toolCallId: 'call',
              kind: 'tool',
              definitionId: 'image.generate',
              definitionVersion: '1',
              toolInput: { prompt: 'a kite' },
              status: 'running',
              result: null,
              resultRevision: '0',
              cancelRequestedAt: null,
              authorization: { dispatched: true },
            },
          ]
        : [],
      interactions: [],
      interactionsAfterId: null,
    },
  });
  const messages = (): Message[] =>
    selected !== 'root'
      ? [
          {
            id: 'other',
            sessionId: selected,
            seq: '1',
            role: 'assistant',
            status: 'complete',
            runId: null,
            content: 'Other session',
          },
        ]
      : [
          {
            id: 'model',
            sessionId: 'root',
            seq: '1',
            role: 'assistant',
            status: 'complete',
            runId: inTurn ? 'grouped-run' : null,
            content: isMail ? receiptContent : '',
            firstOutput: 'tool_calls',
            toolCalls: [
              {
                id: 'call',
                name: webSearch
                  ? 'web_search'
                  : deferredShell
                    ? 'shell.execute'
                    : isMail
                      ? 'task.message'
                      : isImage
                        ? mode === 'generated'
                          ? 'generate_image'
                          : 'files.view_images'
                        : mode === 'mixed'
                          ? 'files.write'
                          : 'files.read',
                arguments: JSON.stringify(
                  webSearch
                    ? { query: 'fixture' }
                    : mode === 'generated'
                      ? { prompt: 'a kite' }
                      : { path: 'MODEL_ARGS_SENTINEL' },
                ),
              },
              ...(mode === 'mixed'
                ? [
                    { id: 'failed-call', name: 'files.read', arguments: '{"path":"failed.txt"}' },
                    { id: 'unknown-call', name: 'foreign_tool', arguments: '{}' },
                  ]
                : []),
            ],
          },
          {
            id: 'receipt',
            sessionId: 'root',
            seq: '2',
            role: 'tool',
            status: 'complete',
            runId: inTurn ? 'grouped-run' : null,
            sourceIds: [mode === 'web-search-wrong-owner' ? 'unrelated' : 'execution'],
            toolCallId: 'call',
            content: receiptContent,
            ...(deferredShell
              ? { deferredText: { bytes: String(shellReceipt.length), sha256: shellHash } }
              : {}),
            ...(mode === 'unsupported' ? { contentFormat: 'unsupported' as const } : {}),
          },
          ...(groupedDiff
            ? [
                {
                  id: 'receipt-edit',
                  sessionId: 'root',
                  seq: '3',
                  role: 'tool' as const,
                  status: 'complete' as const,
                  runId: 'grouped-run',
                  sourceIds: ['execution-edit'],
                  content: original,
                },
              ]
            : []),
          ...(mode === 'mixed'
            ? ([
                {
                  id: 'failed-read',
                  sessionId: 'root',
                  seq: '3',
                  role: 'tool',
                  status: 'complete',
                  runId: 'grouped-run',
                  toolCallId: 'failed-call',
                  sourceIds: ['failed-execution'],
                  content: JSON.stringify({ path: 'failed.txt', error: 'file_not_found' }),
                },
                {
                  id: 'unverified',
                  sessionId: 'root',
                  seq: '4',
                  role: 'tool',
                  status: 'complete',
                  runId: 'grouped-run',
                  toolCallId: 'unknown-call',
                  sourceIds: ['unknown-execution'],
                  content: 'PERMANENTLY_UNVERIFIED_ORIGINAL',
                },
              ] satisfies Message[])
            : []),
          ...following,
        ];
  const bridge: NativeBridge = {
    watch(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async request(request): Promise<NativeResult> {
      requests.push(request);
      switch (request.method) {
        case 'jobOutput.close':
          return null;
        case 'jobOutput.open':
          return {
            kind: 'jobOutput.page',
            readId: request.readId,
            scope: {
              generation: 1,
              storeId: 'store',
              originStoreId: 'store',
              sessionId: selected,
              workspaceId: session.workspaceId,
              executionId: 'job',
              viewSelection,
              historyEpoch: 0,
            },
            complete: true,
            afterSeq: '0',
            nextAfterSeq: '1',
            upperSeq: '1',
            page: {
              highWaterSeq: '1',
              items: [
                {
                  executionId: 'job',
                  seq: '1',
                  throughSeq: '1',
                  stream: 'stdout',
                  droppedBytes: '0',
                  content: 'Saved Job output',
                },
              ],
            },
          };
        case 'attach':
        case 'state':
          return state();
        case 'select':
          if (selected !== request.sessionId) viewSelection++;
          selected = request.sessionId;
          revision++;
          return state();
        case 'directory':
          return {
            storeId: 'store',
            sessions: [
              session,
              { ...session, id: 'other', rootSessionId: 'other', title: 'Other session' },
            ],
            workspaces: [{ id: 'w', name: 'Workspace', rootUri: 'file:///workspace' }],
          };
        case 'messages':
          if (!request.upperSeq) throw Error('fixture_requires_history_upper_bound');
          return {
            messages:
              selected === 'root' && !published
                ? []
                : generating
                  ? messages().slice(0, 1)
                  : messages().filter((m) => Number(m.seq) > Number(request.afterSeq ?? 0)),
            nextAfterSeq: null,
            highWaterSeq: request.upperSeq,
          };
        case 'webSearch.evidence':
          if (recheckSearch) await recheckSearch.promise;
          if (
            mode === 'web-search' &&
            requests.filter((r) => r.method === 'webSearch.evidence').length === 1
          )
            await firstSearchRead.promise;
          if (mode === 'web-search-missing') return { kind: 'webSearch.evidence', evidence: null };
          if (mode === 'web-search-read-failure') {
            if (requests.filter((r) => r.method === 'webSearch.evidence').length === 1)
              throw Error('PRIVATE_TRANSPORT_ERROR');
            return {
              kind: 'webSearch.evidence',
              evidence: {
                executionId: request.executionId,
                revision: 1,
                route: 'provider',
                status: 'completed',
                sources: [],
                citations: [],
                blocks: [],
              },
            };
          }
          return {
            kind: 'webSearch.evidence',
            evidence: {
              executionId: mode === 'web-search-wrong-evidence' ? 'sibling' : request.executionId,
              revision: 1,
              route: 'provider',
              status: 'completed',
              query: 'fixture',
              truncated: true,
              sources:
                mode === 'web-search-many'
                  ? Array.from({ length: 9 }, (_, i) => ({
                      url: `https://safe.example/${i}`,
                      title: `资料 ${i + 1}`,
                      snippet: `摘要 ${i + 1}`,
                    }))
                  : [
                      {
                        url: 'https://example.test/source',
                        title: '<img src=x>',
                        snippet: '甲'.repeat(600),
                      },
                      { url: 'javascript:alert(1)', title: 'BAD_LINK' },
                      { url: 'https://example.test/source', title: 'duplicate' },
                    ],
              citations:
                mode === 'web-search-many'
                  ? [{ url: 'https://safe.example/1', title: '原文标题' }]
                  : [],
              blocks: [],
            },
          };
        case 'messages.text':
          throw Error('unexpected_shell_read');
        case 'toolMessages.runs':
          return {
            kind: 'toolMessages.runs',
            readId: request.readId,
            scope: {
              generation: 1,
              viewSelection: request.viewSelection,
              historyEpoch: request.historyEpoch,
              storeId: 'store',
              sessionId: selected,
              workspaceId: 'w',
            },
            runs: generating
              ? [imageRun]
              : inTurn && selected === 'root'
                ? [
                    {
                      id: 'grouped-run',
                      ...(mode === 'generated'
                        ? { originCommandId: imageRun.originCommandId }
                        : {}),
                      originStoreId: 'store',
                      sessionId: 'root',
                      status: 'completed',
                      isActive: false,
                      createdAt: 1000,
                      finishedAt: 3000,
                      reason: null,
                    },
                  ]
                : [],
          };
        case 'draft.read':
          return {
            id: selected,
            storeId: 'store',
            workspaceId: 'w',
            rootSessionId: selected,
            revision: 1,
            content: '',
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
            errors: [],
            models: [],
          };
        case 'toolMessages.list':
        case 'fileTargets.list':
        case 'fileChanges.list': {
          const captured = selected;
          return new Promise<NativeResult>((resolve, reject) =>
            (mode === 'mixed' && request.method === 'fileTargets.list'
              ? pendingTargets
              : pending
            ).push(() => {
              if (request.method === 'toolMessages.list' && mode === 'failed') {
                reject(Error('tool_metadata_unavailable'));
                return;
              }
              const entries = isDiff
                ? request.method === 'toolMessages.list'
                  ? diffIds.map((messageId, index) => ({
                      messageId,
                      executionId: index ? 'execution-edit' : 'execution',
                      definitionId:
                        groupedDiff || mode === 'edit-diff' ? 'files.edit' : 'files.write',
                      definitionVersion: '2',
                      status:
                        mode === 'failed-diff'
                          ? 'failed'
                          : mode === 'unknown-diff'
                            ? 'outcome_unknown'
                            : 'succeeded',
                      resultRevision: '1',
                      target: mode === 'write-diff' ? '/workspace/same.txt' : 'same.txt',
                    }))
                  : request.method === 'fileTargets.list' && confirmedDiff
                    ? diffIds.map((messageId) => ({
                        messageId,
                        changeId: `change-${messageId}`,
                        ...(groupedDiff
                          ? {
                              turnOwner: 'grouped-run',
                              turnSeq: messageId === 'receipt' ? '2' : '3',
                            }
                          : {}),
                        path: 'same.txt',
                        preview: mode.includes('unavailable') ? 'unavailable' : 'available',
                        openable: fileOpenable,
                        operation: groupedDiff || mode === 'edit-diff' ? 'edit' : 'write',
                        snapshot: true,
                        diff: true,
                        ...(groupedDiff || mode === 'edit-diff'
                          ? { diffCounts: { added: 1, removed: 1 } }
                          : {}),
                      }))
                    : []
                : mode === 'mixed'
                  ? request.method === 'fileTargets.list'
                    ? [
                        {
                          changeId: 'verified-output',
                          messageId: 'receipt',
                          path: 'delivered.txt',
                          preview: 'available',
                          openable: true,
                          operation: 'write',
                          snapshot: true,
                        },
                      ]
                    : request.method === 'toolMessages.list'
                      ? [
                          {
                            messageId: 'receipt',
                            executionId: 'execution',
                            definitionId: 'files.write',
                            definitionVersion: '2',
                            status: 'succeeded',
                            resultRevision: '1',
                            target: 'delivered.txt',
                          },
                          {
                            messageId: 'failed-read',
                            executionId: 'failed-execution',
                            definitionId: 'files.read',
                            definitionVersion: '4',
                            status: 'failed',
                            resultRevision: '1',
                            target: 'failed.txt',
                          },
                        ]
                      : []
                  : request.method === 'toolMessages.list' && deferredShell
                    ? [
                        {
                          messageId: 'receipt',
                          executionId: 'execution',
                          definitionId: 'shell.execute',
                          definitionVersion: '1',
                          status: shellFailure ? 'failed' : 'succeeded',
                          resultRevision: '1',
                          target: '命令描述',
                          shellResultVerified: true,
                          ...(shellSession && {
                            shellJobExecutionId: 'job',
                            shellSession: {
                              sessionId: 1,
                              jobExecutionId: 'job',
                              starterExecutionId: 'execution',
                              terminal: true,
                              end: { afterSeq: '1', offset: 0 },
                            },
                          }),
                          ...(shellOutputUnavailable
                            ? { shellOutputError: true }
                            : {
                                shellDisplay: {
                                  jobStatus: shellFailure ? 'failed' : 'succeeded',
                                  exitCode: shellFailure ? 1 : 0,
                                  outputComplete: false,
                                  output: shellFailure?.output ?? expectedShellOutput,
                                  failureReason: shellFailure?.reason,
                                },
                              }),
                          shellInput: {
                            operation: 'execute',
                            shellId: 'shell-fixture',
                            command:
                              pagedCommand && request.method === 'toolMessages.list'
                                ? request.commandOffsets?.receipt
                                  ? 'end'
                                  : 'x'.repeat(8192)
                                : 'Get-Location',
                            commandOffset:
                              request.method === 'toolMessages.list'
                                ? (request.commandOffsets?.receipt ?? 0)
                                : 0,
                            commandNextOffset:
                              pagedCommand &&
                              request.method === 'toolMessages.list' &&
                              !request.commandOffsets?.receipt
                                ? 8192
                                : null,
                          },
                        },
                      ]
                    : request.method === 'toolMessages.list' &&
                        (isMail ||
                          [
                            'known',
                            'future',
                            'future-unknown',
                            'image',
                            'image-batch',
                            'generated',
                          ].includes(mode))
                      ? [
                          {
                            messageId: 'receipt',
                            executionId: 'execution',
                            definitionId: isMail
                              ? 'task.message'
                              : isImage
                                ? mode === 'generated'
                                  ? 'image.generate'
                                  : 'files.view_images'
                                : mode === 'known'
                                  ? 'files.read'
                                  : 'future.tool',
                            definitionVersion:
                              isMail || isImage ? '1' : mode === 'known' ? '4' : '99',
                            status:
                              mode === 'mail-failed'
                                ? ('failed' as const)
                                : mode === 'future-unknown' || mode === 'mail-unknown'
                                  ? ('outcome_unknown' as const)
                                  : ('succeeded' as const),
                            resultRevision: '1',
                            ...(mode === 'mail'
                              ? {
                                  agentMessageAccepted: true as const,
                                  agentMessageBody: { text: mailBody, truncated: false },
                                }
                              : {}),
                            target: isMail ? 'parent' : 'README.md',
                            ...(isImage
                              ? {
                                  images: Array.from({ length: imageCount }, (_, i) => ({
                                    ...(mode === 'generated'
                                      ? { dimensions: { width: 720, height: 400 } }
                                      : {}),
                                    name: `scan-${i}.png`,
                                    reference: {
                                      mediaType: 'image/png',
                                      size: String(imageBytes.length),
                                    },
                                  })),
                                }
                              : {}),
                          },
                        ]
                      : [];
              resolve({
                kind:
                  request.method === 'toolMessages.list'
                    ? 'toolMessages.page'
                    : request.method === 'fileTargets.list'
                      ? 'fileTargets.page'
                      : 'fileChanges.page',
                readId: request.readId,
                scope: {
                  generation: 1,
                  storeId: 'store',
                  sessionId: captured,
                  workspaceId: 'w',
                  viewSelection: request.viewSelection,
                  historyEpoch: request.historyEpoch,
                },
                entries: webSearch
                  ? request.method === 'toolMessages.list'
                    ? [
                        {
                          messageId: 'receipt',
                          executionId: 'execution',
                          definitionId: 'web.search',
                          target: 'fixture',
                          definitionVersion: '1',
                          status: 'succeeded',
                          resultRevision: '1',
                        },
                      ]
                    : []
                  : entries,
              } as NativeResult);
            }),
          );
        }
        case 'input.image.open':
          return {
            kind: 'input.image.open',
            readId: request.readId,
            size: imageBytes.length,
            hash: imageHash,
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
        case 'fileChanges.detail':
          if (groupedDiff && request.view === 'turn')
            return {
              kind: 'fileChanges.detail',
              changeId: request.changeId,
              turn:
                mode === 'empty-file-diff'
                  ? {
                      status: 'changed',
                      created: true,
                      added: 0,
                      removed: 0,
                      truncated: false,
                      text: '',
                    }
                  : {
                      status: 'changed',
                      created: false,
                      added: 2,
                      removed: 1,
                      truncated: false,
                      text: '@@ -1 +1,2 @@\n-previous\n+current\n+extra',
                    },
            };
          if (isDiff)
            return new Promise<NativeResult>((resolve, reject) =>
              pendingBodies.push(() => {
                if (mode.includes('error') && request.view === 'diff') {
                  reject(Error('file_change_read_failed'));
                  return;
                }
                resolve({
                  kind: 'fileChanges.detail',
                  changeId: request.changeId,
                  text:
                    request.view === 'diff'
                      ? `--- a/same.txt\n+++ b/same.txt\n@@ -1 +1 @@\n-old-${request.changeId}\n+new-${request.changeId}\n`
                      : `SNAPSHOT_${request.changeId}`,
                  snapshot: request.view === 'snapshot',
                  nextOffset: null,
                });
              }),
            );
          if (request.view === 'diff')
            return { kind: 'fileChanges.detail', changeId: request.changeId };
          return {
            kind: 'fileChanges.detail',
            changeId: request.changeId,
            text: 'SAVED_DELIVERY_BYTES',
            snapshot: true,
            nextOffset: null,
          };
        default:
          return null;
      }
    },
  };
  Object.assign(dom.window, { kiteNative: bridge });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  const until = async (ready: () => boolean) => {
    for (let attempt = 0; attempt < 60 && !ready(); attempt++)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    expect(ready()).toBe(true);
  };
  return {
    host,
    until,
    requests,
    expectedShellOutput,
    holdSearch() {
      recheckSearch = Promise.withResolvers<void>();
      return recheckSearch.resolve;
    },
    bindShellJob() {
      shellSession = true;
    },
    notifyShellOutput: (cursor: string) =>
      act(async () => {
        for (const listener of listeners)
          listener({
            kind: 'shellOutput.changed',
            generation: 1,
            storeId: 'store',
            sessionId: selected,
            viewSelection,
            historyEpoch: 0,
            executionId: 'job',
            cursor,
          });
      }),
    pageCommand() {
      pagedCommand = true;
    },
    releaseFirstSearchRead: () => act(async () => firstSearchRead.resolve()),
    setFileOpenable: (openable: boolean) => {
      fileOpenable = openable;
    },
    setShellOutputUnavailable: (unavailable: boolean) => {
      shellOutputUnavailable = unavailable;
    },
    setShellFailure: (output: string, reason: string) => {
      shellFailure = { output, reason };
    },
    settlePresentation: () => act(async () => nextDesktopPresentation(dom)),
    openTurn: async () => {
      const elapsed = () =>
        [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
          button.textContent?.startsWith('用时'),
        );
      await until(() => !!elapsed());
      await act(async () => elapsed()!.click());
    },
    render: async (startGenerating = false) => {
      await act(async () => root.render(<NativeDesktop testDiagnostics={testDiagnostics} />));
      await act(async () => {
        [...host.querySelectorAll<HTMLButtonElement>('button')]
          .find((button) => button.textContent === 'Original')
          ?.click();
      });
      // Establish the empty selected conversation before publishing an active
      // receipt. Initial historical recovery has its own presentation barrier;
      // this fixture exercises later receipts that must retain their reader.
      await until(
        () =>
          requests.some((request) => request.method === 'messages') &&
          !!host.querySelector('.conversation-viewport') &&
          !host.querySelector('.conversation-loading'),
      );
      await act(async () => {
        generating = startGenerating;
        published = true;
        revision++;
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
      if (generating) await until(() => !!host.querySelector('.image-generation-progress'));
      else if (mode === 'unsupported') await act(async () => nextDesktopPresentation(dom));
      else await until(() => requests.some((request) => request.method === 'toolMessages.list'));
    },
    refreshHistory: async (loading: boolean) => {
      await act(async () => {
        refreshing = loading;
        revision++;
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
    },
    appendReply: async () => {
      await act(async () => {
        following.push({
          id: 'reply',
          role: 'assistant',
          sessionId: 'root',
          status: 'complete',
          runId: null,
          content: 'Following answer',
          seq: '3',
        });
        session.nextSeq = '4';
        revision++;
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
      await until(() => !!host.textContent?.includes('Following answer'));
    },
    finishGeneration: async () => {
      await act(async () => {
        generating = false;
        revision++;
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
      await until(() =>
        requests.some(
          (request) =>
            request.method === 'toolMessages.list' && request.messageIds.includes('receipt'),
        ),
      );
    },
    flush: () =>
      act(async () => {
        for (const release of [...pending.splice(0), ...pendingTargets.splice(0)]) release();
      }),
    flushBodies: () =>
      act(async () => {
        for (const release of pendingBodies.splice(0)) release();
      }),
    flushTargets: () =>
      act(async () => {
        for (const release of pendingTargets.splice(0)) release();
      }),
    toggle: () =>
      act(async () => {
        const button = host.querySelector<HTMLButtonElement>('button.tool-activity-summary');
        expect(!!button).toBe(true);
        button!.click();
      }),
    selectOther: async () => {
      await act(async () => {
        const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
          (candidate) => candidate.textContent === 'Other session',
        );
        expect(!!button).toBe(true);
        button!.click();
      });
      await until(
        () =>
          !!host.querySelector('.conversation-viewport')?.textContent?.includes('Other session'),
      );
    },
    selectOriginal: async () => {
      await act(async () => {
        const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
          (candidate) => candidate.textContent === 'Original',
        );
        expect(!!button).toBe(true);
        button!.click();
      });
      await until(
        () =>
          !!host.querySelector(
            '.conversation :is(.tool-activity,.conversation-trace,.turn-diff-toggle)',
          ),
      );
    },
    async close() {
      for (const release of [
        ...pending.splice(0),
        ...pendingTargets.splice(0),
        ...pendingBodies.splice(0),
      ])
        release();
      await act(async () => root.unmount());
      await new Promise((resolve) => setTimeout(resolve, 0));
      dom.window.close();
      restore();
      restoreWorker();
      Object.assign(globalThis, prior);
    },
  };
}

test('actual NativeDesktop keeps a raw tool receipt hidden while metadata readers are held, then displays the known concise tool', async () => {
  const f = fixture('known');
  try {
    await f.render();
    expect(f.requests.some((request) => request.method === 'toolMessages.list')).toBe(true);
    expect(f.requests.some((request) => request.method === 'fileTargets.list')).toBe(true);
    expect(f.host.textContent).not.toContain(sentinel);
    expect(f.host.textContent).not.toContain('MODEL_ARGS_SENTINEL');
    expect(f.host.textContent).not.toContain('状态待核对');
    expect(f.host.textContent).not.toContain('结果未知');
    await f.flush();
    expect(f.host.textContent).toContain('读取');
    expect(f.host.textContent).toContain('README.md');
    expect(f.host.textContent).not.toContain(sentinel);
    expect(f.host.textContent).not.toContain('状态待核对');
    expect(f.host.textContent).not.toContain('结果未知');
    expect(f.host.querySelector('.tool-activity')?.getAttribute('aria-label')).toBe(
      '已读取文件 · 成功',
    );
  } finally {
    await f.close();
  }
});

for (const mode of ['mail', 'mail-unverified', 'mail-failed', 'mail-unknown'] as const) {
  test(`actual NativeDesktop ${mode} acknowledgment respects Main verification and preserves identical Model text`, async () => {
    const f = fixture(mode);
    const content = '{"accepted":true,"delivery":"queued"}';
    try {
      await f.render();
      expect(f.host.querySelector('.tool-activity')).toBeNull();
      expect(f.host.querySelector('.tool-detail')).toBeNull();
      expect(f.host.textContent).toContain(content);
      await f.flush();
      await f.settlePresentation();
      expect(f.host.textContent).toContain(content);
      if (mode === 'mail') {
        const row = f.host.querySelector('.tool-activity');
        expect(row?.textContent).toBe('发给主 Agent');
        expect(row?.getAttribute('aria-label')).toBe('发给主 Agent');
        expect(row?.querySelector('[aria-label="原消息"]')).toBeNull();
        await f.toggle();
        expect(row?.querySelector('[aria-label="原消息"] .tool-detail')?.textContent).toBe(
          mailBody,
        );
        expect(row?.textContent).not.toContain(content);
        expect(f.host.querySelectorAll('.conversation .message.assistant')).toHaveLength(1);
        expect(f.host.querySelector('.conversation .message.assistant')?.textContent).toContain(
          content,
        );
      } else {
        expect(f.host.querySelector('.tool-activity')).not.toBeNull();
        await f.toggle();
        expect(f.host.querySelector('.tool-detail')!.textContent).toBe(content);
        if (mode === 'mail-unknown') expect(f.host.textContent).toContain('结果未知');
        if (mode === 'mail-failed')
          expect(f.host.querySelector('.tool-activity')!.getAttribute('aria-label')).toContain(
            '失败',
          );
      }
    } finally {
      await f.close();
    }
  });
}

for (const mode of ['known', 'mixed', 'image'] as const)
  test(`actual NativeDesktop keeps the ${mode} tool icon through cached return and held metadata`, async () => {
    const f = fixture(mode);
    try {
      await f.render();
      await f.flush();
      if (mode === 'image') {
        await f.openTurn();
        await f.until(() => !!f.host.querySelector('.tool-image-activity button'));
        await f.toggle();
        await f.until(() => !!f.host.querySelector('.tool-image-thumbnails img'));
      }
      if (mode === 'mixed') {
        await f.openTurn();
        const trace = f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
        await act(async () => trace.click());
      }
      await f.settlePresentation();
      const iconSelector =
        '.conversation .tool-activity :is(.tool-step-icon,.tool-activity-kind-icon), .conversation-trace-trigger [data-slot="trace-icon"]:not(.conversation-trace-chevron)';
      const icons = [...f.host.querySelectorAll(iconSelector)];
      expect(icons.length).toBe(mode === 'mixed' ? 3 : 1);
      const drawings = icons.map((icon) => icon.innerHTML);
      const image = f.host.querySelector('.tool-image-thumbnails img');
      const fileHeading = f.host.querySelector('.tool-edit-heading');
      if (mode === 'mixed')
        expect(!!fileHeading?.querySelector('button.file-link:not(:disabled)')).toBe(true);
      for (let round = 0; round < 3; round++) {
        await f.selectOther();
        const pendingReads = f.requests.filter(
          (request) => request.method === 'toolMessages.list',
        ).length;
        const imageReads = f.requests.filter(
          (request) => request.method === 'input.image.open',
        ).length;
        await f.selectOriginal();
        if (round === 0)
          await f.until(
            () =>
              f.requests.filter((request) => request.method === 'toolMessages.list').length >
              pendingReads,
          );
        else await f.settlePresentation();
        const pendingIcons = [...f.host.querySelectorAll(iconSelector)];
        expect(pendingIcons.map((icon) => icon.innerHTML)).toEqual(drawings);
        expect(pendingIcons.every((icon, index) => icon === icons[index])).toBe(true);
        if (mode === 'image') {
          expect(f.host.textContent).toContain('已查看 1 张图像');
          expect(f.host.querySelector('.tool-image-thumbnails img') === image).toBe(true);
          expect(
            f.requests.filter((request) => request.method === 'input.image.open'),
          ).toHaveLength(imageReads);
        }
        if (mode === 'mixed' && round === 0) {
          expect(f.host.querySelector('.tool-edit-heading')).toBe(fileHeading);
          expect(fileHeading?.querySelector('button.file-link:disabled')?.textContent).toBe(
            'delivered.txt',
          );
        }
        // Leave once while metadata is still held; late reads belong to that retired scope.
        if (round > 0) await f.flush();
        const currentIcons = [...f.host.querySelectorAll(iconSelector)];
        expect(currentIcons.map((icon) => icon.innerHTML)).toEqual(drawings);
        expect(currentIcons.every((icon, index) => icon === icons[index])).toBe(true);
        if (mode === 'mixed' && round > 0) {
          expect(f.host.querySelector('.tool-edit-heading')).toBe(fileHeading);
          expect(!!fileHeading?.querySelector('button.file-link:not(:disabled)')).toBe(true);
        }
        await f.settlePresentation();
      }
    } finally {
      await f.close();
    }
  });

for (const mode of ['web-search', 'web-search-legacy', 'web-search-wrong-owner'] as const)
  test(`actual NativeDesktop ordinary non-deferred ${mode} shows only original bounded sources after opening, without querying`, async () => {
    const f = fixture(mode);
    const reads = () => f.requests.filter((r) => r.method === 'webSearch.evidence');
    try {
      await f.render();
      await f.flush();
      if (mode === 'web-search-wrong-owner') {
        await f.settlePresentation();
        expect(f.host.querySelector('.tool-activity')).toBeNull();
        expect(reads()).toHaveLength(0);
        return;
      }
      await f.until(() => !!f.host.querySelector('button.tool-activity-summary'));
      expect(f.host.querySelector('button.tool-activity-summary')?.textContent).toContain('搜索了');
      expect(reads()).toHaveLength(0);
      await f.toggle();
      await f.settlePresentation();
      if (mode === 'web-search') {
        await f.until(() => reads().length === 1);
        expect(f.host.querySelector('.tool-activity-content [role="status"]')?.textContent).toBe(
          '正在读取工具结果…',
        );
        await f.releaseFirstSearchRead();
        await f.until(() => !!f.host.querySelector('.web-search-sources a'));
        expect(reads()).toEqual([
          {
            method: 'webSearch.evidence',
            generation: 1,
            viewSelection: 1,
            expectedStoreId: 'store',
            sessionId: 'root',
            executionId: 'execution',
          },
        ]);
        const a = f.host.querySelector<HTMLAnchorElement>('.web-search-sources a')!;
        expect(a.querySelector('.search-source-title')?.textContent).toBe('<img src=x>');
        expect(a.href).toBe('https://example.test/source');
        expect(a.rel).toContain('noopener');
        expect(f.host.querySelectorAll('.web-search-sources a')).toHaveLength(1);
        expect(f.host.textContent).not.toContain('仅显示部分搜索材料');
        expect(f.host.querySelector('.web-search-sources img, .tool-activity pre')).toBeNull();
        expect(f.host.querySelector('.web-search-snippet')).toBeNull();
        expect(a.title).toContain('example.test');
        expect(f.host.querySelector('.web-search-receipt button')).toBeNull();
        expect(f.host.textContent).not.toContain('BAD_LINK');
        expect(f.host.textContent).not.toContain('正文引用');
        expect(f.host.textContent).not.toContain(sentinel);
        await f.toggle();
        await f.settlePresentation();
        expect(reads()).toHaveLength(1);
        await f.toggle();
        await f.until(() => reads().length === 2);
        await f.selectOther();
        expect(f.host.querySelector('.web-search-sources')).toBeNull();
      } else {
        expect(reads()).toHaveLength(0);
        expect(f.host.textContent).not.toContain(sentinel);
        if (mode === 'web-search-legacy')
          expect(f.host.textContent).toContain('不支持查看搜索来源');
      }
      expect(
        f.requests.filter(
          (r) => r.method === 'webSearch.settings.test' || r.method === 'messages.text',
        ),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

for (const mode of [
  'web-search-missing',
  'web-search-wrong-evidence',
  'web-search-read-failure',
  'web-search-trace',
] as const)
  test(`actual NativeDesktop ${mode}: absent vs failed vs verified sources; collapsed prior trace never reads by model ID`, async () => {
    const f = fixture(mode),
      reads = () => f.requests.filter((r) => r.method === 'webSearch.evidence');
    try {
      await f.render();
      await f.flush();
      await f.settlePresentation();
      expect(reads()).toHaveLength(0);
      if (mode === 'web-search-trace') {
        await f.openTurn();
        expect(reads()).toHaveLength(0);
        const trigger = f.host.querySelector<HTMLButtonElement>(
          '.conversation-trace .tool-activity-summary',
        )!;
        expect(f.host.querySelector('.conversation-trace-trigger')).toBeNull();
        expect(trigger.textContent).toContain('搜索了');
        expect(trigger.querySelector('.tool-step-target')?.textContent).toBe('fixture');
        await act(async () => trigger.click());
      } else await f.toggle();
      await f.until(() => reads().length === 1);
      if (mode === 'web-search-missing' || mode === 'web-search-wrong-evidence') {
        const body = f.host.querySelector('.tool-activity-content');
        expect(body?.querySelector('[role="status"]')?.textContent).toBe('暂时无法读取搜索来源。');
        expect(body?.querySelector('.web-search-sources')).toBeNull();
      }
      if (mode === 'web-search-read-failure') {
        expect(f.host.textContent).not.toContain('PRIVATE_TRANSPORT_ERROR');
        const body = () => f.host.querySelector('.tool-activity-content');
        expect(body()?.textContent?.trim()).toBe('暂时无法读取搜索来源。');
        expect(body()?.querySelector('button')).toBeNull();
        await f.toggle();
        await f.settlePresentation();
        expect(reads()).toHaveLength(1);
        await f.toggle();
        await f.until(() => reads().length === 2);
        expect(body()?.textContent?.trim()).toBe('');
      }
      if (mode === 'web-search-trace') {
        const trace = f.host.querySelector('.conversation-trace')!;
        expect(trace.querySelectorAll('.tool-activity-summary')).toHaveLength(1);
        expect(trace.querySelector('.tool-detail-status')).toBeNull();
        expect(trace.querySelector('.web-search-sources a')?.getAttribute('href')).toBe(
          'https://example.test/source',
        );
        expect(reads()[0]).toMatchObject({ executionId: 'execution', sessionId: 'root' });
      }
      expect(f.host.textContent).not.toContain(sentinel);
      expect(f.requests.some((r) => r.method === 'webSearch.settings.test')).toBe(false);
    } finally {
      await f.close();
    }
  });
test('all verified source links stay visible without extra controls when a reply arrives', async () => {
  const f = fixture('web-search-many');
  try {
    await f.render();
    await f.flush();
    await f.toggle();
    await f.until(() => !!f.host.querySelector('.search-source-link'));
    const sources = () => Array.from(f.host.querySelectorAll('.search-source-link'));
    expect(
      f.host.querySelector('.web-search-receipt button, .web-search-receipt details'),
    ).toBeNull();
    expect(f.host.textContent).not.toContain('原文标题');
    expect(f.host.textContent).not.toContain('摘要 1');
    expect(f.host.querySelector('.search-receipt-list')?.getAttribute('aria-label')).toContain(
      '9 个来源',
    );
    expect(f.host.querySelector('.search-source-index, .search-source-domain')).toBeNull();
    expect(sources()).toHaveLength(9);
    expect(sources().at(-1)?.getAttribute('href')).toBe('https://safe.example/8');
    const viewport = f.host.querySelector<HTMLElement>('.search-receipt-viewport')!;
    expect(viewport.tabIndex).toBe(0);
    viewport.scrollTop = 32;
    const first = sources()[0];
    await f.appendReply();
    expect(f.host.querySelector('.search-receipt-viewport')?.scrollTop).toBe(32);
    expect(sources()[0] === first).toBe(true);
    expect(sources()).toHaveLength(9);
    expect(f.requests.filter((r) => r.method === 'webSearch.evidence')).toHaveLength(1);
    expect(f.requests.some((r) => r.method === 'webSearch.settings.test')).toBe(false);
  } finally {
    await f.close();
  }
});
test('NativeDesktop keeps the live generation card while the saved receipt and preview load', async () => {
  const f = fixture('generated');
  try {
    await f.render(true);
    await f.settlePresentation();
    const card = f.host.querySelector('.generated-image')!;
    expect(card.closest('.conversation-trace-process')).toBeNull();
    expect(card.textContent).toContain('约');
    expect(f.requests.some((request) => request.method === 'input.image.open')).toBe(false);
    await f.finishGeneration();
    await f.settlePresentation();
    expect(f.host.querySelector('.generated-image') === card).toBe(true);
    expect(f.host.textContent).not.toContain(sentinel);
    await f.flush();
    await f.until(() => !!f.host.querySelector('.generated-image img'));
    expect(f.host.querySelector('.generated-image') === card).toBe(true);
    expect(card.textContent).toContain('100%');
    await act(async () => {
      card.querySelector('img')!.dispatchEvent(new window.Event('load'));
    });
    expect(card.querySelector('.image-generation-progress')).toBeNull();
    expect(f.host.querySelectorAll('.generated-image img')).toHaveLength(1);
    expect(f.requests.filter((request) => request.method === 'input.image.open')).toHaveLength(1);
  } finally {
    await f.close();
  }
});
test('NativeDesktop keeps the generated picture outside the folded process and retires it on switch', async () => {
  const f = fixture('generated');
  try {
    await f.render();
    await f.flush();
    await f.until(() => !!f.host.querySelector('.generated-image img'));
    expect(f.host.querySelectorAll('.generated-image img')).toHaveLength(1);
    expect(
      f.host.querySelector('.generated-image')!.closest('.conversation-trace-process'),
    ).toBeNull();
    expect(f.host.textContent).not.toContain(sentinel);
    expect(f.requests.filter((request) => request.method === 'input.image.open')).toHaveLength(1);
    await f.selectOther();
    expect(f.host.querySelector('.generated-image')).toBeNull();
  } finally {
    await f.close();
  }
});
for (const count of [1, 10] as const)
  test(`actual NativeDesktop renders ${count} verified view_images thumbnails in its counted disclosure and removes them on session switch`, async () => {
    const f = fixture(count === 1 ? 'image' : 'image-batch');
    try {
      await f.render();
      await f.flush();
      await f.openTurn();
      await f.until(() => !!f.host.querySelector('.tool-image-activity button'));
      const card = f.host.querySelector('.tool-image-activity')!;
      expect(card.closest('.conversation-trace-process')).not.toBeNull();
      expect(card.closest('.conversation-trace')).toBeNull();
      expect(card.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
      expect(card.querySelector('img')).toBeNull();
      expect(f.requests.filter((request) => request.method === 'input.image.open')).toHaveLength(0);
      await f.toggle();
      await f.until(() => f.host.querySelectorAll('.tool-image-thumbnails img').length === count);
      expect(f.host.textContent).toContain(`已查看 ${count} 张图像`);
      expect(f.host.textContent).not.toContain(sentinel);
      const urls = () =>
        [...card.querySelectorAll('img')].map((element) => element.getAttribute('src'));
      const before = urls();
      expect(before).toHaveLength(count);
      const reads = () => f.requests.filter((request) => request.method === 'input.image.open');
      const readCount = reads().length;
      await f.toggle();
      await f.until(() => !f.host.querySelector('.tool-image-thumbnails img'));
      expect(f.host.textContent).toContain(`已查看 ${count} 张图像`);
      await f.toggle();
      await f.until(() => f.host.querySelectorAll('.tool-image-thumbnails img').length === count);
      expect(urls()).toEqual(before);
      expect(reads()).toHaveLength(readCount);
      await f.selectOther();
      expect(f.host.querySelector('.tool-image-thumbnails img')).toBeNull();
    } finally {
      await f.close();
    }
  });

for (const mode of ['empty', 'failed', 'unsupported'] as const) {
  test(`actual NativeDesktop ${mode} metadata withholds the complete tool row until its input and receipt identity can be verified`, async () => {
    const f = fixture(mode);
    try {
      await f.render();
      await f.flush();
      expect(f.host.querySelector('.tool-activity')).toBeNull();
      expect(f.host.textContent).not.toContain(sentinel);
      expect(f.host.textContent).not.toContain('MODEL_ARGS_SENTINEL');
      expect(f.host.textContent).not.toContain('状态待核对');
      expect(f.host.textContent).not.toContain('结果未知');
      await f.selectOther();
      expect(f.host.textContent).toContain('Other session');
      expect(f.host.textContent).not.toContain(sentinel);
    } finally {
      await f.close();
    }
  });
}
for (const mode of ['future'] as const) {
  test(`actual NativeDesktop ${mode} metadata keeps original receipt available only after explicit expansion and scoped to its session`, async () => {
    const f = fixture(mode);
    try {
      await f.render();
      await f.flush();
      expect(f.host.textContent).not.toContain(sentinel);
      expect(f.host.textContent).not.toContain('MODEL_ARGS_SENTINEL');
      expect(f.host.textContent).not.toContain('状态待核对');
      expect(f.host.textContent).not.toContain('结果未知');
      await f.toggle();
      expect(f.host.textContent).toContain(original);
      await f.toggle();
      expect(f.host.textContent).not.toContain(sentinel);
      await f.toggle();
      expect(f.host.textContent).toContain(sentinel);
      await f.selectOther();
      expect(f.host.textContent).toContain('Other session');
      expect(f.host.textContent).not.toContain(sentinel);
    } finally {
      await f.close();
    }
  });
}

for (const mode of ['shell-deferred', 'shell-saved-preview'] as const)
  test(`expanded ${mode} shows the complete model output without a body request`, async () => {
    const f = fixture(mode);
    const bodyReads = () => f.requests.filter((request) => request.method === 'messages.text');
    const output = () => f.host.querySelector('.shell-output');
    const retry = () =>
      [...(output()?.querySelectorAll('button') ?? [])].find(
        (button) => button.textContent === '重试',
      );
    const expectNoReceipt = () => {
      expect(f.host.textContent).not.toContain(sentinel);
      expect(f.host.textContent).not.toContain('正在读取输出');
      expect(f.host.textContent).not.toContain('读取完整记录');
      expect(f.host.textContent).not.toContain('上一段');
      expect(f.host.textContent).not.toContain('下一段');
      expect(f.host.textContent).not.toContain('输出已截断');
    };
    try {
      await f.render();
      await f.flush();
      expect(bodyReads()).toEqual([]);
      expectNoReceipt();
      expect(f.host.textContent).not.toContain('首段输出');
      const metadataReads = f.requests.filter(
        (request) => request.method === 'toolMessages.list',
      ).length;

      await f.toggle();
      expect(output()?.querySelector('.shell-command-text')?.textContent).toBe('Get-Location');
      expect(output()?.querySelector('.shell-console-output')?.textContent).toStartWith(
        '首段输出\n',
      );
      expect(output()?.querySelector('.shell-console-output')?.textContent).toBe(
        f.expectedShellOutput,
      );
      expect(retry()).toBeUndefined();
      expectNoReceipt();
      await f.toggle();
      await f.settlePresentation();
      await f.toggle();
      expect(output()?.querySelector('.shell-console-output')?.textContent).toBe(
        f.expectedShellOutput,
      );
      expect(bodyReads()).toEqual([]);
      expect(f.requests.filter((request) => request.method === 'toolMessages.list')).toHaveLength(
        metadataReads,
      );
    } finally {
      await f.close();
    }
  });

test('an unavailable saved Shell receipt shows its original card without a retry action', async () => {
  const f = fixture('shell-saved-preview');
  f.setShellOutputUnavailable(true);
  try {
    await f.render();
    await f.flush();
    await f.toggle();
    const card = f.host.querySelector('.shell-output');
    expect(card).not.toBeNull();
    expect(
      [...card!.querySelectorAll('button')].some((button) => button.textContent === '重试'),
    ).toBe(false);
    expect(card?.textContent).toContain('无法读取已保存的输出');
    expect(card?.textContent).not.toContain(sentinel);
    expect(card?.querySelector('.shell-console-output')?.textContent).toBeFalsy();
    expect(f.requests.filter((request) => request.method === 'messages.text')).toEqual([]);
  } finally {
    await f.close();
  }
});

for (const output of ['', 'command output\n'])
  test(`a failed saved Shell receipt keeps its reason separate from ${output ? 'the original output' : 'empty output'}`, async () => {
    const f = fixture('shell-saved-preview');
    const preview = shellOutputPreview({ stderr: output }, 'job', undefined)!;
    f.setShellFailure(preview.text, '原 Shell 启动失败');
    try {
      await f.render();
      await f.flush();
      expect(f.host.textContent).not.toContain('原 Shell 启动失败');
      await f.toggle();
      const card = f.host.querySelector('.shell-output');
      expect(card?.querySelector('.shell-console-output')?.textContent).toBe(output);
      expect(card?.querySelector('.shell-failure-reason')?.textContent).toBe('原 Shell 启动失败');
      expect(card?.textContent).not.toContain('重试');
      const viewport = card!.querySelector('.shell-output-viewport')!;
      viewport.scrollTop = 32;
      await f.appendReply();
      expect(f.host.querySelector('.shell-output')).toBe(card);
      expect(card!.querySelector('.shell-output-viewport')).toBe(viewport);
      expect(viewport.scrollTop).toBe(32);
      expect(card!.querySelector('.shell-console-output')?.textContent).toBe(output);
      expect(f.requests.filter((request) => request.method === 'messages.text')).toEqual([]);
      await f.toggle();
      expect(f.host.textContent).not.toContain('原 Shell 启动失败');
    } finally {
      await f.close();
    }
  });

test('actual NativeDesktop preserves a verified future tool outcome_unknown instead of the unverified metadata hint', async () => {
  const f = fixture('future-unknown');
  try {
    await f.render();
    expect(f.host.textContent).not.toContain('状态待核对');
    expect(f.host.textContent).not.toContain('结果未知');
    expect(f.host.textContent).not.toContain(sentinel);
    await f.flush();
    expect(f.host.textContent).toContain('future.tool');
    expect(f.host.textContent).not.toContain('future.tool · 99');
    expect(f.host.textContent).not.toContain('结果未知');
    expect(f.host.textContent).not.toContain('状态待核对');
    expect(f.host.textContent).not.toContain(sentinel);
    await f.toggle();
    expect(f.host.textContent).toContain(original);
    expect(f.host.querySelector('.tool-detail-status')?.textContent).toBe('结果未知');
    await f.toggle();
    expect(f.host.textContent).not.toContain(sentinel);
    expect(f.host.textContent).not.toContain('结果未知');
  } finally {
    await f.close();
  }
});

test('isolated Native diagnostics also wait for complete tool metadata without publishing a partial tool row', async () => {
  const f = fixture('known', true);
  try {
    await f.render();
    expect(f.host.querySelector('.tool-activity')).toBeNull();
    expect(f.host.textContent).not.toContain('状态待核对');
    expect(f.host.textContent).not.toContain('结果未知');
    expect(f.host.textContent).not.toContain(sentinel);
    expect(f.host.textContent).not.toContain('MODEL_ARGS_SENTINEL');
    await f.flush();
    expect(f.host.textContent).not.toContain('状态待核对');
    expect(f.host.querySelector('.tool-activity')?.getAttribute('aria-label')).toBe(
      '已读取文件 · 成功',
    );
    expect(f.host.textContent).not.toContain(sentinel);
  } finally {
    await f.close();
  }
});

test('a permanently unverified mixed tool preserves its verified sibling file action without a duplicate delivery viewer', async () => {
  const f = fixture('mixed');
  try {
    await f.render();
    expect(f.host.querySelector('.tool-activity')).toBeNull();
    await f.flush();
    await f.openTurn();
    const aggregate = f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
    expect(aggregate.textContent).toBe('已修改 1 个文件');
    await act(async () => aggregate.click());
    await f.flushTargets();
    expect(f.host.querySelector('.conversation-trace-trigger') === aggregate).toBe(true);
    const file = f.host.querySelector<HTMLButtonElement>(
      '.conversation-trace-steps .tool-edit-heading button.file-link',
    )!;
    expect(file.textContent).toBe('delivered.txt');
    expect(file.hasAttribute('aria-expanded')).toBe(false);
    expect(f.host.textContent).not.toContain('查看本次交付的文件');
    await f.flush();
    expect(f.host.querySelector('.conversation-trace-trigger')).toBe(aggregate);
    expect(f.host.querySelector('.conversation-trace-steps button.file-link')).toBe(file);
    const failed = [...f.host.querySelectorAll('.conversation-trace-steps .tool-activity')].find(
      (node) => node.textContent?.includes('failed.txt'),
    );
    expect(failed?.textContent).toContain('failed.txt');
    expect(failed?.querySelector('button.file-link')).toBeNull();
    expect(f.requests.some((request) => request.method === 'fileChanges.detail')).toBe(false);
    expect(f.host.querySelectorAll('.conversation-trace-steps > .tool-activity')).toHaveLength(2);
    expect(f.host.textContent).not.toContain('PERMANENTLY_UNVERIFIED_ORIGINAL');
    await act(async () => file.click());
    expect(f.requests.filter((request) => request.method === 'fileChanges.open')).toEqual([
      { method: 'fileChanges.open', generation: 1, changeId: 'verified-output', editor: 'auto' },
    ]);
  } finally {
    await f.close();
  }
});

for (const mode of ['write-diff', 'edit-diff'] as const) {
  test(`actual NativeDesktop ${mode} shows one completed file row with a verified open action`, async () => {
    const f = fixture(mode);
    try {
      await f.render();
      await f.flush();
      if (mode === 'edit-diff') await f.openTurn();
      const heading = f.host.querySelector('.tool-edit-heading')!;
      expect(heading.querySelector('.tool-label')?.textContent).toBe(
        mode === 'edit-diff' ? '已编辑' : '已写入',
      );
      const file = heading.querySelector<HTMLButtonElement>('button.file-link')!;
      expect(file.textContent).toBe('same.txt');
      expect(file.hasAttribute('aria-expanded')).toBe(false);
      expect(file.disabled).toBe(false);
      expect(f.host.querySelector('.file-diff')).toBeNull();
      await act(async () => file.click());
      expect(f.requests.filter((request) => request.method === 'fileChanges.open')).toEqual([
        { method: 'fileChanges.open', generation: 1, changeId: 'change-receipt', editor: 'auto' },
      ]);
      expect(f.requests.some((request) => request.method === 'fileChanges.detail')).toBe(false);
    } finally {
      await f.close();
    }
  });
}

for (const openable of [false, true]) {
  const mode = `write-${openable ? '' : 'readonly-'}unavailable-diff` as const;
  test(`Native ${mode} gates file opening independently of the historical preview`, async () => {
    const f = fixture(mode);
    try {
      await f.render();
      await f.flush();
      const link = f.host.querySelector<HTMLButtonElement>('.tool-edit-heading button.file-link')!;
      expect(link.textContent).toBe('same.txt');
      expect(link.disabled).toBe(!openable);
      await act(async () => link.click());
      expect(f.requests.filter((request) => request.method === 'fileChanges.open')).toHaveLength(
        openable ? 1 : 0,
      );
      expect(f.requests.some((request) => request.method === 'fileChanges.detail')).toBe(false);
    } finally {
      await f.close();
    }
  });
}

test('Native rechecks file opening eligibility after returning to the session', async () => {
  const f = fixture('write-diff');
  const link = () => f.host.querySelector<HTMLButtonElement>('.tool-edit-heading button.file-link');
  try {
    await f.render();
    await f.flush();
    expect(link()?.disabled).toBe(false);
    await f.selectOther();
    f.setFileOpenable(false);
    await f.selectOriginal();
    await f.settlePresentation();
    expect(link()?.disabled).toBe(true);
    expect(link()?.textContent).toBe('same.txt');
    await f.flush();
    expect(link()?.disabled).toBe(true);
    expect(link()?.textContent).toBe('same.txt');
    await act(async () => link()?.click());
    expect(f.requests.some((request) => request.method === 'fileChanges.open')).toBe(false);
  } finally {
    await f.close();
  }
});

test('Native turn footer and folded file row show +0 for a confirmed empty file', async () => {
  const f = fixture('empty-file-diff');
  try {
    await f.render();
    await f.flush();
    const summary = f.host.querySelector<HTMLButtonElement>('.turn-diff-toggle')!;
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    expect(summary.textContent).toContain('1 个文件');
    expect(summary.querySelector('.turn-diff-counts')?.textContent).toBe('+0');
    await act(async () => summary.click());
    const preview = f.host.querySelector<HTMLButtonElement>('.turn-diff-heading > button')!;
    expect(f.host.querySelector('.turn-diff-file .turn-diff-counts')?.textContent).toBe('+0');
    expect(preview.getAttribute('aria-expanded')).toBe('false');
    expect(f.host.querySelector('.turn-diff-file')?.textContent).not.toContain('空文件');
    await act(async () => preview.click());
    expect(f.host.querySelector('.turn-diff-file')?.textContent).toContain('空文件');
    await f.selectOther();
    expect(f.host.querySelector('.turn-diff-toggle')).toBeNull();
    await f.selectOriginal();
    await f.settlePresentation();
    const footer = () => f.host.querySelector<HTMLButtonElement>('.turn-diff-toggle');
    expect(footer()?.textContent).toBe(summary.textContent);
    expect(footer()?.disabled).toBe(true);
    expect(f.host.querySelector('.turn-diff-file')).toBeNull();
    await f.flush();
    await f.until(() => footer()?.disabled === false);
    expect(footer()?.textContent).toBe(summary.textContent);
    expect(footer()?.getAttribute('aria-expanded')).toBe('false');
  } finally {
    await f.close();
  }
});

test('Native grouped edits on the same path retain one file row per verified receipt', async () => {
  const f = fixture('group-diff');
  try {
    await f.render();
    await f.flush();
    await f.openTurn();
    const trace = f.host.querySelector<HTMLButtonElement>('.conversation-trace > button')!;
    expect(trace.textContent).toBe('已修改 1 个文件');
    await act(async () => trace.click());
    const files = [
      ...f.host.querySelectorAll<HTMLButtonElement>(
        '.conversation-trace-steps .tool-edit-heading button.file-link',
      ),
    ];
    expect(files.map((file) => file.textContent)).toEqual(['same.txt', 'same.txt']);
    expect(files.every((file) => !file.hasAttribute('aria-expanded'))).toBe(true);
    for (const file of files) await act(async () => file.click());
    expect(
      f.requests
        .filter((request) => request.method === 'fileChanges.open')
        .map((request) => request.changeId),
    ).toEqual(['change-receipt', 'change-receipt-edit']);
    expect(f.requests.filter((request) => request.method === 'fileChanges.detail')).toEqual([
      expect.objectContaining({ view: 'turn', changeId: 'change-receipt-edit' }),
    ]);
    expect(f.host.querySelectorAll('.turn-diff-toggle')).toHaveLength(1);
    expect(f.host.querySelector('.turn-diff-toggle')?.textContent).toContain('1 个文件');
    expect(f.host.querySelector('.turn-diff-file')).toBeNull();
  } finally {
    await f.close();
  }
});

for (const mode of ['failed-diff', 'unknown-diff'] as const) {
  test(`actual NativeDesktop ${mode} does not infer confirmed changes from tool arguments or raw receipt`, async () => {
    const f = fixture(mode);
    try {
      await f.render();
      await f.flush();
      await f.toggle();
      expect(f.requests.filter((request) => request.method === 'fileChanges.detail')).toHaveLength(
        0,
      );
      expect(f.host.querySelector('.tool-activity')?.getAttribute('aria-label')).toContain(
        mode === 'failed-diff' ? '失败' : '结果未知',
      );
      expect(f.host.textContent).not.toContain('查看本次交付的文件');
      expect(f.host.textContent).not.toContain('正在读取本次差异');
    } finally {
      await f.close();
    }
  });
}

test('Native ignores late file metadata from a session the reader has left', async () => {
  const f = fixture('write-diff');
  try {
    await f.render();
    await f.selectOther();
    await f.flush();
    expect(f.host.querySelector('.conversation-viewport')?.textContent).toContain('Other session');
    expect(f.host.querySelector('.tool-edit-heading')).toBeNull();
    expect(f.requests.some((request) => request.method === 'fileChanges.detail')).toBe(false);
  } finally {
    await f.close();
  }
});

test('an expanded search keeps verified sources across selection and delayed evidence', async () => {
  const f = fixture('web-search-trace');
  try {
    await f.render();
    await f.flush();
    await f.openTurn();
    await f.toggle();
    const link = () => f.host.querySelector('.web-search-sources a');
    await f.until(() => !!link());
    const originalLink = link();
    const reads = () => f.requests.filter((r) => r.method === 'webSearch.evidence').length;
    const initialReads = reads();
    await f.refreshHistory(true);
    await f.settlePresentation();
    expect(link() === originalLink).toBe(true);
    expect(reads()).toBe(initialReads);
    await f.refreshHistory(false);
    await f.settlePresentation();
    expect(link() === originalLink).toBe(true);
    const release = f.holdSearch();
    await f.selectOther();
    await f.selectOriginal();
    await f.settlePresentation();
    expect(link() === originalLink).toBe(true);
    await f.flush();
    await f.until(() =>
      f.requests.some((r) => r.method === 'webSearch.evidence' && r.viewSelection > 1),
    );
    expect(link() === originalLink).toBe(true);
    await act(async () => release());
    await f.settlePresentation();
    expect(link() === originalLink).toBe(true);
  } finally {
    await f.close();
  }
});

test('a returning Shell keeps its complete command throughout paged revalidation', async () => {
  const f = fixture('shell-saved-preview');
  try {
    f.pageCommand();
    await f.render();
    await f.flush();
    await f.flush();
    await f.toggle();
    const command = () => f.host.querySelector('.shell-command-text');
    const originalCommand = command();
    expect(originalCommand?.textContent).toBe('x'.repeat(8192) + 'end');
    await f.selectOther();
    await f.selectOriginal();
    await f.settlePresentation();
    expect(command() === originalCommand).toBe(true);
    await f.flush();
    expect(command() === originalCommand).toBe(true);
    expect(
      f.requests.filter(
        (r) => r.method === 'toolMessages.list' && r.commandOffsets?.receipt === 8192,
      ),
    ).toHaveLength(2);
    await f.flush();
    expect(command() === originalCommand).toBe(true);
  } finally {
    await f.close();
  }
});

test('a closing Shell pauses reads and keeps the original output through a reversed collapse', async () => {
  const f = fixture('shell-saved-preview');
  try {
    f.bindShellJob();
    await f.render();
    await f.flush();
    await f.toggle();
    const output = () => f.host.querySelector('.shell-output-viewport pre');
    const reads = () => f.requests.filter((r) => r.method === 'jobOutput.open').length;
    await f.until(() => output()?.textContent === 'Saved Job output');
    const original = output()!;
    const panel = original.closest<HTMLElement>('.tool-activity-content')!;
    const exit = Promise.withResolvers<void>();
    panel.getAnimations = () => [
      {
        animationName: 'collapsible-motion-collapse',
        finished: exit.promise,
      } as unknown as Animation,
    ];
    const opened = reads();
    await f.toggle();
    await f.notifyShellOutput('1');
    expect(reads()).toBe(opened);
    expect(output() === original).toBe(true);
    expect(original.textContent).toBe('Saved Job output');
    await f.toggle();
    await act(async () => exit.resolve());
    await f.until(() => reads() > opened);
    expect(output() === original).toBe(true);
    const resumed = reads();
    await f.notifyShellOutput('2');
    await f.until(() => reads() > resumed);
    panel.getAnimations = () => [];
    await f.toggle();
    expect(output()).toBeNull();
  } finally {
    await f.close();
  }
});

test('history refresh pauses the Shell reader without replacing its verified output', async () => {
  const f = fixture('shell-saved-preview');
  try {
    f.bindShellJob();
    await f.render();
    await f.flush();
    await f.toggle();
    const output = () => f.host.querySelector('.shell-output-viewport pre');
    const reads = () => f.requests.filter((r) => r.method === 'jobOutput.open').length;
    await f.until(() => output()?.textContent === 'Saved Job output');
    const original = output();
    const opened = reads();
    await f.refreshHistory(true);
    await f.settlePresentation();
    expect(output() === original).toBe(true);
    expect(output()?.textContent).toBe('Saved Job output');
    expect(reads()).toBe(opened);
    await f.refreshHistory(false);
    await f.until(() => reads() > opened);
    expect(output() === original).toBe(true);
  } finally {
    await f.close();
  }
});

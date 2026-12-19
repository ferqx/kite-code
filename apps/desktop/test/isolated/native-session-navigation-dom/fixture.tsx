import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { createConfigurationSnapshot } from '@kite-ai/agent/config';
import type { BackgroundExecutionItem, Message } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { NativeBackgroundChild } from '../../../src/background-bridge';
import type {
  NativeBridge,
  NativeDirectory,
  NativeEvent,
  NativeRequest,
  NativeResult,
  NativeState,
} from '../../../src/native-bridge';
import type { NativeToolMessageFact } from '../../../src/tool-messages-bridge';
import { backgroundItem } from '../../background-item.fixture';
import {
  nextDesktopPresentation,
  prepareDesktopDom,
  setPromptText,
} from '../../native-page-dom.fixture';

const bootstrap = new JSDOM('<div></div>', { pretendToBeVisual: true });
const initialGlobals = {
  window: globalThis.window,
  document: globalThis.document,
  navigator: globalThis.navigator,
};
Object.assign(globalThis, {
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
});
export const { createRoot } = await import('react-dom/client');
export const { useNativeEnvironment, waitForNativeDirectory } = await import(
  '../../../src/native-environment'
);
const { NativeDesktop } = await import('../../../src/native');
Object.assign(globalThis, initialGlobals);
bootstrap.window.close();

export async function until(check: () => boolean, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!check() && Date.now() < deadline)
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    });
  expect(check()).toBe(true);
}

export function childDecoration(element: Element | null | undefined) {
  const shape = element?.getAttribute('data-child-icon');
  const color = element?.getAttribute('data-child-color');
  const drawing = element?.querySelector('svg')?.innerHTML;
  if (!shape || !color || !drawing) throw Error('Expected a shaped and colored child icon.');
  return { shape, color, drawing };
}

export function groupDecorations(trigger: HTMLButtonElement) {
  return [...trigger.querySelectorAll('[data-child-icon]')].map(childDecoration);
}

export function fixture(
  activeParent = false,
  pendingToolMetadata = false,
  initialDraft = 'Original private draft',
  compressingParent = false,
) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const restoreLayout = prepareDesktopDom(dom);
  let draft = { revision: 1, content: initialDraft };
  const stylePrototype = Object.getPrototypeOf(dom.window.document.createElement('div').style);
  const clip = Object.getOwnPropertyDescriptor(stylePrototype, 'clip')!;
  // Keep Radix's zero clipping rectangle while avoiding JSDOM's deprecated
  // numeric clip parser after the preceding DOM fixtures have run.
  Object.defineProperty(stylePrototype, 'clip', {
    ...clip,
    set(value: string) {
      clip.set!.call(
        this,
        value === 'rect(0, 0, 0, 0)'
          ? 'var(--native-test-clip-zero, rect(0px, 0px, 0px, 0px))'
          : value,
      );
    },
  });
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
  const source = backgroundItem(1, true);
  const item = {
    ...source,
    sourceTool: undefined as BackgroundExecutionItem['sourceTool'],
    run: {
      ...source.run!,
      configuration: {
        modelId: 'model',
        snapshot: JSON.parse(
          JSON.stringify(
            createConfigurationSnapshot({
              modelId: 'model',
              tools: [],
              models: [
                {
                  id: 'model',
                  provider: 'compatible',
                  model: 'Model',
                  protocol: 'chat-completions',
                  baseURL: 'http://127.0.0.1/v1',
                },
              ],
            }),
          ),
        ),
      },
    },
  };
  item.rootSession.nextSeq = pendingToolMetadata ? '3' : '1';
  item.childSession!.title = 'Live child';
  item.childSession!.nextSeq = '1';
  const parentMessage: Message = {
    id: 'parent-message',
    sessionId: 'root',
    seq: '1',
    role: 'assistant',
    status: 'complete',
    runId: null,
    content: 'Parent transcript',
  };
  const parentHistory: Message[] = pendingToolMetadata
    ? [
        { ...parentMessage, role: 'user', content: 'Original parent delegation request' },
        { ...parentMessage, id: 'parent-explanation', seq: '2' },
        {
          id: 'parent-spawn-receipt',
          sessionId: 'root',
          runId: item.run!.id,
          seq: '3',
          role: 'tool',
          status: 'complete',
          sourceIds: ['parent-spawn-tool'],
          content: 'Original accepted child receipt',
        },
      ]
    : [parentMessage];
  const extraChildren: BackgroundExecutionItem[] = [];
  const extraToolFacts = new Map<string, NativeToolMessageFact>();
  const metadataReleases = new Set<() => void>();
  let metadataPending = pendingToolMetadata;
  let childBody:
    | Pick<NativeBackgroundChild, 'messages' | 'modelOutputs' | 'presentation' | 'upperSeq'>
    | undefined;
  const copied: string[] = [];
  let childText = 'Child prefix',
    revision = 1,
    historyEpoch = 0,
    holdNext = false,
    holdParent = false,
    failParent = false,
    backgroundUnavailable = false,
    viewLoading = false,
    permissionUnavailable = false;
  let directoryObservation: NativeDirectory | undefined;
  let workspaceGit: NonNullable<NativeState['selection']>['workspaceGit'];
  let requiredParent = false;
  let holdDirectory = false;
  let releaseDirectory: (() => void) | undefined;
  let executions: NonNullable<NativeState['selection']>['executions'] = [];
  let releaseHeld: (() => void) | undefined;
  let selectedEnvironmentRevision: number | undefined;
  let environmentReadUnavailable: boolean | undefined;
  let heldReadId: string | undefined;
  let releaseParent: (() => void) | undefined;
  const bytes = new Map<string, Buffer>();
  const requests: NativeRequest[] = [];
  const listeners = new Set<(event: NativeEvent) => void>();
  let overrideRequest:
    | ((request: NativeRequest) => NativeResult | Promise<NativeResult> | undefined)
    | undefined;
  const state = (): NativeState => ({
    generation: 1,
    historyEpoch,
    backgroundUnavailable,
    environmentRevision: revision,
    selectedEnvironmentRevision,
    environmentReadUnavailable,
    ...(directoryObservation ? { directory: directoryObservation } : {}),
    creationSubmissions: [],
    inputSubmissions: [],
    permissionSubmissions: [],
    interactionSubmissions: [],
    selection: {
      storeId: 'store',
      viewGeneration: revision,
      viewSelection: 1,
      canReadModelOutput: false,
      session: item.rootSession,
      workspaceGit,
      viewLoading,
      permissionUnavailable,
      compressionProgress:
        compressingParent && (!permissionUnavailable || viewLoading)
          ? {
              runId: item.run!.id,
              originStoreId: 'store',
              executionId: 'compression-model',
              phase: 'summarizing',
            }
          : undefined,
      ...(activeParent && !viewLoading && !permissionUnavailable
        ? {
            permissions: {
              observationId: 1,
              mode: {
                storeId: 'store',
                sessionId: 'root',
                scopeSessionId: 'root',
                mode: 'auto' as const,
                revision: '1',
                defaultMode: 'auto' as const,
                defaultRevision: '1',
              },
              trust: {
                storeId: 'store',
                workspaceId: 'w',
                status: 'trusted' as const,
                trusted: true,
                revision: '1',
                canonicalIdentity: 'a'.repeat(64),
                externalReadScopeDigest: 'b'.repeat(64),
                readScopes: [{ kind: 'workspace' as const, description: 'Workspace' }],
              },
            },
          }
        : {}),
      activeCommand: activeParent
        ? {
            id: item.run!.originCommandId,
            sessionId: item.rootSession.id,
            originStoreId: 'store',
            kind: 'run.start',
            status: 'accepted',
            receipt: null,
            cancelRequestedAt: null,
          }
        : undefined,
      runs: activeParent ? [item.run!] : [],
      executions: requiredParent ? [{ ...item.execution, result: null }] : executions,
      interactions: [],
      interactionsAfterId: null,
    },
  });
  const bridge: NativeBridge = {
    watch(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async request(request): Promise<NativeResult> {
      requests.push(request);
      const handled = overrideRequest?.(request);
      if (handled !== undefined) return handled;
      switch (request.method) {
        case 'attach':
        case 'state':
        case 'select':
          return state();
        case 'directory':
          return (
            directoryObservation ?? {
              storeId: 'store',
              sessions: [item.rootSession],
              workspaces: [{ id: 'w', name: 'Workspace', rootUri: 'file:///workspace' }],
            }
          );
        case 'messages': {
          if (failParent) {
            throw Error('history_read_failed');
          }
          const result = {
            messages: parentHistory.map((message) => ({ ...message })),
            nextAfterSeq: null,
            highWaterSeq: item.rootSession.nextSeq,
          };
          if (holdParent) {
            holdParent = false;
            return new Promise<NativeResult>((resolve) => {
              releaseParent = () => resolve(result);
            });
          }
          return result;
        }
        case 'toolMessages.list': {
          const result = {
            kind: 'toolMessages.page' as const,
            readId: request.readId,
            scope: {
              generation: request.generation,
              viewSelection: request.viewSelection,
              historyEpoch: request.historyEpoch,
              storeId: 'store',
              sessionId: 'root',
              workspaceId: 'w',
            },
            entries: request.messageIds.map(
              (messageId) =>
                extraToolFacts.get(messageId) ?? {
                  messageId,
                  executionId:
                    messageId === 'parent-read-receipt' ? 'parent-read-tool' : 'parent-spawn-tool',
                  definitionId: messageId === 'parent-read-receipt' ? 'files.read' : 'task.spawn',
                  definitionVersion: messageId === 'parent-read-receipt' ? '4' : '1',
                  status: 'succeeded' as const,
                  resultRevision: '1',
                },
            ),
          };
          if (!metadataPending) return result;
          return new Promise<NativeResult>((resolve) => {
            metadataReleases.add(() => resolve(result));
          });
        }
        case 'submit':
          return {
            sessionId: request.sessionId,
            phase: 'accepted',
            intent: {
              kind: request.intent.kind,
              expectedStoreId: request.intent.expectedStoreId,
              commandId: request.intent.commandId,
            },
          };
        case 'draft.write':
          if (request.sessionId !== 'root' || request.revision !== draft.revision)
            throw Error('draft_revision_conflict');
          draft = { revision: draft.revision + 1, content: request.content };
          return {
            id: 'root',
            storeId: 'store',
            workspaceId: 'w',
            rootSessionId: 'root',
            ...draft,
          };
        case 'draft.read':
          return {
            id: 'root',
            storeId: 'store',
            workspaceId: 'w',
            rootSessionId: 'root',
            ...draft,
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
            errors: [],
            defaultModelId: 'model',
            models: [
              {
                id: 'model',
                provider: 'compatible',
                model: 'Model',
                enabled: true,
                configured: true,
                diagnostics: [],
                reasoningEffortChoices: [],
              },
            ],
          };
        case 'background.open': {
          const entries = structuredClone([item, ...extraChildren]).sort(
            (left, right) => Number(left.seq) - Number(right.seq),
          );
          const page = {
            kind: 'background.page' as const,
            viewGeneration: 1,
            viewSelection: 1,
            rootSessionId: 'root',
            storeId: 'store',
            readId: request.readId,
            observationId: revision,
            startIndex: 0,
            nextIndex: entries.length,
            total: entries.length,
            complete: true,
            entries,
          };
          if (holdDirectory) {
            holdDirectory = false;
            return new Promise<NativeResult>((resolve) => {
              releaseDirectory = () => resolve(page);
            });
          }
          return page;
        }
        case 'background.child.open': {
          const detail =
            extraChildren.find(({ execution }) => execution.id === request.executionId) ?? item;
          const child = detail.childSession!;
          const childRun = detail.childRun!;
          const body = Buffer.from(
            JSON.stringify({
              item: detail,
              session: child,
              upperSeq: '1',
              ...(request.cursor ? { afterSeq: '0' } : {}),
              messages: [
                {
                  id: 'child-message',
                  sessionId: child.id,
                  seq: '1',
                  role: 'assistant',
                  status: 'incomplete',
                  runId: childRun.id,
                  content: detail === item ? childText : `Progress from ${child.title}`,
                },
              ],
              modelOutputs: [],
              ...(child.id === item.childSession!.id ? childBody : undefined),
            }),
          );
          bytes.set(request.readId, body);
          return {
            kind: 'background.child.opened',
            viewGeneration: 1,
            viewSelection: 1,
            rootSessionId: 'root',
            storeId: 'store',
            readId: request.readId,
            observationId: request.observationId ?? revision,
            executionId: detail.execution.id,
            childSessionId: child.id,
            childRunId: childRun.id,
            wireBytes: String(body.length),
            wireHash: createHash('sha256').update(body).digest('hex'),
          };
        }
        case 'background.child.read': {
          const body = bytes.get(request.readId)!;
          const result = {
            kind: 'background.child.chunk' as const,
            readId: request.readId,
            offset: request.offset,
            nextOffset: body.length,
            eof: true,
            data: body.subarray(request.offset).toString('base64'),
          };
          if (holdNext) {
            holdNext = false;
            heldReadId = request.readId;
            return new Promise<NativeResult>((resolve) => {
              releaseHeld = () => resolve(result);
            });
          }
          return result;
        }
        case 'background.child.close':
          bytes.delete(request.readId);
          return null;
        default:
          return null;
      }
    },
  };
  const nativeBridge = {
    ...bridge,
    writeClipboardText: async (text: string) => {
      copied.push(text);
    },
  };
  Object.defineProperty(dom.window, 'kiteNative', { value: nativeBridge });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  // WebCrypto completes on a later event-loop turn; wait for the actual committed text.
  const waitForText = async (text: string) => {
    for (let attempt = 0; attempt < 50 && !host.textContent?.includes(text); attempt++)
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
  };
  const click = (label: string) =>
    act(async () => {
      const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.textContent === label || button.getAttribute('aria-label') === label,
      );
      expect(button).toBeDefined();
      if (button!.getAttribute('role') === 'tab')
        button!.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
      button!.click();
      if (button!.classList.contains('session-row')) await nextDesktopPresentation(dom);
    });
  return {
    host,
    baseState: state,
    override(request: NonNullable<typeof overrideRequest>) {
      overrideRequest = request;
    },
    copied,
    groupedParentCarrier() {
      item.sourceTool = {
        id: 'parent-spawn-tool',
        definitionId: 'task.spawn',
        definitionVersion: '1',
      };
      item.execution.parentExecutionId = item.sourceTool.id;
      parentHistory.push({
        id: 'parent-read-receipt',
        sessionId: 'root',
        runId: item.run!.id,
        seq: '4',
        role: 'tool',
        status: 'complete',
        sourceIds: ['parent-read-tool'],
        content: 'Original read receipt',
      });
      item.rootSession.nextSeq = '5';
    },
    appendAssistantPhase(content: string) {
      const seq = parentHistory.length + 1;
      parentHistory.push({
        id: `parent-phase-${seq}`,
        sessionId: 'root',
        runId: item.run!.id,
        seq: String(seq),
        role: 'assistant',
        status: 'complete',
        content,
      });
      item.rootSession.nextSeq = String(seq + 1);
    },
    appendCreation(
      title: string,
      status: 'succeeded' | 'outcome_unknown' = 'succeeded',
      childSessionId?: string,
      definitionId: 'task.spawn' | 'task.follow_up' = 'task.spawn',
    ) {
      const index = parentHistory.length + 1;
      const child = backgroundItem(index, true);
      const childSession = child.childSession!;
      const childRun = child.childRun!;
      const messageId = `parent-spawn-receipt-${index}`;
      const executionId = `parent-spawn-tool-${index}`;
      child.run = item.run;
      child.sourceTool = { id: executionId, definitionId, definitionVersion: '1' };
      child.execution.parentExecutionId = executionId;
      childSession.id = childSessionId ?? `child-${index}`;
      childSession.title = title;
      childSession.nextSeq = '1';
      child.execution.childSessionId = childSession.id;
      childRun.sessionId = childSession.id;
      childRun.id = `child-run-${index}`;
      parentHistory.push({
        id: messageId,
        sessionId: 'root',
        runId: item.run!.id,
        seq: String(index),
        role: 'tool',
        status: 'complete',
        sourceIds: [executionId],
        content:
          status === 'succeeded' ? '{"accepted":true,"state":"queued"}' : 'Unknown admission',
      });
      extraToolFacts.set(messageId, {
        messageId,
        executionId,
        definitionId,
        definitionVersion: '1',
        status,
        resultRevision: '1',
        ...(definitionId === 'task.follow_up'
          ? {
              agentControl: {
                kind: 'follow_up',
                mode: 'new_turn',
                state: 'running',
                dispatchId: child.execution.id,
                childSessionId: childSession.id,
                name: title,
              },
            }
          : {}),
      });
      item.rootSession.nextSeq = String(index + 1);
      return {
        carrier: child.execution.id,
        confirm() {
          // The directory sequences committed jobs independently of their Tool message positions.
          child.seq = String(BigInt(extraChildren.at(-1)?.seq ?? item.seq) + 1n);
          extraChildren.push(child);
        },
        settle(workStatus: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown') {
          child.execution.status = workStatus;
          child.execution.resultRevision = '1';
          childRun.status =
            workStatus === 'succeeded'
              ? 'completed'
              : workStatus === 'outcome_unknown'
                ? 'interrupted'
                : workStatus;
          childRun.isActive = false;
          childRun.finishedAt = Date.now();
        },
      };
    },
    childBody: (body: NonNullable<typeof childBody>) => {
      childBody = body;
      for (const entry of [item, ...extraChildren])
        if (entry.childSession?.id === item.childSession!.id)
          entry.childSession.nextSeq = body.upperSeq;
    },
    childReceipt(executionId: string, name: string) {
      const entry = [item, ...extraChildren].find(({ execution }) => execution.id === executionId)!;
      const childRun = entry.childRun!;
      childRun.status = 'completed';
      childRun.isActive = false;
      childRun.finishedAt = 3000;
      entry.execution.status = 'succeeded';
      entry.execution.resultRevision = '1';
      const id = `report-${executionId}`;
      parentHistory.push({
        id,
        sessionId: 'root',
        runId: `continuation-${executionId}`,
        seq: String(parentHistory.length + 1),
        role: 'system',
        status: 'complete',
        content: `Report received for ${name}`,
        sourceIds: [id],
        agentResult: {
          sourceId: id,
          executionId,
          resultRevision: '1',
          childSessionId: entry.childSession!.id,
          childRunId: childRun.id,
          name,
          outcome: 'succeeded',
          contentComplete: true,
        },
      });
      item.rootSession.nextSeq = String(parentHistory.length);
      return childRun;
    },
    waitForText,
    requests,
    listeners,
    click,
    setWorkspaceGit(value: typeof workspaceGit) {
      workspaceGit = value;
    },
    observedRun: () => structuredClone(item.run),
    settleParent: (status: 'interrupted' | 'completed' | 'failed', reason?: string) => {
      item.run!.status = status;
      if (reason !== undefined) item.run!.reason = reason;
      item.run!.isActive = false;
      item.run!.finishedAt = Date.now();
      item.execution.status = 'cancelled';
    },
    replaceParentRun: (id: string) => {
      item.run!.id = id;
    },
    observeExecutionOwner: async (
      executionOwner: 'held' | 'unheld' | 'unknown',
      unavailable = false,
    ) => {
      directoryObservation = {
        storeId: 'store',
        unavailable,
        sessions: [
          {
            ...item.rootSession,
            activity: {
              executionOwner,
              queued: false,
              pendingInteractions: 0,
              updatedAt: null,
              run: {
                id: item.run!.id,
                status: item.run!.status,
                isActive: item.run!.isActive,
              },
            },
          },
        ],
        workspaces: [{ id: 'w', name: 'Workspace', rootUri: 'file:///workspace' }],
      };
      await act(async () => {
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
    },
    waitingParent: () => {
      requiredParent = true;
      item.run!.status = 'waiting_execution';
    },
    runningParent: () => {
      item.run!.status = 'running';
      item.run!.createdAt = Date.now() - 10000;
      parentMessage.runId = item.run!.id;
    },
    streamingParent: () => {
      parentMessage.status = 'incomplete';
      parentMessage.sourceIds = ['parent-model'];
      parentMessage.firstOutput = 'content';
      executions = [
        {
          ...item.execution,
          id: 'parent-model',
          kind: 'model',
          definitionId: 'model',
          parentExecutionId: null,
          runId: item.run!.id,
          status: 'running',
          result: null,
        },
      ];
    },
    render: (testDiagnostics = false) =>
      act(async () => root.render(<NativeDesktop testDiagnostics={testDiagnostics} />)),
    unmount: () => act(async () => root.render(null)),
    open: () => click('查看子 Agent 详情：Live child'),
    hold: () => {
      holdNext = true;
    },
    heldId: () => heldReadId,
    scopedEnvironment: () => {
      selectedEnvironmentRevision = revision;
      environmentReadUnavailable = false;
    },
    holdParent: () => {
      holdParent = true;
    },
    holdDirectory: () => {
      holdDirectory = true;
    },
    releaseDirectory: () => act(async () => releaseDirectory?.()),
    failParent: (value = true) => {
      failParent = value;
    },
    executions: (values: typeof executions) => {
      executions = values;
    },
    backgroundUnavailable: async (value: boolean) => {
      backgroundUnavailable = value;
      await act(async () => {
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
    },
    releaseParent: () => act(async () => releaseParent?.()),
    async holdMetadataForHistoryRefresh() {
      metadataPending = true;
      historyEpoch++;
      revision++;
      await act(async () => {
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
      await until(() => metadataReleases.size > 0);
    },
    pendingMetadata: () => metadataPending && metadataReleases.size > 0,
    releaseMetadata: () =>
      act(async () => {
        metadataPending = false;
        for (const release of metadataReleases) release();
        metadataReleases.clear();
      }),
    edit: (text: string) =>
      act(async () => {
        const input = host.querySelector('textarea.prompt-editor')!;
        await setPromptText(input, text);
      }),
    unavailable: async (value: boolean) => {
      viewLoading = false;
      permissionUnavailable = value;
      if (environmentReadUnavailable !== undefined) environmentReadUnavailable = value;
      revision++;
      await act(async () => {
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
    },
    refreshing: async (value: boolean) => {
      viewLoading = value;
      permissionUnavailable = value;
      await act(async () => {
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
    },
    update: async (text: string) => {
      childText = text;
      revision++;
      if (selectedEnvironmentRevision !== undefined) selectedEnvironmentRevision++;
      await act(async () => {
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
    },
    resetHistory: async () => {
      historyEpoch++;
      revision++;
      await act(async () => {
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
    },
    updateParent: async (text: string) => {
      parentMessage.content = text;
      revision++;
      await act(async () => {
        for (const listener of listeners) listener({ kind: 'changed', generation: 1 });
      });
    },
    release: () => act(async () => releaseHeld?.()),
    async close() {
      await act(async () => root.unmount());
      for (const release of metadataReleases) release();
      releaseDirectory?.();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      Object.defineProperty(stylePrototype, 'clip', clip);
      dom.window.close();
      restoreLayout();
      Object.assign(globalThis, prior);
    },
  };
}

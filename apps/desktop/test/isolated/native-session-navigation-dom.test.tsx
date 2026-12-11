import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createConfigurationSnapshot } from '@kite-ai/agent/config';
import type { BackgroundExecutionItem, Message, ModelOutputSnapshot } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act, useLayoutEffect } from 'react';
import type { NativeBackgroundChild } from '../../src/background-bridge';
import type {
  NativeBridge,
  NativeDirectory,
  NativeEvent,
  NativeRequest,
  NativeResult,
  NativeState,
} from '../../src/native-bridge';
import type { NativeToolMessageFact } from '../../src/tool-messages-bridge';
import { backgroundItem } from '../background-item.fixture';
import {
  nextDesktopPresentation,
  prepareDesktopDom,
  promptValue,
  setPromptText,
} from '../native-page-dom.fixture';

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
const { createRoot } = await import('react-dom/client');
const { useNativeEnvironment, waitForNativeDirectory } = await import(
  '../../src/native-environment'
);
const { NativeDesktop } = await import('../../src/native');
Object.assign(globalThis, initialGlobals);
bootstrap.window.close();

async function until(check: () => boolean, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!check() && Date.now() < deadline)
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    });
  expect(check()).toBe(true);
}

function childDecoration(element: Element | null | undefined) {
  const shape = element?.getAttribute('data-child-icon');
  const color = element?.getAttribute('data-child-color');
  const drawing = element?.querySelector('svg')?.innerHTML;
  if (!shape || !color || !drawing) throw Error('Expected a shaped and colored child icon.');
  return { shape, color, drawing };
}

function groupDecorations(trigger: HTMLButtonElement) {
  return [...trigger.querySelectorAll('[data-child-icon]')].map(childDecoration);
}

function fixture(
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

test('a long saved history resumes the original message tree without a passive preview', async () => {
  const f = fixture(true);
  const view = f.host.ownerDocument.defaultView!;
  const originalBounds = view.HTMLElement.prototype.getBoundingClientRect;
  view.HTMLElement.prototype.getBoundingClientRect = function () {
    const row = this.closest<HTMLElement>('[data-conversation-layout-row]');
    if (row) {
      const index = Number(row.dataset.conversationLayoutRow?.split('-').at(-1));
      return new view.DOMRect(40, (Number.isFinite(index) ? index : 1) * 24, 500, 24);
    }
    if (this.matches('.history-panel,.conversation-viewport,.reading-column'))
      return new view.DOMRect(0, 0, 680, 84);
    return originalBounds.call(this);
  };
  const count = 108;
  const first = { ...f.baseState().selection!.session, nextSeq: String(count) };
  const second = { ...first, id: 'secondary', title: 'Secondary project chat', nextSeq: '1' };
  const markdown = Array.from({ length: 52 }, (_, index) => `**item ${index}**`).join(' ');
  let attached = first;
  let serial = 1;
  let returning = false;
  let pendingSelection: (() => void) | undefined;
  let pendingHistory: (() => void) | undefined;
  const selection = () => {
    const base = f.baseState();
    const original = base.selection!;
    return {
      ...base,
      selection: {
        ...original,
        session: attached,
        viewSelection: serial,
        viewGeneration: serial,
        runs: attached === first ? original.runs : [],
        activeCommand: attached === first ? original.activeCommand : undefined,
        permissions: original.permissions && {
          ...original.permissions,
          mode: {
            ...original.permissions.mode,
            sessionId: attached.id,
            scopeSessionId: attached.id,
          },
        },
      },
    };
  };
  f.override((request) => {
    if (request.method === 'attach' || request.method === 'state') return selection();
    if (request.method === 'select') {
      const admit = () => {
        attached = request.sessionId === first.id ? first : second;
        serial = request.activationId ?? serial + 1;
        return selection();
      };
      if (returning && request.sessionId === first.id)
        return new Promise<NativeResult>((resolve) => {
          pendingSelection = () => resolve(admit());
        });
      return admit();
    }
    if (request.method === 'directory')
      return {
        storeId: 'store',
        sessions: [first, second],
        workspaces: [{ id: 'w', name: 'Workspace', rootUri: 'file:///workspace' }],
      };
    if (request.method === 'draft.read')
      return {
        id: request.sessionId,
        storeId: 'store',
        workspaceId: 'w',
        rootSessionId: request.sessionId,
        revision: 1,
        content:
          request.sessionId === first.id ? 'Primary private draft' : 'Secondary private draft',
      };
    if (request.method !== 'messages') return;
    const primary = request.sessionId === first.id;
    const history: Message[] = Array.from({ length: primary ? count : 1 }, (_, index) => ({
      id: `${request.sessionId}-warm-${index + 1}`,
      sessionId: request.sessionId,
      seq: String(index + 1),
      role: 'assistant',
      status: 'complete',
      runId: null,
      content: primary
        ? `${returning ? 'Verified primary' : 'Previously seen primary'} ${index + 1}\n\n${markdown}`
        : 'Secondary transcript',
    }));
    const reply = { messages: history, highWaterSeq: String(history.length), nextAfterSeq: null };
    if (returning && primary && !pendingHistory)
      return new Promise<NativeResult>((resolve) => {
        pendingHistory = () => resolve(reply);
      });
    return reply;
  });
  const preview = () => f.host.querySelector<HTMLElement>('.conversation-viewport-preview');
  const pending = () => f.host.querySelector('[data-presentation-pending]');
  try {
    await f.render();
    await f.click('Original');
    await until(() => f.host.textContent?.includes('Previously seen primary 1') === true, 9000);
    const originalViewport = f.host.querySelector('.conversation-viewport');
    expect(originalViewport).not.toBeNull();
    await act(async () => {
      await new Promise<void>((resolve) =>
        view.requestAnimationFrame(() => setTimeout(resolve, 0)),
      );
    });
    await f.click(second.title);
    await until(() => f.host.textContent?.includes('Secondary transcript') === true);
    expect(f.host.textContent).not.toContain('Previously seen primary');
    returning = true;
    await f.click('Original');
    await until(() => !!pendingSelection);
    expect(preview()).toBeNull();
    expect(f.host.querySelector('.conversation-viewport')).toBe(originalViewport);
    expect(pending()).toBeNull();
    expect(f.host.textContent).not.toContain('Secondary transcript');
    expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
      'Primary private draft',
    );
    await act(async () => pendingSelection?.());
    await until(() => !!pendingHistory);
    expect(attached.id).toBe(first.id);
    expect(preview()).toBeNull();
    expect(f.host.querySelector('.conversation-viewport')).toBe(originalViewport);
    expect(pending()).toBeNull();
    expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
      'Primary private draft',
    );
    await act(async () => pendingHistory?.());
    await until(
      () => !preview() && f.host.textContent?.includes('Verified primary 1') === true,
      9000,
    );
    expect(f.host.textContent).not.toContain('Previously seen primary');
    expect(pending()).toBeNull();
  } finally {
    await f.close();
  }
});

test('first exact child visit uses its verified carrier before a pending directory refresh completes', async () => {
  const f = fixture(true);
  try {
    await f.render();
    await f.click('Original');
    const before = f.requests.filter((request) => request.method === 'background.open').length;
    f.holdDirectory();
    await f.update('First child record');
    expect(f.requests.filter((request) => request.method === 'background.open')).toHaveLength(
      before + 1,
    );
    f.hold();
    await f.open();
    expect(f.requests.filter((request) => request.method === 'background.child.open')).toHaveLength(
      1,
    );
    expect(f.host.querySelector('.session-header')!.textContent).toContain('Original');
    expect(f.host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toContain(
      'Live child',
    );
    await f.release();
    await f.waitForText('First child record');
    expect(f.host.textContent).toContain('First child record');
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    await f.click('关闭标签页：Live child');
    expect(f.host.textContent).toContain('Parent transcript');
    await f.releaseDirectory();
    expect(f.host.textContent).not.toContain('First child record');
    expect(f.requests.some((request) => request.method === 'background.stop')).toBe(false);
  } finally {
    await f.close();
  }
});

test('reopening the summary uses the initialized project Git status without opening the file reader', async () => {
  const f = fixture();
  try {
    f.setWorkspaceGit({
      repository: true,
      branch: 'main',
      executionRootUri: 'file:///workspace',
      count: 1000,
      totalCount: 6274,
      truncated: true,
      lineTotals: { added: 722, removed: 101 },
    });
    await f.render();
    await f.click('Original');
    if (f.host.querySelector('button[aria-label="显示会话摘要"]')) await f.click('显示会话摘要');
    const row = () => f.host.querySelector<HTMLButtonElement>('button.summary-change-row');
    const summaryMode = () =>
      f.host.querySelector<HTMLElement>('.client-main-panel')?.dataset.environmentMode;
    const counts = () =>
      [...(row()?.querySelectorAll('[data-delta]') ?? [])].map((node) => node.textContent);
    expect(row()?.querySelector('.summary-change-branch')?.textContent).toBe('main');
    expect(row()?.textContent).toContain('6274 个变更文件');
    expect(counts()).toEqual(['+722', '−101']);
    await f.click('隐藏会话摘要');
    expect(summaryMode()).toBe('closed');
    await f.click('显示会话摘要');
    expect(summaryMode()).not.toBe('closed');
    expect(row()?.querySelector('.summary-change-branch')?.textContent).toBe('main');
    expect(row()?.textContent).toContain('6274 个变更文件');
    expect(counts()).toEqual(['+722', '−101']);
    expect(f.requests.some((request) => request.method === 'workspaceChanges.list')).toBe(false);
    expect(f.host.textContent).toContain('Parent transcript');
  } finally {
    await f.close();
  }
});

test('ordinary sessions hide background aggregates for live, unknown and unavailable observations', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.click('Original');
    for (const status of ['planned', 'dispatching', 'running', 'outcome_unknown'] as const) {
      f.executions([{ ...backgroundItem(2).execution, result: null, status }]);
      await f.update('Child prefix');
      expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
      expect(f.host.textContent).not.toContain('后台状态：');
      expect(f.host.textContent).not.toContain('历史已完整读取至固定高水位');
      expect(f.host.textContent).toContain('Parent transcript');
      expect(f.host.querySelector('[aria-label="会话摘要"]')).not.toBeNull();
    }
    await f.backgroundUnavailable(true);
    expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
    expect(f.host.querySelector('.background-stale')).toBeNull();
    expect(f.host.textContent).not.toContain('上次状态 · 待核实');
    await f.backgroundUnavailable(false);
    await f.unavailable(true);
    expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
    expect(f.host.textContent).toContain('Parent transcript');
    expect(f.requests.some((request) => request.method === 'caller.submit')).toBe(false);
  } finally {
    await f.close();
  }
});

test('closing or collapsing a running child preserves saved parent messages before pending Tool metadata completes', async () => {
  for (const target of ['关闭标签页：Live child', '浏览面板']) {
    const f = fixture(true, true);
    f.runningParent();
    try {
      await f.render();
      await f.click('Original');
      expect(f.requests.some((request) => request.method === 'toolMessages.list')).toBe(true);
      // Admit the parent once, then exercise retained reading during a new scan.
      await f.releaseMetadata();
      await f.waitForText('Original parent delegation request');
      expect(f.host.textContent).toContain('Parent transcript');
      const parentMessage = f.host.querySelector('.message.assistant')!;
      expect(parentMessage).not.toBeNull();
      await f.holdMetadataForHistoryRefresh();
      expect(f.pendingMetadata()).toBe(true);
      expect(f.host.querySelector('.message.assistant')).toBe(parentMessage);
      await f.open();
      await f.waitForText('Child prefix');
      expect(f.host.textContent).toContain('Child prefix');
      f.holdParent();
      await f.updateParent('Parent transcript');
      await f.click(target);
      await f.waitForText('Original parent delegation request');
      // The refreshed metadata response and running child remain pending.
      expect(f.pendingMetadata()).toBe(true);
      expect(f.host.querySelector('.message.assistant')).toBe(parentMessage);
      expect(f.host.textContent).toContain('Original parent delegation request');
      expect(f.host.textContent).toContain('Parent transcript');
      expect(f.host.textContent).not.toContain('Child prefix');
      expect(f.host.textContent).not.toContain('Original accepted child receipt');
      expect(f.host.querySelector('.conversation-loading')).toBeNull();
      expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
        false,
      );
      expect(f.host.querySelector<HTMLButtonElement>('.composer-actions button')!.disabled).toBe(
        true,
      );
      expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
        'Original private draft',
      );
      await f.edit('Draft while child and metadata remain pending');
      expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
        'Draft while child and metadata remain pending',
      );
      await f.releaseParent();
      expect(f.pendingMetadata()).toBe(true);
      expect(f.host.querySelector('.message.assistant')).toBe(parentMessage);
      expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
        false,
      );
      await f.open();
      await f.waitForText('Child prefix');
      expect(f.host.textContent).toContain('Child prefix');
      await f.click('关闭标签页：Live child');
      await f.releaseMetadata();
      expect(f.host.textContent).toContain('Original parent delegation request');
      expect(f.host.querySelector('.conversation-loading')).toBeNull();
      expect(
        f.requests.some((request) =>
          ['submit', 'caller.prepare', 'caller.submit', 'background.cancel'].includes(
            request.method,
          ),
        ),
      ).toBe(false);
    } finally {
      await f.close();
    }
  }
});

test('explicit test diagnostics retain scoped background counts and child read identities', async () => {
  const f = fixture();
  const job = { ...backgroundItem(2).execution, result: null };
  f.executions([
    job,
    { ...job, id: 'stopping', status: 'dispatching', cancelRequestedAt: 1 },
    { ...job, id: 'unknown', status: 'outcome_unknown' },
    { ...job, id: 'ended', status: 'succeeded' },
    { ...job, id: 'other-session', sessionId: 'other' },
    { ...job, id: 'old-store', originStoreId: 'old' },
    { ...job, id: 'tool', kind: 'tool' },
  ]);
  try {
    await f.render(true);
    await f.click('Original');
    const aggregate = () => f.host.querySelector('[aria-label="当前会话后台状态"]');
    expect(aggregate()?.textContent).toBe('后台状态：2 项未结束，1 项未知');
    await f.backgroundUnavailable(true);
    expect(aggregate()?.textContent).toBe(
      '后台状态：2 项未结束，1 项未知 · 执行状态待核实 · 上次确认状态',
    );
    await f.backgroundUnavailable(false);
    await f.open();
    await f.waitForText('Child prefix');
    expect(f.host.textContent).toContain('已完整读取子日志至固定序号');
    expect(f.host.textContent).toContain('original-child-run');
    expect(f.host.textContent).toContain('Child prefix');
  } finally {
    await f.close();
  }
});

test('a renderer compiled without diagnostics cannot expose aggregates or child identities through component opt-in', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, '__KITE_DESKTOP_TEST_DIAGNOSTICS__');
  Object.defineProperty(globalThis, '__KITE_DESKTOP_TEST_DIAGNOSTICS__', {
    configurable: true,
    value: false,
  });
  const f = fixture();
  f.executions([{ ...backgroundItem(2).execution, result: null }]);
  try {
    await f.render(true);
    await f.click('Original');
    expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
    expect(f.host.textContent).not.toContain('会话工具');
    await f.open();
    await f.waitForText('Child prefix');
    expect(f.host.textContent).toContain('Child prefix');
    const environmentIcon = f.host.querySelector('[aria-label="会话摘要"] [data-child-icon]')!;
    const tabIcon = f.host.querySelector('[role="tab"] [data-child-icon]')!;
    expect(tabIcon.getAttribute('data-child-icon')).toBe(
      environmentIcon.getAttribute('data-child-icon'),
    );
    expect(tabIcon.getAttribute('data-child-color')).toBe(
      environmentIcon.getAttribute('data-child-color'),
    );
    expect(f.host.textContent).not.toContain('已完整读取子日志至固定序号');
    expect(f.host.textContent).not.toContain('original-child-run');
  } finally {
    await f.close();
    if (previous) Object.defineProperty(globalThis, '__KITE_DESKTOP_TEST_DIAGNOSTICS__', previous);
    else Reflect.deleteProperty(globalThis, '__KITE_DESKTOP_TEST_DIAGNOSTICS__');
  }
});

test('live child tabs retain the parent title, transcript, draft and active history reader', async () => {
  const f = fixture();
  const childRunId = 'original-child-run';
  const childModelId = 'live-child-model';
  const childBody = (content: string): Parameters<typeof f.childBody>[0] => ({
    upperSeq: '1',
    messages: [
      {
        id: 'child-message',
        sessionId: 'child',
        seq: '1',
        role: 'assistant',
        runId: childRunId,
        sourceIds: [childModelId],
        firstOutput: 'content',
        status: 'incomplete',
        content,
      },
    ],
    modelOutputs: [],
    presentation: {
      runs: [
        {
          id: childRunId,
          sessionId: 'child',
          originStoreId: 'store',
          status: 'running',
          isActive: true,
          createdAt: 1000,
          finishedAt: null,
          reason: null,
        },
      ],
      tools: [],
      executions: [
        {
          id: childModelId,
          sessionId: 'child',
          runId: childRunId,
          originStoreId: 'store',
          kind: 'model',
          definitionId: 'model',
          definitionVersion: '1',
          status: 'running',
          resultRevision: '0',
          parentExecutionId: null,
          cancelRequestedAt: null,
        },
      ],
    },
  });
  f.childBody(childBody('Child prefix'));
  f.scopedEnvironment();
  try {
    await f.render();
    await f.click('Original');
    expect(f.listeners.size).toBe(1);
    const observations = f.requests.filter((request) => request.method === 'state').length;
    await act(async () => {
      for (const listener of f.listeners)
        listener({
          kind: 'context.estimateReady',
          generation: 1,
          storeId: 'store',
          sessionId: 'root',
        });
    });
    expect(f.requests.filter((request) => request.method === 'state')).toHaveLength(observations);
    expect(f.host.textContent).toContain('Parent transcript');
    expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
      'Original private draft',
    );
    const parentHeader = f.host.querySelector('.session-header')!,
      parentViewport = f.host.querySelector('.conversation-viewport')!,
      parentInput = f.host.querySelector('textarea.prompt-editor')!;
    await f.edit('Parent draft while child streams 雪🙂');
    const beforeOpening = f.requests.length;
    await f.open();
    await f.waitForText('Child prefix');
    expect(f.host.textContent).toContain('Child prefix');
    expect(f.host.textContent).not.toContain('已完整读取子日志至固定序号');
    expect(f.host.textContent).not.toContain('original-child-run');
    expect(f.host.textContent).toContain('Parent transcript');
    expect(f.host.querySelector('.session-header')).toBe(parentHeader);
    expect(parentHeader.textContent).toContain('Original');
    expect(f.host.querySelector('.conversation-viewport')).toBe(parentViewport);
    expect(f.host.querySelector('textarea.prompt-editor')).toBe(parentInput);
    expect(promptValue(parentInput)).toBe('Parent draft while child streams 雪🙂');
    expect(
      f.requests.slice(beforeOpening).some((request) => request.method === 'messages.close'),
    ).toBe(false);
    expect(
      [...f.host.querySelectorAll('button')].some((button) => button.textContent === '返回主会话'),
    ).toBe(false);
    const parentReads = f.requests.filter((request) => request.method === 'messages').length;
    const childPane = f.host.querySelector('.session-tab-child')!;
    const response = childPane.querySelector('.agent-turn-running')!;
    expect(response?.querySelector('[role="status"]')?.textContent).toBe('进行中');
    await f.refreshing(true);
    expect(childPane.querySelector('.agent-turn-running') === response).toBe(true);
    f.childBody(childBody('Child prefix with live tail 雪🙂'));
    await f.update('Child prefix with live tail 雪🙂');
    await f.waitForText('Child prefix with live tail 雪🙂');
    expect(childPane.querySelector('.agent-turn-running') === response).toBe(true);
    expect(childPane.querySelector('.conversation-loading')).toBeNull();
    await f.refreshing(false);
    expect(f.host.textContent).toContain('Child prefix with live tail 雪🙂');
    expect(f.requests.filter((request) => request.method === 'messages').length).toBeGreaterThan(
      parentReads,
    );
    expect(f.requests.filter((request) => request.method === 'state').length).toBeGreaterThan(0);
    f.holdParent();
    await f.updateParent('Parent updated while child stays open');
    expect(f.host.querySelector('.session-tab-child')!.textContent).toContain(
      'Child prefix with live tail 雪🙂',
    );
    expect(f.host.querySelector('.conversation-viewport')).toBe(parentViewport);
    expect(parentViewport.textContent).toContain('Parent transcript');
    await f.releaseParent();
    expect(parentViewport.textContent).toContain('Parent updated while child stays open');
    await f.click('关闭标签页：Live child');
    expect(f.host.textContent).toContain('Parent updated while child stays open');
    expect(f.host.textContent).not.toContain('Child prefix with live tail');
    expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
      'Parent draft while child streams 雪🙂',
    );
    expect(f.requests.filter((request) => request.method === 'messages').length).toBeGreaterThan(
      parentReads,
    );
  } finally {
    await f.close();
  }
});

test('the same child reuses its sidebar tab and switching to the browser retires a pending child read', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.click('Original');
    await f.open();
    await f.waitForText('Child prefix');
    await f.open();
    expect(
      [...f.host.querySelectorAll('[role="tab"]')].filter(
        (tab) => tab.textContent === 'Live child',
      ),
    ).toHaveLength(1);
    f.hold();
    await f.update('Late tail after switching to browser');
    for (let attempt = 0; attempt < 50 && !f.heldId(); attempt++)
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
    const readId = f.heldId();
    expect(readId).toBeDefined();
    await f.click('新建标签页');
    expect(f.host.querySelector('.session-tab-child') === null).toBe(true);
    expect(
      f.requests.some(
        (request) => request.method === 'background.child.close' && request.readId === readId,
      ),
    ).toBe(true);
    await f.release();
    expect(f.host.textContent).not.toContain('Late tail after switching to browser');
    expect(f.host.textContent).toContain('Parent transcript');
    const opens = f.requests.filter((request) => request.method === 'background.child.open').length;
    await f.click('Live child');
    await f.waitForText('Late tail after switching to browser');
    expect(f.host.querySelector('.session-tab-child')!.textContent).toContain(
      'Late tail after switching to browser',
    );
    expect(
      f.requests.filter((request) => request.method === 'background.child.open').length,
    ).toBeGreaterThan(opens);
    await f.click('浏览面板');
    expect(f.host.querySelector('.session-tab-child') === null).toBe(true);
    await f.click('浏览面板');
    await f.waitForText('Late tail after switching to browser');
    expect(f.host.querySelector('.session-tab-child')!.textContent).toContain(
      'Late tail after switching to browser',
    );
    await f.click('关闭标签页：Live child');
    expect(
      [...f.host.querySelectorAll('[role="tab"]')].some((tab) => tab.textContent === 'Live child'),
    ).toBe(false);
  } finally {
    await f.close();
  }
});

test('reselecting the visible child keeps its transcript and current reader in the parent document', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.click('Original');
    await f.open();
    await f.waitForText('Child prefix');
    const parent = f.host.querySelector('.history-panel .conversation')!;
    const child = f.host.querySelector('.session-tab-child .conversation')!;
    expect(child.ownerDocument).toBe(parent.ownerDocument);
    const opens = f.requests.filter(({ method }) => method === 'background.child.open').length;
    await f.open();
    await f.open();
    expect(f.host.querySelector('.session-tab-child .conversation')).toBe(child);
    expect(f.requests.filter(({ method }) => method === 'background.child.open')).toHaveLength(
      opens,
    );
    await f.click('关闭标签页：Live child');
    expect(child.isConnected).toBe(false);
    expect(parent.isConnected).toBe(true);
  } finally {
    await f.close();
  }
});

test('the summary opens its exact child during a paused parent handoff with independent read authority', async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const previous = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const item = backgroundItem(1, true);
  const directoryReads: string[] = [];
  const opens: [string, string][] = [];
  const reading = { storeId: 'store', rootSessionId: item.rootSession.id, viewSelection: 1 };
  const bridge: NativeBridge = {
    watch: () => () => {},
    async request(request) {
      if (request.method !== 'background.open') return null;
      directoryReads.push(request.readId);
      return {
        ...reading,
        kind: 'background.page',
        viewGeneration: 1,
        readId: request.readId,
        observationId: 1,
        startIndex: 0,
        nextIndex: 1,
        total: 1,
        complete: true,
        entries: [item],
      };
    },
  };
  function Harness({ paused, childPaused }: { paused: boolean; childPaused: boolean }) {
    const environment = useNativeEnvironment({
      bridge,
      generation: 1,
      selection: {
        storeId: reading.storeId,
        viewGeneration: 1,
        viewSelection: reading.viewSelection,
        session: item.rootSession,
        runs: [],
        executions: [],
        interactions: [],
        interactionsAfterId: null,
        canReadModelOutput: false,
      },
      childReading: reading,
      childPaused,
      revision: 0,
      unavailable: paused,
      paused,
      onChanged: async () => {},
      onOpenChild: (sessionId, executionId) => opens.push([sessionId, executionId]),
    });
    return environment.card();
  }
  try {
    await act(async () => root.render(<Harness paused={false} childPaused={false} />));
    const button = () =>
      host.querySelector<HTMLButtonElement>('button[aria-label^="查看子 Agent 详情"]')!;
    expect(button()).not.toBeNull();
    await act(async () => root.render(<Harness paused={true} childPaused={true} />));
    await act(async () => button().click());
    expect(opens).toEqual([]);
    await act(async () => root.render(<Harness paused={true} childPaused={false} />));
    await act(async () => button().click());
    expect(opens).toEqual([[item.childSession!.id, item.execution.id]]);
    expect(directoryReads).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    restoreLayout();
    Object.assign(globalThis, previous);
    dom.window.close();
  }
});

test('an active child tab reacquires its exact carrier automatically after a history epoch reset', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.click('Original');
    await f.open();
    await f.waitForText('Child prefix');
    const selectedTab = f.host.querySelector('[role="tab"][aria-selected="true"]');
    const opensBefore = f.requests.filter((request) => request.method === 'background.child.open');
    expect(opensBefore).toHaveLength(1);
    const first = opensBefore[0]!;
    await f.resetHistory();
    for (
      let attempt = 0;
      attempt < 50 &&
      f.requests.filter((request) => request.method === 'background.child.open').length ===
        opensBefore.length;
      attempt++
    )
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
    await f.waitForText('Child prefix');
    const opensAfter = f.requests.filter((request) => request.method === 'background.child.open');
    expect(opensAfter.length).toBeGreaterThan(opensBefore.length);
    const resumed = opensAfter[opensBefore.length]!;
    expect(resumed.executionId).toBe(first.executionId);
    expect(resumed.cursor).toBeUndefined();
    expect(opensAfter.every((request) => request.executionId === first.executionId)).toBe(true);
    expect(f.host.querySelector('[role="tab"][aria-selected="true"]') === selectedTab).toBe(true);
    expect(f.host.querySelector('.session-tab-child')!.textContent).toContain('Child prefix');
    await f.update('Child tail after epoch reset');
    await f.waitForText('Child tail after epoch reset');
    expect(f.host.querySelector('.session-tab-child')!.textContent).toContain(
      'Child tail after epoch reset',
    );
  } finally {
    await f.close();
  }
});

test('opening the selected parent preserves its child tab without selecting again', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.click('Original');
    await f.open();
    await f.waitForText('Child prefix');
    expect(f.host.textContent).toContain('Child prefix');
    const selections = f.requests.filter((request) => request.method === 'select').length;
    await f.click('Original');
    await f.waitForText('Parent transcript');
    expect(f.host.textContent).toContain('Parent transcript');
    expect(f.host.querySelector('.session-tab-child')!.textContent).toContain('Child prefix');
    expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
      'Original private draft',
    );
    expect(f.requests.filter((request) => request.method === 'select')).toHaveLength(selections);
  } finally {
    await f.close();
  }
});

test.each([
  ['failed', 'image_delivery_outcome_unknown', '图片处理结果未确认', '本轮异常结束'],
  ['interrupted', 'owner_lost', '本轮执行已中断', '本轮执行已中断'],
] as const)('reloading the selected conversation closes the %s advisory without replacing it', async (status, reason, label, fallback) => {
  const f = fixture(true);
  f.runningParent();
  try {
    await f.render();
    await f.click('Original');
    await f.waitForText('Parent transcript');
    f.settleParent(status, reason);
    await f.update('Unchanged child');
    await until(() => f.host.querySelector('.turn-failure')?.getAttribute('aria-label') === label);

    await f.resetHistory();
    await until(() => f.host.querySelector('.turn-failure')?.getAttribute('aria-label') === label);

    await f.unmount();
    const renderedNotices: string[] = [];
    const observer = new f.host.ownerDocument.defaultView!.MutationObserver(() => {
      if (f.host.querySelector('.turn-failure')) renderedNotices.push(label);
      if (f.host.textContent?.includes(fallback)) renderedNotices.push(fallback);
    });
    observer.observe(f.host, { childList: true, characterData: true, subtree: true });
    try {
      await f.render();
      await f.click('Original');
      await f.waitForText('Parent transcript');
      expect(f.host.querySelector('.turn-failure')).toBeNull();
      expect(f.host.textContent).not.toContain(fallback);
      expect(f.host.textContent).toContain('用时');
      expect(renderedNotices).toEqual([]);
    } finally {
      observer.disconnect();
    }
  } finally {
    await f.close();
  }
});

test('same-selection refresh and permission recovery keep hot compression quiet', async () => {
  const f = fixture(true, false, '', true);
  try {
    await f.render();
    await f.click('Original');
    await until(() => f.host.textContent?.includes('Parent transcript') === true);
    const assertQuiet = () => {
      expect(f.host.querySelector('.context-compacted')).toBeNull();
      expect(f.host.textContent).not.toContain('进行中');
      expect(f.host.textContent).toContain('Parent transcript');
    };
    assertQuiet();
    for (let index = 0; index < 3; index++) {
      await f.refreshing(true);
      assertQuiet();
      await f.refreshing(false);
      assertQuiet();
    }
    await f.unavailable(true);
    expect(f.host.querySelector('.context-compacted')).toBeNull();
    expect(f.host.textContent).toContain('Parent transcript');
    await f.unavailable(false);
    assertQuiet();
  } finally {
    await f.close();
  }
});

test('repeated reply calibrations retain controls and transcript while history failures recover without external notices', async () => {
  const f = fixture(true);
  try {
    await f.render();
    await f.click('Original');
    const viewport = f.host.querySelector('.conversation-viewport'),
      message = f.host.querySelector('.message.assistant'),
      input = f.host.querySelector('textarea.prompt-editor'),
      permission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]');
    expect(permission).not.toBeNull();
    expect(permission!.disabled).toBe(false);
    const footerText = f.host.querySelector('.conversation-footer')!.textContent;
    for (let index = 0; index < 8; index++) {
      f.holdParent();
      const text = `Parent transcript reply update ${index}`;
      await f.updateParent(text);
      expect(f.host.querySelector('.conversation-viewport') === viewport).toBe(true);
      expect(f.host.querySelector('.message.assistant') === message).toBe(true);
      expect(f.host.querySelector('textarea.prompt-editor') === input).toBe(true);
      expect(f.host.querySelector('[data-permission-trigger]') === permission).toBe(true);
      expect(permission!.disabled).toBe(false);
      expect(f.host.querySelector<HTMLButtonElement>('.composer-actions button')!.disabled).toBe(
        true,
      );
      expect(message!.textContent).not.toContain(text);
      expect(f.host.querySelector('.conversation-footer')!.textContent).toBe(footerText);
      await f.releaseParent();
      expect(f.host.querySelector('[data-permission-trigger]') === permission).toBe(true);
      expect(permission!.disabled).toBe(false);
      expect(f.host.querySelector('.message.assistant') === message).toBe(true);
      expect(message!.textContent).toContain(text);
      expect(f.host.querySelector('.conversation-footer')!.textContent).toBe(footerText);
    }
    f.failParent();
    await f.update('failed read');
    expect(f.host.textContent).not.toContain('历史尚未完整校准');
    expect(f.host.textContent).not.toContain('重新加载会话');
    expect(f.host.textContent).toContain('Parent transcript');
    expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
      true,
    );
    f.failParent(false);
    await until(
      () =>
        f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')?.disabled === false,
    );
    expect(f.host.textContent).not.toContain('历史尚未完整校准');
    expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
      false,
    );
    await f.unavailable(true);
    expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
    expect(
      f.requests.some((request) =>
        ['submit', 'caller.prepare', 'caller.submit', 'permission.mode'].includes(request.method),
      ),
    ).toBe(false);
  } finally {
    await f.close();
  }
});

test('ordinary history and View refreshes retain actual active Run timer while read failures retry', async () => {
  const f = fixture(true);
  f.runningParent();
  f.streamingParent();
  try {
    await f.render();
    await f.click('Original');
    const status = f.host.querySelector('.agent-turn-running')!,
      label = status.querySelector('[role="status"]'),
      permission = f.host.querySelector('[data-permission-trigger]')!,
      input = f.host.querySelector('.composer textarea.prompt-editor');
    expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
    expect(label).not.toBeNull();
    expect(f.host.querySelector('.conversation-trace')).toBeNull();
    for (let index = 0; index < 8; index++) {
      f.holdParent();
      await f.updateParent(`running reply ${index}`);
      expect(f.host.querySelector('.agent-turn-running') === status).toBe(true);
      expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
      expect(status.querySelector('[role="status"]')).toBe(label);
      await f.releaseParent();
      await f.refreshing(true);
      expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
      expect(status.querySelector('[role="status"]')).toBe(label);
      expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
      expect(f.host.querySelector('[data-permission-trigger]')).toBe(permission);
      // A transient refresh permits choosing a mode, but cannot submit a write
      // until Main confirms the current observation. The permission-switch
      // browser fixture covers choosing a mode across that handoff.
      expect((permission as HTMLButtonElement).disabled).toBe(false);
      expect(f.requests.some(({ method }) => method === 'permission.mode')).toBe(false);
      expect(f.host.querySelector('.composer textarea.prompt-editor')).toBe(input);
      await f.refreshing(false);
      expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
      expect(f.host.querySelector('[data-permission-trigger]')).toBe(permission);
    }
    const selections = () => f.requests.filter(({ method }) => method === 'select');
    const beforeRecovery = selections().length;
    await f.refreshing(true);
    await act(async () => {
      await Bun.sleep(350);
    });
    expect(selections()).toHaveLength(beforeRecovery);
    await f.unavailable(true);
    expect(f.host.querySelector('.agent-turn-running')).toBe(status);
    expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
    expect(status.querySelector('[role="status"]')).toBe(label);
    expect(f.host.querySelector('.agent-turn-status-label')?.textContent).not.toBe('上次确认状态');
    expect(f.host.querySelector('[aria-label="当前会话后台状态"]') === null).toBe(true);
    expect(f.host.querySelector('[data-permission-trigger]')).toBeNull();
    await until(() => selections().length > beforeRecovery);
    await f.unavailable(false);
    expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
    f.failParent();
    await f.updateParent('held after failure');
    const updatesAtFailure = f.requests.filter(({ method }) => method === 'messages').length;
    expect(f.host.querySelector('.agent-turn-running')).toBe(status);
    expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
    expect(status.querySelector('[role="status"]')).toBe(label);
    expect(f.host.querySelector('.agent-turn-status-label')?.textContent).not.toBe('上次确认状态');
    expect(f.host.textContent).not.toContain('历史尚未完整校准');
    expect(f.host.textContent).not.toContain('重新加载会话');
    expect(f.host.querySelector('main > .notice.error')).toBeNull();
    expect(f.host.textContent).not.toContain('无法读取此会话的最新记录');
    expect(f.host.textContent).not.toContain('重试');
    expect(f.host.textContent).not.toContain('held after failure');
    f.failParent(false);
    await until(
      () =>
        f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')?.disabled === false,
    );
    expect(status?.textContent).toMatch(/^进行中(?: \d+ 秒)?$/);
    expect(f.host.textContent).toContain('held after failure');
    expect(f.requests.filter(({ method }) => method === 'messages').length).toBeGreaterThan(
      updatesAtFailure,
    );
  } finally {
    await f.close();
  }
});

test('closing a held child tab closes its own reader and ignores late EOF; remounts release the single observer', async () => {
  const f = fixture();
  try {
    for (let cycle = 0; cycle < 3; cycle++) {
      await f.render();
      await f.click('Original');
      expect(f.listeners.size).toBe(1);
      f.hold();
      await f.open();
      const readId = f.heldId();
      expect(readId).toBeDefined();
      await f.click('关闭标签页：Live child');
      expect(
        f.requests.some(
          (request) => request.method === 'background.child.close' && request.readId === readId,
        ),
      ).toBe(true);
      await f.release();
      expect(f.host.textContent).toContain('Parent transcript');
      expect(f.host.textContent).not.toContain('Child prefix');
      expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
        'Original private draft',
      );
      await f.unmount();
      expect(f.listeners.size).toBe(0);
    }
  } finally {
    await f.close();
  }
});

test('parent history refresh stays active during a child tab and gates input and stop until fresh EOF', async () => {
  const f = fixture(true);
  const action = (label: string) =>
    f.host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  try {
    await f.render();
    await f.click('Original');
    // Ordinary busy sends now select a model for the queued next Run.
    await f.click('选择模型');
    for (const label of ['选择模型，当前 未选择', '选择模型 model']) {
      await until(() => !!f.host.ownerDocument.querySelector(`[aria-label="${label}"]`));
      await act(async () =>
        f.host.ownerDocument.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click(),
      );
    }
    await act(async () =>
      f.host.ownerDocument.querySelector('[aria-label="模型与思考程度"]')!.dispatchEvent(
        new f.host.ownerDocument.defaultView!.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
        }),
      ),
    );
    expect(action('排队后续输入').disabled).toBe(false);
    expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
      false,
    );
    await f.open();
    await f.waitForText('Child prefix');
    f.holdParent();
    await f.updateParent('Parent transcript refreshed while child is open');
    expect(f.host.querySelector('.session-tab-child')!.textContent).toContain('Child prefix');
    expect(f.host.textContent).toContain('Parent transcript');
    expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
      'Original private draft',
    );
    expect(f.host.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')!.readOnly).toBe(
      false,
    );
    expect(action('排队后续输入').disabled).toBe(true);
    await f.click('排队后续输入');
    const permission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]');
    expect(permission?.disabled).toBe(false);
    await f.edit('');
    expect(action('停止任务').disabled).toBe(true);
    // Disabled controls cannot submit a mutation while only cached display is available.
    await f.click('停止任务');
    expect(
      f.requests.some((request) =>
        ['conversation.send', 'caller.prepare', 'caller.submit', 'permission.mode'].includes(
          request.method,
        ),
      ),
    ).toBe(false);
    await f.releaseParent();
    expect(action('停止任务').disabled).toBe(false);
    expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
      false,
    );
    await f.edit('Original private draft');
    expect(action('排队后续输入').disabled).toBe(false);
  } finally {
    await f.close();
  }
});

test('same-scope permission loss closes a held child read, preserves stale text and resumes with a full fresh calibration', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.click('Original');
    await f.open();
    await f.waitForText('Child prefix');
    const childViewport = f.host.querySelector('.session-tab-child .conversation-viewport')!;
    const readingEntry = childViewport.querySelector('[data-conversation-entry-key]');
    expect(readingEntry).not.toBeNull();
    f.hold();
    await f.update('Unverified held child tail');
    // Directory publication queues its child reader after the React commit.
    for (let attempt = 0; attempt < 50 && !f.heldId(); attempt++)
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
    const readId = f.heldId();
    expect(readId).toBeDefined();
    await f.unavailable(true);
    expect(
      f.requests.some(
        (request) => request.method === 'background.child.close' && request.readId === readId,
      ),
    ).toBe(true);
    expect(f.host.textContent).toContain('Child prefix');
    await f.release();
    expect(f.host.textContent).not.toContain('Unverified held child tail');
    const opensBeforeRecovery = f.requests.filter(
      (request) => request.method === 'background.child.open',
    ).length;
    f.hold();
    await f.unavailable(false);
    await until(() => f.heldId() !== readId);
    expect(childViewport.textContent).toContain('Child prefix');
    expect(childViewport.querySelector('[data-conversation-entry-key]') === readingEntry).toBe(
      true,
    );
    expect(f.host.querySelector('.session-tab-child .conversation-loading')).toBeNull();
    await f.release();
    await f.waitForText('Unverified held child tail');
    expect(f.host.textContent).toContain('Unverified held child tail');
    const resumed = f.requests.filter((request) => request.method === 'background.child.open')[
      opensBeforeRecovery
    ]!;
    expect(resumed.method).toBe('background.child.open');
    if (resumed.method !== 'background.child.open') throw Error('expected_child_recovery');
    expect(resumed.cursor).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('100 retired child waits release before their shared directory and only the final child opens', async () => {
  let resolveDirectory!: (value: number) => void;
  const directory = new Promise<number>((resolve) => {
    resolveDirectory = resolve;
  });
  const controllers = Array.from({ length: 100 }, () => new AbortController());
  const waits = controllers.map((controller) =>
    waitForNativeDirectory(directory, controller.signal),
  );
  for (const controller of controllers.slice(0, -1)) controller.abort();
  expect(
    (await Promise.allSettled(waits.slice(0, -1))).every((result) => result.status === 'rejected'),
  ).toBe(true);
  resolveDirectory(7);
  expect(await waits.at(-1)).toBe(7);

  const dom = new JSDOM('<div id="root"></div>');
  const prior = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const item = backgroundItem(1, true),
    calls: NativeRequest[] = [];
  let release!: (value: NativeResult) => void;
  let open!: (id: string) => void;
  const bridge: NativeBridge = {
    watch: () => () => {},
    async request(request) {
      calls.push(request);
      if (request.method === 'background.open')
        return new Promise<NativeResult>((resolve) => {
          release = resolve;
        });
      if (request.method === 'background.child.open') throw Error('fixture_child_admitted');
      return null;
    },
  };
  function Harness() {
    const environment = useNativeEnvironment({
      bridge,
      generation: 1,
      selection: {
        viewGeneration: 1,
        viewSelection: 1,
        storeId: 'store',
        session: item.rootSession,
        runs: [],
        executions: [],
        interactions: [],
        interactionsAfterId: null,
        canReadModelOutput: false,
      },
      revision: 0,
      unavailable: false,
      onChanged: async () => {},
    });
    open = environment.openChild;
    return null;
  }
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => {
      for (let index = 0; index < 100; index++) open('child');
    });
    expect(calls.filter((request) => request.method === 'background.child.open')).toHaveLength(0);
    expect(calls.filter((request) => request.method === 'background.close')).toHaveLength(0);
    await act(async () =>
      release({
        kind: 'background.page',
        viewGeneration: 1,
        viewSelection: 1,
        rootSessionId: 'root',
        storeId: 'store',
        readId: calls.find((request) => request.method === 'background.open')!.readId,
        observationId: 1,
        startIndex: 0,
        nextIndex: 1,
        total: 1,
        complete: true,
        entries: [item],
      }),
    );
    expect(calls.filter((request) => request.method === 'background.child.open')).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    Object.assign(globalThis, prior);
  }
});

for (const initial of ['unique', 'ambiguous', 'missing'] as const)
  test(`child navigation pins its first bounded carrier and refuses later retargeting: ${initial}`, async () => {
    const ambiguous = initial !== 'unique';
    const dom = new JSDOM('<div id="root"></div>');
    const prior = { window: globalThis.window, document: globalThis.document };
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const root = createRoot(dom.window.document.getElementById('root')!);
    const first = backgroundItem(1, true),
      second = backgroundItem(2, true);
    let entries = initial === 'missing' ? [] : ambiguous ? [first, second] : [first];
    let release!: (value: NativeResult) => void;
    let open!: (id: string, executionId?: string) => void;
    const calls: NativeRequest[] = [];
    let observation = 0;
    const page = (
      request: Extract<NativeRequest, { method: 'background.open' }>,
    ): NativeResult => ({
      kind: 'background.page',
      viewGeneration: 1,
      viewSelection: 1,
      rootSessionId: 'root',
      storeId: 'store',
      readId: request.readId,
      observationId: ++observation,
      startIndex: 0,
      nextIndex: entries.length,
      total: entries.length,
      complete: true,
      entries,
    });
    const bridge: NativeBridge = {
      watch: () => () => {},
      async request(request) {
        calls.push(request);
        if (request.method === 'background.open') {
          if (!observation)
            return new Promise<NativeResult>((resolve) => {
              release = resolve;
            });
          return page(request);
        }
        if (request.method === 'background.child.open') throw Error('fixture_child_read');
        return null;
      },
    };
    function Harness({ revision }: { revision: number }) {
      const environment = useNativeEnvironment({
        bridge,
        generation: 1,
        selection: {
          viewGeneration: 1,
          viewSelection: 1,
          storeId: 'store',
          session: first.rootSession,
          runs: [],
          executions: [],
          interactions: [],
          interactionsAfterId: null,
          canReadModelOutput: false,
        },
        revision,
        unavailable: false,
        onChanged: async () => {},
      });
      open = environment.openChild;
      return <p>{environment.child?.error ?? environment.child?.executionId ?? 'waiting'}</p>;
    }
    const childOpens = () => calls.filter((request) => request.method === 'background.child.open');
    try {
      await act(async () => root.render(<Harness revision={0} />));
      await act(async () => open('child'));
      expect(childOpens()).toHaveLength(0);
      await act(async () =>
        release(
          page(
            calls.find((request) => request.method === 'background.open') as Extract<
              NativeRequest,
              { method: 'background.open' }
            >,
          ),
        ),
      );
      expect(childOpens()).toHaveLength(ambiguous ? 0 : 1);
      if (ambiguous)
        expect(dom.window.document.body.textContent).toContain(
          'background_child_target_unavailable',
        );
      else expect(childOpens()[0]!.executionId).toBe(first.execution.id);
      entries = [second];
      await act(async () => root.render(<Harness revision={1} />));
      expect(childOpens()).toHaveLength(ambiguous ? 0 : 2);
      if (!ambiguous)
        expect(childOpens().at(-1)).toMatchObject({
          executionId: first.execution.id,
          target: { rootSessionId: 'root', viewSelection: 1, childSessionId: 'child' },
        });
      expect(dom.window.document.body.textContent).toContain(
        ambiguous ? 'background_child_target_unavailable' : 'fixture_child_read',
      );
      entries = [first, second];
      await act(async () => root.render(<Harness revision={2} />));
      expect(childOpens().every((request) => request.executionId === first.execution.id)).toBe(
        true,
      );
      const beforeExplicit = childOpens().length;
      await act(async () => open('child', second.execution.id));
      expect(childOpens()).toHaveLength(beforeExplicit + 1);
      expect(childOpens().at(-1)!.executionId).toBe(second.execution.id);
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      Object.assign(globalThis, prior);
    }
  });

test('Main readonly qualification keeps child EOF alive during ordinary metadata refresh while parent writes stay gated', async () => {
  const f = fixture();
  f.scopedEnvironment();
  try {
    await f.render();
    await f.click('Original');
    await f.open();
    await f.waitForText('Child prefix');
    f.hold();
    await f.update('Read qualified tail');
    for (let attempt = 0; attempt < 50 && !f.heldId(); attempt++)
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
    const readId = f.heldId();
    expect(readId).toBeDefined();
    const directoryReads = f.requests.filter(
      (request) => request.method === 'background.open',
    ).length;
    // A global refresh changes the raw metadata gate, but Main explicitly retains read authority.
    await f.refreshing(true);
    expect(f.requests.filter((request) => request.method === 'background.open')).toHaveLength(
      directoryReads,
    );
    expect(
      f.requests.some(
        (request) => request.method === 'background.child.close' && request.readId === readId,
      ),
    ).toBe(false);
    await f.release();
    await f.waitForText('Read qualified tail');
    expect(f.host.textContent).toContain('Read qualified tail');
    await f.click('关闭标签页：Live child');
    expect(
      f.host.querySelector<HTMLButtonElement>('button[aria-label="发送明确的新轮次"]')!.disabled,
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('explicit child close wins over a directory publication with a queued automatic-resume effect', async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const prior = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const item = backgroundItem(1, true);
  let observation = 0,
    directoryCloses = 0,
    childOpens = 0,
    closed = false;
  let open!: () => void;
  const bridge: NativeBridge = {
    watch: () => () => {},
    async request(request) {
      if (request.method === 'background.open')
        return {
          kind: 'background.page',
          viewGeneration: 1,
          viewSelection: 1,
          rootSessionId: 'root',
          storeId: 'store',
          readId: request.readId,
          observationId: ++observation,
          startIndex: 0,
          nextIndex: 1,
          total: 1,
          complete: true,
          entries: [item],
        };
      if (request.method === 'background.close') directoryCloses++;
      if (request.method === 'background.child.open') {
        childOpens++;
        throw Error('fixture_read_failed');
      }
      return null;
    },
  };
  function Harness({ revision }: { revision: number }) {
    const environment = useNativeEnvironment({
      bridge,
      generation: 1,
      selection: {
        viewGeneration: 1,
        viewSelection: 1,
        storeId: 'store',
        session: item.rootSession,
        runs: [],
        executions: [],
        interactions: [],
        interactionsAfterId: null,
        canReadModelOutput: false,
      },
      revision,
      unavailable: false,
      onChanged: async () => {},
    });
    open = () => environment.openChild('child');
    // This is the precise commit/effect interval in which a user can leave the child page.
    useLayoutEffect(() => {
      if (revision && directoryCloses >= 2 && environment.child && !closed) {
        closed = true;
        environment.closeChild();
      }
    });
    return <p>{environment.child?.sessionId ?? 'main'}</p>;
  }
  try {
    await act(async () => root.render(<Harness revision={0} />));
    await act(async () => open());
    expect(dom.window.document.getElementById('root')!.textContent).toBe('child');
    await act(async () => root.render(<Harness revision={1} />));
    expect(closed).toBe(true);
    expect(dom.window.document.getElementById('root')!.textContent).toBe('main');
    expect(childOpens).toBe(1);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    Object.assign(globalThis, prior);
  }
});

test('Native live tool observation failures stay silent outside explicit diagnostics', async () => {
  for (const diagnostics of [false, true]) {
    const f = fixture(true, false, '');
    f.runningParent();
    const source = backgroundItem(1, true).execution;
    f.executions([
      {
        ...source,
        id: 'live-write',
        kind: 'tool',
        runId: 'parent-run',
        definitionId: 'files.write',
        definitionVersion: '2',
        status: 'running',
        toolInput: { path: '/workspace/live.txt', content: 'Original live write' },
        result: null,
        cancelRequestedAt: null,
      },
    ]);
    try {
      await f.render(diagnostics);
      await f.click('Original');
      expect(f.host.querySelector('.agent-turn .tool-activity-summary')).not.toBeNull();
      expect(f.host.querySelector('.conversation-trace > button')).toBeNull();
      await f.refreshing(true);
      const toolObservationNotices = () =>
        Array.from(f.host.querySelectorAll('.agent-turn p[role="status"]')).filter(
          (node) => node.textContent === '上次确认状态',
        );
      expect(toolObservationNotices()).toHaveLength(diagnostics ? 1 : 0);
      f.executions([
        {
          ...source,
          id: 'live-write',
          kind: 'tool',
          runId: 'parent-run',
          definitionId: 'files.write',
          definitionVersion: '2',
          status: 'running',
          toolInput: { path: '/workspace/live.txt', content: 'Original live write' },
          result: null,
          cancelRequestedAt: 1,
        },
      ]);
      await f.refreshing(true);
      expect(f.host.textContent).toContain('已请求停止，等待执行结果。');
      expect(toolObservationNotices()).toHaveLength(0);
      await f.refreshing(false);
      expect(toolObservationNotices()).toHaveLength(0);
      await f.observeExecutionOwner('unheld');
      expect(f.host.textContent).not.toContain('已请求停止，等待执行结果。');
    } finally {
      await f.close();
    }
  }
});

test('NativeDesktop marks an unowned active Run unverified without changing durable Run facts or issuing mutations', async () => {
  for (const waiting of [false, true]) {
    const f = fixture(true, false, '');
    f.runningParent();
    if (waiting) f.waitingParent();
    const originalRun = f.observedRun();
    const warning = () => f.host.querySelector('[aria-label="会话执行状态待核实"]');
    const sidebarSpinner = () =>
      f.host.querySelector(
        'button.session-row [aria-label="会话运行中"], button.session-row [aria-label="任务进行中"]',
      );
    try {
      await f.observeExecutionOwner('unheld');
      await f.render();
      await f.click('Original');
      expect(warning()).toBeNull();
      expect(sidebarSpinner()).toBeNull();
      expect(f.host.querySelector('.response-status') === null).toBe(true);
      expect(f.host.querySelector('button[aria-label="停止任务"]') === null).toBe(true);
      expect(f.host.querySelector('.agent-turn-status-label')?.textContent).not.toBe(
        '执行状态待核实',
      );
      expect(f.host.textContent).not.toContain('正在等待子 Agent 结果');
      expect(f.observedRun()).toEqual(originalRun);
      expect(f.observedRun()?.isActive).toBe(true);

      await f.observeExecutionOwner('held');
      expect(warning()).toBeNull();
      expect(sidebarSpinner()).not.toBeNull();
      expect(f.host.querySelector('.response-status')).toBeNull();
      expect(f.host.querySelector('button[aria-label="停止任务"]')).not.toBeNull();
      if (waiting)
        expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在等待');
      else expect(f.host.querySelector('.conversation-trace')).toBeNull();
      expect(f.observedRun()?.status).toBe(waiting ? 'waiting_execution' : 'running');
      expect(f.host.querySelector('.agent-turn')?.getAttribute('data-turn-status')).toBe(
        waiting ? 'waiting' : 'running',
      );

      await f.observeExecutionOwner('unknown');
      expect(warning()).toBeNull();
      expect(sidebarSpinner()).toBeNull();
      expect(f.host.querySelector('.response-status') === null).toBe(true);
      expect(f.host.querySelector('button[aria-label="停止任务"]') === null).toBe(true);
      expect(f.host.querySelector('.agent-turn-status-label')?.textContent).not.toBe(
        '执行状态待核实',
      );

      await f.observeExecutionOwner('unheld', true);
      expect(warning()).toBeNull();
      expect(f.host.querySelector('.response-status')).toBeNull();
      expect(f.host.querySelector('button[aria-label="停止任务"]')).toBeNull();
      expect(f.host.querySelector('.agent-turn-status-label')?.textContent).not.toBe(
        '执行状态待核实',
      );
      expect(sidebarSpinner()).toBeNull();
      expect(f.host.querySelector('button.session-row')?.getAttribute('aria-description')).toBe(
        '上次确认状态',
      );
      expect(f.observedRun()).toEqual(originalRun);
      const permittedReads = new Set([
        'attach',
        'state',
        'select',
        'directory',
        'messages',
        'messages.close',
        'draft.read',
        'input.models.read',
        'context.open',
        'context.chunk',
        'context.close',
        'runs.list',
        'toolMessages.list',
        'background.open',
        'background.close',
        'background.children.list',
        'modelSettings',
        'modelSettings.read',
        'modelInput.open',
        'modelInput.chunk',
        'modelInput.close',
        'outputs.query',
        'outputs.sources',
      ]);
      expect(f.requests.filter((request) => !permittedReads.has(request.method))).toEqual([]);
      const outputReads = f.requests.filter(
        (request) => request.method === 'outputs.query' || request.method === 'outputs.sources',
      );
      expect(outputReads).toEqual([
        {
          method: 'outputs.sources',
          generation: 1,
          scope: { storeId: 'store', sessionId: 'root' },
        },
      ]);
    } finally {
      await f.close();
    }
  }
});

for (const diagnostics of [false, true])
  test(`Native reconciles an unowned parent and its child detail without hiding saved child content; diagnostics=${diagnostics}`, async () => {
    const f = fixture(true, false, '');
    f.runningParent();
    const body: Parameters<typeof f.childBody>[0] = {
      upperSeq: '1',
      messages: [
        {
          id: 'child-message',
          sessionId: 'child',
          seq: '1',
          role: 'assistant',
          status: 'incomplete',
          runId: 'original-child-run',
          content: 'Saved child progress',
        },
      ],
      modelOutputs: [],
      presentation: {
        runs: [
          {
            id: 'original-child-run',
            sessionId: 'child',
            originStoreId: 'store',
            status: 'running',
            isActive: true,
            createdAt: 1000,
            finishedAt: null,
            reason: null,
          },
        ],
        tools: [],
        executions: ['child-wait-a', 'child-wait-b'].map((id) => ({
          id,
          kind: 'tool',
          originStoreId: 'store',
          sessionId: 'child',
          runId: 'original-child-run',
          definitionId: 'task.events',
          definitionVersion: '1',
          status: 'planned',
          inputReady: true,
          resultRevision: '0',
          cancelRequestedAt: null,
        })),
      },
    };
    f.childBody(body);
    try {
      await f.observeExecutionOwner('held');
      await f.render(diagnostics);
      await f.click('Original');
      await f.open();
      await f.waitForText('Saved child progress');
      const child = () => f.host.querySelector('.session-tab-child')!;
      const tools = child().querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
      expect(tools.getAttribute('aria-expanded')).toBe('false');
      await act(async () => tools.click());
      expect(tools.getAttribute('aria-expanded')).toBe('true');
      expect(child().textContent).toContain('等待 Agent 事件');
      expect(child().textContent).not.toContain('等待执行');
      expect(f.host.querySelector('.background-execution-status')?.textContent).toBe('工作中');
      const originalRun = f.observedRun();
      for (const owner of ['unheld', 'unknown'] as const) {
        await f.observeExecutionOwner(owner);
        expect(f.host.querySelectorAll('.response-status')).toHaveLength(0);
        expect(child().querySelectorAll('.tool-activity .shimmer')).toHaveLength(0);
        expect(child().textContent).toContain('Saved child progress');
        expect(child().querySelector('.conversation-trace-trigger')).not.toBeNull();
        expect(child().textContent).not.toContain('等待执行');
        expect(f.host.querySelector('.background-execution-status')?.textContent).toBe(
          diagnostics ? '执行状态待核实' : '工作中',
        );
        expect(f.host.querySelectorAll('.background-execution-stop')).toHaveLength(0);
        expect(f.observedRun()).toEqual(originalRun);
      }
      await f.observeExecutionOwner('held');
      expect(
        child().querySelector('.conversation-trace-trigger')?.getAttribute('aria-expanded'),
      ).toBe('true');
      expect(child().textContent).toContain('等待 Agent 事件');
      expect(f.host.querySelector('.background-execution-status')?.textContent).toBe('工作中');
      expect(
        f.requests.filter((request) => /submit|prepare|recover|cancel/.test(request.method)),
      ).toEqual([]);
    } finally {
      await f.close();
    }
  });

test('a standalone child creation among ordinary tools opens its exact read-only detail', async () => {
  const f = fixture(true, true);
  f.groupedParentCarrier();
  try {
    await f.releaseMetadata();
    await f.render();
    await f.click('Original');
    await f.waitForText('已创建子 Agent · 已读取文件');
    expect(f.host.querySelector('.conversation-trace > button')).toBeNull();
    const child = f.host.querySelector<HTMLButtonElement>(
      '.conversation .child-agent-activity button[aria-label="查看子 Agent 详情：Live child"]',
    )!;
    expect(child).not.toBeNull();
    expect(child.disabled).toBe(false);
    expect(child.getAttribute('aria-expanded')).toBeNull();
    expect(child.closest('.conversation-trace')).toBeNull();
    expect(child.querySelector('.tool-agent-operation')?.textContent).toBe('工作中');
    const ordinary = f.host.querySelector<HTMLElement>(
      '.agent-turn .tool-activity:not(.child-agent-activity)',
    )!;
    expect(ordinary).not.toBeNull();
    expect(ordinary.textContent).toContain('已读取');
    expect(
      child.compareDocumentPosition(ordinary) &
        child.ownerDocument.defaultView!.Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    await act(async () => child.click());
    await f.waitForText('Child prefix');
    expect(f.host.querySelectorAll('[role="tab"]')).toHaveLength(1);
    expect(f.host.querySelector('[role="tab"]')?.textContent).toBe('Live child');
    const messageIcon = child.querySelector('[data-child-icon]')!;
    const tabIcon = f.host.querySelector('[role="tab"] [data-child-icon]')!;
    expect(tabIcon.getAttribute('data-child-icon')).toBe(
      messageIcon.getAttribute('data-child-icon'),
    );
    expect(tabIcon.getAttribute('data-child-color')).toBe(
      messageIcon.getAttribute('data-child-color'),
    );
    expect(child.closest('article')?.getAttribute('data-child-color')).toBe(
      tabIcon.getAttribute('data-child-color'),
    );
    expect(f.host.querySelector('.session-tab-child')?.textContent).toContain('Child prefix');
    expect(f.host.querySelector('.session-tab-child textarea.prompt-editor')).toBeNull();
    expect(ordinary.isConnected).toBe(true);
    expect(ordinary.textContent).toContain('已读取');
    expect(
      f.requests.filter((request) => request.method === 'background.child.open'),
    ).toMatchObject([{ method: 'background.child.open', generation: 1, executionId: 'job-1' }]);
    expect(
      f.requests.filter((request) =>
        /submit|prepare|recover|cancel|background\.stop/.test(request.method),
      ),
    ).toEqual([]);
  } finally {
    await f.close();
  }
});

test('Native starts adjacent creations in one disclosure while child identities arrive separately', async () => {
  const scenario = fixture(true, true);
  scenario.groupedParentCarrier();
  // The old independent identity hash maps these two distinct sessions to the same icon and color.
  const product = scenario.appendCreation('了解产品与使用方式', 'succeeded', 'child-f7au5q-mb2x8p');
  const architecture = scenario.appendCreation(
    '了解架构与实现',
    'succeeded',
    'child-1st5llg-1fqk3s7',
  );
  product.confirm();
  const childLabel = (title: string) => `查看子 Agent 详情：${title}`;
  const childButton = (title: string) =>
    scenario.host.querySelector<HTMLButtonElement>(
      `.conversation button[aria-label="${childLabel(title)}"]`,
    );
  const group = () =>
    scenario.host.querySelector('.conversation article.child-agent-creation-group');
  try {
    await scenario.releaseMetadata();
    await scenario.render();
    await scenario.click('Original');
    await until(() => !!group()?.querySelector('.tool-agent-name'));
    const article = group()!;
    const first = article.querySelector<HTMLButtonElement>(':scope > button')!;
    const memberNames = () =>
      [...first.querySelectorAll('.tool-agent-name')].map((name) => name.textContent);
    const separated = childButton('Live child');
    expect(separated).not.toBeNull();
    expect(childButton('了解产品与使用方式')).toBeNull();
    expect(childButton('了解架构与实现')).toBeNull();
    expect(memberNames()).toEqual(['了解产品与使用方式']);
    const firstDecorations = groupDecorations(first);
    expect(firstDecorations).toHaveLength(1);
    expect(first.querySelector('[data-slot="trace-description"]')?.textContent).toContain('工作中');
    expect(first.getAttribute('aria-expanded')).toBe('false');
    await act(async () => first.focus());

    architecture.confirm();
    await scenario.update('Child prefix');
    await until(() => memberNames().length === 2);
    expect(group() === article).toBe(true);
    expect(group()!.querySelector(':scope > button') === first).toBe(true);
    expect(first.ownerDocument.activeElement === first).toBe(true);
    expect(childButton('Live child') === separated).toBe(true);
    expect(first.getAttribute('aria-label')).toBe('了解产品与使用方式、了解架构与实现 工作中');
    expect(first.getAttribute('aria-expanded')).toBe('false');
    expect(memberNames()).toEqual(['了解产品与使用方式', '了解架构与实现']);
    const currentDecorations = groupDecorations(first);
    expect(currentDecorations).toHaveLength(2);
    expect(currentDecorations[0]).toEqual(firstDecorations[0]);
    expect(currentDecorations[0]?.shape).not.toBe(currentDecorations[1]?.shape);
    expect(currentDecorations[0]?.color).not.toBe(currentDecorations[1]?.color);
    expect(currentDecorations[0]?.drawing).not.toBe(currentDecorations[1]?.drawing);
    expect(article.querySelector('.conversation-trace-steps')).toBeNull();
    expect(childButton('了解产品与使用方式')).toBeNull();
    expect(childButton('了解架构与实现')).toBeNull();

    await act(async () => first.click());
    expect(first.getAttribute('aria-expanded')).toBe('true');
    await until(() => !!childButton('了解架构与实现'));
    const productButton = childButton('了解产品与使用方式')!;
    const architectureButton = childButton('了解架构与实现')!;
    for (const button of [productButton, architectureButton]) {
      expect(article.contains(button)).toBe(true);
      expect(button.disabled).toBe(false);
      expect(button.querySelector('.tool-agent-operation')?.textContent).toBe('工作中');
    }
    expect(
      scenario.requests.filter((request) => request.method === 'background.child.open'),
    ).toEqual([]);
    await scenario.edit('Keep the current draft');
    const input = scenario.host.querySelector('textarea.prompt-editor')!;
    await act(async () => architectureButton.focus());

    const testing = scenario.appendCreation('核查测试');
    testing.confirm();
    scenario.appendCreation('无法核对的创建', 'outcome_unknown');
    // An unknown receipt remains in this group. A visible phase starts the independent creation.
    scenario.appendAssistantPhase('开始独立检查交付物。');
    scenario.appendCreation('后续独立创建').confirm();
    await scenario.update('Child prefix');
    await until(() => memberNames().length === 3 && !!childButton('核查测试'));
    expect(group() === article).toBe(true);
    expect(first.getAttribute('aria-expanded')).toBe('true');
    expect(memberNames()).toEqual(['了解产品与使用方式', '了解架构与实现', '核查测试']);
    const expandedDecorations = groupDecorations(first);
    expect(expandedDecorations.slice(0, 2)).toEqual(currentDecorations);
    expect(new Set(expandedDecorations.map(({ shape }) => shape)).size).toBe(3);
    expect(new Set(expandedDecorations.map(({ color }) => color)).size).toBe(3);
    expect(new Set(expandedDecorations.map(({ drawing }) => drawing)).size).toBe(3);
    expect(childButton('了解产品与使用方式') === productButton).toBe(true);
    expect(childButton('了解架构与实现') === architectureButton).toBe(true);
    expect(architectureButton.ownerDocument.activeElement === architectureButton).toBe(true);
    await until(() => !!childButton('后续独立创建'));
    expect(article.contains(childButton('后续独立创建'))).toBe(false);
    const unknown = scenario.host.querySelector('article[aria-label="创建子 Agent · 结果未知"]');
    expect(unknown).not.toBeNull();
    expect(article.contains(unknown)).toBe(true);
    expect(article.textContent).not.toContain('开始独立检查交付物。');
    expect(scenario.host.querySelector('textarea.prompt-editor')).toBe(input);
    expect(promptValue(input)).toBe('Keep the current draft');

    const children = [
      ['了解产品与使用方式', product],
      ['了解架构与实现', architecture],
      ['核查测试', testing],
    ] as const;
    for (const [index, [title, target]] of children.entries()) {
      const decoration = expandedDecorations[index]!;
      const rowIcon = childButton(title)?.querySelector('[data-child-icon]');
      expect(childDecoration(rowIcon)).toEqual(decoration);
      const environmentIcon = scenario.host
        .querySelector(`[aria-label="会话摘要"] [data-execution-id="${target.carrier}"]`)
        ?.querySelector('[data-child-icon]');
      expect(childDecoration(environmentIcon)).toEqual(decoration);
      await scenario.click(childLabel(title));
      await until(
        () =>
          !!scenario.host
            .querySelector('.session-tab-child')
            ?.textContent?.includes(`Progress from ${title}`),
      );
      expect(
        scenario.requests.filter((request) => request.method === 'background.child.open').at(-1),
      ).toMatchObject({ executionId: target.carrier });
      const tabIcon = scenario.host.querySelector('[role="tab"] [data-child-icon]');
      expect(childDecoration(tabIcon)).toEqual(decoration);
      await scenario.click(`关闭标签页：${title}`);
      expect(group() === article).toBe(true);
      expect(first.getAttribute('aria-expanded')).toBe('true');
      expect(promptValue(input)).toBe('Keep the current draft');
    }
    expect(
      scenario.requests.filter((request) => /submit|prepare|recover|cancel/.test(request.method)),
    ).toEqual([]);
  } finally {
    await scenario.close();
  }
});

for (const [firstOutcome, secondOutcome, firstLabel, secondLabel] of [
  ['succeeded', 'succeeded', '已完成', '已完成'],
  ['succeeded', 'failed', '已完成', '失败'],
  ['cancelled', 'outcome_unknown', '已取消', '结果未知'],
] as const) {
  test(`Native updates the same child group through ${firstOutcome} and ${secondOutcome}`, async () => {
    const scenario = fixture(true, true);
    scenario.groupedParentCarrier();
    const first = scenario.appendCreation('项目入口');
    const second = scenario.appendCreation('核心架构');
    first.confirm();
    second.confirm();
    const group = () =>
      scenario.host.querySelector('.conversation article.child-agent-creation-group');
    const member = (name: string) =>
      group()?.querySelector<HTMLButtonElement>(`button[aria-label="查看子 Agent 详情：${name}"]`);
    const status = (name: string) =>
      member(name)?.querySelector('.tool-agent-operation')?.textContent;
    try {
      await scenario.releaseMetadata();
      await scenario.render();
      await scenario.click('Original');
      await until(() => group()?.textContent?.includes('项目入口、核心架构') === true);
      const article = group()!;
      const trigger = article.querySelector<HTMLButtonElement>(':scope > button')!;
      const summary = () => trigger.getAttribute('aria-label');
      expect(summary()).toBe('项目入口、核心架构 工作中');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      await act(async () => {
        trigger.focus();
        trigger.click();
      });
      const firstRow = member('项目入口')!;
      const secondRow = member('核心架构')!;
      expect(status('项目入口')).toBe('工作中');
      expect(status('核心架构')).toBe('工作中');
      const allRows = () => [
        ...article.querySelectorAll('.conversation-trace-steps .child-agent-creation-link'),
      ];
      expect(allRows()).toEqual([firstRow, secondRow]);
      await act(async () => firstRow.focus());

      first.settle(firstOutcome);
      await scenario.update('Child prefix');
      await until(() => status('项目入口') === firstLabel);
      const firstSettled: [name: string, status: string][] = [
        ['项目入口', firstLabel],
        ['核心架构', '工作中'],
      ];
      if (firstOutcome === 'cancelled') firstSettled.reverse();
      expect(summary()).toBe(firstSettled.map(([name, label]) => `${name} ${label}`).join(' · '));
      expect(
        [...trigger.querySelectorAll('.tool-agent-name')].map((title) => title.textContent),
      ).toEqual(firstSettled.map(([name]) => name));
      expect(
        [...trigger.querySelectorAll('[data-slot="trace-description"]')].map(
          (description) => description.textContent,
        ),
      ).toEqual(firstSettled.map(([, label]) => label));
      expect(status('核心架构')).toBe('工作中');
      expect(allRows()).toEqual([firstRow, secondRow]);
      expect(firstRow.ownerDocument.activeElement === firstRow).toBe(true);

      second.settle(secondOutcome);
      await scenario.update('Child prefix');
      const finalSummary =
        firstOutcome === secondOutcome
          ? `项目入口、核心架构 ${firstLabel}`
          : `项目入口 ${firstLabel} · 核心架构 ${secondLabel}`;
      await until(() => status('核心架构') === secondLabel);
      expect(summary()).toBe(finalSummary);
      expect(group() === article).toBe(true);
      expect(article.querySelector(':scope > button') === trigger).toBe(true);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(firstRow.ownerDocument.activeElement === firstRow).toBe(true);
      expect(allRows()).toEqual([firstRow, secondRow]);
      expect(status('项目入口')).toBe(firstLabel);
      expect(status('核心架构')).toBe(secondLabel);
    } finally {
      await scenario.close();
    }
  });
}

test('Native preserves the focused child link when an earlier creation joins an open group', async () => {
  const scenario = fixture(true, true);
  scenario.groupedParentCarrier();
  const earlier = scenario.appendCreation('先创建的子 Agent');
  scenario.appendCreation('已核实的第二项').confirm();
  scenario.appendCreation('已核实的第三项').confirm();
  const group = () =>
    scenario.host.querySelector('.conversation article.child-agent-creation-group');
  try {
    await scenario.releaseMetadata();
    await scenario.render();
    await scenario.click('Original');
    await until(() => !!group());
    const article = group()!;
    const trigger = article.querySelector<HTMLButtonElement>(':scope > button')!;
    const memberNames = () =>
      [...trigger.querySelectorAll('.tool-agent-name')].map((name) => name.textContent);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(memberNames()).toEqual(['已核实的第二项', '已核实的第三项']);
    const originalDecorations = groupDecorations(trigger);
    await act(async () => trigger.click());
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const member = article.querySelector<HTMLButtonElement>(
      'button[aria-label="查看子 Agent 详情：已核实的第二项"]',
    )!;
    expect(member).not.toBeNull();
    await act(async () => member.focus());
    earlier.confirm();
    await scenario.update('Child prefix');
    await until(() => memberNames().length === 3);
    expect(group() === article).toBe(true);
    expect(article.querySelector(':scope > button') === trigger).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(member.ownerDocument.activeElement === member).toBe(true);
    expect(memberNames()).toEqual(['先创建的子 Agent', '已核实的第二项', '已核实的第三项']);
    expect(groupDecorations(trigger).slice(1)).toEqual(originalDecorations);
    expect(
      [...article.querySelectorAll('.conversation-trace-steps .tool-agent-name')].map(
        (name) => name.textContent,
      ),
    ).toEqual(['先创建的子 Agent', '已核实的第二项', '已核实的第三项']);
  } finally {
    await scenario.close();
  }
});

test('task rows for the same child open the exact report once and preserve the complete conversation', async () => {
  const f = fixture(false, true);
  f.groupedParentCarrier();
  const updated = f.appendCreation('Live child', 'succeeded', 'child', 'task.follow_up');
  updated.confirm();
  const originalRun = f.childReceipt('job-1', '核对 3.7');
  const updatedRun = f.childReceipt(updated.carrier, '复核 3.8');
  f.childBody({
    upperSeq: '4',
    messages: [originalRun, updatedRun].flatMap((run, index) => [
      {
        id: `task-${index}`,
        sessionId: 'child',
        runId: run.id,
        seq: String(index * 2 + 1),
        role: 'user' as const,
        status: 'complete' as const,
        content: `Assignment ${index}`,
      },
      {
        id: `report-${index}`,
        sessionId: 'child',
        runId: run.id,
        seq: String(index * 2 + 2),
        role: 'assistant' as const,
        status: 'complete' as const,
        content: `Final report ${index}`,
      },
    ]),
    modelOutputs: [],
    presentation: { runs: [originalRun, updatedRun], tools: [], executions: [] },
  });
  const report = (index: number) =>
    f.host.querySelector<HTMLElement>(
      `.session-tab-child article[data-message-id="report-${index}"]`,
    );
  const focused = () => f.host.ownerDocument.activeElement;
  const openTask = (carrier: string) =>
    act(async () => {
      const button = f.host.querySelector<HTMLButtonElement>(
        `.conversation [data-dispatch-id="${carrier}"] button.child-agent-creation-link`,
      );
      expect(button).toBeTruthy();
      button!.click();
    });
  try {
    await f.releaseMetadata();
    await f.render();
    await f.click('Original');
    expect(f.host.querySelector('[data-agent-result-source]')).toBeNull();
    for (const [carrier, index] of [
      [updated.carrier, 1],
      ['job-1', 0],
    ] as const) {
      await openTask(carrier);
      await until(() => !!report(index) && focused() === report(index));
      expect(f.host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
        'Live child',
      );
      expect(report(1 - index)?.textContent).toContain(`Final report ${1 - index}`);
    }
    const viewport = f.host.querySelector<HTMLElement>(
      '.session-tab-child .conversation-viewport',
    )!;
    await act(async () => viewport.focus());
    await f.update('Ignored fallback');
    expect(focused()).toBe(viewport);
    expect(focused()).not.toBe(report(0));
    await openTask('job-1');
    await until(() => focused() === report(0));
    expect(
      f.requests.filter((request) => request.method === 'background.child.open').slice(0, 2),
    ).toMatchObject([{ executionId: updated.carrier }, { executionId: 'job-1' }]);
    expect(
      f.requests.filter((request) => /submit|prepare|recover|cancel/.test(request.method)),
    ).toEqual([]);
  } finally {
    await f.close();
  }
});

test('a completed child uses the shared collapsed process, concise exploration and verified final reply while preserving its parent', async () => {
  const f = fixture();
  const reply = '# Child final answer\n\n**Verified** child reply 雪🙂\r\n',
    output = { complete: true, content: reply, reasoning: '', toolCalls: [] },
    encoded = JSON.stringify(output);
  const snapshot: ModelOutputSnapshot = {
    storeId: 'store',
    sessionId: 'child',
    rootSessionId: 'root',
    runId: 'finished-child-run',
    executionId: 'child-model',
    originCommandId: 'child-work',
    rootWorkCommandId: 'start',
    rootWorkSeq: '1',
    attempt: 1,
    status: 'succeeded',
    snapshotCursor: '1',
    bodyHash: createHash('sha256').update(encoded).digest('hex'),
    bodyBytes: String(Buffer.byteLength(encoded)),
    contentBytes: String(Buffer.byteLength(reply)),
    reasoningBytes: '0',
    output,
  };
  const rows: Message[] = [
    { id: 'child-user', role: 'user', content: 'Inspect the child files' },
    {
      id: 'child-explanation',
      role: 'assistant',
      content: 'Child process explanation',
      toolCalls: [
        { id: 'read-a', name: 'files.read', arguments: '{"path":"child-a.txt"}' },
        { id: 'read-b', name: 'files.read', arguments: '{"path":"child-b.txt"}' },
      ],
    },
    {
      id: 'child-read-a',
      role: 'tool',
      content: 'RAW_CHILD_RECEIPT_A',
      sourceIds: ['child-tool-a'],
      toolCallId: 'read-a',
    },
    {
      id: 'child-read-b',
      role: 'tool',
      content: 'RAW_CHILD_RECEIPT_B',
      sourceIds: ['child-tool-b'],
      toolCallId: 'read-b',
    },
    {
      id: 'child-final',
      role: 'assistant',
      content: 'CHILD_REPLY_PREVIEW',
      outputBody: {
        kind: 'model_output',
        executionId: snapshot.executionId,
        complete: true,
        contentBytes: snapshot.contentBytes,
        reasoningBytes: '0',
        toolCallCount: 0,
      },
    },
  ].map((row, index) => ({
    ...row,
    sessionId: 'child',
    runId: snapshot.runId,
    seq: String(index + 1),
    status: 'complete',
  })) as Message[];
  const completedBody: Parameters<typeof f.childBody>[0] = {
    upperSeq: '5',
    messages: rows,
    modelOutputs: [{ messageId: 'child-final', snapshot }],
    presentation: {
      runs: [
        {
          id: snapshot.runId!,
          sessionId: 'child',
          originStoreId: 'store',
          status: 'completed',
          isActive: false,
          createdAt: 1000,
          finishedAt: 3000,
          reason: null,
        },
      ],
      tools: ['a', 'b'].map((suffix) => ({
        messageId: `child-read-${suffix}`,
        executionId: `child-tool-${suffix}`,
        definitionId: 'files.read',
        definitionVersion: '5',
        status: 'succeeded',
        resultRevision: '1',
        target: `child-${suffix}.txt`,
      })),
      executions: [],
    },
  };
  f.childBody(completedBody);
  try {
    await f.render();
    await f.click('Original');
    await f.edit('Keep the parent draft exactly 雪🙂');
    const parentNode = [...f.host.querySelectorAll('p')].find(
      (node) => node.textContent === 'Parent transcript',
    );
    expect(parentNode).toBeDefined();
    const beforeChild = f.requests.length;
    await f.open();
    await f.waitForText('Child final answer');
    const child = f.host.querySelector('.session-tab-child')!;
    expect(child.querySelector('.native-child-detail-heading')).toBeNull();
    expect(child.textContent).not.toContain('刷新子日志');
    expect(child.textContent).not.toContain('子 Agent 会话仅供查看。');
    const final = child.querySelector('.agent-turn-final');
    expect(final).not.toBeNull();
    expect(final!.querySelector('h1')!.textContent).toBe('Child final answer');
    expect(final!.querySelector('strong')!.textContent).toBe('Verified');
    expect(final!.textContent).not.toContain('Child process explanation');
    expect(f.host.textContent).not.toContain('CHILD_REPLY_PREVIEW');
    expect(f.host.textContent).toContain('Parent transcript');
    expect(f.host.querySelector('textarea.prompt-editor')).not.toBeNull();
    const process = child.querySelector<HTMLButtonElement>('.agent-turn-summary')!;
    expect(process.getAttribute('aria-expanded')).toBe('false');
    const copy = final!.querySelector<HTMLButtonElement>('.message-copy')!;
    expect(copy.getAttribute('aria-label')).toBe('复制本轮Agent回复');
    await f.click('复制本轮Agent回复');
    expect(f.copied).toEqual([reply]);
    await act(async () => process.click());
    expect(f.host.textContent).toContain('Child process explanation');
    const exploration = child.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
    expect(exploration).not.toBeNull();
    expect(exploration.textContent).toBe('读取了文件');
    expect(exploration.textContent).not.toContain('已搜索内容');
    expect(exploration.textContent).not.toContain('已完成 2 项');
    expect(child.textContent).not.toContain('files.read · 5');
    await act(async () => exploration.click());
    await f.waitForText('child-b.txt');
    expect(child.querySelectorAll('.conversation-trace-steps .tool-activity')).toHaveLength(2);
    expect(f.host.textContent).toContain('child-a.txt');
    expect(f.host.textContent).toContain('child-b.txt');
    expect(f.host.textContent).toContain('读取');
    expect(f.host.textContent).not.toContain('状态待核对');
    expect(f.host.textContent).not.toContain('RAW_CHILD_RECEIPT_A');
    expect(f.host.textContent).not.toContain('RAW_CHILD_RECEIPT_B');
    expect(child.querySelectorAll('button.file-link')).toHaveLength(0);
    expect(child.querySelectorAll('.composer-attachments')).toHaveLength(0);
    f.scopedEnvironment();
    await f.refreshing(true);
    expect(child.querySelector('.agent-turn-final') === final).toBe(true);
    expect(final!.querySelector('.message-copy') === copy).toBe(true);
    expect(copy.getAttribute('aria-disabled')).toBeNull();
    expect(copy.getAttribute('data-copy-state')).toBe('copied');
    await f.refreshing(false);
    const childRequests = f.requests.slice(beforeChild);
    expect(
      childRequests.filter(
        (request) =>
          request.method.startsWith('toolMessages.') ||
          request.method.startsWith('fileTargets.') ||
          request.method === 'messages',
      ),
    ).toHaveLength(0);
    expect(
      childRequests.filter(
        (request) =>
          /^(input|permission|interaction|messageFile)\./.test(request.method) &&
          !request.method.endsWith('.read'),
      ),
    ).toHaveLength(0);
    f.childBody({
      ...completedBody,
      presentation: { ...completedBody.presentation!, unavailable: true },
    });
    await f.updateParent('Parent transcript');
    await f.waitForText('无法核对子会话轮次或工具状态');
    expect(
      child.querySelector('.agent-turn-final .message-copy')!.getAttribute('aria-disabled'),
    ).not.toBe('true');
    await act(async () =>
      child.querySelector<HTMLButtonElement>('.agent-turn-final .message-copy')!.click(),
    );
    expect(f.copied).toEqual([reply, reply]);
    await f.unavailable(true);
    expect(child.querySelector('.agent-turn-final')!.textContent).toContain('Verified child reply');
    expect(
      child.querySelector('.agent-turn-final .message-copy')!.getAttribute('aria-disabled'),
    ).toBe('true');
    await act(async () =>
      child.querySelector<HTMLButtonElement>('.agent-turn-final .message-copy')!.click(),
    );
    expect(f.copied).toEqual([reply, reply]);
    await f.unavailable(false);
    for (
      let attempt = 0;
      attempt < 50 &&
      child.querySelector('.agent-turn-final .message-copy')?.getAttribute('aria-disabled') ===
        'true';
      attempt++
    )
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
    expect(
      child.querySelector('.agent-turn-final .message-copy')!.getAttribute('aria-disabled'),
    ).not.toBe('true');
    await act(async () =>
      child.querySelector<HTMLButtonElement>('.agent-turn-final .message-copy')!.click(),
    );
    expect(f.copied).toEqual([reply, reply, reply]);
    await f.click('关闭标签页：Live child');
    await f.waitForText('Parent transcript');
    expect(f.host.contains(parentNode!)).toBe(true);
    expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
      'Keep the parent draft exactly 雪🙂',
    );
  } finally {
    await f.close();
  }
});

test('child metadata failure keeps its verified transcript readable and restores presentation automatically', async () => {
  const f = fixture();
  const body = {
    upperSeq: '1',
    messages: [
      {
        id: 'readable-child',
        sessionId: 'child',
        runId: null,
        seq: '1',
        role: 'assistant' as const,
        status: 'complete' as const,
        content: 'Verified child text while metadata is unavailable',
      },
    ],
    modelOutputs: [],
    presentation: { runs: [], tools: [], executions: [] },
  };
  f.childBody({ ...body, presentation: { ...body.presentation, unavailable: true } });
  try {
    await f.render();
    await f.click('Original');
    await f.open();
    await f.waitForText(body.messages[0]!.content);
    expect(f.host.textContent).toContain(body.messages[0]!.content);
    expect(f.host.querySelector('.session-tab-child [role="alert"]')).toBeNull();
    expect(f.host.textContent).not.toContain('无法核对子会话轮次或工具状态');
    expect(f.host.textContent).not.toContain('子日志读取失败');
    const previousOpens = f.requests.filter(
      (request) => request.method === 'background.child.open',
    ).length;
    f.childBody(body);
    await until(
      () =>
        f.requests.filter((request) => request.method === 'background.child.open').length >
        previousOpens,
    );
    for (
      let attempt = 0;
      attempt < 50 && f.host.querySelector('.session-tab-child [role="alert"]');
      attempt++
    )
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
    expect(f.host.querySelector('.session-tab-child [role="alert"]')).toBeNull();
    expect(f.host.textContent).toContain(body.messages[0]!.content);
    expect(
      f.requests.some(
        (request) => request.method === 'caller.submit' || request.method === 'submit',
      ),
    ).toBe(false);
  } finally {
    await f.close();
  }
});

for (const diagnostics of [false, true])
  test(`reconciled terminal facts retire cached owner warnings in the selected conversation and environment; diagnostics=${diagnostics}`, async () => {
    for (const status of ['interrupted', 'completed'] as const) {
      const f = fixture(true, false, '');
      f.runningParent();
      try {
        await f.observeExecutionOwner('unheld');
        await f.render(diagnostics);
        await f.click('Original');
        expect(f.host.querySelectorAll('[aria-label="会话执行状态待核实"]')).toHaveLength(
          diagnostics ? 1 : 0,
        );
        expect(f.host.querySelector('.background-execution-status')?.textContent).toBe(
          diagnostics ? '执行状态待核实' : '工作中',
        );
        f.settleParent(status);
        await f.updateParent('Saved parent content after reconciliation');
        expect(f.host.querySelectorAll('[aria-label="会话执行状态待核实"]')).toHaveLength(0);
        expect(f.host.querySelector('.agent-turn-status-label')?.textContent).not.toBe(
          '执行状态待核实',
        );
        expect(f.host.querySelector('.background-execution-status')?.textContent).toBe('已取消');
        expect(f.host.querySelectorAll('.response-status')).toHaveLength(0);
        const message = () => f.host.querySelector('[data-message-id="parent-message"]');
        const messageReads = () =>
          f.requests.filter((request) => request.method === 'messages').length;
        const readsBeforeToggle = messageReads();
        expect(message()?.textContent).toContain('Saved parent content after reconciliation');
        expect(f.host.querySelector('.conversation-trace')).toBeNull();
        expect(f.host.querySelector('.agent-turn')?.getAttribute('data-turn-status')).toBe(
          status === 'interrupted' ? 'aborted' : 'completed',
        );
        expect(messageReads()).toBe(readsBeforeToggle);
        expect(
          f.requests.some((request) =>
            ['submit', 'caller.submit', 'conversation.send', 'createSession'].includes(
              request.method,
            ),
          ),
        ).toBe(false);
      } finally {
        await f.close();
      }
    }
  });

test('an owner observation for an earlier Run cannot mark a later active Run unconfirmed', async () => {
  const f = fixture(true, false, '');
  f.runningParent();
  try {
    await f.observeExecutionOwner('unknown');
    await f.render();
    await f.click('Original');
    expect(f.host.querySelectorAll('[aria-label="会话执行状态待核实"]')).toHaveLength(0);
    f.replaceParentRun('later-parent-run');
    f.runningParent();
    f.streamingParent();
    await f.updateParent('Later active parent content');
    expect(f.host.querySelectorAll('[aria-label="会话执行状态待核实"]')).toHaveLength(0);
    expect(f.host.querySelector('.conversation .message.assistant')?.textContent).toContain(
      'Later active parent content',
    );
    expect(f.host.querySelector('button[aria-label="停止任务"]')).not.toBeNull();
    expect(f.host.querySelector('.background-execution-status')?.textContent).toBe('工作中');
    await f.observeExecutionOwner('unknown');
    expect(f.host.querySelectorAll('[aria-label="会话执行状态待核实"]')).toHaveLength(0);
    expect(f.host.querySelectorAll('.response-status')).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('ordinary Native input queues on the exact Run for held, unheld and unknown execution', async () => {
  for (const owner of ['unheld', 'unknown', 'held'] as const) {
    const f = fixture(true, false, '');
    f.runningParent();
    const original = f.observedRun();
    try {
      await f.observeExecutionOwner(owner);
      await f.render();
      await f.click('Original');
      await f.edit('continue exact input 雪🙂');
      const label = '排队后续输入';
      const send = () => f.host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
      expect(send()?.disabled).toBe(true);
      await f.click('选择模型');
      for (const label of ['选择模型，当前 未选择', '选择模型 model']) {
        await until(() => !!f.host.ownerDocument.querySelector(`[aria-label="${label}"]`));
        await act(async () => {
          const choice = f.host.ownerDocument.querySelector<HTMLElement>(`[aria-label="${label}"]`);
          expect(choice).not.toBeNull();
          choice!.click();
        });
      }
      await act(async () => {
        const popup = f.host.ownerDocument.querySelector('[aria-label="模型与思考程度"]')!;
        popup.dispatchEvent(
          new f.host.ownerDocument.defaultView!.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
          }),
        );
      });
      await until(() => !!send() && !send()!.disabled);
      await f.click(label);
      expect(f.requests.filter((request) => request.method === 'draft.write')).toEqual([
        expect.objectContaining({
          sessionId: 'root',
          generation: 1,
          revision: 1,
          content: 'continue exact input 雪🙂',
        }),
      ]);
      const submissions = f.requests.filter(
        (request): request is Extract<NativeRequest, { method: 'submit' }> =>
          request.method === 'submit',
      );
      expect(submissions).toHaveLength(1);
      expect(submissions[0]).toMatchObject({
        generation: 1,
        sessionId: 'root',
        intent: {
          kind: 'input.follow_up',
          expectedStoreId: 'store',
          content: 'continue exact input 雪🙂',
          contextSelectionId: 'context',
          afterRunId: original!.id,
          modelId: 'model',
        },
      });
      expect(submissions[0]!.intent).toMatchObject({
        extensionInputs: [
          { extensionId: 'builtin.planning', definitionVersion: '1', input: { mode: 'revision' } },
        ],
      });
      expect(f.observedRun()).toEqual(original);
    } finally {
      await f.close();
    }
  }
});

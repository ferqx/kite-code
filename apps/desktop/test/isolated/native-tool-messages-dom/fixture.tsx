import { expect } from 'bun:test';
import type { ToolContext } from '@kite-ai/agent/extensions';
import type { Execution, Message } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { requestMcpProviderAction } from '../../../../../packages/agent/src/mcp/provider-action';
import type { NativeBridge, NativeRequest, NativeSelection } from '../../../src/native-bridge';
import { nativeMcpToolLoginReceipt } from '../../../src/native-mcp-auth-status';
import type { NativeToolMessagePage } from '../../../src/tool-messages-bridge';
import { prepareDesktopDom } from '../../native-page-dom.fixture';

// Radix chooses its browser layout hooks at module initialization. Load the
// actual UI with a DOM present, as in Native, rather than the server no-op path.
const bootstrap = new JSDOM('<div></div>', { pretendToBeVisual: true });
const originalGlobals = {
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
export const {
  ChildAgentIconSlotsContext,
  Conversation,
  DesktopDiagnosticsProvider,
  SessionPage,
  ToolActivity,
} = await import('@kite-ai/ui/desktop');
export const {
  desktopToolMessage,
  desktopToolPresentation,
  groupNativeToolMessages,
  liveToolMessages,
  NativeLiveToolMessage,
  NativeToolMessage,
  NativeToolPresentation,
  useNativeToolMessages,
} = await import('../../../src/native-tool-messages');
export const { desktopTranscript } = await import('../../../src/native-transcript');
export const { projectNativeAgentGroups } = await import('../../../src/native-agent-groups');
export const { renderNativeToolGroup } = await import('../../../src/native-tool-renderer');
Object.assign(globalThis, originalGlobals);
bootstrap.window.close();

export function ShellMetadataHarness({
  window,
  bridge,
  messages,
  selected = selection(),
  observationRevision = 0,
}: {
  window?: import('../../../src/native-history').NativeHistoryWindow;
  bridge: NativeBridge;
  messages: Message[];
  selected?: NativeSelection;
  observationRevision?: number;
}) {
  const facts = useNativeToolMessages({
    window,
    bridge,
    generation: 1,
    selection: selected,
    historyEpoch: 0,
    messages,
    observationRevision,
  });
  return (
    <>
      <output data-testid="shell-facts">
        {JSON.stringify({
          loading: facts.loading,
          error: facts.error,
          entries: facts.entries,
          pending: [...facts.pendingMessageIds],
        })}
      </output>
      {messages
        .filter((value) => value.role === 'tool')
        .map((value) => {
          const fact = facts.entries.find((entry) => entry.messageId === value.id);
          return (
            <NativeToolMessage
              key={value.id}
              message={
                fact
                  ? desktopToolMessage(fact, value.id, value.content)
                  : { id: value.id, role: 'tool', text: value.content, settled: true }
              }
            />
          );
        })}
      <button type="button" onClick={facts.retry}>
        retry
      </button>
    </>
  );
}

export function fixture() {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const layout = prepareDesktopDom(dom),
    previous = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  return {
    dom,
    host,
    root,
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      layout();
      Object.assign(globalThis, previous);
    },
  };
}
export const selection = (id = 's', viewSelection = 2) =>
  ({
    storeId: 'store',
    viewSelection,
    viewGeneration: 1,
    session: { id, workspaceId: 'w' },
    runs: [],
    executions: [],
  }) as unknown as NativeSelection;
export const message = (id: string, content: string, sessionId = 's'): Message => ({
  id,
  seq: '1',
  role: 'tool',
  status: 'complete',
  runId: 'run',
  sessionId,
  content,
  sourceIds: [`e-${id}`],
});
export function Harness({
  bridge,
  selected,
  messages,
  observationRevision = 0,
}: {
  bridge: NativeBridge;
  selected: NativeSelection;
  messages: Message[];
  observationRevision?: number;
}) {
  const facts = useNativeToolMessages({
    bridge,
    generation: 1,
    selection: selected,
    historyEpoch: 0,
    messages,
    observationRevision,
  });
  return (
    <>
      <SessionPage
        workspaces={[]}
        sessionLabel="tools"
        readingKey={selected.session.id}
        loading={false}
        connected
        connectionLabel="local"
        actions={{}}
        messages={messages.map((value) => ({
          id: value.id,
          text: value.content,
          role: value.role,
          settled: true,
        }))}
        renderMessage={(model) => {
          const fact = facts.entries.find((entry) => entry.messageId === model.id);
          return fact ? (
            <NativeToolMessage message={desktopToolMessage(fact, model.id, model.text)} />
          ) : (
            <pre>{model.text}</pre>
          );
        }}
      />
      {facts.error && <p role="alert">{facts.error}</p>}
      <button type="button" onClick={facts.retry}>
        retry
      </button>
    </>
  );
}
export const pageFor = (
  request: Extract<NativeRequest, { method: 'toolMessages.list' }>,
  sessionId: string,
): NativeToolMessagePage => ({
  kind: 'toolMessages.page',
  readId: request.readId,
  scope: {
    generation: 1,
    viewSelection: request.viewSelection,
    historyEpoch: request.historyEpoch,
    storeId: 'store',
    sessionId,
    workspaceId: 'w',
  },
  entries: request.messageIds.map((id) => ({
    messageId: id,
    executionId: `e-${id}`,
    definitionId: id === 'failed' ? 'files.read' : id === 'future' ? 'task' : 'shell.launch',
    definitionVersion: id === 'failed' ? '3' : id === 'future' ? '9' : '1',
    status: id === 'failed' ? 'failed' : id === 'future' ? 'outcome_unknown' : 'succeeded',
    resultRevision: '1',
    target: id === 'failed' ? 'missing.txt' : 'echo 雪🙂',
  })),
});

export const statusExecution = (definitionId: string, status: Execution['status']): Execution => ({
  id: `status-${definitionId}`,
  originStoreId: 'store',
  sessionId: 's',
  runId: 'run',
  kind: 'tool',
  definitionId,
  definitionVersion:
    definitionId === 'files.read' ? '4' : definitionId.startsWith('files.') ? '2' : '1',
  status,
  result: status === 'succeeded' ? { outcome: 'succeeded', content: 'done' } : null,
  resultRevision: status === 'succeeded' ? '1' : '0',
  cancelRequestedAt: null,
});
export const statusSelection = (executions: Execution[]): NativeSelection => ({
  ...selection(),
  runs: [
    {
      id: 'run',
      isActive: true,
      originStoreId: 'store',
      originCommandId: 'work',
      sessionId: 's',
      status: 'running',
      createdAt: 1,
      finishedAt: null,
      reason: null,
    },
  ],
  executions,
});

export const mcpLoginDefinitionId = `mcp.server.${'a'.repeat(32)}`;

export async function mcpLoginToolReceipt(
  choice: 'login' | 'later',
  loginStatus: 'succeeded' | 'outcome_unknown',
  confirmedRejection = false,
) {
  const originalTool = {
    kind: 'tool',
    sessionId: 'session',
    originStoreId: 'store',
    definitionId: mcpLoginDefinitionId,
    definitionVersion: 'v',
  } as const;
  const receipt = await requestMcpProviderAction(
    {
      serverId: 'server',
      serverName: 'Server',
      code: 'mcp_oauth_reauth_required',
      login: async () => ({ status: loginStatus, commandId: 'login', executionId: 'login-job' }),
      ...(confirmedRejection
        ? {
            rejection: {
              httpStatus: 401,
              rpcMethod: 'tools/call',
              requestId: 'original-rpc',
              serverId: 'server',
              originalStoreId: originalTool.originStoreId,
              sessionId: originalTool.sessionId,
              connectionExecutionId: 'connection',
              configDigest: 'b'.repeat(64),
            },
          }
        : {}),
    },
    {
      executionId: 'mcp',
      sessionId: originalTool.sessionId,
      getExecution: async () => originalTool,
      requestInteraction: async () => ({ action: choice }),
    } as unknown as ToolContext,
  );
  const status = confirmedRejection ? 'failed' : 'outcome_unknown';
  expect(receipt.outcome).toBe(status);
  const mcpLogin = nativeMcpToolLoginReceipt(
    { ...originalTool, status },
    receipt.content,
    receipt.details as Record<string, unknown>,
  );
  return desktopToolMessage(
    { ...originalTool, status, target: undefined, mcpLogin },
    'mcp',
    receipt.content,
  );
}

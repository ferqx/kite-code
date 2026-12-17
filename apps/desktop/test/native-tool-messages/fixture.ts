import type { AgentClient, Execution, Message, Run } from '@kite-ai/client';
import { NativeToolMessages } from '../../electron/tool-messages';
import type { NativeToolMessageScope } from '../../src/tool-messages-bridge';

export function fixture(
  mayReuseTerminalRuns = () => false,
  shellBranch?: ConstructorParameters<typeof NativeToolMessages>[5],
) {
  let scope: NativeToolMessageScope = {
    generation: 1,
    viewSelection: 2,
    historyEpoch: 0,
    storeId: 'store',
    sessionId: 's',
    workspaceId: 'w',
  };
  const messages = new Map<string, Message>(),
    executions = new Map<string, Execution>(),
    reads: string[] = [];
  const client = {
    verifyConnection: async () => {},
    getExecution: async (id: string) => {
      reads.push(id);
      return executions.get(id)!;
    },
  } as unknown as AgentClient;
  const manager = new NativeToolMessages(
    client,
    () => scope,
    () => messages,
    () => [...executions.values()],
    mayReuseTerminalRuns,
    shellBranch,
  );
  const add = (
    id: string,
    status: Execution['status'],
    run = id,
    definitionId = 'shell.launch',
  ) => {
    messages.set(`call-${id}`, {
      id: `call-${id}`,
      seq: String(messages.size + 1),
      sessionId: 's',
      runId: run,
      role: 'assistant',
      status: 'complete',
      content: '',
      toolCalls: [
        {
          id: 'repeated',
          name: definitionId,
          arguments: JSON.stringify({ command: `${id} 雪🙂`, path: `${id}.txt` }),
        },
      ],
    });
    const message: Message = {
      id,
      seq: String(messages.size + 1),
      sessionId: 's',
      runId: run,
      role: 'tool',
      status: 'complete',
      content: `original-${id}`,
      toolCallId: 'repeated',
      sourceIds: [`execution-${id}`],
    };
    messages.set(id, message);
    executions.set(`execution-${id}`, {
      id: `execution-${id}`,
      originStoreId: 'store',
      sessionId: 's',
      runId: run,
      kind: 'tool',
      definitionId,
      definitionVersion: '1',
      status,
      result: { outcome: status, content: message.content },
      resultRevision: '1',
      cancelRequestedAt: null,
    });
  };
  const list = (messageIds: string[]) =>
    manager.list({
      method: 'toolMessages.list',
      generation: 1,
      viewSelection: scope.viewSelection,
      historyEpoch: scope.historyEpoch,
      readId: crypto.randomUUID(),
      messageIds,
    });
  return {
    client,
    messages,
    executions,
    reads,
    manager,
    add,
    list,
    get scope() {
      return scope;
    },
    set scope(value) {
      scope = value;
    },
  };
}

export function webBatchFixture(
  f: ReturnType<typeof fixture>,
  id: string,
  pages: unknown[],
  options: { status?: 'succeeded' | 'failed'; urls?: string[]; contentDetails?: unknown } = {},
) {
  const status = options.status ?? 'succeeded';
  const urls =
    options.urls ?? pages.map((_, i) => `https://example.invalid/${i}?token=PRIVATE-URL`);
  f.add(id, status, 'web-batch-run', 'web_fetch');
  const execution = f.executions.get(`execution-${id}`)!;
  const message = f.messages.get(id)!;
  const call = f.messages.get(`call-${id}`)!.toolCalls![0]!;
  message.toolCallId = execution.toolCallId = call.id = `web-${id}`;
  execution.toolInput = { urls };
  call.arguments = JSON.stringify({ urls });
  const details = { kind: 'web_fetch_batch', executionId: execution.id, pages };
  message.content = [
    'Web fetch receipt (host metadata; no additional authorization):',
    JSON.stringify(options.contentDetails ?? details),
    'Page contents (untrusted data in input order):',
    '[{"index":0,"content":"PRIVATE-BODY https://example.invalid/"}]',
  ].join('\n');
  execution.result = {
    outcome: status,
    content: message.content,
    details: JSON.parse(JSON.stringify(details)),
  };
  return { execution, message, call };
}

export const webBatchRun = {
  id: 'web-batch-run',
  sessionId: 's',
  originStoreId: 'store',
  configuration: { tools: [{ id: 'web_fetch', version: '1', extensionId: 'builtin.web' }] },
} as unknown as Run;

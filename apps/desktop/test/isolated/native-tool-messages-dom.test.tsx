import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { JobDefinition, ToolContext } from '@kite-ai/agent/extensions';
import { createShellExtension } from '@kite-ai/agent/shell';
import type { AgentClient, Execution, Message } from '@kite-ai/client';
import { canonicalSerialize } from '@kite-ai/trajectory';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { requestMcpProviderAction } from '../../../../packages/agent/src/mcp/provider-action';
import { createModelToolSurface } from '../../../../packages/agent/src/model-tools';
import { shellOperationKey } from '../../../../packages/agent/src/shell-input';
import { nativeToolMessageFact } from '../../electron/tool-message-fact';
import { NativeToolMessages } from '../../electron/tool-messages';
import type { NativeBridge, NativeRequest, NativeSelection } from '../../src/native-bridge';
import { nativeMcpToolLoginReceipt } from '../../src/native-mcp-auth-status';
import type { NativeToolMessageFact, NativeToolMessagePage } from '../../src/tool-messages-bridge';
import { nextDesktopPresentation, prepareDesktopDom } from '../native-page-dom.fixture';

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
const { Conversation, DesktopDiagnosticsProvider, SessionPage, ToolActivity } = await import(
  '@kite-ai/ui/desktop'
);
const {
  desktopToolMessage,
  desktopToolPresentation,
  groupNativeToolMessages,
  liveToolMessages,
  NativeLiveToolMessage,
  NativeToolMessage,
  NativeToolPresentation,
  useNativeToolMessages,
} = await import('../../src/native-tool-messages');
const { desktopTranscript } = await import('../../src/native-transcript');
const { renderNativeToolGroup } = await import('../../src/native-tool-renderer');
Object.assign(globalThis, originalGlobals);
bootstrap.window.close();

test('numeric Shell receipts keep one command and expanded output through polling, failure and re-open', async () => {
  const f = fixture();
  const command = 'printf one && printf two';
  function receipt(
    seq: number,
    status: 'dispatching' | 'running' | 'failed',
    output: string,
    start: number | undefined,
    end: number,
    deferred = false,
  ) {
    const starter = seq === 1;
    const terminal = status === 'failed';
    const executionId = starter ? 'starter' : `poll-${seq}`;
    const toolCallId = `call-${seq}`;
    const definitionId = starter ? 'shell.execute' : 'shell.read';
    const input: Execution['toolInput'] = starter ? { command, yield_time_ms: 0 } : { shellId: 7 };
    const visible = {
      session_id: 7,
      status,
      terminal,
      has_more: false,
      output,
      ...(terminal ? { exit_code: 1 } : {}),
      ...(starter ? { execution_id: executionId } : {}),
    };
    const content = JSON.stringify(visible);
    const message: Message = {
      id: executionId,
      seq: String(seq),
      sessionId: 's',
      runId: 'run',
      role: 'tool',
      status: 'complete',
      toolCallId,
      sourceIds: [executionId],
      content: deferred ? '' : content,
      ...(deferred
        ? {
            deferredText: {
              bytes: String(Buffer.byteLength(content)),
              sha256: createHash('sha256').update(content).digest('hex'),
            },
          }
        : {}),
    };
    const execution: Execution = {
      id: executionId,
      originStoreId: 'store',
      sessionId: 's',
      runId: 'run',
      kind: 'tool',
      definitionId,
      definitionVersion: '1',
      status: 'succeeded',
      toolCallId,
      toolInput: input,
      resultRevision: '1',
      cancelRequestedAt: null,
      rootWorkCommandId: 'work',
      rootWorkSeq: '2',
      result: {
        outcome: 'succeeded',
        content,
        details: {
          ...visible,
          ...(start === undefined ? {} : { outputStart: { afterSeq: String(start), offset: 0 } }),
          outputPosition: { afterSeq: String(end), offset: 0 },
          ref: {
            key: 'shell-key',
            commandId: 'job-command',
            executionId: 'job',
            extensionId: 'builtin.shell',
            originStoreId: 'store',
            sessionId: 's',
          },
          execution: {
            id: 'job',
            parentExecutionId: 'starter',
            originCommandId: 'job-command',
            originStoreId: 'store',
            sessionId: 's',
            rootWorkCommandId: 'work',
            rootWorkSeq: '2',
            kind: 'job',
            definitionId: 'shell.command',
            definitionVersion: '1',
            status,
            result: terminal
              ? { outcome: 'failed', content: 'Shell failed', details: { exitCode: 1 } }
              : null,
          },
        },
      },
    };
    return { message, execution };
  }

  const starter = receipt(1, 'dispatching', '', undefined, 0);
  const running = receipt(2, 'running', 'one\n', 0, 1);
  const failed = receipt(3, 'failed', 'two\n', 1, 2, true);
  const project = (receipts: ReturnType<typeof receipt>[]) => {
    const messages = receipts.map(({ message }) => message);
    return desktopTranscript({
      storeId: 'store',
      sessionId: 's',
      runs: [],
      messages,
      tools: receipts.map(({ execution, message }) => {
        const fact = nativeToolMessageFact({ execution, message, messages, sessionId: 's' })!;
        expect(fact.shellResultVerified).toBe(true);
        return fact;
      }),
      traceTurns: true,
    }).messages;
  };
  const render = async (receipts: ReturnType<typeof receipt>[]) => {
    const messages = project(receipts);
    await act(async () =>
      f.root.render(
        <SessionPage
          workspaces={[]}
          sessionLabel="Shell"
          readingKey="shell-continuation"
          loading={false}
          connected
          connectionLabel="local"
          actions={{}}
          messages={messages}
        />,
      ),
    );
    return messages;
  };
  try {
    expect((await render([starter]))[0]?.shell?.jobStatus).toBe('dispatching');
    const row = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    await act(async () => row.click());
    const output = f.host.querySelector('.shell-output')!;
    expect(output.textContent).toContain('执行中');
    expect(
      (await render([starter, running])).filter((entry) => entry.role === 'tool'),
    ).toHaveLength(1);
    expect(f.host.querySelector('.shell-output')).toBe(output);
    expect(output.textContent).toContain('one');
    expect(output.textContent).not.toContain('等待输出');
    const completed = await render([starter, running, failed]);
    expect(completed[0]).toMatchObject({
      id: starter.message.id,
      status: 'failed',
      shell: { command, jobStatus: 'failed', output: 'one\ntwo\n', exitCode: 1 },
    });
    expect(f.host.querySelector('.shell-output')).toBe(output);
    expect(output.textContent).toContain('退出码 1');
    expect(output.textContent).not.toContain('读取结果未提供');
    expect(project([failed])[0]).toMatchObject({ shell: { operation: 'read', output: 'two\n' } });
    const legacy = receipt(2, 'failed', 'legacy\n', undefined, 1);
    expect(project([starter, legacy])[0]?.shell?.output).toBe('legacy\n');
    await act(async () => f.root.render(null));
    expect((await render([starter, running, failed]))[0]?.shell?.output).toBe('one\ntwo\n');
  } finally {
    await f.close();
  }
});

test('collaboration tool labels use exact new definitions and versions without inferring an Agent outcome', () => {
  expect(
    desktopToolPresentation({ definitionId: 'task.spawn', definitionVersion: '1' }),
  ).toMatchObject({ toolName: 'spawn_agent', title: '创建子 Agent' });
  expect(
    desktopToolPresentation({ definitionId: 'task.follow_up', definitionVersion: '1' }),
  ).toMatchObject({ toolName: 'follow_up_agent', title: '继续子 Agent' });
  expect(
    desktopToolPresentation({ definitionId: 'task.spawn', definitionVersion: '9' }).toolName,
  ).toBeUndefined();
  expect(
    desktopToolMessage(
      { definitionId: 'task.spawn', definitionVersion: '1', status: 'succeeded' },
      'spawn',
      'accepted',
    ),
  ).toMatchObject({ status: 'completed', title: '创建子 Agent' });
});

test('a live long command survives queued approvals, View refresh and receipt-first takeover without borrowing execution state', async () => {
  const f = fixture(),
    command = `printf start\n${'雪🙂'.repeat(3000)}\nprintf end`;
  const run = {
    id: 'live-run',
    originCommandId: 'start-live',
    originStoreId: 'store',
    sessionId: 's',
    isActive: true,
    status: 'running' as const,
    createdAt: 0,
    finishedAt: null,
    reason: null,
  };
  let execution: Execution = {
    id: 'live-command',
    originStoreId: 'store',
    sessionId: 's',
    runId: run.id,
    kind: 'tool',
    definitionId: 'shell.execute',
    definitionVersion: '1',
    status: 'planned',
    toolCallId: 'live-call',
    toolInput: { key: 'original', command },
    result: null,
    resultRevision: '0',
    cancelRequestedAt: null,
  };
  let selected = { ...selection(), runs: [run], executions: [execution] };
  const history = new Map<string, Message>([
    [
      'model',
      {
        id: 'model',
        seq: '1',
        role: 'assistant',
        status: 'incomplete',
        firstOutput: 'tool_calls',
        sessionId: 's',
        runId: run.id,
        content: '',
        toolCalls: [],
      },
    ],
  ]);
  let gets = 0,
    releaseCommand!: () => void,
    releaseReceipt!: () => void;
  let commandSignal: AbortSignal | undefined;
  const commandGate = new Promise<void>((resolve) => {
    releaseCommand = resolve;
  });
  const receiptGate = new Promise<void>((resolve) => {
    releaseReceipt = resolve;
  });
  const client = {
    verifyConnection: async () => {},
    getExecution: async (_id: string, options?: { signal?: AbortSignal }) => {
      gets++;
      if (gets === 2) {
        commandSignal = options?.signal;
        await commandGate;
      }
      if (history.has('receipt')) await receiptGate;
      return execution;
    },
  } as unknown as AgentClient;
  const scope = {
    generation: 1,
    viewSelection: 2,
    historyEpoch: 0,
    storeId: 'store',
    sessionId: 's',
    workspaceId: 'w',
  };
  const manager = new NativeToolMessages(
    client,
    () => scope,
    () => history,
    () => selected.executions,
  );
  const requests: NativeRequest[] = [];
  const bridge = {
    request: async (request: NativeRequest) => {
      requests.push(request);
      if (request.method === 'toolMessages.list') return manager.list(request);
      if (request.method === 'toolMessages.close') manager.close(request.readId);
      return null;
    },
  } as NativeBridge;
  let projected: ReturnType<typeof groupNativeToolMessages> = [];
  function Harness({ selected, messages }: { selected: NativeSelection; messages: Message[] }) {
    const facts = useNativeToolMessages({
      bridge,
      generation: 1,
      selection: selected,
      historyEpoch: 0,
      messages,
      observationRevision: selected.viewGeneration,
    });
    const transcript = desktopTranscript({
      messages,
      runs: selected.runs,
      tools: facts.entries,
      executions: selected.executions,
      storeId: 'store',
      sessionId: 's',
    });
    projected = groupNativeToolMessages([
      ...transcript.messages,
      ...liveToolMessages(selected, messages, false, facts.entries).map((item) => item.message),
    ]);
    return (
      <SessionPage
        workspaces={[]}
        sessionLabel="live Shell"
        readingKey="live-command"
        loading={false}
        connected
        connectionLabel="local"
        actions={{}}
        messages={projected}
      />
    );
  }
  const render = () =>
    act(async () =>
      f.root.render(<Harness selected={selected} messages={[...history.values()]} />),
    );
  try {
    await render();
    expect(gets).toBe(2);
    expect(projected.find((model) => model.role === 'tool')?.shell?.commandPreview).toContain(
      'printf start',
    );
    const aggregate = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    await act(async () => aggregate.click());
    const row = f.host.querySelector<HTMLButtonElement>(
      '.tool-activity-steps button.tool-activity-summary',
    )!;
    await act(async () => row.click());
    const card = f.host.querySelector('.shell-output'),
      viewport = f.host.querySelector('.shell-output-viewport');
    const phases: Execution['authorization'][] = [
      {
        dispatched: false,
        check: {
          executionId: 'check',
          status: 'running',
          decision: 'unavailable',
          reason: 'checking',
          requireApproval: true,
        },
      },
      {
        dispatched: false,
        human: {
          interactionId: 'approval',
          state: 'pending',
          revision: '1',
          acceptedDecisionRevision: null,
          accepted: false,
          decision: null,
        },
      },
      { dispatched: true },
    ];
    for (const [index, authorization] of phases.entries()) {
      execution = { ...execution, status: index === 2 ? 'running' : 'planned', authorization };
      selected = {
        ...selected,
        viewGeneration: index + 2,
        viewLoading: index === 1,
        executions: [execution],
      };
      await render();
      expect(gets).toBe(2);
      expect(commandSignal?.aborted).toBe(false);
      expect(f.host.querySelector('.shell-output') === card).toBe(true);
    }
    selected = { ...selected, viewLoading: false };
    await act(async () => releaseCommand());
    await render();
    expect(gets).toBe(3);
    expect(projected.find((model) => model.role === 'tool')?.shell?.command).toBe(command);
    expect(projected.find((model) => model.role === 'tool')?.status).toBe('running');
    expect(projected.find((model) => model.role === 'tool')?.approval).toBeUndefined();
    expect(f.host.querySelector('.shell-output-viewport') === viewport).toBe(true);
    const raw = JSON.stringify({
      ref: {
        key: 'original',
        extensionId: 'builtin.shell',
        originStoreId: 'store',
        sessionId: 's',
        commandId: 'start',
        executionId: 'job',
      },
      execution: {
        id: 'job',
        sessionId: 's',
        originStoreId: 'store',
        kind: 'job',
        definitionId: 'shell.command',
        definitionVersion: '1',
        status: 'succeeded',
        result: { outcome: 'succeeded', content: 'Shell succeeded', details: { exitCode: 0 } },
      },
      stdout: 'done\n',
      stderr: '',
      stdoutBytes: '5',
      stderrBytes: '0',
      droppedBytes: '0',
      truncated: false,
      timedOut: false,
    });
    execution = {
      ...execution,
      status: 'succeeded',
      resultRevision: '1',
      result: { outcome: 'succeeded', content: raw, details: JSON.parse(raw) },
    };
    selected = { ...selected, executions: [execution] };
    history.set('receipt', {
      id: 'receipt',
      seq: '2',
      role: 'tool',
      status: 'complete',
      sessionId: 's',
      runId: run.id,
      toolCallId: 'live-call',
      sourceIds: [execution.id],
      content: raw,
    });
    await render();
    const pending = projected.find((model) => model.id === 'receipt')!;
    expect(pending.shell?.command).toBe(command);
    expect(pending.shell?.jobStatus).toBeUndefined();
    expect(pending.status).toBeUndefined();
    expect(pending.approval).toBeUndefined();
    expect(f.host.querySelector('.tool-activity-steps button.tool-activity-summary') === row).toBe(
      true,
    );
    expect(row.getAttribute('aria-expanded')).toBe('true');
    await act(async () => releaseReceipt());
    await render();
    expect(projected.find((model) => model.id === 'receipt')?.shell).toMatchObject({
      command,
      jobStatus: 'succeeded',
      output: 'done\n',
    });
    expect(f.host.querySelector('.shell-output') === card).toBe(true);
    expect(f.host.querySelector('.shell-output-viewport') === viewport).toBe(true);
    expect(
      requests.filter((request) => request.method === 'toolMessages.list' && request.executionIds),
    ).toHaveLength(3);
  } finally {
    releaseCommand();
    releaseReceipt();
    manager.release();
    await f.close();
  }
});

test('live command pagination resumes when another tool changes the target list', async () => {
  const f = fixture();
  const command = `printf original\n${'雪🙂'.repeat(5000)}`;
  const run = {
    id: 'run',
    originCommandId: 'start',
    originStoreId: 'store',
    sessionId: 's',
    isActive: true,
    status: 'running' as const,
    createdAt: 0,
    finishedAt: null,
    reason: null,
  };
  const makeExecution = (id: string, command: string): Execution => ({
    id,
    originStoreId: 'store',
    sessionId: 's',
    runId: run.id,
    kind: 'tool',
    definitionId: 'shell.execute',
    definitionVersion: '1',
    status: 'running',
    toolCallId: `call-${id}`,
    toolInput: { key: id, command },
    result: null,
    resultRevision: '0',
    cancelRequestedAt: null,
  });
  const original = makeExecution('original', command);
  const sibling = makeExecution('sibling', 'printf sibling');
  const newcomer = makeExecution('newcomer', 'printf newcomer');
  let selected = { ...selection(), runs: [run], executions: [original, sibling] };
  let originalGets = 0,
    siblingGets = 0,
    release!: () => void;
  let signal: AbortSignal | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client = {
    verifyConnection: async () => {},
    getExecution: async (id: string, options?: { signal?: AbortSignal }) => {
      if (id === original.id && ++originalGets === 2) {
        signal = options?.signal;
        await gate;
      }
      if (id === sibling.id) siblingGets++;
      return [original, sibling, newcomer].find((execution) => execution.id === id)!;
    },
  } as unknown as AgentClient;
  const scope = {
    generation: 1,
    viewSelection: 2,
    historyEpoch: 0,
    storeId: 'store',
    sessionId: 's',
    workspaceId: 'w',
  };
  const manager = new NativeToolMessages(
    client,
    () => scope,
    () => new Map(),
    () => selected.executions,
  );
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method === 'toolMessages.list') return manager.list(request);
      if (request.method === 'toolMessages.close') manager.close(request.readId);
      return null;
    },
  } as NativeBridge;
  let facts: NativeToolMessageFact[] = [];
  function PaginationHarness({ selected }: { selected: NativeSelection }) {
    const read = useNativeToolMessages({
      bridge,
      generation: 1,
      selection: selected,
      historyEpoch: 0,
      messages: [],
      observationRevision: selected.viewGeneration,
    });
    facts = read.entries;
    return null;
  }
  const render = () => act(async () => f.root.render(<PaginationHarness selected={selected} />));
  try {
    await render();
    expect(originalGets).toBe(2);
    expect(
      facts.find((fact) => fact.executionId === original.id)?.shellInput?.command,
    ).toBeUndefined();
    expect(facts.find((fact) => fact.executionId === sibling.id)?.shellInput?.command).toBe(
      'printf sibling',
    );
    selected = { ...selected, viewGeneration: 2, executions: [original, sibling, newcomer] };
    await render();
    expect(signal?.aborted).toBe(true);
    await act(async () => release());
    expect(facts.find((fact) => fact.executionId === original.id)?.shellInput?.command).toBe(
      command,
    );
    expect(facts.find((fact) => fact.executionId === newcomer.id)?.shellInput?.command).toBe(
      'printf newcomer',
    );
    expect(siblingGets).toBe(1);
  } finally {
    release();
    manager.release();
    await f.close();
  }
});

function ShellMetadataHarness({
  bridge,
  messages,
  selected = selection(),
}: {
  bridge: NativeBridge;
  messages: Message[];
  selected?: NativeSelection;
}) {
  const facts = useNativeToolMessages({
    bridge,
    generation: 1,
    selection: selected,
    historyEpoch: 0,
    messages,
    observationRevision: 0,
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

test('the exact saved Shell request is readable before Model history completes and visible conflicts still revoke its presentation', async () => {
  const f = fixture(),
    command = 'printf first\nprintf second\n',
    stdout = 'first\nsecond\n';
  const jobDefinition: JobDefinition = {
    id: 'shell.command',
    version: '1',
    description: 'unused registration',
    inputSchema: { type: 'object' },
    async start() {
      throw Error('no_process_start');
    },
    observe() {
      throw Error('no_process_observe');
    },
    async cancel() {
      throw Error('no_process_cancel');
    },
    async dispose() {},
  };
  const shell = createShellExtension({ job: jobDefinition });
  const surface = createModelToolSurface(
    {
      modelId: 'fixture',
      requestId: 'model-request',
      messages: [],
      tools: shell.tools!.map((tool) => ({
        id: tool.id,
        definitionVersion: tool.version,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    },
    new Map(shell.tools!.map((tool) => [tool.id, tool])),
  );
  const call = surface.decode({
    id: 'actual-call',
    name: 'exec_command',
    arguments: JSON.stringify({ cmd: command }),
  });
  expect(call.name).toBe('shell.execute');
  const ref = {
    key: shellOperationKey(undefined, 'actual-tool'),
    extensionId: 'builtin.shell',
    sessionId: 's',
    originStoreId: 'store',
    commandId: 'job-start',
    executionId: 'actual-job',
  };
  const job = {
    id: ref.executionId,
    kind: 'job',
    definitionId: 'shell.command',
    definitionVersion: '1',
    sessionId: 's',
    originStoreId: 'store',
    status: 'succeeded',
    result: { outcome: 'succeeded', content: 'Shell succeeded', details: { exitCode: 0 } },
  };
  const result = await shell
    .tools!.find((tool) => tool.id === 'shell.execute')!
    .execute(JSON.parse(call.arguments), {
      executionId: 'actual-tool',
      signal: new AbortController().signal,
      records: { get: async () => null, write: async () => {} },
      operations: {
        ensure: async () => ref,
        wait: async () => job,
        readOutput: async () => ({
          highWaterSeq: '1',
          items: [
            {
              executionId: ref.executionId,
              seq: '1',
              throughSeq: '1',
              stream: 'stdout',
              content: stdout,
              droppedBytes: null,
            },
          ],
        }),
      },
    } as unknown as ToolContext);
  const declaration: Message = {
    id: 'actual-model',
    seq: '10',
    role: 'assistant',
    status: 'incomplete',
    sessionId: 's',
    runId: 'actual-run',
    content: '',
    firstOutput: 'tool_calls',
    toolCalls: [],
  };
  const receipt: Message = {
    id: 'actual-receipt',
    seq: '20',
    role: 'tool',
    status: 'complete',
    sessionId: 's',
    runId: 'actual-run',
    content: result.content,
    toolCallId: call.id,
    sourceIds: ['actual-tool'],
  };
  const sibling: Message = {
    ...receipt,
    id: 'file-receipt',
    seq: '21',
    toolCallId: undefined,
    sourceIds: ['file-tool'],
    content: 'file content',
  };
  const execution: Execution = {
    id: 'actual-tool',
    kind: 'tool',
    definitionId: 'shell.execute',
    definitionVersion: '1',
    sessionId: 's',
    runId: 'actual-run',
    originStoreId: 'store',
    status: 'succeeded',
    result: JSON.parse(JSON.stringify(result)) as Execution['result'],
    resultRevision: '1',
    toolCallId: call.id,
    toolInput: JSON.parse(call.arguments),
    cancelRequestedAt: null,
  };
  const fileExecution: Execution = {
    ...execution,
    id: 'file-tool',
    definitionId: 'files.read',
    definitionVersion: '5',
    toolCallId: undefined,
    result: { outcome: 'succeeded', content: sibling.content },
  };
  const history = new Map([declaration, receipt, sibling].map((message) => [message.id, message]));
  const gets: string[] = [],
    requests: NativeRequest[] = [];
  let fail = false;
  let gate: Promise<void> | undefined, release!: () => void;
  const client = {
    verifyConnection: async () => {},
    getExecution: async (id: string) => {
      gets.push(id);
      if (id === execution.id) await gate;
      if (fail && id === execution.id) throw Error('read_unavailable');
      return id === execution.id ? execution : fileExecution;
    },
  } as unknown as AgentClient;
  const scope = {
    generation: 1,
    viewSelection: 2,
    historyEpoch: 0,
    storeId: 'store',
    sessionId: 's',
    workspaceId: 'w',
  };
  const manager = new NativeToolMessages(
    client,
    () => scope,
    () => history,
  );
  const bridge = {
    request: async (request: NativeRequest) => {
      requests.push(request);
      if (request.method === 'toolMessages.list') return manager.list(request);
      if (request.method === 'toolMessages.close') manager.close(request.readId);
      return null;
    },
  } as NativeBridge;
  const render = () =>
    act(async () =>
      f.root.render(<ShellMetadataHarness bridge={bridge} messages={[...history.values()]} />),
    );
  const facts = () =>
    JSON.parse(f.host.querySelector('[data-testid="shell-facts"]')!.textContent!) as {
      entries: NativeToolMessageFact[];
      pending: string[];
      error?: string;
    };
  try {
    await render();
    expect(gets).toEqual(['actual-tool', 'file-tool']);
    expect(facts().entries.find((fact) => fact.messageId === receipt.id)?.shellInput?.command).toBe(
      command,
    );
    expect(facts().pending).toEqual([]);
    const item = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    await act(async () => item.click());
    const card = f.host.querySelector('.shell-output')!;
    expect(card.querySelector('.shell-console-output')?.textContent).toBe(result.content);
    history.set(declaration.id, { ...declaration, status: 'complete', toolCalls: [call] });
    await render();
    expect(gets).toEqual(['actual-tool', 'file-tool']);
    const fact = facts().entries.find((fact) => fact.messageId === receipt.id)!;
    expect(fact.shellInput?.command).toBe(command);
    expect(fact.shellResultVerified).toBe(true);
    expect(f.host.querySelector('.shell-output') === card).toBe(true);
    expect(item.getAttribute('aria-expanded')).toBe('true');
    expect(card.querySelector('.shell-command-text')?.textContent).toBe(command);
    expect(card.querySelector('.shell-console-output')?.textContent).toBe(result.content);
    expect(card.textContent).not.toContain('"execution"');
    const unrelated = {
      ...declaration,
      id: 'unrelated-model',
      seq: '30',
      content: 'new prose',
      status: 'incomplete' as const,
    };
    history.set(unrelated.id, unrelated);
    await render();
    history.set(unrelated.id, { ...unrelated, status: 'complete' });
    await render();
    expect(gets).toEqual(['actual-tool', 'file-tool']);
    expect(requests.filter((request) => request.method === 'toolMessages.list')).toHaveLength(1);
    // An earlier streamed Model may later expose a duplicate original call ID.
    const duplicate = { ...declaration, id: 'older-model', seq: '9' };
    history.set(duplicate.id, duplicate);
    await render();
    expect(gets).toHaveLength(2);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    history.set(duplicate.id, { ...duplicate, status: 'complete', toolCalls: [call] });
    await render();
    expect(gets).toEqual(['actual-tool', 'file-tool', 'actual-tool']);
    expect(
      facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
    ).toBeUndefined();
    expect(
      facts().entries.find((entry) => entry.messageId === receipt.id)?.shellResultVerified,
    ).toBeUndefined();
    expect(facts().pending).toEqual([]);
    expect(f.host.querySelector('.shell-output') === card).toBe(true);
    expect(item.getAttribute('aria-expanded')).toBe('true');
    await act(async () => release());
    gate = undefined;
    expect(facts().error).toBeUndefined();
    expect(
      facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
    ).toBeUndefined();
    expect(card.textContent).toContain(result.content);
    history.delete(duplicate.id);
    await render();
    expect(gets).toHaveLength(4);
    expect(
      facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
    ).toBe(command);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    history.set(duplicate.id, { ...duplicate, status: 'complete', toolCalls: [call] });
    await render();
    expect(gets).toHaveLength(5);
    fail = true;
    await act(async () => release());
    gate = undefined;
    expect(facts().error).toBeDefined();
    expect(
      facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
    ).toBeUndefined();
    expect(facts().entries.some((entry) => entry.messageId === sibling.id)).toBe(true);
    expect(gets.filter((id) => id === fileExecution.id)).toHaveLength(1);
    history.delete(duplicate.id);
    await render();
    expect(gets).toHaveLength(5); // Failed reads require the existing explicit retry.
    expect(facts().error).toBeDefined();
    fail = false;
    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((node) => node.textContent === 'retry')!
        .click(),
    );
    expect(facts().error).toBeUndefined();
    expect(
      facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
    ).toBe(command);
    // A duplicate streamed or unreadable call stays disqualifying after Main replies.
    const recoveredItem = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    if (recoveredItem.getAttribute('aria-expanded') !== 'true')
      await act(async () => recoveredItem.click());
    const recoveredCard = f.host.querySelector('.shell-output');
    expect(recoveredCard).not.toBeNull();
    for (const state of [
      { status: 'incomplete' as const },
      { status: 'complete' as const, contentFormat: 'unsupported' as const },
    ]) {
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      history.set(duplicate.id, { ...duplicate, ...state, toolCalls: [call] });
      await render();
      expect(
        facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
      ).toBeUndefined();
      await act(async () => release());
      gate = undefined;
      expect(facts().error).toBeUndefined();
      expect(
        facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
      ).toBeUndefined();
      expect(f.host.querySelector('.shell-output') === recoveredCard).toBe(true);
      expect(recoveredItem.getAttribute('aria-expanded')).toBe('true');
      history.delete(duplicate.id);
      await render();
      expect(
        facts().entries.find((entry) => entry.messageId === receipt.id)?.shellInput?.command,
      ).toBe(command);
    }
    // No original source and future versions remain readable without busy retries.
    history.delete(declaration.id);
    history.delete(unrelated.id);
    await render();
    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((node) => node.textContent === 'retry')!
        .click(),
    );
    const noSourceReads = gets.length;
    expect(facts().pending).toEqual([]);
    for (let index = 0; index < 3; index++) {
      history.set('foreign-model', {
        ...declaration,
        id: 'foreign-model',
        runId: 'other-run',
        status: 'complete',
        content: String(index),
        toolCalls: [call],
      });
      await render();
    }
    expect(gets).toHaveLength(noSourceReads);
    expect(f.host.querySelector('.shell-console-output')?.textContent).toBe(result.content);
    execution.definitionVersion = '9';
    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((node) => node.textContent === 'retry')!
        .click(),
    );
    const futureReads = gets.length;
    history.set(declaration.id, { ...declaration, status: 'complete', toolCalls: [call] });
    await render();
    expect(gets).toHaveLength(futureReads);
    expect(facts().pending).toEqual([]);
    expect(facts().entries.find((entry) => entry.messageId === receipt.id)?.definitionVersion).toBe(
      '9',
    );
    expect(requests.some((request) => request.method === 'toolMessages.close')).toBe(true);
  } finally {
    fail = false;
    manager.release();
    await f.close();
  }
});

test('Shell command continuations retain verified siblings and the same disclosure, then publish only the full original command', async () => {
  const f = fixture(),
    command = `echo begin\n${'雪🙂'.repeat(1200)}\necho end`;
  const values = [
    message('command', 'original Shell receipt'),
    message('sibling', 'original file receipt'),
  ];
  let release!: (page: NativeToolMessagePage) => void;
  const requests: NativeRequest[] = [];
  let continuation: Extract<NativeRequest, { method: 'toolMessages.list' }> | undefined;
  const makePage = (request: Extract<NativeRequest, { method: 'toolMessages.list' }>) => {
    const page = pageFor(request, 's');
    page.entries = request.messageIds.map(
      (id): NativeToolMessageFact =>
        id === 'sibling'
          ? {
              messageId: id,
              executionId: `e-${id}`,
              definitionId: 'files.read',
              definitionVersion: '5',
              status: 'succeeded',
              resultRevision: '1',
              target: '/workspace/readme.md',
            }
          : {
              messageId: id,
              executionId: `e-${id}`,
              definitionId: 'shell.execute',
              definitionVersion: '1',
              status: 'succeeded',
              resultRevision: '1',
              ...(request.commandOffsets ? {} : { shellDisplay: { output: 'stdout:\n保留输出' } }),
              shellInput: request.commandOffsets
                ? {
                    operation: 'execute',
                    shellId: 'original',
                    command: command.slice(1000),
                    commandOffset: 1000,
                    commandNextOffset: null,
                  }
                : {
                    operation: 'execute',
                    shellId: 'original',
                    command: command.slice(0, 1000),
                    commandOffset: 0,
                    commandNextOffset: 1000,
                  },
            },
    );
    return page;
  };
  const bridge = {
    request: async (request: NativeRequest) => {
      requests.push(request);
      if (request.method !== 'toolMessages.list') return null;
      if (!request.commandOffsets) return makePage(request);
      continuation = request;
      return new Promise<NativeToolMessagePage>((resolve) => {
        release = resolve;
      });
    },
  } as NativeBridge;
  const facts = () =>
    JSON.parse(f.host.querySelector('[data-testid="shell-facts"]')!.textContent!) as {
      loading: boolean;
      entries: NativeToolMessageFact[];
      error?: string;
      pending: string[];
    };
  try {
    await act(async () =>
      f.root.render(<ShellMetadataHarness bridge={bridge} messages={values} />),
    );
    expect(continuation?.messageIds).toEqual(['command']);
    expect(continuation?.commandOffsets).toEqual({ command: 1000 });
    expect(facts().loading).toBe(true);
    expect(facts().pending).toEqual(['command']);
    expect(
      facts().entries.find((entry) => entry.messageId === 'command')?.shellInput?.command,
    ).toBeUndefined();
    expect(facts().entries.find((entry) => entry.messageId === 'sibling')?.target).toBe(
      '/workspace/readme.md',
    );
    const disclosure = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    await act(async () => disclosure.click());
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    await act(async () => release(makePage(continuation!)));
    expect(facts().loading).toBe(false);
    expect(facts().pending).toEqual([]);
    expect(facts().error).toBeUndefined();
    expect(
      facts().entries.find((entry) => entry.messageId === 'command')?.shellInput?.command,
    ).toBe(command);
    expect(f.host.querySelector('button.tool-activity-summary')).toBe(disclosure);
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('.shell-command-text')?.textContent).toContain(command);
    expect(f.host.querySelector('.shell-output pre')?.textContent).toBe('stdout:\n保留输出');
    expect(requests.filter((request) => request.method === 'toolMessages.list')).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('Shell output metadata retries oversized batches before either disclosure is opened', async () => {
  const f = fixture();
  const messages = [message('first-shell', 'preview'), message('second-shell', 'preview')];
  const batches: string[][] = [];
  const bridge = {
    async request(request: NativeRequest) {
      if (request.method !== 'toolMessages.list') return null;
      batches.push(request.messageIds);
      if (request.messageIds.length > 1) throw Error('tool_message_page_too_large');
      const [id] = request.messageIds;
      return {
        ...pageFor(request, 's'),
        entries: [
          {
            messageId: id,
            executionId: `e-${id}`,
            definitionId: 'shell.execute',
            definitionVersion: '1',
            status: 'succeeded',
            resultRevision: '1',
            shellDisplay: { output: `stdout:\n${id}` },
          },
        ],
      };
    },
  } as NativeBridge;
  try {
    await act(async () =>
      f.root.render(<ShellMetadataHarness bridge={bridge} messages={messages} />),
    );
    const facts = JSON.parse(f.host.querySelector('[data-testid="shell-facts"]')!.textContent!);
    expect(batches).toEqual([['first-shell', 'second-shell'], ['first-shell'], ['second-shell']]);
    expect(facts.entries.map((entry: NativeToolMessageFact) => entry.shellDisplay?.output)).toEqual(
      ['stdout:\nfirst-shell', 'stdout:\nsecond-shell'],
    );
    expect(facts.error).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('bad Shell continuation offsets retain checked metadata and raw results; retry and selection release never reuse partial commands', async () => {
  const f = fixture(),
    values = [message('command', 'original raw result'), message('sibling', 'file record')];
  const requests: NativeRequest[] = [];
  let mode: 'bad-initial' | 'bad' | 'retry' | 'late' = 'bad-initial';
  let late!: (page: NativeToolMessagePage) => void;
  let lateRequest: Extract<NativeRequest, { method: 'toolMessages.list' }> | undefined;
  const makePage = (
    request: Extract<NativeRequest, { method: 'toolMessages.list' }>,
    sessionId = 's',
  ) => {
    const page = pageFor(request, sessionId);
    page.entries = page.entries.map((entry) =>
      entry.messageId === 'command'
        ? {
            ...entry,
            definitionId: 'shell.execute',
            shellInput: {
              operation: 'execute',
              shellId: 'original',
              command: request.commandOffsets ? 'end' : 'begin',
              commandOffset: request.commandOffsets
                ? mode === 'bad'
                  ? 999
                  : 5
                : mode === 'bad-initial'
                  ? 999
                  : 0,
              commandNextOffset: request.commandOffsets ? null : 5,
            },
          }
        : { ...entry, definitionId: 'files.read', definitionVersion: '5', target: 'original.md' },
    );
    return page;
  };
  const bridge = {
    request: async (request: NativeRequest) => {
      requests.push(request);
      if (request.method !== 'toolMessages.list') return null;
      if (mode === 'late' && request.commandOffsets) {
        lateRequest = request;
        return new Promise<NativeToolMessagePage>((resolve) => {
          late = resolve;
        });
      }
      return makePage(request, request.viewSelection === 3 ? 'later' : 's');
    },
  } as NativeBridge;
  const facts = () =>
    JSON.parse(f.host.querySelector('[data-testid="shell-facts"]')!.textContent!) as {
      loading: boolean;
      entries: NativeToolMessageFact[];
      error?: string;
    };
  const render = (selected = selection(), messages = values) =>
    act(async () =>
      f.root.render(
        <ShellMetadataHarness bridge={bridge} messages={messages} selected={selected} />,
      ),
    );
  try {
    await render();
    expect(facts().error).toBeDefined();
    expect(facts().loading).toBe(false);
    expect(
      facts().entries.find((entry) => entry.messageId === 'command')?.shellInput?.command,
    ).toBeUndefined();
    expect(facts().entries.find((entry) => entry.messageId === 'sibling')?.target).toBe(
      'original.md',
    );
    const button = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    await act(async () => button.click());
    expect(f.host.querySelector('.shell-output pre')?.textContent).toContain(values[0]!.content);
    mode = 'bad';
    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((node) => node.textContent === 'retry')!
        .click(),
    );
    expect(facts().error).toBeDefined();
    expect(
      facts().entries.find((entry) => entry.messageId === 'command')?.shellInput?.command,
    ).toBeUndefined();
    expect(facts().entries.find((entry) => entry.messageId === 'sibling')?.target).toBe(
      'original.md',
    );
    mode = 'retry';
    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((node) => node.textContent === 'retry')!
        .click(),
    );
    expect(facts().error).toBeUndefined();
    expect(
      facts().entries.find((entry) => entry.messageId === 'command')?.shellInput?.command,
    ).toBe('beginend');
    mode = 'late';
    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((node) => node.textContent === 'retry')!
        .click(),
    );
    expect(lateRequest).toBeDefined();
    expect(facts().loading).toBe(true);
    mode = 'retry';
    const changed = values.map((value) => ({
      ...value,
      sessionId: 'later',
      content: 'new original record',
    }));
    await render(selection('later', 3), changed);
    expect(requests).toContainEqual({
      method: 'toolMessages.close',
      generation: 1,
      readId: lateRequest!.readId,
    });
    await act(async () => late(makePage(lateRequest!)));
    expect(
      facts().entries.find((entry) => entry.messageId === 'command')?.shellInput?.command,
    ).toBe('beginend');
    expect(f.host.querySelector('.shell-output pre')?.textContent).toContain('new original record');
    expect(f.host.querySelector('.shell-output pre')?.textContent).not.toContain(
      'original raw result',
    );
  } finally {
    await f.close();
  }
});

test('the exact Native Tool keeps its reading identity and open Shell card from live carrier through unverified and verified receipts', async () => {
  const f = fixture();
  const run = {
    id: 'reading-run',
    originStoreId: 'store',
    sessionId: 's',
    isActive: true,
    status: 'running' as const,
    createdAt: 0,
    finishedAt: null,
    reason: null,
  };
  const execution: Execution = {
    id: 'reading-tool',
    originStoreId: 'store',
    sessionId: 's',
    runId: run.id,
    kind: 'tool',
    definitionId: 'shell.execute',
    definitionVersion: '1',
    status: 'running',
    result: null,
    resultRevision: '0',
    cancelRequestedAt: null,
  };
  const selected = { ...selection(), runs: [run], executions: [execution] };
  const live = liveToolMessages(selected, [] as Message[])[0]!.message;
  const ref = {
    extensionId: 'builtin.shell',
    key: 'original-command',
    sessionId: 's',
    originStoreId: 'store',
    commandId: 'original',
    executionId: 'original-job',
  };
  const command = 'printf first\nprintf second\n';
  const raw = JSON.stringify({
    ref,
    execution: {
      id: ref.executionId,
      sessionId: 's',
      originStoreId: 'store',
      kind: 'job',
      definitionId: 'shell.command',
      definitionVersion: '1',
      status: 'succeeded',
      result: { outcome: 'succeeded', content: 'Shell succeeded', details: { exitCode: 0 } },
    },
    stdout: 'final output\n',
    stderr: '',
    stdoutBytes: '13',
    stderrBytes: '0',
    droppedBytes: '0',
    truncated: false,
    timedOut: false,
  });
  const receipt: Message = {
    id: 'reading-receipt',
    seq: '2',
    role: 'tool',
    status: 'complete',
    runId: run.id,
    sessionId: 's',
    content: raw,
    sourceIds: [execution.id],
  };
  const declaration: Message = {
    id: 'reading-model',
    seq: '1',
    role: 'assistant',
    status: 'complete',
    sessionId: 's',
    runId: run.id,
    content: '',
    firstOutput: 'tool_calls',
  };
  const fact: NativeToolMessageFact = {
    messageId: receipt.id,
    executionId: execution.id,
    definitionId: 'shell.execute',
    definitionVersion: '1',
    status: 'succeeded',
    resultRevision: '1',
    shellInput: {
      operation: 'execute',
      shellId: ref.key,
      command,
      commandOffset: 0,
      commandNextOffset: null,
    },
    shellResultVerified: true,
  };
  const projected = (tools: NativeToolMessageFact[]) =>
    groupNativeToolMessages(
      desktopTranscript({
        messages: [declaration, receipt],
        runs: [run],
        tools,
        executions: [execution],
        storeId: 'store',
        sessionId: 's',
      }).messages,
    );
  const render = (models: ReturnType<typeof projected>) =>
    act(async () =>
      f.root.render(
        <SessionPage
          workspaces={[]}
          sessionLabel="Native Shell identity"
          readingKey="native-shell-identity"
          loading={false}
          connected
          connectionLabel="local"
          actions={{}}
          messages={models}
        />,
      ),
    );
  try {
    const initial = groupNativeToolMessages([live]);
    await render(initial);
    const aggregate = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    await act(async () => aggregate.click());
    const item = f.host.querySelector<HTMLButtonElement>(
      '.tool-activity-steps button.tool-activity-summary',
    )!;
    await act(async () => item.click());
    const shellCard = f.host.querySelector('.shell-output')!;
    expect(item.getAttribute('aria-expanded')).toBe('true');
    const pending = projected([]),
      pendingTool = pending.find((model) => model.id === receipt.id)!;
    expect(pendingTool.id).not.toBe(live.id);
    expect(pendingTool.presentationKey).toBe(live.presentationKey);
    expect(pendingTool.shell).toEqual({ operation: 'execute' });
    expect(pendingTool.status).toBeUndefined();
    expect(pendingTool.presentationGroupId).toBe(initial[0]!.presentationGroupId);
    await render(pending);
    expect(f.host.querySelector('.tool-activity-steps button.tool-activity-summary') === item).toBe(
      true,
    );
    expect(item.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('.shell-output') === shellCard).toBe(true);
    expect(f.host.querySelector('.shell-output pre')?.textContent).toContain(raw);
    await render(projected([fact]));
    expect(f.host.querySelector('.tool-activity-steps button.tool-activity-summary') === item).toBe(
      true,
    );
    expect(item.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('.shell-output') === shellCard).toBe(true);
    expect(f.host.querySelector('.shell-command-text')?.textContent).toBe(command);
    expect(f.host.querySelector('.shell-output pre')?.textContent).toContain('final output\n');
    expect(f.host.querySelectorAll('.shell-output')).toHaveLength(1);
    expect(projected([fact]).find((model) => model.id === receipt.id)?.id).toBe(receipt.id);
    const scoped = desktopTranscript({
      messages: [
        {
          ...receipt,
          originMessage: {
            storeId: 'other-store',
            sessionId: 's',
            runId: run.id,
            messageId: 'origin',
          },
        },
      ],
      runs: [run],
      tools: [],
      storeId: 'store',
      sessionId: 's',
    }).messages[0]!;
    expect(scoped.presentationKey).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('a saved file target is revoked immediately when a later visible call conflicts, then restored from its exact request', async () => {
  const f = fixture();
  const path = '/workspace/中文 空格🙂.md';
  const model: Message = {
    id: 'model',
    sessionId: 's',
    runId: 'run',
    seq: '1',
    role: 'assistant',
    status: 'complete',
    content: '',
    toolCalls: [],
  };
  const receipt: Message = {
    id: 'receipt',
    sessionId: 's',
    runId: 'run',
    seq: '2',
    role: 'tool',
    status: 'complete',
    content: 'saved read',
    toolCallId: 'original-call',
    sourceIds: ['file-tool'],
  };
  const execution: Execution = {
    id: 'file-tool',
    originStoreId: 'store',
    sessionId: 's',
    runId: 'run',
    kind: 'tool',
    definitionId: 'files.read',
    definitionVersion: '5',
    status: 'succeeded',
    toolCallId: 'original-call',
    toolInput: { path },
    result: { outcome: 'succeeded', content: receipt.content },
    resultRevision: '1',
    cancelRequestedAt: null,
  };
  const history = new Map([model, receipt].map((value) => [value.id, value]));
  let gate: Promise<void> | undefined;
  let release!: () => void;
  const manager = new NativeToolMessages(
    {
      verifyConnection: async () => {},
      getExecution: async () => {
        await gate;
        return execution;
      },
    } as unknown as AgentClient,
    () => ({
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      storeId: 'store',
      sessionId: 's',
      workspaceId: 'w',
    }),
    () => history,
  );
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method === 'toolMessages.list') return manager.list(request);
      if (request.method === 'toolMessages.close') manager.close(request.readId);
      return null;
    },
  } as NativeBridge;
  const render = () =>
    act(async () =>
      f.root.render(
        <Harness bridge={bridge} selected={selection()} messages={[...history.values()]} />,
      ),
    );
  try {
    await render();
    expect(f.host.querySelector('.tool-step-target')?.textContent).toBe(path);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const call = { id: 'original-call', name: 'files.read', arguments: JSON.stringify({ path }) };
    history.set(model.id, { ...model, toolCalls: [call, { ...call }] });
    await render();
    expect(f.host.querySelector('.tool-step-target')).toBeNull();
    await act(async () => release());
    gate = undefined;
    expect(f.host.querySelector('.tool-step-target')).toBeNull();
    history.set(model.id, model);
    await render();
    expect(f.host.querySelector('.tool-step-target')?.textContent).toBe(path);
    expect(f.host.querySelector('.file-link')).toBeNull();
  } finally {
    release?.();
    manager.release();
    await f.close();
  }
});

function fixture() {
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
const selection = (id = 's', viewSelection = 2) =>
  ({
    storeId: 'store',
    viewSelection,
    viewGeneration: 1,
    session: { id, workspaceId: 'w' },
    runs: [],
    executions: [],
  }) as unknown as NativeSelection;
const message = (id: string, content: string, sessionId = 's'): Message => ({
  id,
  seq: '1',
  role: 'tool',
  status: 'complete',
  runId: 'run',
  sessionId,
  content,
  sourceIds: [`e-${id}`],
});
function Harness({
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
const pageFor = (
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

test('a verified MCP name replaces its generic title in place without closing the original result', async () => {
  const f = fixture();
  const fact = {
    definitionId: `mcp.docs.${'a'.repeat(32)}`,
    definitionVersion: 'b'.repeat(64),
    status: 'failed' as const,
  };
  const render = (label?: string) =>
    act(async () =>
      f.root.render(
        <NativeToolMessage
          message={desktopToolMessage(
            { ...fact, ...(label ? { label } : {}) },
            'original-mcp',
            'ORIGINAL_MCP_ERROR 雪🙂',
          )}
        />,
      ),
    );
  try {
    await render();
    expect(f.host.textContent).toContain('MCP 工具');
    const summary = f.host.querySelector<HTMLButtonElement>('.tool-activity-summary')!;
    await act(async () => summary.click());
    const viewport = f.host.querySelector('.tool-detail-viewport');
    expect(f.host.textContent).toContain('ORIGINAL_MCP_ERROR 雪🙂');
    await render('MCP · Docs-Service · search_docs');
    expect(f.host.textContent).toContain('调用 MCP 工具 · Docs-Service');
    expect(f.host.textContent).not.toContain('search_docs');
    expect(f.host.textContent).not.toContain(fact.definitionId);
    expect(f.host.querySelector('.tool-activity-summary')).toBe(summary);
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('.tool-detail-viewport')).toBe(viewport);
    expect(f.host.textContent).toContain('ORIGINAL_MCP_ERROR 雪🙂');
  } finally {
    await f.close();
  }
});

test('the retained tool UI shows exact failures without exposing unverified Shell JSON; unknown versions remain literal and escaped', async () => {
  const f = fixture(),
    requests: NativeRequest[] = [];
  const values = [
    message('shell', '{"accepted":true,"shellId":"job 雪🙂"}'),
    message('failed', 'file_not_found'),
    message('future', '<img src="https://invalid.example/leak"> original unknown result'),
  ];
  const bridge = {
    request: async (request: NativeRequest) => {
      requests.push(request);
      return request.method === 'toolMessages.list' ? pageFor(request, 's') : null;
    },
  } as NativeBridge;
  const render = (messages = values) =>
    act(async () =>
      f.root.render(<Harness bridge={bridge} selected={selection()} messages={messages} />),
    );
  try {
    await render();
    const failed = [...f.host.querySelectorAll('.tool-activity')].find((node) =>
      node.textContent?.includes('missing.txt'),
    )!;
    expect(failed.querySelector('.tool-activity-summary')?.textContent).toContain(
      '已读取missing.txt',
    );
    expect(failed.querySelector('.tool-activity-summary')?.textContent).not.toContain('失败');
    expect(failed.querySelector('button.file-link')).toBeNull();
    expect(failed.querySelector('.tool-step-preview')).toBeNull();
    expect(f.host.textContent).not.toContain('file_not_found');
    const failedToggle = failed.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    expect(failedToggle.getAttribute('aria-expanded')).toBe('false');
    await act(async () => failedToggle.click());
    expect(failed.textContent).toContain('file_not_found');
    await act(async () => nextDesktopPresentation(f.dom));
    await act(async () => failedToggle.click());
    await act(async () => nextDesktopPresentation(f.dom));
    expect(failedToggle.getAttribute('aria-expanded')).toBe('false');
    expect(failedToggle.textContent).not.toContain('file_not_found');
    const shell = [...f.host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes('启动命令'),
    )!;
    expect(shell).toBeDefined();
    expect(f.host.textContent).not.toContain('已退出');
    await act(async () => shell.click());
    expect(f.host.querySelector('.shell-output')?.textContent).not.toContain(values[0]!.content);
    expect(f.host.querySelector('.shell-result')?.textContent).toBe('启动结果未提供');
    expect(f.host.querySelector('.shell-result-icon')).toBeNull();
    expect(f.host.textContent).not.toContain('已受理');
    const future = [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.querySelector('.tool-label')?.textContent === 'task',
    )!;
    await act(async () => future.click());
    expect(f.host.textContent).toContain('结果未知');
    expect(
      [...f.host.querySelectorAll('.tool-detail')].some(
        (entry) => entry.textContent === values[2]!.content,
      ),
    ).toBe(true);
    expect(f.host.querySelector('img')).toBeNull();
    await act(async () => shell.click());
    expect(
      [...f.host.querySelectorAll('.shell-output pre')].some((entry) =>
        entry.textContent?.includes(values[0]!.content),
      ),
    ).toBe(false);
    expect(requests.filter((request) => request.method === 'toolMessages.list')).toHaveLength(1);
    expect(
      requests.every((request) =>
        ['toolMessages.list', 'toolMessages.close'].includes(request.method),
      ),
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('retired directory receipts remain expandable with original results and no inferred root', async () => {
  const f = fixture();
  try {
    await act(async () =>
      f.root.render(
        <NativeToolMessage
          message={desktopToolMessage(
            {
              definitionId: 'files.list',
              definitionVersion: '1',
              status: 'succeeded',
            },
            'root-directory',
            '{"entries":[],"next":null}',
          )}
        />,
      ),
    );
    expect(f.host.textContent).toContain('files.list');
    expect(f.host.textContent).not.toContain('列出目录');
    expect(f.host.querySelector('.tool-step-target')).toBeNull();
    const toggle = f.host.querySelector<HTMLButtonElement>('button')!;
    await act(async () => toggle.click());
    expect(f.host.textContent).toContain('{"entries":[],"next":null}');
    expect(f.host.querySelector('.tool-activity-step.failed')).toBeNull();
  } finally {
    await f.close();
  }
});

test('all metadata batches are scope-bound, a late old-Session read cannot replace the later page, and changed original content is never shown with a stale status', async () => {
  const f = fixture(),
    requests: NativeRequest[] = [];
  let release!: (page: NativeToolMessagePage) => void,
    heldRequest: Extract<NativeRequest, { method: 'toolMessages.list' }> | undefined;
  const held = new Promise<NativeToolMessagePage>((resolve) => {
    release = resolve;
  });
  let hold = true;
  const bridge = {
    request: async (request: NativeRequest) => {
      requests.push(request);
      if (request.method !== 'toolMessages.list') return null;
      if (hold) {
        heldRequest = request;
        return held;
      }
      return pageFor(request, 'later');
    },
  } as NativeBridge;
  try {
    await act(async () =>
      f.root.render(
        <Harness
          bridge={bridge}
          selected={selection()}
          messages={[message('original', 'held old result')]}
        />,
      ),
    );
    expect(heldRequest).toBeDefined();
    hold = false;
    const values = Array.from({ length: 40 }, (_, index) =>
      message(`m${index}`, `later original ${index}`, 'later'),
    );
    await act(async () =>
      f.root.render(<Harness bridge={bridge} selected={selection('later', 3)} messages={values} />),
    );
    expect(
      requests
        .filter((request) => request.method === 'toolMessages.list')
        .map((request) => request.messageIds.length),
    ).toEqual([1, 32, 8]);
    expect(f.host.querySelectorAll('.tool-activity')).toHaveLength(40);
    expect(
      requests.some(
        (request) =>
          request.method === 'toolMessages.close' && request.readId === heldRequest!.readId,
      ),
    ).toBe(true);
    await act(async () => release(pageFor(heldRequest!, 's')));
    expect(f.host.textContent).not.toContain('held old result');
    expect(f.host.querySelectorAll('.tool-activity')).toHaveLength(40);
    hold = true;
    const changed = values.map((value, index) =>
      index === 0 ? { ...value, content: 'new unverified result' } : value,
    );
    await act(async () =>
      f.root.render(
        <Harness bridge={bridge} selected={selection('later', 3)} messages={changed} />,
      ),
    );
    expect(f.host.textContent).toContain('new unverified result');
    expect(f.host.querySelectorAll('.tool-activity')).toHaveLength(39);
  } finally {
    await f.close();
  }
});

test('live tool rows come only from current-Store active Run executions and remain distinct from Job completion or a stop request', async () => {
  const f = fixture();
  const execution: Execution = {
    id: 'live',
    originStoreId: 'store',
    sessionId: 's',
    runId: 'run',
    kind: 'tool',
    definitionId: 'shell.launch',
    definitionVersion: '1',
    status: 'running',
    result: null,
    resultRevision: '0',
    cancelRequestedAt: 1,
  };
  const selected: NativeSelection = {
    ...selection(),
    runs: [{ id: 'run', isActive: true }] as unknown as NativeSelection['runs'],
    executions: [
      execution,
      { ...execution, id: 'job', kind: 'job' },
      { ...execution, id: 'foreign', originStoreId: 'old' },
      { ...execution, id: 'other', sessionId: 'other' },
      { ...execution, id: 'old-run', runId: 'old' },
    ],
  };
  try {
    const live = liveToolMessages(selected, []);
    expect(live.map((entry) => entry.execution.id)).toEqual(['live']);
    await act(async () =>
      f.root.render(<NativeLiveToolMessage {...live[0]!} unavailable={false} />),
    );
    expect(f.host.textContent).toContain('已请求停止，等待执行结果。');
    expect(f.host.textContent).not.toContain('已停止');
    expect(f.host.querySelector('button')).toBeNull();
    await act(async () => f.root.render(<NativeLiveToolMessage {...live[0]!} unavailable />));
    expect(f.host.textContent).not.toContain('上次确认状态');
    expect(f.host.textContent).toContain('已请求停止，等待执行结果。');
    await act(async () =>
      f.root.render(
        <DesktopDiagnosticsProvider value>
          <NativeLiveToolMessage {...live[0]!} unavailable />
        </DesktopDiagnosticsProvider>,
      ),
    );
    expect(f.host.textContent).not.toContain('上次确认状态');
    expect(f.host.textContent).toContain('已请求停止，等待执行结果。');
    await act(async () =>
      f.root.render(
        <DesktopDiagnosticsProvider value>
          <NativeLiveToolMessage
            {...live[0]!}
            execution={{ ...live[0]!.execution, cancelRequestedAt: null }}
            unavailable
          />
        </DesktopDiagnosticsProvider>,
      ),
    );
    expect(f.host.textContent).toContain('上次确认状态');
    await act(async () =>
      f.root.render(
        <NativeLiveToolMessage
          {...live[0]!}
          message={{ ...live[0]!.message, executionUnconfirmed: true }}
          unavailable
        />,
      ),
    );
    expect(f.host.textContent).not.toContain('已请求停止，等待执行结果。');
    expect(
      liveToolMessages(selected, [{ ...message('result', 'recorded'), sourceIds: ['live'] }]),
    ).toEqual([]);
    expect(
      liveToolMessages(selected, [
        {
          ...message('foreign-result', 'old'),
          sourceIds: ['live'],
          originMessage: { storeId: 'old', sessionId: 's', runId: 'run', messageId: 'old' },
        },
      ]),
    ).toHaveLength(1);
    expect(
      liveToolMessages(
        {
          ...selected,
          runs: [{ id: 'run', isActive: false }] as unknown as NativeSelection['runs'],
        },
        [],
      ),
    ).toEqual([]);
  } finally {
    await f.close();
  }
});

const statusExecution = (definitionId: string, status: Execution['status']): Execution => ({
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
const statusSelection = (executions: Execution[]): NativeSelection => ({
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

test('retired discovery IDs use generic live and saved rows without hiding original results', async () => {
  const f = fixture();
  try {
    for (const [definitionId, definitionVersion, title] of [
      ['files.glob', '3', 'files.glob'],
      ['files.search', '5', 'files.search'],
      ['files.glob', '999', 'files.glob'],
      ['files.search', '999', 'files.search'],
    ] as const) {
      const execution = { ...statusExecution(definitionId, 'dispatching'), definitionVersion };
      const [live] = liveToolMessages(statusSelection([execution]), []);
      await act(async () =>
        f.root.render(<NativeLiveToolMessage {...live!} unavailable={false} />),
      );
      expect(f.host.textContent).toContain(title);
      expect(f.host.querySelector('.tool-step-target')).toBeNull();
      await act(async () =>
        f.root.render(
          <NativeToolMessage
            message={desktopToolMessage(
              { ...execution, status: 'succeeded' },
              execution.id,
              '原始工具结果',
            )}
          />,
        ),
      );
      expect(f.host.textContent).toContain(title);
      expect(f.host.querySelector('.tool-step-target')).toBeNull();
    }
  } finally {
    await f.close();
  }
});

for (const definitionId of ['files.read', 'files.edit', 'files.write', 'task.list']) {
  test(`actual Native ${definitionId} rows distinguish queued, executing and settled results`, async () => {
    const f = fixture();
    try {
      for (const status of ['planned', 'dispatching', 'succeeded'] as const) {
        const execution = statusExecution(definitionId, status);
        const [live] = liveToolMessages(statusSelection([execution]), []);
        expect(live).toBeDefined();
        // Exercise the live transcript row and the retained ToolActivity branches.
        await act(async () =>
          f.root.render(
            <>
              <section data-case="live">
                <NativeLiveToolMessage {...live!} unavailable={false} />
              </section>
              <section data-case="retained">
                <NativeToolMessage
                  message={desktopToolMessage(
                    execution,
                    execution.id,
                    status === 'succeeded' ? 'done' : '',
                  )}
                />
              </section>
            </>,
          ),
        );
        for (const section of f.host.querySelectorAll('[data-case]')) {
          const active = section.querySelector('[data-slot="trace-line"][data-status="running"]');
          expect(section.textContent).not.toMatch(/等待执行|执行中/);
          if (status === 'planned') {
            expect(active).toBeNull();
            expect(
              section.querySelector('[data-slot="trace-line"][data-status="pending"]'),
            ).not.toBeNull();
          } else if (status === 'dispatching') {
            expect(active).not.toBeNull();
          } else {
            expect(active).toBeNull();
            expect(
              section.querySelector('[data-slot="trace-line"][data-status="pending"]'),
            ).toBeNull();
          }
        }
        expect(f.host.querySelector('.tool-activity')?.classList.contains('is-running')).toBe(
          status === 'dispatching',
        );
      }
    } finally {
      await f.close();
    }
  });
}

test('a mixed Native exploration batch shows the dispatched read as active while its sibling remains queued', async () => {
  const f = fixture();
  try {
    const live = liveToolMessages(
      statusSelection([
        statusExecution('files.read', 'dispatching'),
        { ...statusExecution('files.read', 'planned'), id: 'queued-read' },
      ]),
      [],
    );
    await act(async () =>
      f.root.render(
        <ToolActivity
          messages={live.map((entry) => entry.message)}
          expanded
          onToggle={() => {}}
          renderChildren={() => null}
        />,
      ),
    );
    expect(f.host.querySelector('.tool-activity-summary')?.textContent).toContain('读取文件');
    expect(f.host.querySelector('.tool-activity-summary')?.textContent).toBe('读取文件');
    expect(f.host.querySelector('.tool-activity.is-running')).not.toBeNull();
    expect(f.host.querySelector('.tool-activity-step.running')?.getAttribute('aria-label')).toBe(
      '执行中',
    );
    expect(f.host.querySelector('.tool-activity-step.queued')?.getAttribute('aria-label')).toBe(
      '等待执行',
    );
    expect(f.host.textContent).not.toMatch(/等待执行|执行中/);
  } finally {
    await f.close();
  }
});

test('Native execution labels preserve automatic check, human approval and refusal precedence', async () => {
  const f = fixture();
  const check: NonNullable<Execution['authorization']>['check'] = {
    executionId: 'check',
    status: 'running',
    decision: 'unavailable',
    reason: 'check',
    requireApproval: false,
  };
  const human: NonNullable<Execution['authorization']>['human'] = {
    interactionId: 'approval',
    state: 'pending',
    revision: '1',
    acceptedDecisionRevision: null,
    accepted: false,
    decision: null,
  };
  try {
    const cases = [
      {
        status: 'planned' as const,
        authorization: { dispatched: false, check },
        label: '正在自动审批',
      },
      {
        status: 'planned' as const,
        authorization: { dispatched: false, human },
        label: '等待人工审批',
      },
      {
        status: 'failed' as const,
        authorization: {
          dispatched: false,
          human: { ...human, state: 'answered' as const, decision: 'deny' as const },
        },
        label: '人工审批已拒绝',
      },
    ];
    for (const item of cases) {
      const execution = {
        ...statusExecution('files.edit', item.status),
        authorization: item.authorization,
      };
      const [live] = liveToolMessages(statusSelection([execution]), []);
      await act(async () =>
        f.root.render(
          <>
            <NativeLiveToolMessage {...live!} unavailable={false} />
            <NativeToolMessage message={desktopToolMessage(execution, execution.id, '')} />
          </>,
        ),
      );
      if (item.status === 'failed') {
        const notices = [...f.host.querySelectorAll('.tool-approval')];
        expect(notices.map((notice) => notice.textContent)).toEqual([item.label, item.label]);
        expect(f.host.querySelector('[data-status="error"]')).toBeNull();
      } else {
        expect(f.host.querySelectorAll(`.tool-approval[aria-label="${item.label}"]`)).toHaveLength(
          2,
        );
        expect(f.host.textContent).not.toContain(item.label);
      }
      expect(f.host.textContent).not.toContain('等待执行');
      expect(f.host.textContent).not.toContain('执行中');
      if (item.status === 'failed') expect(f.host.textContent).not.toContain('未执行');
    }
  } finally {
    await f.close();
  }
});

test('verified freshness rejections stay neutral in the real Native grouped transcript while one dispatched failure remains visible', async () => {
  const f = fixture();
  const messages = new Map<string, Message>(),
    executions = new Map<string, Execution>();
  for (let index = 0; index < 5; index++) {
    const id = `read-${index}`,
      code =
        index < 2
          ? 'context_refresh_required'
          : index < 4
            ? 'capability_refresh_required'
            : 'file_not_found';
    messages.set(id, { ...message(id, code), runId: 'r', seq: String(index + 1) });
    executions.set(`e-${id}`, {
      id: `e-${id}`,
      originStoreId: 'store',
      sessionId: 's',
      runId: 'r',
      kind: 'tool',
      definitionId: 'files.read',
      definitionVersion: '4',
      status: 'failed',
      resultRevision: '1',
      cancelRequestedAt: null,
      authorization: { dispatched: index === 4 },
      result: {
        outcome: 'failed',
        content: code,
        details: { code, adapterAttempted: index === 4, dispatchCommitted: index === 4 },
      },
    });
  }
  const manager = new NativeToolMessages(
    {
      verifyConnection: async () => {},
      getExecution: async (id: string) => executions.get(id)!,
    } as unknown as AgentClient,
    () => ({
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      storeId: 'store',
      sessionId: 's',
      workspaceId: 'w',
    }),
    () => messages,
  );
  try {
    const facts = await manager.list({
      method: 'toolMessages.list',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'confirmed',
      messageIds: [...messages.keys()],
    });
    const transcript = desktopTranscript({
      messages: [...messages.values()],
      tools: facts.entries,
      storeId: 'store',
      sessionId: 's',
      runs: [
        {
          id: 'r',
          originStoreId: 'store',
          sessionId: 's',
          status: 'completed',
          isActive: false,
          createdAt: 1,
          finishedAt: 2,
          reason: null,
        },
      ],
    });
    expect(facts.entries.every((entry) => entry.status === 'failed')).toBe(true);
    expect(transcript.messages.filter((entry) => entry.status === 'not_executed')).toHaveLength(4);
    await act(async () =>
      f.root.render(
        <SessionPage
          workspaces={[]}
          sessionLabel="refresh"
          readingKey="s"
          loading={false}
          connected
          connectionLabel="local"
          actions={{}}
          messages={transcript.messages}
          renderToolActivity={(group, state) => (
            <ToolActivity {...state} messages={group} renderChildren={() => null} />
          )}
        />,
      ),
    );
    await act(async () => f.host.querySelector<HTMLButtonElement>('.agent-turn-summary')!.click());
    const group = f.host.querySelector<HTMLButtonElement>('.tool-activity-summary')!;
    expect(group.textContent).toContain('读取文件');
    expect(group.textContent).toBe('读取文件');
    await act(async () => group.click());
    const neutral = f.host.querySelectorAll<HTMLButtonElement>(
      '.tool-activity-steps > .tool-activity[aria-label*="此次未执行"] > button',
    );
    expect(neutral).toHaveLength(4);
    for (const row of neutral) {
      expect(row.textContent).not.toContain('此次未执行');
      expect(row.getAttribute('data-status')).toBeNull();
      await act(async () => row.click());
    }
    expect(
      f.host.querySelectorAll(
        '.tool-activity-steps > .tool-activity > button[data-status="error"]',
      ),
    ).toHaveLength(1);
    expect(f.host.textContent?.match(/上下文已更新，此次未执行/g)).toHaveLength(2);
    expect(f.host.textContent?.match(/工具信息已更新，此次未执行/g)).toHaveLength(2);
    expect(f.host.textContent).not.toContain('context_refresh_required');
    expect([...executions.values()].every((entry) => entry.status === 'failed')).toBe(true);
  } finally {
    manager.release();
    await f.close();
  }
});

test('MCP live metadata, original receipt and cold history keep one named row without leaking request input', async () => {
  const f = fixture(),
    requests: NativeRequest[] = [],
    retained = new NativeToolPresentation();
  const run = {
    id: 'run',
    originCommandId: 'start',
    originStoreId: 'store',
    sessionId: 's',
    isActive: true,
    status: 'running' as const,
    createdAt: 0,
    finishedAt: null,
    reason: null,
  };
  const execution: Execution = {
    id: 'e-mcp',
    originStoreId: 'store',
    sessionId: 's',
    runId: 'run',
    kind: 'tool',
    definitionId: `mcp.docs.${'a'.repeat(32)}`,
    definitionVersion: 'b'.repeat(64),
    status: 'running',
    toolCallId: 'call',
    toolInput: { token: 'DO_NOT_RENDER_ARGUMENT' },
    result: null,
    resultRevision: '0',
    cancelRequestedAt: null,
  };
  let selected = { ...selection(), runs: [run], executions: [execution] };
  let messages: Message[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  const label = 'MCP · Docs-Service · <img src=x onerror=alert(1)>';
  const bridge = {
    request: async (request: NativeRequest) => {
      requests.push(request);
      if (request.method !== 'toolMessages.list') return null;
      if (first) {
        first = false;
        await gate;
      }
      return {
        ...pageFor(request, 's'),
        entries: [
          {
            messageId: request.executionIds ? 'native-execution:e-mcp' : 'mcp',
            executionId: 'e-mcp',
            definitionId: execution.definitionId,
            definitionVersion: execution.definitionVersion,
            status: request.executionIds ? 'running' : 'succeeded',
            resultRevision: '1',
            label,
            ...(request.executionIds
              ? {
                  inputSource: {
                    storeId: 'store',
                    sessionId: 's',
                    runId: 'run',
                    toolCallId: 'call',
                  },
                }
              : {}),
          },
        ],
      } as NativeToolMessagePage;
    },
  } as NativeBridge;
  function LiveHarness() {
    const facts = useNativeToolMessages({
      bridge,
      generation: 1,
      selection: selected,
      historyEpoch: 0,
      messages,
      observationRevision: selected.viewGeneration,
    });
    const transcript = desktopTranscript({
      messages,
      runs: selected.runs,
      tools: facts.entries,
      executions: selected.executions,
      storeId: 'store',
      sessionId: 's',
    });
    const rows = retained.project(
      'mcp-scope',
      transcript.messages,
      facts.entries,
      liveToolMessages(selected, messages, false, facts.entries),
    );
    return (
      <>
        {rows
          .filter((row) => row.role === 'tool')
          .map((row) => (
            <NativeToolMessage key={row.presentationKey ?? row.id} message={row} />
          ))}
      </>
    );
  }
  const render = () => act(async () => f.root.render(<LiveHarness />));
  try {
    await render();
    expect(
      requests.some(
        (request) =>
          request.method === 'toolMessages.list' && request.executionIds?.[0] === 'e-mcp',
      ),
    ).toBe(true);
    expect(f.host.textContent).toContain('MCP 工具');
    expect(f.host.textContent).not.toContain('DO_NOT_RENDER_ARGUMENT');
    const summary = f.host.querySelector('.tool-activity-summary');
    const row = f.host.querySelector('.tool-activity');
    await act(async () => release());
    await render();
    expect(f.host.textContent).toContain('调用 MCP 工具 · Docs-Service');
    expect(f.host.textContent).not.toContain('<img src=x onerror=alert(1)>');
    expect(f.host.querySelector('img')).toBeNull();
    expect(f.host.querySelector('.tool-activity-summary') === summary).toBe(true);
    messages = [{ ...message('mcp', 'ORIGINAL_MCP_RESULT'), toolCallId: 'call' }];
    selected = {
      ...selected,
      viewGeneration: 2,
      executions: [{ ...execution, status: 'succeeded' }],
    };
    await render();
    expect(f.host.textContent).toContain('调用 MCP 工具 · Docs-Service');
    expect(f.host.textContent).not.toContain('<img src=x onerror=alert(1)>');
    expect(f.host.querySelector('.tool-activity') === row).toBe(true);
    expect(f.host.querySelectorAll('.tool-activity-summary').length).toBe(1);
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.tool-activity-summary')!.click(),
    );
    expect(f.host.textContent).toContain('ORIGINAL_MCP_RESULT');
    const viewport = f.host.querySelector('.tool-detail-viewport');
    selected = {
      ...selected,
      viewGeneration: 3,
      executions: [],
      runs: [{ ...run, isActive: false }],
    };
    await render();
    expect(f.host.textContent).toContain('调用 MCP 工具 · Docs-Service');
    expect(f.host.textContent).not.toContain('<img src=x onerror=alert(1)>');
    expect(f.host.querySelector('.tool-detail-viewport')).toBe(viewport);
    expect(f.host.textContent).not.toContain('DO_NOT_RENDER_ARGUMENT');
    // Fresh hook/cache, with only a saved receipt and no current live catalogue.
    await act(async () => f.root.render(<div />));
    await render();
    expect(f.host.textContent).toContain('调用 MCP 工具 · Docs-Service');
    expect(f.host.textContent).not.toContain('<img src=x onerror=alert(1)>');
    expect(f.host.querySelectorAll('.tool-activity-summary').length).toBe(1);
  } finally {
    release();
    await f.close();
  }
});

test('mixed Trace keeps first-seen search, Skill, MCP category order and both search details independently addressable', async () => {
  const f = fixture();
  const mk = (messageId: string, definitionId: string, target?: string): NativeToolMessageFact => ({
    messageId,
    executionId: `exec-${messageId}`,
    definitionId,
    definitionVersion: '1',
    status: 'succeeded',
    resultRevision: '1',
    target,
  });
  const facts = [
    mk('a', 'web.search', '查询 A'),
    mk('skill', 'skills.load', 'S'),
    mk('b', 'web.search', '查询 B'),
    mk('mcp-directory', 'mcp.tools.search'),
    mk('mcp', `mcp.provider.${'a'.repeat(32)}`),
  ];
  const models = facts.map((f) => ({ ...desktopToolMessage(f, f.messageId, ''), turnId: 'mixed' }));
  try {
    await act(async () =>
      f.root.render(
        <Conversation
          traceTurns
          selected
          connected
          loading={false}
          messages={models}
          saveReading={() => {}}
          turnActivity={{ turnId: 'mixed', status: 'completed' }}
          initialReading={{ top: 0, follow: false, expanded: { 'turn:mixed:complete': true } }}
          renderToolActivity={(group, controls) =>
            renderNativeToolGroup(group, controls, {
              tools: facts,
              retainedFact: () => undefined,
              liveTools: [],
              executionUnconfirmed: false,
              observationUnavailable: false,
              diagnostics: false,
              renderOriginal: () => null,
              hasDeferredText: () => false,
              renderSearch: (_m, id) => <span>sources:{id}</span>,
            })
          }
        />,
      ),
    );
    const group = f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
    expect(group.textContent).toBe('搜索了网页加载了技能调用了 MCP 工具');
    expect(f.host.textContent).not.toContain('sources:exec-');
    await act(async () => group.click());
    const find = (q: string) =>
      Array.from(
        f.host.querySelectorAll<HTMLButtonElement>(
          '.conversation-trace-steps button.tool-activity-summary',
        ),
      ).find((x) => x.textContent?.includes(q))!;
    expect(find('查询 A')).toBeDefined();
    expect(find('查询 B')).toBeDefined();
    expect(f.host.querySelector('.conversation-trace-steps')?.textContent).toContain(
      '搜索 MCP 工具',
    );
    await act(async () => find('查询 B').click());
    expect(f.host.textContent).toContain('sources:exec-b');
    expect(f.host.textContent).not.toContain('sources:exec-a');
    await act(async () => find('查询 A').click());
    expect(f.host.textContent).toContain('sources:exec-a');
    await act(async () => find('查询 B').click());
    expect(f.host.textContent).toContain('sources:exec-a');
    expect(f.host.textContent).not.toContain('sources:exec-b');
    expect(group.textContent).toBe('搜索了网页加载了技能调用了 MCP 工具');
  } finally {
    await f.close();
  }
});

test('single Native tools keep their own card, verified target and original result reader', async () => {
  const f = fixture();
  try {
    for (const [definitionId, definitionVersion, originalTitle] of [
      ['files.edit', '2', '修改'],
      ['task.events', '1', '等待 Agent 事件'],
      ['files.read', '4', '读取'],
    ] as const) {
      for (const verified of [false, true]) {
        for (const status of ['succeeded', 'running', 'failed'] as const) {
          const fact: NativeToolMessageFact = {
            messageId: 'single',
            executionId: 'execution',
            definitionId,
            definitionVersion,
            status,
            resultRevision: '1',
            target: definitionId.startsWith('files.') ? '已完成.txt' : undefined,
          };
          const model = {
            ...desktopToolMessage(fact, fact.messageId, 'Original result'),
            turnId: 'run',
          };
          await act(async () =>
            f.root.render(
              <Conversation
                key={`${definitionId}:${verified}:${status}`}
                traceTurns
                selected
                connected
                loading={false}
                messages={[model]}
                saveReading={() => {}}
                turnActivity={{
                  turnId: 'run',
                  status: status === 'running' ? 'running' : 'completed',
                }}
                initialReading={{
                  top: 0,
                  follow: false,
                  expanded: { 'turn:run:complete': true, 'activity:single': true },
                }}
                renderToolActivity={(group, controls) =>
                  renderNativeToolGroup(group, controls, {
                    tools: verified ? [fact] : [],
                    retainedFact: () => undefined,
                    liveTools: [],
                    executionUnconfirmed: false,
                    observationUnavailable: false,
                    diagnostics: false,
                    renderOriginal: () => <p key="original">Original result</p>,
                    hasDeferredText: () => true,
                  })
                }
              />,
            ),
          );
          const label = f.host.querySelector(
            '.conversation-trace article.tool-activity .tool-label',
          );
          const omitted =
            status === 'failed' || (status === 'succeeded' && definitionId === 'task.events');
          const expected =
            status === 'succeeded' && definitionId === 'files.edit'
              ? '编辑了文件'
              : status === 'succeeded' && definitionId === 'files.read'
                ? '读取了文件'
                : originalTitle;
          expect(label?.textContent).toBe(expected);
          expect(f.host.querySelector('.conversation-trace > button')?.textContent).toBe(
            omitted ? '工具执行' : undefined,
          );
          expect(!!f.host.querySelector('.conversation-trace-steps')).toBe(omitted);
          if (definitionId === 'files.read' && verified && status === 'succeeded')
            expect(f.host.querySelector('article.tool-activity button[aria-expanded]')).toBeNull();
          if (fact.target) expect(f.host.textContent).toContain(fact.target);
          if (!verified || definitionId === 'task.events')
            expect(f.host.textContent).toContain('Original result');
          if (status === 'failed')
            expect(f.host.querySelector('[data-status="error"]')).not.toBeNull();
        }
      }
    }
  } finally {
    await f.close();
  }
});

test('a single ordinary search keeps one stop notice until its execution settles', async () => {
  const f = fixture();
  const reads: string[] = [];
  try {
    for (const status of ['planned', 'running', 'succeeded'] as const) {
      const fact: NativeToolMessageFact = {
        definitionId: 'web.search',
        definitionVersion: '1',
        status,
        target: 'fixture',
        executionId: 'execution',
        messageId: 'search',
        resultRevision: '1',
        authorization:
          status === 'planned'
            ? {
                dispatched: false,
                human: {
                  interactionId: 'approval',
                  state: 'pending',
                  revision: '1',
                  acceptedDecisionRevision: null,
                  accepted: false,
                  decision: null,
                },
              }
            : { dispatched: true },
      };
      const model = {
        ...desktopToolMessage(fact, fact.messageId, ''),
        turnId: 'run',
        toolStopping: status === 'running',
      };
      await act(async () =>
        f.root.render(
          <Conversation
            traceTurns
            selected
            connected
            loading={false}
            messages={[model]}
            saveReading={() => {}}
            renderToolActivity={(group, controls) =>
              renderNativeToolGroup(group, controls, {
                tools: [fact],
                retainedFact: () => undefined,
                liveTools: [],
                executionUnconfirmed: false,
                observationUnavailable: false,
                diagnostics: false,
                renderOriginal: () => null,
                hasDeferredText: () => false,
                renderSearch: (_model, executionId) => {
                  reads.push(executionId);
                  return <p>Search evidence for {executionId}</p>;
                },
              })
            }
            turnActivity={{
              turnId: 'run',
              status: status === 'succeeded' ? 'completed' : 'running',
            }}
            initialReading={{ top: 0, follow: false, expanded: { 'turn:run:complete': true } }}
          />,
        ),
      );
      const notices = [...f.host.querySelectorAll('.conversation-turn-notice')].filter(
        (el) => el.textContent === '已请求停止，等待执行结果。',
      );
      expect(notices).toHaveLength(status === 'running' ? 1 : 0);
      expect(f.host.querySelector('.conversation-trace > button')).toBeNull();
      if (status === 'planned') {
        expect(f.host.querySelectorAll('.tool-approval[aria-label="等待人工审批"]')).toHaveLength(
          1,
        );
        expect(f.host.querySelector('article.tool-activity [data-status="running"]')).toBeNull();
        expect(reads).toEqual([]);
      }
      if (status === 'running') {
        expect(reads).toEqual([]);
        const card = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
        await act(async () => card.click());
        expect(f.host.textContent).toContain('Search evidence for execution');
        expect(new Set(reads)).toEqual(new Set(['execution']));
        expect(f.host.querySelectorAll('.conversation-turn-notice')).toHaveLength(1);
        await act(async () => card.click());
      }
    }
  } finally {
    await f.close();
  }
});
for (const [name, long, laterRows] of [
  ['short', false, 0],
  ['paged', true, 0],
  ['last retained (199 later records)', true, 199],
  ['evicted (200 later records)', true, 200],
] as const)
  test(`a warm background Shell reconciles its exact runless Job and preserves the ${name} launch row`, async () => {
    const f = fixture();
    const selected = selection();
    const run = {
      id: 'run',
      originStoreId: 'store',
      sessionId: 's',
      isActive: false,
      status: 'completed' as const,
      createdAt: 1,
      finishedAt: 2,
      reason: null,
    };
    const turnId = JSON.stringify(['native-run', 'store', 's', run.id]);
    const command = long ? `printf warm; ${' '.repeat(20000)}exit 7` : 'printf warm; exit 7';
    const ref = {
      extensionId: 'builtin.shell',
      key: 'warm-shell',
      sessionId: 's',
      originStoreId: 'store',
      executionId: 'warm-job',
      commandId: 'warm-job-command',
    };
    const details = { accepted: true, shellId: ref.key, shell_id: ref.key, ref };
    const receipt = { ...message('warm-launch', JSON.stringify(details)), toolCallId: 'warm-call' };
    const launch: Execution = {
      id: receipt.sourceIds![0]!,
      originStoreId: 'store',
      sessionId: 's',
      runId: 'run',
      kind: 'tool',
      definitionId: 'shell.execute',
      definitionVersion: '1',
      status: 'succeeded',
      toolCallId: receipt.toolCallId,
      toolInput: { command, background: true },
      result: { outcome: 'succeeded', content: receipt.content, details },
      resultRevision: '1',
      cancelRequestedAt: null,
    };
    const job: Execution = {
      id: ref.executionId,
      parentExecutionId: launch.id,
      originStoreId: 'store',
      sessionId: 's',
      runId: null,
      kind: 'job',
      definitionId: 'shell.command',
      definitionVersion: '1',
      status: 'running',
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
    };
    let fullJob = job;
    const reads: string[] = [];
    const requests: NativeRequest[] = [];
    const scope = {
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      storeId: 'store',
      sessionId: 's',
      workspaceId: 'w',
    };
    const manager = new NativeToolMessages(
      {
        verifyConnection: async () => {},
        getExecution: async (id: string) => {
          reads.push(id);
          if (id === launch.id) return launch;
          if (id === job.id) return fullJob;
          throw Error('unexpected_execution_read');
        },
      } as unknown as AgentClient,
      () => scope,
      () => new Map([[receipt.id, receipt]]),
    );
    const bridge = {
      request: async (request: NativeRequest) => {
        requests.push(request);
        if (request.method === 'toolMessages.list') return manager.list(request);
        if (request.method === 'toolMessages.close') manager.close(request.readId);
        return null;
      },
    } as NativeBridge;
    const later = Array.from(
      { length: laterRows },
      (_, index): Execution => ({
        ...launch,
        id: `later-${index}`,
        result: null,
      }),
    );
    function WarmShell({
      observed,
      revision,
      unavailable,
    }: {
      observed: Execution | undefined;
      revision: number;
      unavailable: boolean;
    }) {
      const executionView = observed ? [observed, ...later] : later;
      const facts = useNativeToolMessages({
        bridge,
        generation: 1,
        selection: unavailable ? { ...selected, viewLoading: true } : selected,
        historyEpoch: 0,
        messages: [receipt],
        observationRevision: revision,
        executions: executionView,
        finishedShellJobs: manager.shellJobCompletions(scope, String(revision)),
      });
      const transcript = desktopTranscript({
        messages: [receipt],
        runs: [run],
        tools: facts.entries,
        executions: executionView,
        storeId: 'store',
        sessionId: 's',
        traceTurns: true,
      });
      return (
        <Conversation
          traceTurns
          selected
          connected
          loading={false}
          messages={transcript.messages}
          turnActivity={transcript.turnActivity}
          saveReading={() => {}}
          initialReading={{
            top: 0,
            follow: false,
            expanded: { [`turn:${turnId}:complete`]: true },
          }}
          renderToolActivity={(group, controls) =>
            renderNativeToolGroup(group, controls, {
              tools: facts.entries,
              retainedFact: () => undefined,
              liveTools: [],
              executionUnconfirmed: false,
              observationUnavailable: false,
              diagnostics: false,
              renderOriginal: () => null,
            })
          }
        />
      );
    }
    const render = (observed: Execution | undefined, revision: number, unavailable = false) =>
      act(async () =>
        f.root.render(
          <WarmShell observed={observed} revision={revision} unavailable={unavailable} />,
        ),
      );
    const result = () => f.host.querySelector('.shell-result')?.textContent;
    try {
      await render(job, 1);
      const row = f.host.querySelector('article.shell-activity')!;
      const button = row.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
      const label = () => button.querySelector('.tool-label')?.textContent;
      expect(label()).toBe('已请求运行');
      await act(async () => {
        button.click();
        button.focus();
      });
      expect(result()).toBe('已受理');
      const output = row.querySelector('.shell-output');
      expect(output?.querySelector('.shell-command-text')?.textContent).toBe(command);
      const initialReads = [...reads];
      expect(initialReads.filter((id) => id === job.id)).toHaveLength(1);
      expect(initialReads.filter((id) => id === launch.id)).toHaveLength(long ? 3 : 1);

      fullJob = {
        ...job,
        status: 'failed',
        resultRevision: '1',
        result: { outcome: 'failed', content: 'Shell failed', details: { exitCode: 7 } },
      };
      const lightweight = { ...fullJob, result: null };
      await render({ ...lightweight, runId: 'other-run' }, 2);
      expect(result()).toBe('已受理');
      expect(reads).toEqual(initialReads);
      const bounded = laterRows === 200 ? undefined : lightweight;
      if (!bounded) {
        for (const wrong of [
          { generation: 2 },
          { storeId: 'other-store' },
          { sessionId: 'other-session' },
          { viewSelection: 3 },
          { historyEpoch: 1 },
        ])
          manager.observeShellJobFinished({ ...scope, ...wrong }, job.id, '3');
        manager.observeShellJobFinished(scope, 'unwatched-execution', '3');
        await render(undefined, 3);
        expect(manager.shellJobCompletions(scope, '3')).toEqual([]);
        expect(result()).toBe('已受理');
        expect(reads).toEqual(initialReads);
      }
      manager.observeShellJobFinished(scope, job.id, '4');
      expect(manager.shellJobCompletions(scope, '3')).toEqual([]);
      expect(manager.shellJobCompletions({ ...scope, historyEpoch: 1 }, '4')).toEqual([]);
      expect(manager.shellJobCompletions(scope, '4')).toEqual([[job.id, '4']]);
      if (!bounded) {
        await render(bounded, 4, true);
        expect(result()).toBe('已受理');
        expect(reads).toEqual(initialReads);
      }
      await render(bounded, 4);
      expect(result()).toBe('已执行 · 非零退出 · 退出码 7');
      expect(row.querySelector('.shell-result')?.getAttribute('role')).toBe('status');
      expect(f.host.querySelector('article.shell-activity')).toBe(row);
      expect(row.querySelector('.shell-output')).toBe(output);
      expect(output?.querySelector('.shell-command-text')?.textContent).toBe(command);
      expect(f.host.ownerDocument.activeElement).toBe(button);
      expect(label()).toBe('运行了命令');
      manager.observeShellJobFinished(scope, job.id, '4');
      await render(undefined, 5); // warm hint stays, recent projection no longer contains the Job
      expect(result()).toBe('已执行 · 非零退出 · 退出码 7');
      expect(requests.filter(({ method }) => method === 'toolMessages.list')).toHaveLength(
        long ? 4 : 2,
      );
      expect(reads).toEqual([...initialReads, launch.id, job.id]);
      expect(
        requests.every(({ method }) =>
          ['toolMessages.list', 'toolMessages.close'].includes(method),
        ),
      ).toBe(true);
    } finally {
      await f.close();
      manager.release();
    }
  });

test('reconciled unknown tool receipts require the original call and exact saved evidence', () => {
  const result = {
    code: 'recovery_outcome_unknown',
    evidenceSource: 'owner_lost',
    incomplete: false,
    reconciliationCommandId: 'original-reconciliation',
    content: 'The original file edit outcome could not be confirmed.',
  };
  const execution = {
    id: 'exec',
    sessionId: 's',
    runId: 'run',
    originStoreId: 'store',
    kind: 'tool',
    definitionId: 'files.edit',
    definitionVersion: '2',
    status: 'outcome_unknown',
    resultRevision: '1',
    cancelRequestedAt: null,
    toolCallId: 'call',
    result,
  } satisfies Execution;
  const normalized = { ...result, outcome: 'outcome_unknown' };
  const message = {
    id: 'receipt',
    seq: '1',
    sessionId: 's',
    runId: 'run',
    role: 'tool',
    status: 'complete',
    toolCallId: 'call',
    sourceIds: [execution.id],
    content: canonicalSerialize(normalized),
  } satisfies Message;
  const read = (message: Message, executionRecord: Execution = execution) =>
    nativeToolMessageFact({
      execution: executionRecord,
      message,
      messages: [message],
      sessionId: 's',
    });
  expect(read(message)).toMatchObject({ status: 'outcome_unknown', executionId: execution.id });
  expect(read({ ...message, toolCallId: 'other-call' })).toBeUndefined();
  expect(
    read({ ...message, content: canonicalSerialize({ ...normalized, outcome: 'succeeded' }) }),
  ).toBeUndefined();
  expect(
    read({ ...message, content: result.content }, { ...execution, result: normalized }),
  ).toMatchObject({ status: 'outcome_unknown', executionId: execution.id });
});

test('persisted same-file batch companions are neutral without masking real failures', async () => {
  const leaderId = 'approved-batch-leader';
  const input = { path: 'shared.ts', find: 'old', replace: 'new' };
  const fact = (
    id: string,
    status: 'failed' | 'outcome_unknown',
    body: string,
    details: Record<string, string>,
    authorization?: Execution['authorization'],
  ) => {
    const message = {
      id,
      seq: '1',
      sessionId: 's',
      runId: 'run',
      role: 'tool',
      status: 'complete',
      toolCallId: id,
      sourceIds: [id],
      content: body,
    } satisfies Message;
    const record = {
      id,
      sessionId: 's',
      runId: 'run',
      originStoreId: 'store',
      kind: 'tool',
      definitionId: 'files.edit',
      definitionVersion: '2',
      status,
      resultRevision: '1',
      rootWorkCommandId: 'work',
      rootWorkSeq: '2',
      cancelRequestedAt: null,
      toolCallId: id,
      toolInput: input,
      result: { outcome: status, content: body, details },
      ...(authorization ? { authorization } : {}),
    } satisfies Execution;
    const projected = nativeToolMessageFact({
      execution: record,
      message,
      messages: [message],
      sessionId: 's',
    });
    expect(projected).toBeDefined();
    return desktopToolMessage(projected!, message.id, message.content);
  };
  const denial = {
    kind: 'file_edit_batch@1',
    leaderExecutionId: leaderId,
    digest: 'a'.repeat(64),
    code: 'approval_denied',
  };
  const companion = fact('companion', 'failed', 'Original companion receipt', denial);
  expect(companion).toMatchObject({ status: 'not_executed', settled: true, text: '' });
  expect(companion.approval).toBeUndefined();
  const wrong = fact(
    'other',
    'failed',
    'Approval for the file edit batch was denied. This edit was not applied.',
    {},
  );
  expect(wrong.status).toBe('failed');
  expect(fact('unknown', 'outcome_unknown', 'Unknown effect', denial).status).toBe('unknown');
  expect(
    fact('conflict', 'failed', 'Conflict', { ...denial, code: 'file_baseline_conflict' }).status,
  ).toBe('failed');

  const leader = fact(
    leaderId,
    'failed',
    'approval_denied',
    { code: 'approval_denied' },
    {
      dispatched: false,
      human: {
        interactionId: 'batch-card',
        state: 'answered',
        revision: '1',
        acceptedDecisionRevision: null,
        accepted: false,
        decision: 'deny',
      },
    },
  );
  const f = fixture();
  try {
    await act(async () =>
      f.root.render(
        <>
          {[leader, companion].map((row) => (
            <ToolActivity
              key={row.id}
              messages={[row]}
              onToggle={() => {}}
              renderChildren={() => null}
              expanded
              inTrace
              directTraceDetails
            />
          ))}
        </>,
      ),
    );
    expect([...f.host.querySelectorAll('.tool-approval')].map((node) => node.textContent)).toEqual([
      '人工审批已拒绝',
    ]);
    expect(f.host.querySelector('[data-status="error"], [aria-label="工具异常详情"]')).toBeNull();
    expect(f.host.textContent).not.toMatch(/未执行|Original companion receipt/);
  } finally {
    await f.close();
  }
});

const mcpLoginDefinitionId = `mcp.server.${'a'.repeat(32)}`;

async function mcpLoginToolReceipt(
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

test('a single MCP tool row shows auth progress and does not claim the original call succeeded', async () => {
  const f = fixture();
  try {
    const base = desktopToolMessage(
      {
        definitionId: mcpLoginDefinitionId,
        definitionVersion: 'v',
        status: 'running',
        target: undefined,
      },
      'mcp',
      '',
    );
    for (const [state, text] of [
      ['required', '等待登录'],
      ['preparing', '准备登录'],
      ['approval', '等待授权审批'],
      ['authorizing', '正在授权'],
    ] as const) {
      await act(async () =>
        f.root.render(<NativeToolMessage message={{ ...base, mcpLogin: state }} />),
      );
      expect(f.host.textContent).toContain(text);
      expect(f.host.querySelector('.conversation-trace-trigger')).toBeNull();
    }

    const result = await mcpLoginToolReceipt('login', 'succeeded', true);
    await act(async () => f.root.render(<NativeToolMessage message={result} />));
    expect(f.host.textContent).toContain('已登录 · 工具未执行');
    expect(f.host.textContent).not.toContain('等待登录');
    expect(f.host.textContent).not.toContain('provider_auth_required');
    expect(f.host.querySelector('[data-status="error"]')).toBeNull();
    expect(result.status).toBe('failed');
    await act(async () =>
      f.root.render(
        <NativeToolMessage
          message={{ ...result, mcpLogin: 'failed', mcpLoginFailure: '授权超时' }}
        />,
      ),
    );
    expect(f.host.textContent).toContain('登录失败 · 授权超时');
    expect(f.host.textContent).not.toContain('provider_auth_required');
    expect(f.host.querySelector('[data-status="error"]')).toBeNull();
    const skipped = await mcpLoginToolReceipt('later', 'succeeded', true);
    await act(async () => f.root.render(<NativeToolMessage message={skipped} />));
    expect(f.host.textContent).toContain('未登录 · 工具未执行');
  } finally {
    await f.close();
  }
});

test.each([
  ['successful login', 'login', 'succeeded', '已登录', 'MCP 登录成功', 'completed'],
  ['skipped login', 'later', 'succeeded', '未登录', 'MCP 登录已跳过', 'completed'],
  [
    'unknown login',
    'login',
    'outcome_unknown',
    '授权结果待确认',
    'MCP 登录结果待确认',
    'completed',
  ],
  ['parallel approval', 'login', 'succeeded', '已登录', '等待审批', 'waiting'],
] as const)('an unknown MCP call keeps its outcome with %s', async (_scenario, choice, loginStatus, loginLabel, traceLabel, turnStatus) => {
  const f = fixture();
  try {
    const result = await mcpLoginToolReceipt(choice, loginStatus);
    expect(result.status).toBe('unknown');
    const unknownCall = '原调用结果待确认';
    const rowLabel = `${loginLabel} · ${unknownCall}`;
    await act(async () => f.root.render(<NativeToolMessage message={result} />));
    const singleRow = f.host.textContent;

    const messages = [{ ...result, turnId: 'mcp-auth' }];
    if (turnStatus === 'waiting') {
      const sibling = desktopToolMessage(
        {
          definitionId: 'files.read',
          definitionVersion: '1',
          status: 'planned',
          target: 'example.txt',
          authorization: {
            dispatched: false,
            human: {
              interactionId: 'approval',
              state: 'pending',
              revision: '1',
              acceptedDecisionRevision: null,
              accepted: false,
              decision: null,
            },
          },
        },
        'awaiting',
        '',
      );
      messages.push({ ...sibling, turnId: 'mcp-auth' });
    }
    await act(async () =>
      f.root.render(
        <Conversation
          traceTurns
          selected
          connected
          loading={false}
          messages={messages}
          saveReading={() => {}}
          turnActivity={{ turnId: 'mcp-auth', status: turnStatus }}
          initialReading={{ top: 0, follow: false, expanded: { 'turn:mcp-auth:complete': true } }}
          renderToolActivity={(group, controls) =>
            renderNativeToolGroup(group, controls, {
              tools: [],
              retainedFact: () => undefined,
              liveTools: [],
              executionUnconfirmed: false,
              observationUnavailable: false,
              diagnostics: false,
              renderOriginal: () => null,
            })
          }
        />,
      ),
    );
    const trace = f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
    expect(trace.getAttribute('aria-expanded')).toBe('false');
    expect(trace.textContent).toBe(`${traceLabel} · ${unknownCall}`);
    await act(async () => trace.click());
    expect(trace.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('.conversation-trace-steps')?.textContent).toContain(rowLabel);
    expect(f.host.textContent).not.toContain('工具未执行');
    expect(singleRow).toContain(rowLabel);
    expect(singleRow).not.toContain('工具未执行');
  } finally {
    await f.close();
  }
});

test('MCP discovery rows and successful text output stay in their own tool cards', async () => {
  const f = fixture();
  try {
    const search = desktopToolMessage(
      {
        definitionId: 'mcp.tools.search',
        definitionVersion: '1',
        status: 'succeeded',
        target: 'example',
        mcpSearch: {
          items: [
            { name: 'lookup', server: 'Test Server', description: 'Find example entries' },
            { name: 'read_entry', server: 'Test Server' },
          ],
          incomplete: false,
        },
      },
      'search',
      '{"definitionId":"hidden","inputSchema":{}}',
    );
    const result = desktopToolMessage(
      {
        definitionId: `mcp.server.${'a'.repeat(32)}`,
        definitionVersion: 'v',
        status: 'succeeded',
        target: undefined,
      },
      'result',
      '[{"type":"text","text":"owned-callback-result-911"}]',
    );
    await act(async () =>
      f.root.render(
        <>
          {[search, result].map((message) => (
            <ToolActivity
              key={message.id}
              messages={[message]}
              expanded
              onToggle={() => {}}
              renderChildren={() => null}
            />
          ))}
        </>,
      ),
    );
    const rows = [...f.host.querySelectorAll('[aria-label="MCP 工具搜索结果"] > li')];
    expect(rows.map((row) => row.textContent)).toEqual([
      'lookup · Test ServerFind example entries',
      'read_entry · Test Server',
    ]);
    expect(f.host.querySelector('pre.tool-detail')?.textContent).toBe('owned-callback-result-911');
    expect(f.host.textContent).not.toMatch(/inputSchema|definitionId|本次调用未重试/);
  } finally {
    await f.close();
  }
});

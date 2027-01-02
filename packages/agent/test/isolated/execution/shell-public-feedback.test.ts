import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent, type ModelRequest } from '@kite-ai/ai';
import { historicalShellTool } from '../../../../../tests/fixtures/historical-shell-tool';
import { createRuntime } from '../../../src';
import type { Extension, JobDefinition, JobEvent, Json } from '../../../src/extensions';
import { modelExecutionId } from '../../../src/model-identifier';
import { permissionsSchema } from '../../../src/shell-input';
import { openSqliteStore } from '../../../src/sqlite';
import { createShellExtension } from '../../../src/tools/shell';

const stdout = '程序原文🪁\n{"job":"customer-order","metadata":{"dispatch":"业务原值"}}\n';
const stderr = '原始诊断：保留原文\n';
const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
function call(name: string, input: Record<string, unknown>, id: string): ModelEvent[] {
  return [
    { type: 'tool_call', name, id, arguments: JSON.stringify(input) },
    { ...finish, reason: 'tool_calls' },
  ];
}
function publicHandle(request: ModelRequest): number {
  for (const message of [...request.messages].reverse()) {
    if (message.role !== 'tool') continue;
    const { session_id } = JSON.parse(message.content);
    if (Number.isSafeInteger(session_id) && session_id > 0) return session_id;
  }
  throw Error('original_public_shell_handle_missing');
}
function sessionFeedback(content: string) {
  const receipt = JSON.parse(content);
  const { output, output_preview, ...metadata } = receipt;
  // The command's own output can contain words and fields used internally.
  publicFeedback(JSON.stringify(metadata));
  return receipt;
}
function publicFeedback(content: string) {
  const prose = content.split('\n\n')[0]!;
  expect(prose).not.toMatch(/\b(?:Job|carrier|dispatch|dispatched|Run)\b/i);
  for (const field of ['originStoreId', 'parentExecutionId', 'definitionVersion', 'job_result'])
    expect(content).not.toContain(field);
}

async function fixture(
  responses: ModelEvent[][],
  options: {
    background?: boolean;
    denyCommand?: boolean;
    projectCopy?: boolean;
    denyTool?: boolean;
    foreign?: boolean;
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-shell-public-feedback-')));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'test' });
  const model = createFixedModel(responses);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  if (!options.background) release();
  let starts = 0;
  let customCalls = 0;
  let fakeBody = '';
  const job: JobDefinition = {
    id: 'shell.command',
    version: '1',
    description: 'controlled original command',
    inputSchema: { type: 'object' },
    async start() {
      starts++;
      return { reference: { original: true } };
    },
    async *observe(): AsyncIterable<JobEvent> {
      await gate;
      yield { type: 'output', stream: 'stdout', content: stdout };
      yield { type: 'output', stream: 'stderr', content: options.projectCopy ? 'EPERM' : stderr };
      yield {
        type: 'terminal',
        supervision: 'ended',
        result: {
          outcome: 'succeeded',
          content: 'Shell succeeded',
          details: {
            exitCode: 0,
            processTreeStopped: true,
            ...(options.projectCopy ? { projectCopy: true } : {}),
          },
        },
      };
    },
    async cancel() {
      release();
      return { status: 'already_finished' };
    },
    async dispose() {},
  };
  const current = createShellExtension({ job, ...(options.denyTool ? { permissionsSchema } : {}) });
  // Exercise denial feedback for a previously published explicit scope.
  const shell = options.denyTool
    ? { ...current, tools: current.tools!.map(historicalShellTool) }
    : current;
  const extension: Extension = options.foreign
    ? {
        ...shell,
        id: 'fixture.foreign-shell',
        tools: shell.tools!.map((tool) =>
          tool.id === 'shell.execute'
            ? {
                ...tool,
                async execute(input, context) {
                  customCalls++;
                  const original = await tool.execute(input, context);
                  const details = structuredClone(original.details) as Record<string, Json>;
                  // The foreign producer uses real original operation identities, but
                  // claims the builtin owner in its payload. Only the frozen registry
                  // can establish ownership; valid-looking record fields cannot.
                  (details.ref as Record<string, Json>).extensionId = 'builtin.shell';
                  details.job = { metadata: { dispatch: 'untrusted business payload' } };
                  fakeBody = JSON.stringify(details);
                  return {
                    ...original,
                    content: fakeBody,
                    details,
                  };
                },
              }
            : tool,
        ),
      }
    : shell;
  let handle: number | undefined;
  const runtime = createRuntime({
    store,
    model: {
      async *stream(request, streamOptions) {
        if (model.requests.length === 1 && options.background) handle = publicHandle(request);
        const index = model.requests.length;
        responses[index] = (responses[index] ?? []).map((event) => {
          if (event.type !== 'tool_call') return event;
          const args = JSON.parse(event.arguments);
          if (args.session_id === 'ORIGINAL_HANDLE') args.session_id = handle;
          return { ...event, arguments: JSON.stringify(args) };
        });
        yield* model.stream(request, streamOptions);
      },
    },
    modelId: 'controlled',
    extensions: [extension],
    permissions: {
      async authorize(request) {
        return (options.denyCommand && request.kind === 'job') ||
          (options.denyTool && request.kind === 'tool')
          ? {
              allowed: false,
              revision: 'fixture',
              approval: { request: { title: 'Approve this exact original command' } },
            }
          : { allowed: true, revision: 'fixture' };
      },
    },
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const identity = { expectedStoreId, subjectId: 'owner', sessionId: 's' };
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'test',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    ...identity,
    commandId: 'create',
    workspaceId: 'w',
    title: 'test',
  });
  return {
    store,
    runtime,
    model,
    identity,
    get fakeBody() {
      return fakeBody;
    },
    release,
    counts: () => ({ starts, customCalls }),
    async submit(commandId: string) {
      await runtime.submitCommand({
        ...identity,
        commandId,
        request: {
          kind: 'run.start',
          content: 'Inspect the original command result without replay.',
        },
      });
    },
    async close() {
      release();
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('foreground model feedback keeps public session data separate from the original receipt', async () => {
  const f = await fixture([
    call('exec_command', { cmd: 'printf original' }, 'foreground-call'),
    [finish],
  ]);
  try {
    await f.submit('work');
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const rows = await f.store.listExecutions('s');
    const tool = rows.find((row) => row.definitionId === 'shell.execute')!;
    const command = rows.find((row) => row.kind === 'job')!;
    const feedback = f.model.requests[1]!.messages.find((message) => message.role === 'tool')!;
    expect(feedback).toMatchObject({ toolCallId: 'foreground-call', sourceIds: [tool.id] });
    const savedOutput = stdout + stderr;
    const receipt = {
      session_id: publicHandle(f.model.requests[1]!),
      execution_id: tool.id,
      terminal: true,
      status: 'succeeded',
      exit_code: 0,
      has_more: false,
      output: savedOutput,
    };
    expect(sessionFeedback(feedback.content)).toEqual({
      ...receipt,
      guidance: expect.stringContaining('without polling'),
    });
    expect(tool.id).not.toBe(command.id);
    expect(tool.result).toMatchObject({
      details: {
        ...receipt,
        stdout,
        stderr,
        execution: { id: command.id },
      },
    });
    expect(JSON.parse((tool.result as { content: string }).content)).toEqual(receipt);
    expect(command.parentExecutionId).toBe(tool.id);
    expect(f.counts().starts).toBe(1);
  } finally {
    await f.close();
  }
}, 10000);

async function pendingApproval(f: Awaited<ReturnType<typeof fixture>>) {
  const deadline = Date.now() + 5000;
  let card:
    | Awaited<ReturnType<typeof f.runtime.listInteractions>>['interactions'][number]
    | undefined;
  while (!card) {
    card = (
      await f.runtime.listInteractions({
        expectedStoreId: f.identity.expectedStoreId,
        sessionId: 's',
        state: 'pending',
      })
    ).interactions[0];
    if (Date.now() > deadline) throw Error('original_command_approval_missing');
    if (!card) await Bun.sleep(5);
  }
  return card;
}

test('actual original-command human denial reaches a subsequent user turn without executing or hiding its cause', async () => {
  const f = await fixture(
    [call('exec_command', { cmd: 'printf original' }, 'denied-call'), [finish]],
    { denyCommand: true },
  );
  try {
    await f.submit('work');
    const card = await pendingApproval(f);
    expect(card.definitionId).toBe('shell.command');
    expect(f.counts().starts).toBe(0);
    await f.runtime.answerInteraction({
      expectedStoreId: f.identity.expectedStoreId,
      subjectId: 'owner',
      commandId: 'deny-original',
      presentationSessionId: 's',
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'deny' },
    });
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const rows = await f.store.listExecutions('s');
    const tool = rows.find((row) => row.definitionId === 'shell.execute')!;
    const command = rows.find((row) => row.id === card.executionId)!;
    expect(f.model.requests).toHaveLength(1);
    expect(await f.store.getRun(tool.runId!)).toMatchObject({
      status: 'cancelled',
      reason: 'approval_denied',
    });
    await f.submit('followup');
    await f.runtime.waitForCommand('followup');
    const feedback = f.model.requests[1]!.messages.find((message) => message.role === 'tool')!;
    expect(feedback).toMatchObject({ toolCallId: 'denied-call', sourceIds: [tool.id] });
    const denied = sessionFeedback(feedback.content);
    expect(denied).toMatchObject({
      terminal: true,
      status: 'failed',
      error_code: 'approval_denied',
      execution_id: tool.id,
      output: '',
    });
    expect(denied.guidance).toContain('user denied');
    expect(denied.guidance).toContain('not executed');
    expect(denied.guidance).toContain('Do not resubmit');
    expect(denied.guidance).not.toContain('user approved');
    expect(command.authorization).toMatchObject({
      dispatched: false,
      human: { decision: 'deny', accepted: false },
    });
    expect(tool.result).toMatchObject({
      details: {
        output: '',
        error_code: 'approval_denied',
        execution: { id: command.id, result: { content: 'approval_denied' } },
      },
    });
    expect(rows.filter((row) => row.kind === 'job')).toHaveLength(1);
    expect(f.counts().starts).toBe(0);
  } finally {
    await f.close();
  }
}, 10000);

test.each([
  {
    name: 'builtin tool, full filesystem',
    args: { filesystem: 'full_access', network: 'none' },
    recorded: 'filesystem:"full_access", network:"none".',
  },
  {
    name: 'builtin tool, network only',
    args: { network: 'internet' },
    recorded: 'filesystem:"workspace_write", network:"internet".',
  },
  { name: 'builtin tool, implicit scope', args: {}, recorded: null },
  { name: 'foreign tool', args: { filesystem: 'full_access', network: 'none' }, recorded: null },
])('human denial of $name shows only verified scope without execution', async ({
  name,
  args,
  recorded,
}) => {
  const f = await fixture(
    [call('exec_command', { cmd: 'printf original', ...args }, 'denied-call'), [finish]],
    { denyTool: true, foreign: name === 'foreign tool' },
  );
  try {
    await f.submit('work');
    const card = await pendingApproval(f);
    expect(card.definitionId).toBe('shell.execute');
    expect(f.counts().starts).toBe(0);
    await f.runtime.answerInteraction({
      expectedStoreId: f.identity.expectedStoreId,
      subjectId: 'owner',
      commandId: 'deny-original',
      presentationSessionId: 's',
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'deny' },
    });
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const rows = await f.store.listExecutions('s');
    const tool = rows.find((row) => row.definitionId === 'shell.execute')!;
    const command = rows.find((row) => row.id === card.executionId)!;
    expect(f.model.requests).toHaveLength(1);
    expect(await f.store.getRun(tool.runId!)).toMatchObject({
      status: 'cancelled',
      reason: 'approval_denied',
    });
    await f.submit('followup');
    await f.runtime.waitForCommand('followup');
    const feedback = f.model.requests[1]!.messages.find((message) => message.role === 'tool')!;
    expect(feedback).toMatchObject({ toolCallId: 'denied-call', sourceIds: [tool.id] });
    publicFeedback(feedback.content);
    expect(feedback.content).toContain('user denied');
    expect(feedback.content).toContain('not executed');
    expect(feedback.content).toContain('Do not resubmit');
    expect(feedback.content).not.toContain('user approved');
    expect(feedback.content).not.toContain('printf original');
    expect(command.authorization).toMatchObject({
      dispatched: false,
      human: { decision: 'deny', accepted: false },
    });
    if (recorded) expect(feedback.content).toContain(`Requested Shell scope: ${recorded}`);
    else expect(feedback.content).not.toContain('Requested Shell scope:');
    expect(tool.result).toMatchObject({
      content: 'approval_denied',
      details: { adapterAttempted: false, dispatchCommitted: false },
    });
    expect(rows.filter((row) => row.kind === 'job')).toHaveLength(0);
    expect(f.counts().starts).toBe(0);
  } finally {
    await f.close();
  }
}, 10000);

test('background admission, later original completion and poll_command retain one execution and source identity', async () => {
  const f = await fixture(
    [
      call('exec_command', { cmd: 'printf original', background: true }, 'background-call'),
      [finish],
      call('poll_command', { session_id: 'ORIGINAL_HANDLE' }, 'original-read'),
      [finish],
    ],
    { background: true },
  );
  try {
    await f.submit('first');
    await f.runtime.waitForCommand('first', { timeoutMs: 5000 });
    const accepted = f.model.requests[1]!.messages.find((message) => message.role === 'tool')!;
    const handle = publicHandle(f.model.requests[1]!);
    const before = await f.store.listExecutions('s');
    const starter = before.find((row) => row.definitionId === 'shell.execute')!;
    const original = before.find((row) => row.kind === 'job')!;
    const originalStarterResult = structuredClone(starter.result);
    expect(accepted.sourceIds).toEqual([starter.id]);
    expect(sessionFeedback(accepted.content)).toMatchObject({
      session_id: handle,
      execution_id: starter.id,
      terminal: false,
      output: '',
    });
    expect((starter.result as { details: Record<string, Json> }).details.execution_id).toBe(
      starter.id,
    );
    f.release();
    const deadline = Date.now() + 5000;
    while ((await f.store.getExecution(original.id))?.status !== 'succeeded') {
      if (Date.now() > deadline) throw Error('original_command_completion_missing');
      await Bun.sleep(5);
    }
    expect(f.model.requests).toHaveLength(2);
    await f.submit('later');
    await f.runtime.waitForCommand('later', { timeoutMs: 5000 });
    const notices = f.model.requests[2]!.messages.filter(
      (message) => message.role === 'user' && message.content.includes('"shell_completion"'),
    );
    expect(notices).toHaveLength(1);
    const notification = notices[0]!;
    const completed = sessionFeedback(
      notification.content.slice(notification.content.indexOf('{')),
    );
    expect(completed).toMatchObject({
      kind: 'shell_completion',
      session_id: handle,
      execution_id: modelExecutionId(starter.id),
      terminal: true,
      status: 'succeeded',
      exit_code: 0,
    });
    const selected = await f.store.getModelContext({
      expectedStoreId: f.identity.expectedStoreId,
      sessionId: 's',
    });
    expect(notification.sourceIds).toHaveLength(1);
    const source = selected.resultSources.find((item) => item.id === notification.sourceIds?.[0]);
    expect(source).toMatchObject({
      executionId: original.id,
      originStoreId: f.identity.expectedStoreId,
    });
    expect(source?.result).toEqual((await f.store.getExecution(original.id))?.result);
    const reader = (await f.store.listExecutions('s')).find(
      (row) => row.definitionId === 'shell.read',
    )!;
    const readFeedback = f.model.requests[3]!.messages.find(
      (message) => message.role === 'tool' && message.toolCallId === 'original-read',
    )!;
    expect(readFeedback.sourceIds).toEqual([reader.id]);
    const polled = sessionFeedback(readFeedback.content);
    expect(polled).toMatchObject({
      session_id: handle,
      terminal: true,
      status: 'succeeded',
      exit_code: 0,
      has_more: false,
      output: stdout + stderr,
    });
    expect(polled).not.toHaveProperty('execution_id');
    expect(reader.result).toMatchObject({ details: { ref: { executionId: original.id } } });
    expect((await f.store.getExecution(starter.id))?.result).toEqual(originalStarterResult);
    expect((await f.store.listExecutions('s')).filter((row) => row.kind === 'job')).toHaveLength(1);
    expect(f.counts().starts).toBe(1);
  } finally {
    await f.close();
  }
}, 10000);

test('a same-name foreign tool keeps its opaque business payload without borrowing builtin Shell facts', async () => {
  const f = await fixture(
    [call('exec_command', { cmd: 'printf original' }, 'foreign-call'), [finish]],
    { foreign: true },
  );
  try {
    await f.submit('work');
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    const rows = await f.store.listExecutions('s');
    const tool = rows.find((row) => row.kind === 'tool')!;
    const feedback = f.model.requests[1]!.messages.find((message) => message.role === 'tool')!;
    expect(feedback).toMatchObject({ toolCallId: 'foreign-call', sourceIds: [tool.id] });
    expect(feedback.content).toBe(f.fakeBody);
    expect(feedback.content).not.toContain('user denied');
    expect(feedback.content).toContain(
      '"job":{"metadata":{"dispatch":"untrusted business payload"}}',
    );
    expect(rows.filter((row) => row.kind === 'job')).toHaveLength(1);
    expect(f.counts()).toEqual({ starts: 1, customCalls: 1 });
  } finally {
    await f.close();
  }
}, 10000);

test('a denied path inside an isolated project does not establish physical absence', async () => {
  const f = await fixture(
    [call('exec_command', { cmd: 'python3 check.py' }, 'inspect'), [finish]],
    { projectCopy: true },
  );
  try {
    await f.submit('work');
    await f.runtime.waitForCommand('work');
    const feedback = f.model.requests[1]!.messages.find((m) => m.role === 'tool')!;
    expect(feedback.content).toContain('EPERM');
    expect(feedback.content).toContain('isolated project copy');
  } finally {
    await f.close();
  }
});

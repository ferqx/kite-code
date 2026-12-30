import { expect, test } from 'bun:test';
import { type AgentClient, ClientError, type Command, type Run } from '@kite-ai/client';
import { DesktopInput, type InputSubmission } from '../src/input';

test('intent-only transport response loss preserves precise cancellation scopes across inputs', async () => {
  let sends = 0,
    cancelSends = 0;
  const commands = new Map<string, Command>();
  const command = (
    sessionId: string,
    input: { commandId: string; kind: string; expectedStoreId: string },
  ): Command => ({
    id: input.commandId,
    sessionId,
    kind: input.kind,
    originStoreId: input.expectedStoreId,
    status: 'accepted',
    receipt: null,
    cancelRequestedAt: null,
  });
  const client = {
    serverInfo: {},
    async startRun(
      sessionId: string,
      input: { commandId: string; kind: string; expectedStoreId: string },
    ) {
      sends++;
      commands.set(input.commandId, command(sessionId, input));
      throw new Error('lost');
    },
    async cancelCommand(
      sessionId: string,
      input: { commandId: string; kind: string; expectedStoreId: string },
    ) {
      cancelSends++;
      const value = command(sessionId, input);
      commands.set(input.commandId, value);
      return value;
    },
    async getCommand(id: string) {
      return commands.get(id)!;
    },
  } as unknown as AgentClient;
  const input = new DesktopInput({ admittedClient: client });
  const work = {
    kind: 'run.start' as const,
    expectedStoreId: 'original',
    commandId: 'work',
    content: 'task',
  };
  expect((await input.start('a', work)).phase).toBe('unknown');
  expect((await input.start('a', work)).phase).toBe('unknown');
  expect(sends).toBe(1);
  expect((await input.start('b', { ...work, commandId: 'more' })).phase).toBe('unknown');
  const cancel = input.cancel('work', 'cancel');
  expect(input.cancel('work', 'different-click')).toBe(cancel);
  expect((await cancel).intent).toMatchObject({
    expectedStoreId: 'original',
    targetCommandId: 'work',
  });
  expect(cancelSends).toBe(1);
  expect((await input.lookup('work')).command?.originStoreId).toBe('original');
  expect((await input.lookup('cancel')).phase).toBe('accepted');
  input.disposeObserver();
});

test('ordinary sends retire resolved hot state without a cumulative limit or dropping unknown receipts', async () => {
  const client = { serverInfo: {} } as AgentClient;
  const input = new DesktopInput({
    admittedClient: client,
    caller: {
      async submit(sessionId, request) {
        if (request.commandId === 'unconfirmed') throw Error('receipt_lost');
        return {
          id: request.commandId,
          sessionId,
          kind: request.kind,
          originStoreId: request.expectedStoreId,
          status: 'applied',
          receipt: null,
          cancelRequestedAt: null,
        };
      },
      async lookup() {
        throw Error('unexpected_lookup');
      },
    },
  });
  const request = { kind: 'run.start', expectedStoreId: 'store', content: 'prompt' } as const;
  await input.start('session', { ...request, commandId: 'unconfirmed' });
  for (let ordinal = 0; ordinal < 132; ordinal++)
    await input.start('session', { ...request, commandId: `input-${ordinal}` });
  expect(input.submissions.map((record) => [record.intent.commandId, record.phase])).toEqual([
    ['unconfirmed', 'unknown'],
    ['input-131', 'applied'],
  ]);
  input.disposeObserver();
  expect(input.submissions).toEqual([]);
});

test('an independent send preserves an unknown cancellation of an applied input', async () => {
  const posts: string[] = [];
  const input = new DesktopInput({
    admittedClient: { serverInfo: {} } as AgentClient,
    caller: {
      async submit(sessionId, intent) {
        posts.push(intent.commandId);
        if (intent.kind === 'command.cancel') throw Error('cancel_receipt_lost');
        return {
          id: intent.commandId,
          sessionId,
          kind: intent.kind,
          originStoreId: intent.expectedStoreId,
          status: 'applied',
          receipt: null,
          cancelRequestedAt: null,
        };
      },
      async lookup() {
        throw Error('unexpected_lookup');
      },
    },
  });
  const request = { kind: 'run.start', expectedStoreId: 'store', content: 'prompt' } as const;
  await input.start('a', { ...request, commandId: 'work-a' });
  expect((await input.cancel('work-a', 'cancel-a')).phase).toBe('unknown');
  await input.start('b', { ...request, commandId: 'work-b' });
  expect((await input.cancel('work-a', 'second-click')).intent.commandId).toBe('cancel-a');
  expect(posts).toEqual(['work-a', 'cancel-a', 'work-b']);
  input.disposeObserver();
});

test('local admission failure is known; disposal aborts only owned reads and never sends cancel or replays work', async () => {
  let aborted = false,
    sends = 0;
  const callbacks: InputSubmission[] = [];
  const client = {
    serverInfo: {},
    async startRun() {
      sends++;
      throw new ClientError('capability_unavailable');
    },
    async getCommand(_id: string, options: { signal: AbortSignal }) {
      await new Promise((_resolve, reject) =>
        options.signal.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(new Error('observer_disposed'));
          },
          { once: true },
        ),
      );
    },
  } as unknown as AgentClient;
  const input = new DesktopInput({
    admittedClient: client,
    onSubmission: (state) => callbacks.push(state),
  });
  const work = {
    kind: 'run.start' as const,
    expectedStoreId: 'store',
    commandId: 'work',
    content: 'task',
  };
  expect((await input.start('a', work)).phase).toBe('failed');
  const read = input.lookup('work');
  await Promise.resolve();
  input.disposeObserver();
  await expect(read).rejects.toThrow('observer_disposed');
  expect(aborted).toBe(true);
  expect(sends).toBe(1);
  expect(callbacks.at(-1)?.phase).toBe('failed');
  expect(() => input.start('a', work)).toThrow('input_disposed');
});

test('an older delayed lookup cannot overwrite a newer actual terminal projection', async () => {
  const command: Command = {
    id: 'work',
    sessionId: 'a',
    kind: 'run.start',
    originStoreId: 'store',
    status: 'applied',
    receipt: { runId: 'run' },
    cancelRequestedAt: null,
  };
  const running: Run = {
    id: 'run',
    sessionId: 'a',
    originCommandId: 'work',
    originStoreId: 'store',
    status: 'running',
    isActive: true,
    createdAt: 1,
    finishedAt: null,
    reason: null,
  };
  let release!: () => void,
    reads = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client = {
    serverInfo: {},
    async startRun() {
      return command;
    },
    async getCommand() {
      return command;
    },
    async getRun() {
      if (reads++ === 0) {
        await gate;
        return running;
      }
      return { ...running, status: 'completed', isActive: false, finishedAt: 2 };
    },
  } as unknown as AgentClient;
  const input = new DesktopInput({ admittedClient: client });
  await input.start('a', {
    kind: 'run.start',
    commandId: 'work',
    expectedStoreId: 'store',
    content: 'task',
  });
  const old = input.lookup('work');
  await Promise.resolve();
  expect((await input.lookup('work')).phase).toBe('terminal');
  release();
  expect((await old).run?.status).toBe('completed');
  expect(input.submissions[0]?.run?.isActive).toBe(false);
  input.disposeObserver();
});

const publicWork: Command = {
  id: 'public',
  sessionId: 'a',
  subjectId: 'owner',
  kind: 'run.start',
  originStoreId: 'store',
  status: 'applied',
  receipt: { runId: 'new-run' },
  cancelRequestedAt: null,
};
const savedRun: Run = {
  id: 'new-run',
  sessionId: 'a',
  originCommandId: 'public',
  originStoreId: 'store',
  rootWorkCommandId: 'public',
  rootWorkSeq: '1',
  status: 'completed',
  isActive: false,
  createdAt: 1,
  finishedAt: 2,
  reason: null,
};
function applicationFixture(options: { command?: Command; run?: Run } = {}) {
  const command = options.command ?? publicWork;
  const reads: string[] = [];
  let submissions = 0;
  let cancellations = 0;
  const submit = async () => {
    submissions++;
    return command;
  };
  const client = {
    serverInfo: {},
    startRun: submit,
    steer: submit,
    async getCommand(id: string) {
      reads.push(`command:${id}`);
      if (id === 'public') return command;
      throw Error('unexpected_command_read');
    },
    async getRun(id: string) {
      reads.push(`run:${id}`);
      return options.run ?? savedRun;
    },
    async cancelCommand() {
      cancellations++;
      throw Error('unexpected_cancellation');
    },
  } as unknown as AgentClient;
  return {
    input: new DesktopInput({ admittedClient: client }),
    reads,
    get submissions() {
      return submissions;
    },
    get cancellations() {
      return cancellations;
    },
  };
}
const publicIntent = {
  kind: 'run.start' as const,
  commandId: 'public',
  expectedStoreId: 'store',
  content: 'New task: precise work',
};

test('lookup projects the exact applied Run while preserving the original intent and root work', async () => {
  const f = applicationFixture();
  try {
    expect((await f.input.start('a', publicIntent)).phase).toBe('applied');
    const state = await f.input.lookup('public');
    expect(state).toMatchObject({
      phase: 'terminal',
      intent: publicIntent,
      command: publicWork,
      run: savedRun,
    });
    expect(f.reads).toEqual(['command:public', 'run:new-run']);
    expect((await f.input.lookup('public')).run).toEqual(savedRun);
    expect(f.submissions).toBe(1);
    expect(f.cancellations).toBe(0);
  } finally {
    f.input.disposeObserver();
  }
});

test('pending steer never becomes terminal merely because its original target Run has ended', async () => {
  const f = applicationFixture({
    command: {
      ...publicWork,
      kind: 'input.steer',
      status: 'accepted',
      receipt: { runId: savedRun.id },
    },
  });
  try {
    await f.input.steer('a', {
      ...publicIntent,
      kind: 'input.steer',
      targetRunId: savedRun.id,
      contextSelectionId: 'selection',
    });
    for (let i = 0; i < 2; i++) {
      const state = await f.input.lookup('public');
      expect(state.phase).toBe('accepted');
      expect(state.run).toBeUndefined();
    }
    expect(f.reads).toEqual(['command:public', 'command:public']);
    expect(f.submissions).toBe(1);
    expect(f.cancellations).toBe(0);
  } finally {
    f.input.disposeObserver();
  }
});

test('retired input receipts fail lookup without authorizing a Run or replay', async () => {
  for (const outcome of ['human_input_applied', 'human_input_observed', 'human_input_unresolved']) {
    const command: Command = {
      ...publicWork,
      status: outcome === 'human_input_unresolved' ? 'accepted' : 'applied',
      receipt: { outcome, runId: savedRun.id },
    };
    const f = applicationFixture({ command });
    try {
      const original = await f.input.start('a', publicIntent);
      expect(original.phase).toBe('unknown');
      expect(original.command).toBeUndefined();
      await expect(f.input.lookup('public')).rejects.toThrow('ordinary_command_format_unsupported');
      expect(f.input.submissions[0]?.run).toBeUndefined();
      expect(f.reads).toEqual(['command:public']);
      expect(f.submissions).toBe(1);
      expect(f.cancellations).toBe(0);
    } finally {
      f.input.disposeObserver();
    }
  }
});

test('foreign Run bindings are rejected without publishing a Run or replaying input', async () => {
  for (const patch of [
    { id: 'foreign' },
    { originStoreId: 'foreign' },
    { sessionId: 'foreign' },
    { originCommandId: 'foreign' },
  ]) {
    const f = applicationFixture({ run: { ...savedRun, ...patch } });
    try {
      await f.input.start('a', publicIntent);
      await expect(f.input.lookup('public')).rejects.toThrow('ordinary_command_');
      expect(f.input.submissions[0]?.run).toBeUndefined();
      expect(f.submissions).toBe(1);
      expect(f.cancellations).toBe(0);
    } finally {
      f.input.disposeObserver();
    }
  }
});

test('accepted input observes a later pre-Run rejection by its original ID and preserves its safe reason without resubmission', async () => {
  let sends = 0;
  const reads: string[] = [];
  const command: Command = {
    id: 'prepare-command',
    sessionId: 'new-session',
    kind: 'run.start',
    originStoreId: 'store',
    status: 'accepted',
    receipt: null,
    cancelRequestedAt: null,
  };
  const client = {
    serverInfo: {},
    async startRun() {
      sends++;
      return structuredClone(command);
    },
    async getCommand(id: string) {
      reads.push(id);
      return structuredClone(command);
    },
  } as unknown as AgentClient;
  const input = new DesktopInput({ admittedClient: client });
  const intent = {
    kind: 'run.start' as const,
    expectedStoreId: 'store',
    commandId: command.id,
    content: '你好',
  };
  expect((await input.start('new-session', intent)).phase).toBe('accepted');
  command.status = 'rejected';
  command.receipt = { reason: 'shell_asset_unavailable' };
  expect(await input.lookup(command.id)).toMatchObject({
    phase: 'rejected',
    error: 'shell_asset_unavailable',
    command: { status: 'rejected' },
  });
  expect(reads).toEqual([command.id]);
  expect(sends).toBe(1);
  command.receipt = { reason: '/private/unsafe value' };
  expect((await input.lookup(command.id)).error).toBe('input_rejected');
  expect(sends).toBe(1);
  input.disposeObserver();
});

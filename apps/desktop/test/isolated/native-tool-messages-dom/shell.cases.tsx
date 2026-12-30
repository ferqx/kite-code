import { expect, test } from 'bun:test';
import type { JobDefinition, ToolContext } from '@kite-ai/agent/extensions';
import { createShellExtension } from '@kite-ai/agent/shell';
import type { AgentClient, Execution, Message } from '@kite-ai/client';
import { act } from 'react';
import { createModelToolSurface } from '../../../../../packages/agent/src/model-tools';
import { shellOperationKey } from '../../../../../packages/agent/src/shell-input';
import { NativeToolMessages } from '../../../electron/tool-messages';
import type { NativeBridge, NativeRequest } from '../../../src/native-bridge';
import type {
  NativeToolMessageFact,
  NativeToolMessagePage,
} from '../../../src/tool-messages-bridge';
import {
  desktopTranscript,
  fixture,
  groupNativeToolMessages,
  Harness,
  liveToolMessages,
  message,
  pageFor,
  SessionPage,
  ShellMetadataHarness,
  selection,
  ToolActivity,
} from './fixture';

export function registerShellTests() {
  test('a confirmed foreground Shell stop changes only the title, not the detail status', async () => {
    const f = fixture();
    const render = async (
      status: 'running' | 'cancelled' | 'unknown',
      jobStatus: 'running' | 'cancelled' | 'outcome_unknown',
    ) =>
      act(async () =>
        f.root.render(
          <ToolActivity
            messages={[
              {
                id: 'foreground',
                role: 'tool',
                toolName: 'shell_execute',
                status,
                text: '',
                settled: status !== 'running',
                dispatchCommitted: true,
                shell: {
                  operation: 'execute',
                  command: 'sleep 30',
                  jobStatus,
                  cancelRequested: true,
                  output: 'partial',
                },
              },
            ]}
            inTrace
            expanded
            onToggle={() => {}}
            renderChildren={() => null}
          />,
        ),
      );
    const title = () => f.host.querySelector('.tool-activity-summary')!.textContent;
    try {
      await render('running', 'running');
      expect(title()).toContain('运行命令');
      expect(title()).toContain('已请求停止，等待结束');
      expect(title()).not.toContain('命令停止运行');
      await render('cancelled', 'cancelled');
      expect(title()).toContain('命令停止运行');
      expect(title()).not.toContain('已停止');
      expect(f.host.querySelector('.shell-result')?.textContent).toContain('已停止');
      expect(f.host.querySelector('.shell-output')?.textContent).toContain('partial');
      await render('unknown', 'outcome_unknown');
      expect(title()).not.toContain('命令停止运行');
      expect(title()).toContain('运行命令');
    } finally {
      await f.close();
    }
  });
  test('only a dispatched interrupted command without a saved receipt needs its input', () => {
    const selected = selection();
    const run = {
      id: 'run',
      originStoreId: 'store',
      sessionId: 's',
      status: 'interrupted' as const,
      isActive: false,
      createdAt: 1,
      finishedAt: 2,
      reason: 'owner_lost',
    };
    const execution = {
      id: 'e-large',
      runId: 'run',
      originStoreId: 'store',
      sessionId: 's',
      kind: 'tool' as const,
      definitionId: 'shell.execute',
      definitionVersion: '1',
      status: 'outcome_unknown' as const,
      authorization: { dispatched: true },
      resultRevision: '1',
      cancelRequestedAt: null,
    };
    const view = { ...selected, runs: [run], executions: [execution] };
    expect(liveToolMessages(view, []).map((row) => row.message.status)).toEqual(['unknown']);
    expect(liveToolMessages(view, [message('large', 'saved')])).toHaveLength(0);
    expect(
      liveToolMessages(
        { ...view, executions: [{ ...execution, authorization: { dispatched: false } }] },
        [],
      ),
    ).toHaveLength(0);
  });

  test('a deferred window Shell receipt reads its command and verified output before expansion', async () => {
    const f = fixture();
    const saved = message('large', '{"output":"partial');
    const fact = {
      messageId: saved.id,
      executionId: 'e-large',
      definitionId: 'shell.execute',
      definitionVersion: '1',
      status: 'succeeded' as const,
      resultRevision: '1',
    };
    const window = {
      messages: [saved],
      runs: [],
      reviews: [],
      executions: [],
      tools: [{ ...fact, deferredReceipt: true as const }],
    };
    let reads = 0;
    const bridge = {
      async request(request: NativeRequest) {
        if (request.method !== 'toolMessages.list') return null;
        reads++;
        return {
          ...pageFor(request, 's'),
          entries: [
            {
              ...fact,
              shellInput: {
                operation: 'execute',
                command: 'officecli help',
                commandOffset: 0,
                commandNextOffset: null,
              },
              shellDisplay: { output: 'available output', jobStatus: 'succeeded', exitCode: 0 },
              shellResultVerified: true,
            },
          ],
        };
      },
    } as NativeBridge;
    try {
      await act(async () =>
        f.root.render(<ShellMetadataHarness bridge={bridge} window={window} messages={[saved]} />),
      );
      expect(reads).toBe(1);
      await act(async () =>
        f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!.click(),
      );
      expect(f.host.querySelector('.shell-command-text')?.textContent).toBe('officecli help');
      expect(f.host.querySelector('.shell-console-output')?.textContent).toBe('available output');
      expect(f.host.textContent).not.toContain('命令结果未提供');
    } finally {
      await f.close();
    }
  });

  test('an open saved Shell body remains unchanged during prose and reads its own corrected receipt', async () => {
    const f = fixture();
    let receipt = message('settled-shell', 'saved original output');
    let currentResult = '1';
    const tail: Message = {
      ...receipt,
      id: 'current-reply',
      role: 'assistant',
      status: 'incomplete',
      seq: '12',
      runId: 'other-run',
      sourceIds: ['current-model'],
      content: 'live prose',
    };
    const reads: string[][] = [];
    const bridge = {
      async request(request: NativeRequest) {
        if (request.method !== 'toolMessages.list') return null;
        reads.push(request.messageIds);
        return {
          ...pageFor(request, 's'),
          entries: [
            {
              messageId: receipt.id,
              executionId: receipt.sourceIds![0],
              definitionId: 'shell.execute',
              definitionVersion: '1',
              status: 'succeeded',
              resultRevision: currentResult,
              shellDisplay: { output: `stdout:\n${receipt.content}` },
            },
          ],
        };
      },
    } as NativeBridge;
    const render = (content: string, observationRevision: number) =>
      act(async () =>
        f.root.render(
          <ShellMetadataHarness
            bridge={bridge}
            messages={[receipt, { ...tail, content }]}
            observationRevision={observationRevision}
          />,
        ),
      );
    try {
      await render(tail.content, 0);
      const button = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
      await act(async () => button.click());
      const body = f.host.querySelector('.shell-console-output')!;
      expect(body.textContent).toContain(receipt.content);
      const changes: MutationRecord[] = [];
      const MutationObserver = f.host.ownerDocument.defaultView!.MutationObserver;
      const observer = new MutationObserver((updates) => changes.push(...updates));
      observer.observe(body, { subtree: true, childList: true, characterData: true });
      try {
        await render('live prose gains a new fragment', 0);
        await render('another unrelated fragment with a new observation', 1);
        expect(f.host.querySelector('.shell-console-output') === body).toBe(true);
        expect(changes).toHaveLength(0);
        expect(reads).toEqual([[receipt.id]]);
        receipt = { ...receipt, content: 'corrected saved output' };
        currentResult = '2';
        await render('another unrelated fragment with a new observation', 1);
        expect(f.host.querySelector('.shell-console-output')?.textContent).toContain(
          'corrected saved output',
        );
        expect(reads).toEqual([[receipt.id], [receipt.id]]);
      } finally {
        observer.disconnect();
      }
    } finally {
      await f.close();
    }
  });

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
    const history = new Map(
      [declaration, receipt, sibling].map((message) => [message.id, message]),
    );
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
      expect(
        facts().entries.find((fact) => fact.messageId === receipt.id)?.shellInput?.command,
      ).toBe(command);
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
      const recoveredItem = f.host.querySelector<HTMLButtonElement>(
        'button.tool-activity-summary',
      )!;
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
      expect(
        facts().entries.find((entry) => entry.messageId === receipt.id)?.definitionVersion,
      ).toBe('9');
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
                ...(request.commandOffsets
                  ? {}
                  : { shellDisplay: { output: 'stdout:\n保留输出' } }),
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
      expect(
        facts.entries.map((entry: NativeToolMessageFact) => entry.shellDisplay?.output),
      ).toEqual(['stdout:\nfirst-shell', 'stdout:\nsecond-shell']);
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
      expect(f.host.querySelector('.shell-output pre')?.textContent).toContain(
        'new original record',
      );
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
    const raw = 'final output\n';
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
      shellOutputReceipt: { jobStatus: 'succeeded', exitCode: 0, outputComplete: true },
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
      expect(
        f.host.querySelector('.tool-activity-steps button.tool-activity-summary') === item,
      ).toBe(true);
      expect(item.getAttribute('aria-expanded')).toBe('true');
      expect(f.host.querySelector('.shell-output') === shellCard).toBe(true);
      expect(f.host.querySelector('.shell-output pre')?.textContent).toContain(raw);
      await render(projected([fact]));
      expect(
        f.host.querySelector('.tool-activity-steps button.tool-activity-summary') === item,
      ).toBe(true);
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
      expect(f.host.querySelector('button.file-link:disabled')?.textContent).toBe(path);
    } finally {
      release?.();
      manager.release();
      await f.close();
    }
  });
}

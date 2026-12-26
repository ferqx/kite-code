import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  type BackgroundExecutionItem,
  canonicalModelBody,
  type ExecutionOutputPage,
  type Message,
  type ModelOutputSnapshot,
} from '@kite-ai/client';
import { ChildAgentIconSlotsContext } from '@kite-ai/ui/desktop';
import { JSDOM } from 'jsdom';
import { act, type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { NativeBackgroundPanel } from '../src/native-background-panel';
import type { NativeBridge, NativeRequest, NativeSelection } from '../src/native-bridge';
import { NativeDiagnosticsProvider } from '../src/native-diagnostics';
import {
  environmentDisplay,
  nativeChildActivity,
  useNativeEnvironment,
} from '../src/native-environment';
import { nativeBackgroundShellCommands } from '../src/native-shell-receipt';
import { backgroundItem, backgroundShellItem } from './background-item.fixture';

async function fixture(
  run: (
    host: HTMLElement,
    render: (
      port: NativeBridge,
      scope?: { generation: number; storeId: string },
      testDiagnostics?: boolean,
    ) => Promise<void>,
  ) => Promise<void>,
  surface?: (bridge: NativeBridge, scope: { generation: number; storeId: string }) => ReactNode,
) {
  const dom = new JSDOM('<div id="root"></div>'),
    prior = {
      window: globalThis.window,
      document: globalThis.document,
      navigator: globalThis.navigator,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
        .IS_REACT_ACT_ENVIRONMENT,
    };
  Object.defineProperty(dom.window.navigator, 'language', { value: 'zh-CN' });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  try {
    await run(
      host,
      async (bridge, scope = { generation: 1, storeId: 'store' }, testDiagnostics = false) => {
        await act(async () =>
          root.render(
            <NativeDiagnosticsProvider enabled={testDiagnostics}>
              {surface ? (
                surface(bridge, scope)
              ) : (
                <NativeBackgroundPanel
                  bridge={bridge}
                  generation={scope.generation}
                  storeId={scope.storeId}
                  unavailable={false}
                  onChanged={async () => undefined}
                />
              )}
            </NativeDiagnosticsProvider>,
          ),
        );
      },
    );
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    Object.assign(globalThis, prior);
  }
}
const click = (host: HTMLElement, name: string) =>
  act(async () => {
    [...host.querySelectorAll('button')].find((button) => button.textContent === name)!.click();
  });

test('diagnostic child log uses the shared Markdown and verified Model output reader without adding writes or body reads', async () =>
  fixture(async (host, render) => {
    const item = backgroundItem(1, true),
      calls: NativeRequest[] = [];
    const output = {
      complete: true,
      content: '# Verified full reply\n\n**Full body** 🙂',
      reasoning: 'Diagnostic reasoning only',
      toolCalls: [{ id: 'call', name: 'files.read', arguments: '{"path":"a.ts"}' }],
    };
    const snapshot: ModelOutputSnapshot = {
      storeId: 'store',
      sessionId: item.childSession!.id,
      rootSessionId: item.rootSession.id,
      runId: item.childRun!.id,
      executionId: 'model-complete',
      originCommandId: 'command',
      rootWorkCommandId: 'command',
      rootWorkSeq: '1',
      attempt: 1,
      status: 'succeeded',
      bodyHash: createHash('sha256').update(canonicalModelBody(output)).digest('hex'),
      bodyBytes: String(Buffer.byteLength(canonicalModelBody(output))),
      contentBytes: String(Buffer.byteLength(output.content)),
      reasoningBytes: String(Buffer.byteLength(output.reasoning)),
      snapshotCursor: '1',
      output,
    };
    const base = {
      sessionId: item.childSession!.id,
      role: 'assistant' as const,
      status: 'complete' as const,
      contentFormat: 'plain' as const,
      runId: item.childRun!.id,
    };
    const prefix = {
      complete: false,
      content: '**Recorded prefix**',
      reasoning: '',
      toolCalls: [],
    };
    const prefixSnapshot: ModelOutputSnapshot = {
      ...snapshot,
      executionId: 'model-prefix',
      status: 'cancelled',
      bodyHash: createHash('sha256').update(canonicalModelBody(prefix)).digest('hex'),
      bodyBytes: String(Buffer.byteLength(canonicalModelBody(prefix))),
      contentBytes: String(Buffer.byteLength(prefix.content)),
      reasoningBytes: '0',
      output: prefix,
    };
    const messages = [
      { ...base, id: 'markdown', seq: '1', content: '**Ordinary Markdown**' },
      {
        ...base,
        id: 'complete',
        seq: '2',
        content: 'Preview only',
        outputBody: {
          kind: 'model_output',
          executionId: snapshot.executionId,
          complete: true,
          contentBytes: snapshot.contentBytes,
          reasoningBytes: snapshot.reasoningBytes,
          toolCallCount: 1,
        },
      },
      {
        ...base,
        id: 'unsupported',
        seq: '3',
        contentFormat: 'unsupported',
        content: '<script>untrusted()</script> **Unsupported preview**',
      },
      {
        ...base,
        id: 'prefix',
        seq: '4',
        status: 'incomplete',
        content: 'Prefix preview',
        outputBody: {
          kind: 'model_output',
          executionId: prefixSnapshot.executionId,
          complete: false,
          contentBytes: prefixSnapshot.contentBytes,
          reasoningBytes: '0',
          toolCallCount: 0,
        },
      },
    ] as Message[];
    const body = Buffer.from(
      JSON.stringify({
        item,
        session: item.childSession,
        upperSeq: '4',
        messages,
        modelOutputs: [
          { messageId: 'complete', snapshot },
          { messageId: 'prefix', snapshot: prefixSnapshot },
        ],
      }),
    );
    let finish!: () => void;
    let readFinished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const bridge: NativeBridge = {
      watch: () => () => undefined,
      request: async (request) => {
        calls.push(request);
        if (request.method === 'background.open')
          return {
            kind: 'background.page',
            viewGeneration: 1,
            storeId: 'store',
            readId: request.readId,
            observationId: 1,
            startIndex: 0,
            nextIndex: 1,
            total: 1,
            complete: true,
            entries: [item],
          };
        if (request.method === 'background.child.open')
          return {
            kind: 'background.child.opened',
            viewGeneration: 1,
            storeId: 'store',
            readId: request.readId,
            observationId: 1,
            executionId: item.execution.id,
            childSessionId: item.childSession!.id,
            childRunId: item.childRun!.id,
            wireBytes: String(body.length),
            wireHash: createHash('sha256').update(body).digest('hex'),
          };
        if (request.method === 'background.child.read')
          return {
            kind: 'background.child.chunk',
            readId: request.readId,
            offset: 0,
            nextOffset: body.length,
            eof: true,
            data: body.toString('base64'),
          };
        if (request.method === 'background.child.close') finish();
        if (!['background.close', 'background.child.close'].includes(request.method))
          throw Error('unexpected_operation');
        return null;
      },
    };
    await render(bridge, undefined, true);
    await click(host, '打开后台总览');
    await act(async () => {
      [...host.querySelectorAll('button')]
        .find((button) => button.textContent === '读取完整子日志')!
        .click();
      await readFinished;
    });
    expect(host.textContent).toContain('已完整读取子会话日志');
    const ordinary = host.querySelector('[aria-label="子消息 · markdown"]')!,
      complete = host.querySelector<HTMLElement>('[aria-label="子消息 · complete"]')!,
      unsupported = host.querySelector('[aria-label="子消息 · unsupported"]')!;
    expect(ordinary.querySelector('strong')?.textContent).toBe('Ordinary Markdown');
    expect(complete.querySelector('.model-output-message')).not.toBeNull();
    expect(complete.querySelector('h1')?.textContent).toBe('Verified full reply');
    expect(complete.querySelector('strong')?.textContent).toBe('Full body');
    expect(complete.querySelector('.model-output-message > button')).toBeNull();
    expect(complete.textContent).toContain('思考记录');
    expect(complete.textContent).not.toContain('完整工具调用记录');
    expect(complete.textContent).toContain('Diagnostic reasoning only');
    expect(unsupported.textContent).toContain('暂不支持此内容格式');
    expect(unsupported.querySelector('script')).toBeNull();
    const incomplete = host.querySelector('[aria-label="子消息 · prefix"]')!;
    expect(incomplete.textContent).toContain('回复未完成');
    expect(incomplete.querySelector('strong')?.textContent).toBe('Recorded prefix');
    expect(incomplete.textContent).not.toContain('完整工具调用记录');
    expect(host.querySelectorAll('article > pre')).toHaveLength(0);
    const bodyReads = calls.filter((call) => call.method === 'background.child.read').length;
    await render(bridge, undefined, true);
    expect(complete.querySelector('h1')?.textContent).toBe('Verified full reply');
    expect(calls.filter((call) => call.method === 'background.child.read')).toHaveLength(bodyReads);
    await render(bridge);
    expect(host.textContent).not.toContain('Diagnostic reasoning only');
    expect(host.textContent).not.toContain('思考记录');
    expect(host.querySelector('.model-output-message h1')?.textContent).toBe('Verified full reply');
    readFinished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    await act(async () => {
      [...host.querySelectorAll('button')]
        .find((button) => button.textContent === '刷新子日志')!
        .click();
      await readFinished;
    });
    expect(calls.filter((call) => call.method === 'background.child.open')).toHaveLength(2);
    await click(host, '关闭子日志');
    expect(host.querySelector('.model-output-message')).toBeNull();
    expect(calls.every((call) => call.method.startsWith('background.'))).toBe(true);
    expect(calls.some((call) => call.method === 'background.stop')).toBe(false);
    expect(calls.filter((call) => call.method === 'background.child.close')).toHaveLength(2);
  }));

test('retained environment card separates Shell and named children, exact stop, read-only child return and stale presentation', async () => {
  const shell = backgroundShellItem(1),
    child = backgroundItem(2, true),
    other = backgroundItem(3),
    foreground = backgroundShellItem(4),
    background = backgroundShellItem(5);
  foreground.sourceTool!.definitionId = 'shell.execute';
  foreground.sourceTool!.continued = true;
  foreground.execution.cancelWithParent = false;
  shell.execution.definitionId = 'shell.command';
  shell.sourceTool!.definitionId = 'shell.execute';
  shell.sourceTool!.background = true;
  shell.execution.status = 'dispatching';
  other.execution.definitionId = 'mcp.job';
  child.childSession!.title = '原子智能体';
  child.execution.status = 'running';
  const items = [shell, child, other, foreground, background],
    calls: NativeRequest[] = [];
  const serviceCommand = 'python -m http.server 4173';
  const backgroundCommand = `printf '%s\\n' '${'long-argument-'.repeat(12)}' && sleep 30`;
  let shellCommands: ReadonlyMap<string, string> | undefined;
  const selection: NativeSelection = {
    viewGeneration: 1,
    viewSelection: 1,
    storeId: 'store',
    session: shell.rootSession,
    runs: [],
    executions: [],
    interactions: [],
    interactionsAfterId: null,
    canReadModelOutput: false,
    permissions: undefined,
  };
  const message = {
    id: 'child-message',
    sessionId: child.childSession!.id,
    seq: '1',
    role: 'assistant',
    content: '原子会话全文🙂',
    contentFormat: 'plain',
    complete: true,
    runId: child.childRun?.id ?? null,
  };
  const body = Buffer.from(
    JSON.stringify({
      item: child,
      session: child.childSession,
      upperSeq: '1',
      messages: [message],
      modelOutputs: [],
    }),
  );
  let failed = false,
    revision = 0;
  let finishChildRead!: () => void;
  const childReadFinished = new Promise<void>((resolve) => {
    finishChildRead = resolve;
  });
  const port: NativeBridge = {
    watch: () => () => undefined,
    request: async (request) => {
      calls.push(request);
      if (request.method.startsWith('background.'))
        expect('surface' in request && request.surface).toBe('environment');
      if (request.method === 'background.open') {
        if (failed) throw Error('directory_changed');
        return {
          kind: 'background.page',
          viewGeneration: 1,
          viewSelection: 1,
          rootSessionId: 'root',
          storeId: 'store',
          readId: request.readId,
          observationId: 1,
          startIndex: 0,
          nextIndex: items.length,
          total: items.length,
          complete: true,
          entries: structuredClone(items),
        };
      }
      if (request.method === 'background.stop') {
        expect(request.executionId).toBe(shell.execution.id);
        shell.execution.cancelRequested = true;
        return { id: request.commandId, status: 'accepted' } as never;
      }
      if (request.method === 'background.child.open')
        return {
          kind: 'background.child.opened',
          viewGeneration: 1,
          viewSelection: 1,
          rootSessionId: 'root',
          storeId: 'store',
          readId: request.readId,
          observationId: 1,
          executionId: child.execution.id,
          childSessionId: child.childSession!.id,
          childRunId: child.childRun?.id ?? null,
          wireBytes: String(body.length),
          wireHash: createHash('sha256').update(body).digest('hex'),
        };
      if (request.method === 'background.child.read')
        return {
          kind: 'background.child.chunk',
          readId: request.readId,
          offset: 0,
          nextOffset: body.length,
          eof: true,
          data: body.toString('base64'),
        };
      if (request.method === 'background.child.close') {
        finishChildRead();
        return null;
      }
      if (request.method === 'background.close') return null;
      throw Error('unexpected_operation');
    },
  };
  function Surface() {
    const [draft, setDraft] = useState('原父会话草稿');
    const environment = useNativeEnvironment({
      bridge: port,
      generation: 1,
      selection,
      revision,
      shellCommands,
      unavailable: false,
      onChanged: async () => undefined,
    });
    return environment.child ? (
      <section aria-label="只读子详情">
        <p>子 Agent 会话仅供查看。</p>
        {environment.child.facts?.messages.map((entry) => (
          <p key={entry.id}>{entry.content}</p>
        ))}
        {environment.child.error && <p>{environment.child.error}</p>}
        <button type="button" onClick={environment.closeChild}>
          返回主会话
        </button>
      </section>
    ) : (
      <>
        {environment.card()}
        <input
          aria-label="父草稿"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      </>
    );
  }
  await fixture(
    async (host, render) => {
      // The shared fixture mounts the real hook and retained card; no effect is created by navigation.
      await render(port);
      const region = host.querySelector('[aria-label="会话摘要"]')!;
      expect(region.querySelector('[aria-label="后台 Shell"] h3')?.textContent).toBe('后台 Shell');
      expect(region.querySelector(`[data-execution-id="${shell.execution.id}"]`)).toBeNull();
      expect(region.querySelector(`[data-execution-id="${foreground.execution.id}"]`)).toBeNull();
      const shellName = (row: Element | null | undefined) =>
        row?.querySelector('.background-execution-name');
      const backgroundRow = region.querySelector(
        `[data-execution-id="${background.execution.id}"]`,
      );
      expect(shellName(backgroundRow)?.textContent).toBe('Shell');
      shellCommands = nativeBackgroundShellCommands([
        {
          shellJobExecutionId: shell.execution.id,
          shellResultVerified: true,
          shellInput: {
            operation: 'execute',
            command: serviceCommand,
            commandOffset: 0,
            commandNextOffset: null,
          },
        },
        {
          shellJobExecutionId: background.execution.id,
          shellResultVerified: true,
          shellInput: {
            operation: 'launch',
            command: backgroundCommand,
            commandOffset: 0,
            commandNextOffset: null,
          },
        },
        {
          shellJobExecutionId: background.execution.id,
          shellResultVerified: false,
          shellInput: {
            operation: 'launch',
            command: 'unverified replacement',
            commandOffset: 0,
            commandNextOffset: null,
          },
        },
        {
          shellJobExecutionId: shell.execution.id,
          shellResultVerified: true,
          shellInput: {
            operation: 'execute',
            command: 'incomplete fragment',
            commandOffset: 0,
            commandNextOffset: 19,
          },
        },
      ]);
      await render(port);
      expect(region.querySelector(`[data-execution-id="${background.execution.id}"]`)).toBe(
        backgroundRow,
      );
      expect(shellName(backgroundRow)?.textContent).toBe(backgroundCommand);
      expect(shellName(backgroundRow)?.getAttribute('title')).toBe(backgroundCommand);
      expect(region.textContent).not.toContain(background.execution.id);
      shell.execution.status = 'running';
      revision++;
      await render(port);
      expect(region.querySelector('[aria-label="后台 Shell"] h3')?.textContent).toBe('后台 Shell');
      expect(region.querySelector('header')).toBeNull();
      const children = region.querySelector('[aria-label="子智能体"]')!;
      expect(children.textContent).toContain('工作中');
      expect(children.querySelector('.background-execution-stop')).toBeNull();
      expect(region.querySelectorAll('.background-execution-stop')).toHaveLength(2);
      const shellRow = region.querySelector(`[data-execution-id="${shell.execution.id}"]`)!;
      expect(shellRow).not.toBeNull();
      expect(shellRow.querySelector('.background-execution-name')?.textContent).toBe(
        serviceCommand,
      );
      expect(shellRow.querySelector('.background-execution-status')).toBeNull();
      expect(region.textContent).not.toContain(shell.execution.id);
      expect(region.textContent).toContain('原子智能体');
      expect(region.querySelector('[data-execution-id="job-2"] [data-child-icon]')).not.toBeNull();
      expect(shellRow.querySelector('[data-child-icon]')).toBeNull();
      expect(region.textContent).not.toContain(other.execution.id);
      expect(region.textContent).not.toContain(foreground.execution.id);
      await act(async () => {
        (
          region.querySelector('[aria-label="查看子 Agent 详情：原子智能体"]') as HTMLElement
        ).click();
        await childReadFinished;
      });
      expect(host.textContent).toContain('原子会话全文🙂');
      expect(host.querySelector('input')).toBeNull();
      expect(calls.filter((request) => request.method === 'background.stop')).toHaveLength(0);
      await click(host, '返回主会话');
      expect((host.querySelector('[aria-label="父草稿"]') as HTMLInputElement).value).toBe(
        '原父会话草稿',
      );
      const activeShellRow = () =>
        host.querySelector(`[aria-label="后台 Shell"] [data-execution-id="${shell.execution.id}"]`);
      const beforeStop = activeShellRow()!;
      await act(async () => {
        const stop = beforeStop.querySelector<HTMLButtonElement>('[aria-label="停止"]')!;
        stop.click();
        stop.click();
      });
      expect(calls.filter((request) => request.method === 'background.stop')).toHaveLength(1);
      expect(activeShellRow() === beforeStop).toBe(true);
      expect(activeShellRow()?.querySelector('[aria-label="停止"]')).toBeNull();
      shell.execution.cancelRequested = true;
      revision++;
      await render(port);
      expect(activeShellRow()).toBe(beforeStop);
      expect(activeShellRow()?.querySelector('.background-execution-status')?.textContent).toBe(
        '正在停止',
      );
      shell.execution.status = 'cancelled';
      background.execution.status = 'succeeded';
      revision++;
      await render(port);
      expect(activeShellRow()).toBeNull();
      expect(host.querySelector('[aria-label="后台 Shell"]')).toBeNull();
      expect(host.querySelector('[aria-label="子智能体"] h3')?.textContent).toBe('子智能体');
      failed = true;
      revision++;
      // Stale technical details and retry controls belong to the diagnostic fixture.
      await render(port, undefined, true);
      expect(host.textContent).toContain('上次状态 · 待核实');
      expect(host.textContent).toContain('原子智能体');
      expect(host.textContent).toContain('directory_changed');
      expect(host.querySelector('[aria-label="子智能体"] .background-execution-stop')).toBeNull();
      expect(calls.filter((request) => request.method === 'background.stop')).toHaveLength(1);
      failed = false;
      await click(host, '重试');
      expect(host.querySelector('.background-execution-error')).toBeNull();
    },
    () => <Surface />,
  );
});

test('environment excludes internal title generation while retaining delegated children with the same display name', () => {
  const title = backgroundItem(1, true),
    delegated = backgroundItem(2, true),
    shell = backgroundShellItem(3);
  title.execution.definitionId = 'agent/session-title';
  title.childSession!.title = 'Renamed internal child';
  delegated.execution.definitionId = 'agent/research';
  delegated.execution.childSessionId = 'delegated-child';
  delegated.childSession!.id = 'delegated-child';
  delegated.childSession!.title = 'Child session-title';
  delegated.childRun!.sessionId = 'delegated-child';
  const items = [title, delegated, shell];
  for (const status of [
    'planned',
    'dispatching',
    'running',
    'succeeded',
    'failed',
    'cancelled',
    'outcome_unknown',
  ] as const) {
    title.execution.status = status;
    const original = JSON.stringify(items);
    for (const storeId of ['store', 'restored-store']) {
      const display = environmentDisplay(items, storeId);
      expect(display.rows.map((row) => row.executionId)).toEqual(['job-2', 'job-3']);
      expect(display.rows[0]?.displayName).toBe('Child session-title');
      expect(display.rows[0]?.childAgentIdentity).toBe(
        JSON.stringify([delegated.execution.originStoreId, 'delegated-child']),
      );
      expect([...display.children]).toEqual([['job-2', 'delegated-child']]);
      expect([...display.childAgentIconSlots]).toEqual([['["store","delegated-child"]', 0]]);
      expect(JSON.stringify(items)).toBe(original);
    }
  }
  const display = environmentDisplay([title], 'store');
  expect(display.rows).toEqual([]);
  expect(display.children.size).toBe(0);
});

test('environment Shell rows require exact background request facts, independent of cancellation attachment', () => {
  for (const definitionId of ['shell.launch', 'shell.execute', 'fixture/tool']) {
    for (const cancelWithParent of [true, false]) {
      for (const background of [undefined, false, true]) {
        const shell = backgroundShellItem(1);
        shell.sourceTool!.definitionId = definitionId;
        if (background !== undefined) shell.sourceTool!.background = background;
        shell.execution.cancelWithParent = cancelWithParent;
        const original = JSON.stringify(shell);
        expect(environmentDisplay([shell], 'store').rows.map((row) => row.executionId)).toEqual(
          definitionId === 'shell.launch' ||
            (definitionId === 'shell.execute' && background === true)
            ? [shell.execution.id]
            : [],
        );
        expect(JSON.stringify(shell)).toBe(original);
      }
    }
  }
  const continued = backgroundShellItem(1);
  continued.sourceTool!.definitionId = 'shell.execute';
  continued.sourceTool!.continued = true;
  expect(environmentDisplay([continued], 'store').rows).toEqual([]);
  continued.sourceTool!.background = true;
  expect(environmentDisplay([continued], 'store').rows.map((row) => row.executionId)).toEqual([
    continued.execution.id,
  ]);
  for (const variant of ['missing', 'wrong-parent', 'unknown-version']) {
    const shell = structuredClone(continued);
    if (variant === 'missing') delete shell.sourceTool;
    else if (variant === 'wrong-parent') shell.sourceTool!.id = 'another-tool';
    else shell.sourceTool!.definitionVersion = 'future';
    expect(environmentDisplay([shell], 'store').rows).toEqual([]);
  }
});

test('environment adapter keeps unknown and restored child facts distinct and never infers cleanup', () => {
  const child = backgroundItem(1, true);
  child.execution.status = 'outcome_unknown';
  expect(environmentDisplay([child], 'store').rows[0]).toMatchObject({
    status: 'unknown',
    cleanupConfirmed: false,
    canStop: false,
  });
  child.execution.status = 'running';
  child.execution.originStoreId = 'original';
  expect(environmentDisplay([child], 'store').rows[0]).toMatchObject({
    status: 'restored',
    cleanupConfirmed: false,
    canStop: false,
  });
});

test('a persisted child cancellation retires the working indicator before the carrier settles', () => {
  const child = backgroundItem(1, true);
  expect(environmentDisplay([child], 'store').rows[0]?.status).toBe('running');
  child.childRun!.status = 'cancelling';
  expect(environmentDisplay([child], 'store').rows[0]?.status).toBe('stopping');
  child.childRun!.status = 'cancelled';
  child.childRun!.isActive = false;
  expect(environmentDisplay([child], 'store').rows[0]).toMatchObject({
    status: 'stopping',
    cleanupConfirmed: false,
    canStop: false,
  });
  child.execution.status = 'cancelled';
  expect(environmentDisplay([child], 'store').rows[0]?.status).toBe('cancelled');
  child.execution.status = 'outcome_unknown';
  expect(environmentDisplay([child], 'store').rows[0]?.status).toBe('unknown');
});

test('environment updates one row per child while exact historical details remain available', async () => {
  const first = backgroundItem(1, true),
    second = backgroundItem(3, true),
    sameTitle = backgroundItem(2, true);
  for (const item of [first, second, sameTitle]) item.childSession!.title = '项目检查';
  first.execution.status = 'succeeded';
  sameTitle.execution.childSessionId = 'other-child';
  sameTitle.childSession!.id = 'other-child';
  sameTitle.childRun!.sessionId = 'other-child';
  second.childRun!.id = 'second-child-run';
  second.execution.rootWorkCommandId = 'second-work';
  second.execution.rootWorkSeq = '2';
  second.childRun!.rootWorkCommandId = 'second-work';
  second.childRun!.rootWorkSeq = '2';
  second.run = null;
  const deleted = structuredClone(first);
  deleted.childSession!.deletedAt = 1;
  expect([...environmentDisplay([deleted, sameTitle], 'store').childAgentIconSlots]).toEqual([
    ['["store","child"]', 0],
    ['["store","other-child"]', 1],
  ]);
  const items = [first, sameTitle],
    opens: string[] = [],
    reads = new Map<string, Buffer>();
  let completed = Promise.resolve(),
    finishRead = () => {};
  const selection: NativeSelection = {
    viewGeneration: 1,
    viewSelection: 1,
    storeId: 'store',
    session: first.rootSession,
    runs: [],
    executions: [],
    interactions: [],
    interactionsAfterId: null,
    canReadModelOutput: false,
    permissions: undefined,
  };
  const bridge: NativeBridge = {
    watch: () => () => undefined,
    async request(request) {
      if (request.method === 'background.open')
        return {
          kind: 'background.page',
          viewGeneration: 1,
          viewSelection: 1,
          rootSessionId: 'root',
          storeId: 'store',
          readId: request.readId,
          observationId: 1,
          startIndex: 0,
          nextIndex: items.length,
          total: items.length,
          complete: true,
          entries: structuredClone(items),
        };
      if (request.method === 'background.child.open') {
        completed = new Promise<void>((resolve) => {
          finishRead = resolve;
        });
        const item = items.find((item) => item.execution.id === request.executionId)!;
        opens.push(request.executionId);
        const bytes = Buffer.from(
          JSON.stringify({
            item,
            session: item.childSession,
            upperSeq: '0',
            messages: [],
            modelOutputs: [],
          }),
        );
        reads.set(request.readId, bytes);
        return {
          kind: 'background.child.opened',
          viewGeneration: 1,
          viewSelection: 1,
          rootSessionId: 'root',
          storeId: 'store',
          readId: request.readId,
          observationId: 1,
          executionId: item.execution.id,
          childSessionId: item.childSession!.id,
          childRunId: item.childRun!.id,
          wireBytes: String(bytes.length),
          wireHash: createHash('sha256').update(bytes).digest('hex'),
        };
      }
      if (request.method === 'background.child.read') {
        const bytes = reads.get(request.readId)!;
        return {
          kind: 'background.child.chunk',
          readId: request.readId,
          offset: 0,
          nextOffset: bytes.length,
          eof: true,
          data: bytes.toString('base64'),
        };
      }
      if (request.method === 'background.child.close') {
        finishRead();
        return null;
      }
      if (request.method === 'background.close') return null;
      throw Error('unexpected_operation');
    },
  };
  function Surface() {
    const [revision, setRevision] = useState(0);
    const environment = useNativeEnvironment({
      bridge,
      generation: 1,
      selection,
      revision,
      unavailable: false,
      onChanged: async () => undefined,
    });
    return environment.child ? (
      <>
        <p>{environment.child.facts?.item.execution.id}</p>
        <p>{environment.child.error}</p>
        <button type="button" onClick={() => setRevision((value) => value + 1)}>
          收到目录变更
        </button>
        <button type="button" onClick={environment.closeChild}>
          返回列表
        </button>
      </>
    ) : (
      <>
        <ChildAgentIconSlotsContext.Provider value={environment.childAgentIconSlots}>
          {environment.card()}
        </ChildAgentIconSlotsContext.Provider>
        <button type="button" onClick={() => setRevision((value) => value + 1)}>
          刷新目录
        </button>
        <button type="button" onClick={() => void environment.openChild('child', 'job-1')}>
          打开创建消息详情
        </button>
      </>
    );
  }
  await fixture(
    async (host, render) => {
      await render(bridge);
      const group = host.querySelector('[aria-label="子智能体"]')!;
      const originalRow = group.querySelector('[data-execution-id="job-1"]')!;
      const icon = (row: Element) =>
        row.querySelector('[data-child-icon]')?.getAttribute('data-child-icon');
      const originalIcon = icon(originalRow);
      const otherIcon = icon(group.querySelector('[data-execution-id="job-2"]')!);
      expect(originalIcon).toBeDefined();
      expect(otherIcon).toBeDefined();
      expect(originalIcon).not.toBe(otherIcon);
      expect(group.querySelector('h3')?.textContent).toBe('子智能体');
      expect(group.querySelectorAll('[data-execution-id]')).toHaveLength(2);
      expect(originalRow.querySelector('.background-execution-status')?.textContent).toBe('已完成');
      (originalRow.querySelector('button') as HTMLButtonElement).focus();
      items.push(second);
      await click(host, '刷新目录');
      expect(originalRow.getAttribute('data-execution-id')).toBe('job-3');
      expect(icon(originalRow)).toBe(originalIcon);
      expect(icon(group.querySelector('[data-execution-id="job-2"]')!)).toBe(otherIcon);
      expect(host.ownerDocument.activeElement === originalRow.querySelector('button')).toBe(true);
      expect(
        [...group.querySelectorAll('[data-execution-id]')].map((row) =>
          row.getAttribute('data-execution-id'),
        ),
      ).toEqual(['job-3', 'job-2']);
      expect(group.querySelectorAll('[title="项目检查"]')).toHaveLength(2);
      expect(originalRow.querySelector('.background-execution-status')?.textContent).toBe('工作中');
      await act(async () =>
        (host.querySelector('[data-execution-id="job-3"] button') as HTMLButtonElement).click(),
      );
      await act(async () => completed);
      expect(opens).toEqual(['job-3']);
      expect(host.textContent).toContain('job-3');
      await click(host, '收到目录变更');
      await act(async () => completed);
      expect(opens).toEqual(['job-3', 'job-3']);
      await click(host, '返回列表');
      await click(host, '打开创建消息详情');
      await act(async () => completed);
      expect(opens).toEqual(['job-3', 'job-3', 'job-1']);
      expect(host.textContent).toContain('job-1');
    },
    () => <Surface />,
  );
});
test('Native background DOM publishes only complete pages, shows original parent/child lifecycle, reads nonselected output and submits one exact stop', async () =>
  fixture(async (host, render) => {
    const items = [backgroundItem(1, true), backgroundItem(2)],
      calls: NativeRequest[] = [];
    let finish!: () => void, pending: NativeRequest | undefined;
    const page = (
      request: NativeRequest,
      entries: BackgroundExecutionItem[],
      startIndex: number,
      nextIndex: number,
    ) => ({
      kind: 'background.page' as const,
      viewGeneration: 1,
      storeId: 'store',
      readId: 'readId' in request ? (request.readId ?? '') : '',
      observationId: 1,
      startIndex,
      nextIndex,
      total: 2,
      complete: nextIndex === 2,
      entries,
    });
    const bridge: NativeBridge = {
      watch: () => () => undefined,
      request: async (request) => {
        calls.push(request);
        if (request.method === 'background.open') return page(request, [items[0]!], 0, 1);
        if (request.method === 'background.next') {
          pending = request;
          await new Promise<void>((done) => {
            finish = done;
          });
          return page(request, [items[1]!], 1, 2);
        }
        if (request.method === 'background.stop')
          return { id: request.commandId, kind: 'execution.cancel', status: 'applied' } as never;
        if (request.method === 'background.output.open') {
          const output: ExecutionOutputPage = {
            highWaterSeq: '2',
            items: [
              {
                executionId: request.executionId,
                seq: '1',
                throughSeq: '1',
                stream: 'stdout',
                content: '完整非选中原输出🙂\n',
                droppedBytes: '0',
              },
              {
                executionId: request.executionId,
                seq: '2',
                throughSeq: '2',
                stream: 'stderr',
                content: '',
                droppedBytes: null,
              },
            ],
          };
          return {
            kind: 'jobOutput.page',
            readId: request.readId,
            scope: {
              generation: 1,
              viewSelection: 1,
              historyEpoch: 0,
              storeId: 'store',
              originStoreId: 'store',
              sessionId: 'root',
              workspaceId: 'w',
              executionId: request.executionId,
            },
            afterSeq: '0',
            upperSeq: '2',
            nextAfterSeq: '2',
            complete: true,
            page: output,
          };
        }
        return null;
      },
    };
    await render(bridge, undefined, true);
    expect(calls).toHaveLength(0);
    await click(host, '打开后台总览');
    expect(pending).toBeDefined();
    expect(host.textContent).not.toContain('原执行 job-1');
    expect(host.textContent).not.toContain('后台目录已完整读取');
    await act(async () => {
      finish();
    });
    expect(host.textContent).toContain('后台目录已完整读取，共 2 项');
    expect(host.textContent).toContain('原父轮次 parent-run · waiting_execution');
    expect(host.textContent).not.toContain('本轮必需任务');
    expect(host.textContent).toContain('原子轮次 original-child-run · running');
    const child = host.querySelector<HTMLElement>('[data-execution-id="job-1"]')!;
    expect(child.textContent).not.toContain('停止后台执行');
    const second = host.querySelector<HTMLElement>('[data-execution-id="job-2"]')!;
    await click(second, '读取完整已保存输出');
    expect(second.textContent).toContain('完整非选中原输出🙂');
    expect(second.textContent).toContain('此区间丢失字节数无法确定');
    await click(second, '停止后台执行 · job-2');
    expect(calls.filter((call) => call.method === 'background.stop')).toHaveLength(1);
    expect(calls.find((call) => call.method === 'background.stop')).toMatchObject({
      generation: 1,
      observationId: 1,
      executionId: 'job-2',
    });
    expect(host.textContent).toContain('停止请求已受理：job-2');
    expect(items[0]!.execution.status).toBe('running');
    await click(host, '关闭后台总览');
    expect(host.textContent).not.toContain('原执行 job-2');
    expect(
      calls.filter((call) => call.method === 'background.output.close').length,
    ).toBeGreaterThanOrEqual(1);
  }));

test('Native background attach replacement clears the old complete facts and refuses late reads', async () =>
  fixture(async (host, render) => {
    const item = backgroundItem(1),
      calls: NativeRequest[] = [];
    let release!: () => void;
    let wait = false;
    const bridge: NativeBridge = {
      watch: () => () => undefined,
      request: async (request) => {
        calls.push(request);
        if (request.method !== 'background.open') return null;
        if (request.generation === 2) throw Error('background_unavailable');
        if (wait)
          await new Promise<void>((done) => {
            release = done;
          });
        return {
          kind: 'background.page',
          viewGeneration: 1,
          storeId: 'store',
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
    await render(bridge, undefined, true);
    await click(host, '打开后台总览');
    expect(host.textContent).toContain('原执行 job-1');
    wait = true;
    await click(host, '刷新后台总览');
    await render(bridge, { generation: 2, storeId: 'other-store' }, true);
    expect(host.textContent).not.toContain('原执行 job-1');
    expect(host.textContent).not.toContain('后台目录已完整读取');
    expect(host.textContent).toContain('打开后台总览');
    await act(async () => {
      release();
    });
    expect(host.textContent).not.toContain('原执行 job-1');
    await click(host, '打开后台总览');
    expect(host.textContent).toContain('background_unavailable');
    expect(host.textContent).not.toContain('原执行 job-1');
    expect(calls.filter((call) => call.method === 'background.stop')).toHaveLength(0);
    expect(
      calls.filter((call) => call.method === 'background.close' && call.generation === 1).length,
    ).toBeGreaterThan(0);
  }));

test('restored background DOM retains original Store and read-only history while current work remains stoppable', async () =>
  fixture(async (host, render) => {
    const old = backgroundItem(1),
      current = backgroundItem(2);
    old.execution.originStoreId = 'original-store';
    old.run!.originStoreId = 'original-store';
    const calls: NativeRequest[] = [];
    const bridge: NativeBridge = {
      watch: () => () => undefined,
      request: async (request) => {
        calls.push(request);
        if (request.method !== 'background.open') return null;
        return {
          kind: 'background.page',
          viewGeneration: 1,
          storeId: 'store',
          readId: request.readId,
          observationId: 1,
          startIndex: 0,
          nextIndex: 2,
          total: 2,
          complete: true,
          entries: [old, current],
        };
      },
    };
    await render(bridge, undefined, true);
    await click(host, '打开后台总览');
    const oldCard = host.querySelector<HTMLElement>('[data-execution-id="job-1"]')!;
    expect(oldCard.textContent).toContain('原 Store original-store');
    expect(oldCard.textContent).toContain('恢复历史，只读');
    expect(oldCard.textContent).toContain('读取完整已保存输出');
    expect(
      [...oldCard.querySelectorAll('button')].some((button) =>
        button.textContent?.startsWith('停止后台执行'),
      ),
    ).toBe(false);
    expect(host.querySelector('[data-execution-id="job-2"]')!.textContent).toContain(
      '停止后台执行 · job-2',
    );
    expect(calls.some((request) => request.method === 'background.stop')).toBe(false);
    await render(bridge);
    expect(host.textContent).not.toContain('original-store');
    expect(host.textContent).not.toContain('parent-run');
    expect(host.textContent).not.toContain('job-1');
    expect(oldCard.textContent).toContain('恢复历史，只读');
    expect(host.querySelector('[data-execution-id="job-2"]')!.textContent).toContain(
      '停止后台执行',
    );
    expect(calls.some((request) => request.method === 'background.stop')).toBe(false);
  }));

test('reopening a complete child waits for the in-flight directory token and guards only Main admission, then directory polls resume before body EOF', async () => {
  const originalTimeout = globalThis.setTimeout;
  let poll!: () => void;
  globalThis.setTimeout = ((
    callback: (...args: unknown[]) => void,
    delay?: number,
    ...args: unknown[]
  ) => {
    if (delay === 1000) {
      poll = () => callback(...args);
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }
    return originalTimeout(callback, delay, ...args);
  }) as typeof setTimeout;
  try {
    await fixture(async (host, render) => {
      const item = backgroundItem(1, true),
        calls: NativeRequest[] = [];
      item.execution.status = 'succeeded';
      const body = Buffer.from(
        JSON.stringify({
          item,
          session: item.childSession,
          upperSeq: '1',
          messages: [
            {
              id: 'child-message',
              sessionId: item.childSession!.id,
              seq: '1',
              role: 'assistant',
              content: '完整重新读取🙂',
              runId: item.childRun!.id,
            },
          ],
          modelOutputs: [],
        }),
      );
      let observation = 0,
        childOpens = 0,
        bodyReads = 0;
      let releaseDirectory!: () => void, releaseAdmission!: () => void, releaseBody!: () => void;
      const directory = new Promise<void>((resolve) => {
        releaseDirectory = resolve;
      });
      const admission = new Promise<void>((resolve) => {
        releaseAdmission = resolve;
      });
      const transmission = new Promise<void>((resolve) => {
        releaseBody = resolve;
      });
      const finished: (() => void)[] = [];
      const readsFinished = [0, 1].map(
        () => new Promise<void>((resolve) => finished.push(resolve)),
      );
      let closes = 0;
      const bridge: NativeBridge = {
        watch: () => () => {},
        request: async (request) => {
          calls.push(request);
          if (request.method === 'background.open') {
            const token = ++observation;
            if (token === 2) await directory;
            return {
              kind: 'background.page',
              viewGeneration: 1,
              storeId: 'store',
              readId: request.readId,
              observationId: token,
              startIndex: 0,
              nextIndex: 1,
              total: 1,
              complete: true,
              entries: [structuredClone(item)],
            };
          }
          if (request.method === 'background.child.open') {
            if (request.observationId !== observation)
              throw Error('background_observation_changed');
            if (++childOpens === 1) await admission;
            return {
              kind: 'background.child.opened',
              viewGeneration: 1,
              storeId: 'store',
              readId: request.readId,
              observationId: request.observationId,
              executionId: item.execution.id,
              childSessionId: item.childSession!.id,
              childRunId: item.childRun!.id,
              wireBytes: String(body.length),
              wireHash: createHash('sha256').update(body).digest('hex'),
            };
          }
          if (request.method === 'background.child.read') {
            if (++bodyReads === 1) await transmission;
            return {
              kind: 'background.child.chunk',
              readId: request.readId,
              offset: 0,
              nextOffset: body.length,
              eof: true,
              data: body.toString('base64'),
            };
          }
          if (request.method === 'background.child.close') finished[closes++]?.();
          return null;
        },
      };
      await render(bridge);
      await click(host, '打开后台总览');
      await act(async () => poll());
      expect(observation).toBe(2);
      await click(host, '读取完整子日志');
      expect(calls.filter((call) => call.method === 'background.child.open')).toHaveLength(0);
      await act(async () => releaseDirectory());
      expect(calls.find((call) => call.method === 'background.child.open')).toMatchObject({
        observationId: 2,
        executionId: item.execution.id,
      });
      await act(async () => poll());
      expect(observation).toBe(2);
      await act(async () => releaseAdmission());
      expect(bodyReads).toBe(1);
      await act(async () => poll());
      expect(observation).toBe(3);
      await act(async () => {
        releaseBody();
        await readsFinished[0];
      });
      expect(host.textContent).toContain('已完整读取子会话');
      expect(host.textContent).toContain('完整重新读取🙂');
      expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
      expect(calls.filter((call) => call.method === 'background.child.close')).toHaveLength(1);
      await click(host, '关闭子日志');
      expect(host.querySelectorAll('article > pre')).toHaveLength(0);
      await act(async () => {
        [...host.querySelectorAll('button')]
          .find((button) => button.textContent === '读取完整子日志')!
          .click();
        await readsFinished[1];
      });
      expect(
        calls.flatMap((call) =>
          call.method === 'background.child.open' ? [call.observationId] : [],
        ),
      ).toEqual([2, 3]);
      expect(host.textContent).toContain('完整重新读取🙂');
      expect(calls.filter((call) => call.method === 'background.child.close')).toHaveLength(2);
      expect(calls.some((call) => call.method === 'background.stop')).toBe(false);
    });
  } finally {
    globalThis.setTimeout = originalTimeout;
  }
});

test('live environment child coalesces revisions, closes held reads and immediately reuses verified cache', async () => {
  const item = backgroundItem(1, true);
  const selection = {
    viewGeneration: 1,
    viewSelection: 1,
    storeId: 'store',
    session: item.rootSession,
    runs: [],
    executions: [],
    interactions: [],
    interactionsAfterId: null,
    canReadModelOutput: false,
  } as NativeSelection;
  const calls: NativeRequest[] = [],
    bodies = new Map<string, Buffer>();
  let prefix = 'first prefix',
    snapshotCursor = 0,
    hold = false,
    failNextChildOpen = true,
    release: (() => void) | undefined;
  const port: NativeBridge = {
    watch: () => () => undefined,
    request: async (request) => {
      calls.push(request);
      if (request.method === 'background.open')
        return {
          kind: 'background.page',
          viewGeneration: 1,
          viewSelection: 1,
          rootSessionId: 'root',
          storeId: 'store',
          readId: request.readId,
          observationId: 1,
          startIndex: 0,
          nextIndex: 1,
          total: 1,
          complete: true,
          entries: [item],
        };
      if (request.method === 'background.child.open') {
        if (request.cursor && !request.cursor.contextSelectionId)
          throw Error('invalid_native_request');
        if (failNextChildOpen) {
          failNextChildOpen = false;
          throw Error('background_child_unavailable');
        }
        const output = { content: prefix, reasoning: '', toolCalls: [], complete: false };
        const encoded = canonicalModelBody(output);
        const snapshot: ModelOutputSnapshot = {
          storeId: 'store',
          sessionId: item.childSession!.id,
          rootSessionId: item.rootSession.id,
          runId: item.childRun!.id,
          executionId: 'child-model',
          originCommandId: item.childRun!.originCommandId,
          rootWorkCommandId: item.childRun!.rootWorkCommandId,
          rootWorkSeq: item.childRun!.rootWorkSeq,
          attempt: 1,
          status: 'running',
          bodyHash: createHash('sha256').update(encoded).digest('hex'),
          bodyBytes: String(Buffer.byteLength(encoded)),
          contentBytes: String(Buffer.byteLength(prefix)),
          reasoningBytes: '0',
          snapshotCursor: String(++snapshotCursor),
          output,
        };
        const bytes = Buffer.from(
          JSON.stringify({
            item,
            session: item.childSession,
            upperSeq: '1',
            ...(request.cursor ? { afterSeq: '0' } : {}),
            messages: [
              {
                id: 'active',
                sessionId: item.childSession!.id,
                seq: '1',
                role: 'assistant',
                status: 'incomplete',
                content: prefix,
                runId: item.childRun!.id,
                outputBody: {
                  kind: 'model_output',
                  executionId: snapshot.executionId,
                  complete: false,
                  contentBytes: snapshot.contentBytes,
                  reasoningBytes: '0',
                  toolCallCount: 0,
                },
              },
            ],
            modelOutputs: [{ messageId: 'active', snapshot }],
          }),
        );
        bodies.set(request.readId, bytes);
        return {
          kind: 'background.child.opened',
          viewGeneration: 1,
          viewSelection: 1,
          rootSessionId: 'root',
          storeId: 'store',
          readId: request.readId,
          observationId: 1,
          executionId: item.execution.id,
          childSessionId: item.childSession!.id,
          childRunId: item.childRun!.id,
          wireBytes: String(bytes.length),
          wireHash: createHash('sha256').update(bytes).digest('hex'),
        };
      }
      if (request.method === 'background.child.read') {
        const bytes = bodies.get(request.readId)!;
        if (hold)
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        return {
          kind: 'background.child.chunk',
          readId: request.readId,
          offset: 0,
          nextOffset: bytes.length,
          eof: true,
          data: bytes.toString('base64'),
        };
      }
      if (request.method === 'background.child.close') {
        bodies.delete(request.readId);
        return null;
      }
      if (request.method === 'background.close') return null;
      throw Error('unexpected_operation');
    },
  };
  let displayedChild: ReturnType<typeof useNativeEnvironment>['child'];
  let advanceChild: ReturnType<typeof useNativeEnvironment>['advanceChild'];
  function Surface() {
    const [revision, setRevision] = useState(0);
    const [unavailable, setUnavailable] = useState(false);
    const environment = useNativeEnvironment({
      bridge: port,
      generation: 1,
      selection,
      revision,
      unavailable,
      onChanged: async () => undefined,
    });
    displayedChild = environment.child;
    advanceChild = environment.advanceChild;
    return (
      <>
        <button type="button" onClick={() => setUnavailable((value) => !value)}>
          availability
        </button>
        <button type="button" onClick={() => setRevision((value) => value + 1)}>
          revision
        </button>
        <button type="button" onClick={() => environment.openChild(item.childSession!.id)}>
          open child
        </button>
        <button type="button" onClick={environment.closeChild}>
          close child
        </button>
        <div data-child>
          {environment.child?.facts?.messages.map((message) => message.content).join('|')}
        </div>
        <div data-loading>{String(environment.child?.loading)}</div>
        <div data-error>{environment.child?.error}</div>
      </>
    );
  }
  const settle = async (ready: () => boolean) => {
    const deadline = Date.now() + 2000;
    do {
      await act(async () => {
        await Bun.sleep(1);
      });
    } while (!ready() && Date.now() < deadline);
  };
  await fixture(
    async (host, render) => {
      await render(port);
      await click(host, 'open child');
      await settle(() => displayedChild?.error === 'background_child_unavailable');
      expect(host.querySelector('[data-child]')!.textContent).toBe('');
      expect(host.querySelector('[data-error]')!.textContent).toBe('background_child_unavailable');
      await click(host, 'revision');
      await settle(() => displayedChild?.facts?.messages[0]?.content === 'first prefix');
      expect(calls.filter((call) => call.method === 'background.child.open')).toHaveLength(2);
      expect(
        calls
          .filter((call) => call.method === 'background.child.open')
          .every((call) => !('cursor' in call)),
      ).toBe(true);
      expect(host.querySelector('[data-error]')!.textContent).toBe('');
      expect(host.querySelector('[data-child]')!.textContent).toBe('first prefix');
      const notice = {
        kind: 'messages.changed' as const,
        generation: 1,
        storeId: 'store',
        sessionId: item.childSession!.id,
        viewSelection: 1,
        historyEpoch: 0,
        cursor: '2',
      };
      const directoryReads = () => calls.filter((call) => call.method === 'background.open').length;
      const beforeStream = directoryReads();
      prefix = 'next prefix';
      hold = true;
      const count = () => calls.filter((call) => call.method === 'background.child.open').length;
      await act(async () => {
        advanceChild({ ...notice, sessionId: 'unrelated-child' });
        advanceChild({ ...notice, historyEpoch: 1 });
      });
      expect(count()).toBe(2);
      await act(async () => advanceChild(notice));
      expect(count()).toBe(3);
      await act(async () => {
        advanceChild({ ...notice, cursor: '3' });
        advanceChild({ ...notice, cursor: '4' });
      });
      expect(count()).toBe(3);
      prefix = 'latest prefix';
      hold = false;
      await act(async () => {
        release!();
      });
      await settle(() => displayedChild?.facts?.messages[0]?.content === 'latest prefix');
      expect(count()).toBe(4);
      expect(directoryReads()).toBe(beforeStream);
      expect(host.querySelector('[data-child]')!.textContent).toBe('latest prefix');
      expect(
        calls
          .filter((call) => call.method === 'background.child.open')
          .slice(2)
          .every((call) => 'cursor' in call),
      ).toBe(true);
      const verified = displayedChild;
      const originalSnapshot = verified?.facts?.modelOutputs[0]?.snapshot;
      expect(originalSnapshot?.output.content).toBe('latest prefix');
      await click(host, 'revision');
      await settle(() => count() === 5 && bodies.size === 0);
      expect(count()).toBe(5);
      expect(displayedChild === verified).toBe(true);
      item.childSession!.title = 'Renamed while replying';
      await click(host, 'revision');
      await settle(() => displayedChild?.facts?.session.title === 'Renamed while replying');
      expect(displayedChild?.facts?.session.title).toBe('Renamed while replying');
      expect(displayedChild?.facts?.messages === verified?.facts?.messages).toBe(true);
      expect(displayedChild?.facts?.modelOutputs[0]?.snapshot === originalSnapshot).toBe(true);
      await click(host, 'close child');
      hold = true;
      prefix = 'late prefix';
      await click(host, 'open child');
      await settle(() => bodies.size === 1 && displayedChild?.loading === true);
      expect(host.querySelector('[data-child]')!.textContent).toBe('latest prefix');
      expect(host.querySelector('[data-loading]')!.textContent).toBe('true');
      const lastOpen = calls.filter((call) => call.method === 'background.child.open').at(-1)!;
      expect('cursor' in lastOpen).toBe(false);
      await click(host, 'close child');
      expect(bodies.size).toBe(0);
      await act(async () => {
        hold = false;
        release!();
      });
      expect(host.querySelector('[data-child]')!.textContent).toBe('');
      expect(bodies.size).toBe(0);
      hold = true;
      await click(host, 'open child');
      await click(host, 'availability');
      expect(bodies.size).toBe(0);
      await act(async () => {
        hold = false;
        release!();
      });
      await settle(() => bodies.size === 0 && displayedChild?.loading === false);
      expect(host.querySelector('[data-child]')!.textContent).toBe('latest prefix');
      prefix = 'recovered prefix';
      await click(host, 'availability');
      await settle(() => displayedChild?.facts?.messages[0]?.content === 'recovered prefix');
      expect(host.querySelector('[data-child]')!.textContent).toBe('recovered prefix');
      await click(host, 'close child');
      const beforeCachedRetry = calls.filter(
        (call) => call.method === 'background.child.open',
      ).length;
      failNextChildOpen = true;
      await click(host, 'open child');
      await settle(() => displayedChild?.error === 'background_child_unavailable');
      expect(host.querySelector('[data-child]')!.textContent).toBe('recovered prefix');
      expect(host.querySelector('[data-error]')!.textContent).toBe('background_child_unavailable');
      prefix = 'cache full calibration recovered';
      await click(host, 'revision');
      await settle(() => displayedChild?.facts?.messages[0]?.content === prefix);
      const cachedRetries = calls
        .filter((call) => call.method === 'background.child.open')
        .slice(beforeCachedRetry);
      expect(cachedRetries).toHaveLength(2);
      expect(cachedRetries.every((call) => !('cursor' in call))).toBe(true);
      expect(host.querySelector('[data-child]')!.textContent).toBe(
        'cache full calibration recovered',
      );
      expect(host.querySelector('[data-error]')!.textContent).toBe('');
    },
    () => <Surface />,
  );
});

test('child activity requires exact saved carrier Run and human authorization precedes check progress', () => {
  const item = backgroundItem();
  item.execution.childSessionId = 'child';
  item.execution.cancelRequested = false;
  item.execution.cancelRequestedAt = null;
  item.execution.status = 'running';
  const run = {
    id: 'child-run',
    sessionId: 'child',
    originStoreId: item.execution.originStoreId,
    originCommandId: `child-start-${item.execution.id}`,
    carrierExecutionId: item.execution.id,
    rootWorkCommandId: item.execution.rootWorkCommandId,
    rootWorkSeq: item.execution.rootWorkSeq,
    isActive: true,
  };
  const effect = {
    id: 'effect',
    runId: run.id,
    sessionId: 'child',
    originStoreId: run.originStoreId,
    rootWorkCommandId: run.rootWorkCommandId,
    rootWorkSeq: run.rootWorkSeq,
    status: 'planned' as const,
    cancelRequestedAt: null,
    authorization: {
      dispatched: false,
      human: {
        interactionId: 'exact',
        state: 'pending' as const,
        revision: '1',
        acceptedDecisionRevision: null,
        accepted: false,
        decision: null,
      },
      check: {
        executionId: 'review',
        status: 'running' as const,
        decision: 'ask_user' as const,
        reason: 'review complete',
        requireApproval: true,
      },
    },
  };
  const facts = {
    item,
    session: item.session,
    upperSeq: '1',
    messages: [],
    modelOutputs: [],
    control: { runs: [run], executions: [effect] },
  };

  for (const status of ['planned', 'dispatching', 'running'] as const) {
    const decision = { ...effect.authorization.check, status };
    const authorization = { dispatched: false, check: decision };
    const checking = { ...effect, authorization };
    const checkingFacts = {
      ...facts,
      control: { runs: [run], executions: [checking] },
    };
    expect(nativeChildActivity(checkingFacts)).toBe(
      status === 'planned' ? '等待自动审核' : '正在自动审核',
    );
    expect(
      nativeChildActivity({
        ...checkingFacts,
        control: {
          runs: [run],
          executions: [
            {
              ...checking,
              authorization: { ...authorization, human: effect.authorization.human },
            },
          ],
        },
      }),
    ).toBe('等待你的批准');
    expect(
      nativeChildActivity({
        ...checkingFacts,
        control: {
          runs: [{ ...run, carrierExecutionId: 'old-carrier' }],
          executions: [checking],
        },
      }),
    ).toBeUndefined();
    for (const mismatched of [
      { ...checking, runId: 'old-run' },
      { ...checking, sessionId: 'other-child' },
      { ...checking, originStoreId: 'other-store' },
      { ...checking, rootWorkCommandId: 'other-work' },
      { ...checking, rootWorkSeq: '999' },
    ]) {
      expect(
        nativeChildActivity({
          ...checkingFacts,
          control: { runs: [run], executions: [mismatched] },
        }),
      ).toBeUndefined();
    }
  }

  expect(nativeChildActivity(facts)).toBe('等待你的批准');
  expect(
    nativeChildActivity({
      ...facts,
      control: { ...facts.control, runs: [{ ...run, carrierExecutionId: 'old-carrier' }] },
    }),
  ).toBeUndefined();
  expect(
    nativeChildActivity({
      ...facts,
      control: { ...facts.control, executions: [{ ...effect, runId: 'old-run' }] },
    }),
  ).toBeUndefined();
  expect(
    nativeChildActivity({
      ...facts,
      control: { ...facts.control, executions: [{ ...effect, rootWorkCommandId: 'other-work' }] },
    }),
  ).toBeUndefined();
  expect(
    nativeChildActivity({
      ...facts,
      control: { ...facts.control, runs: [{ ...run, isActive: false }] },
    }),
  ).toBeUndefined();
  expect(
    nativeChildActivity({
      ...facts,
      item: { ...item, execution: { ...item.execution, cancelRequestedAt: 1 } },
    }),
  ).toBeUndefined();
});

import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { Message } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import type { NativeBackgroundChild } from '../../src/background-bridge';
import type { NativeBridge, NativeSelection } from '../../src/native-bridge';
import { NativeChildDetail } from '../../src/native-child-detail';
import { useNativeEnvironment } from '../../src/native-environment';
import { backgroundItem } from '../background-item.fixture';
import { prepareDesktopDom } from '../native-page-dom.fixture';

test('a failed first child read offers a retry for the exact dispatch and lets the slow retry finish', async () => {
  const dom = new JSDOM('<div id="root"/>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const item = backgroundItem(1, true);
  const later = backgroundItem(2, true);
  later.childRun!.id = 'later-child-run';
  const facts = {
    item,
    session: item.childSession,
    upperSeq: '0',
    messages: [],
    modelOutputs: [],
    presentation: { runs: [], tools: [], executions: [] },
  };
  const bytes = Buffer.from(JSON.stringify(facts));
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let opens = 0;
  const targets: string[] = [];
  const closed: string[] = [];
  let retriedReadId = '';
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
          observationId: 1,
          startIndex: 0,
          nextIndex: 2,
          total: 2,
          complete: true,
          entries: [item, later],
        };
      if (request.method === 'background.child.open') {
        targets.push(request.executionId);
        opens++;
        if (opens === 1) throw Error('fixture_child_read_failed');
        retriedReadId = request.readId;
        await held;
        return {
          kind: 'background.child.opened',
          viewGeneration: 1,
          rootSessionId: 'root',
          viewSelection: 1,
          storeId: 'store',
          observationId: 1,
          readId: request.readId,
          executionId: item.execution.id,
          childSessionId: item.childSession!.id,
          childRunId: item.childRun!.id,
          wireBytes: String(bytes.length),
          wireHash: createHash('sha256').update(bytes).digest('hex'),
        };
      }
      if (request.method === 'background.child.read') {
        const chunk = bytes.subarray(request.offset, request.offset + request.limit);
        const nextOffset = request.offset + chunk.length;
        return {
          kind: 'background.child.chunk',
          readId: request.readId,
          offset: request.offset,
          nextOffset,
          eof: nextOffset === bytes.length,
          data: chunk.toString('base64'),
        };
      }
      if (request.method === 'background.child.close') closed.push(request.readId);
      return null;
    },
  };
  let environment!: ReturnType<typeof useNativeEnvironment>;
  const pendingFrames: { busy: string | null; error: boolean; welcome: boolean }[] = [];
  function Harness() {
    environment = useNativeEnvironment({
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
      } as unknown as NativeSelection,
      revision: 1,
      unavailable: false,
      onChanged: async () => {},
    });
    useLayoutEffect(() => {
      if (!environment.child?.facts)
        pendingFrames.push({
          busy:
            dom.window.document
              .querySelector('[aria-label="会话消息"]')
              ?.getAttribute('aria-busy') ?? null,
          error: !!dom.window.document.querySelector('.native-child-read-error'),
          welcome: !!dom.window.document.querySelector('.welcome'),
        });
    });
    return (
      <NativeChildDetail
        child={environment.child}
        generation={1}
        storeId="store"
        sessionId="child"
        executionId={item.execution.id}
        readActive
        onRetry={environment.refreshChild}
        onTitleChange={() => {}}
      />
    );
  }
  const wait = async (milliseconds: number) =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, milliseconds));
    });
  try {
    await act(async () => root.render(<Harness />));
    expect(dom.window.document.querySelector('[aria-label="正在加载聊天"]')).not.toBeNull();
    await act(async () => environment.openChild('child', item.execution.id));
    expect(environment.child?.error).toBe('fixture_child_read_failed');
    const alert = dom.window.document.querySelector('.native-child-read-error [role="alert"]')!;
    expect(alert.textContent).toBe('无法读取子 Agent 记录。');
    expect(dom.window.document.querySelector('.welcome')).toBeNull();
    expect(dom.window.document.querySelector('[aria-label="正在加载聊天"]')).toBeNull();
    const retry = dom.window.document.querySelector<HTMLButtonElement>(
      '.native-child-read-error button',
    )!;
    expect(retry.textContent).toBe('重新读取');
    expect(retry.disabled).toBe(false);
    await act(async () => {
      retry.click();
      retry.click();
    });
    expect(opens).toBe(2);
    expect(targets).toEqual([item.execution.id, item.execution.id]);
    expect(retry.disabled).toBe(true);
    expect(environment.child?.loading).toBe(true);
    // The next timer fires after 1000 ms while the exact retry is still held.
    await wait(1250);
    expect(opens).toBe(2);
    expect(closed).not.toContain(retriedReadId);
    expect(dom.window.document.querySelector('.native-child-read-error [role="alert"]')).toBe(
      alert,
    );
    expect(dom.window.document.querySelector('.welcome')).toBeNull();
    await act(async () => release());
    await wait(20);
    expect(environment.child?.loading).toBe(false);
    expect(environment.child?.error).toBeUndefined();
    expect(environment.child?.facts?.session.id).toBe('child');
    // Only a successfully verified empty log can admit the empty-history state.
    expect(
      dom.window.document.querySelector('[aria-label="会话消息"]')?.getAttribute('aria-busy'),
    ).toBe('false');
    expect(dom.window.document.querySelector('.native-child-read-error')).toBeNull();
    expect(dom.window.document.querySelector('.welcome')).not.toBeNull();
    expect(pendingFrames.length).toBeGreaterThan(2);
    expect(
      pendingFrames.every((frame) => (frame.busy === 'true' || frame.error) && !frame.welcome),
    ).toBe(true);
    await wait(1100);
    expect(opens).toBe(2);
    expect(dom.window.document.body.textContent).not.toContain('fixture_child_read_failed');
  } finally {
    release();
    await act(async () => root.unmount());
    restoreLayout();
    dom.window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('automatic child retries retain verified messages through repeated child and directory failures', async () => {
  const dom = new JSDOM('<div id="root"/>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const frames: string[] = [];
  let sawTranscript = false;
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const item = backgroundItem(1, true);
  const facts = {
    item,
    session: item.childSession,
    upperSeq: '1',
    messages: [
      {
        id: 'child-message',
        sessionId: 'child',
        seq: '1',
        role: 'assistant',
        status: 'incomplete',
        runId: item.childRun!.id,
        content: 'Saved child progress',
      },
    ],
    modelOutputs: [],
    presentation: { runs: [], tools: [], executions: [] },
  };
  const bytes = Buffer.from(JSON.stringify(facts));
  let opens = 0;
  let revision = 1;
  let directoryFail = false;
  let childFail = false;
  let directoryReads = 0;
  const bridge: NativeBridge = {
    watch: () => () => {},
    async request(request) {
      if (request.method === 'background.open') {
        directoryReads++;
        if (directoryFail) throw Error('directory_offline');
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
      }
      if (request.method === 'background.child.open') {
        opens++;
        if (childFail) throw Error('fixture_child_read_failed');

        return {
          kind: 'background.child.opened',
          viewGeneration: 1,
          rootSessionId: 'root',
          viewSelection: 1,
          storeId: 'store',
          observationId: 1,
          readId: request.readId,
          executionId: item.execution.id,
          childSessionId: item.childSession!.id,
          childRunId: item.childRun!.id,
          wireBytes: String(bytes.length),
          wireHash: createHash('sha256').update(bytes).digest('hex'),
        };
      }
      if (request.method === 'background.child.read') {
        const chunk = bytes.subarray(request.offset, request.offset + request.limit);
        const nextOffset = request.offset + chunk.length;
        return {
          kind: 'background.child.chunk',
          readId: request.readId,
          offset: request.offset,
          nextOffset,
          eof: nextOffset === bytes.length,
          data: chunk.toString('base64'),
        };
      }
      return null;
    },
  };
  let environment!: ReturnType<typeof useNativeEnvironment>;
  function Harness() {
    environment = useNativeEnvironment({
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
      } as unknown as NativeSelection,
      revision,
      unavailable: false,
      onChanged: async () => {},
    });
    useLayoutEffect(() => {
      const text = dom.window.document.body.textContent ?? '';
      if (text.includes('Saved child progress')) sawTranscript = true;
      if (sawTranscript) frames.push(text);
    });
    return (
      <NativeChildDetail
        child={environment.child}
        generation={1}
        storeId="store"
        sessionId="child"
        executionId={item.execution.id}
        readActive
        onRetry={environment.refreshChild}
        onTitleChange={() => {}}
      />
    );
  }
  const wait = async (milliseconds: number) =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, milliseconds));
    });
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => environment.openChild('child', item.execution.id));
    await wait(30);
    expect(environment.child?.facts?.messages[0]?.content).toBe('Saved child progress');
    expect(environment.child?.facts?.session.id).toBe('child');
    const savedMessage = dom.window.document.querySelector('[data-message-id="child-message"]');
    expect(savedMessage).not.toBeNull();
    childFail = true;
    revision++;
    await act(async () => root.render(<Harness />));
    expect(environment.child?.error).toBe('fixture_child_read_failed');
    expect(environment.child?.facts?.session.id).toBe('child');
    expect(dom.window.document.querySelector('[data-message-id="child-message"]')).toBe(
      savedMessage,
    );
    expect(
      dom.window.document.querySelector('.native-child-read-error [role="alert"]')?.textContent,
    ).toBe('子 Agent 记录刷新失败。下方保留上次读取的内容。');
    directoryFail = true;
    revision++;
    await act(async () => root.render(<Harness />));
    expect(environment.child?.facts?.session.id).toBe('child');
    await wait(400);
    expect(environment.child?.facts?.messages[0]?.content).toBe('Saved child progress');
    expect(environment.child?.error).toBe('fixture_child_read_failed');
    const reads = directoryReads;
    await wait(1200);
    expect(directoryReads).toBeGreaterThan(reads);
    expect(environment.child?.facts?.messages[0]?.content).toBe('Saved child progress');
    directoryFail = false;
    childFail = false;
    const deadline = Date.now() + 5000;
    while (environment.child?.error && Date.now() < deadline) await wait(25);
    expect(environment.child?.error).toBeUndefined();
    expect(environment.child?.loading).toBe(false);
    expect(dom.window.document.querySelector('.native-child-read-error')).toBeNull();
    expect(environment.child?.facts?.messages[0]?.content).toBe('Saved child progress');
    expect(opens).toBeGreaterThan(2);
    expect(frames.length).toBeGreaterThan(5);
    expect(frames.every((text) => text.includes('Saved child progress'))).toBe(true);
    expect(dom.window.document.body.textContent).toContain('Saved child progress');
  } finally {
    await act(async () => root.unmount());
    restoreLayout();
    dom.window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}, 10000);

test('child live Shell commands keep the same expanded row through fresh snapshots and the exact receipt handoff', async () => {
  const dom = new JSDOM('<div id="root"/>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const item = backgroundItem(1, true);
  const execution = {
    ...item.execution,
    id: 'live-shell',
    sessionId: 'child',
    runId: item.childRun!.id,
    kind: 'tool' as const,
    definitionId: 'shell.execute',
  };
  const command = 'printf "%s" "雪🙂"\n# exact live command';
  const liveFact = {
    messageId: 'native-execution:live-shell',
    executionId: execution.id,
    definitionId: execution.definitionId,
    definitionVersion: '1',
    status: execution.status,
    resultRevision: execution.resultRevision,
    inputSource: {
      storeId: 'store',
      sessionId: 'child',
      runId: item.childRun!.id,
      toolCallId: 'original-call',
    },
    shellInput: {
      operation: 'execute' as const,
      shellId: 'original-shell',
      command,
      commandOffset: 0,
      commandNextOffset: null,
    },
  };
  let facts: NativeBackgroundChild = {
    item,
    session: item.childSession!,
    upperSeq: '0',
    messages: [],
    modelOutputs: [],
    presentation: {
      runs: [item.childRun!],
      tools: [],
      executions: [execution],
      liveTools: [liveFact],
    },
  };
  const writes: string[] = [];
  const render = () =>
    act(async () =>
      root.render(
        <NativeChildDetail
          child={{
            scope: 'fixture',
            sessionId: 'child',
            executionId: item.execution.id,
            loading: false,
            facts,
          }}
          generation={1}
          storeId="store"
          sessionId="child"
          executionId={item.execution.id}
          readActive
          onTitleChange={() => {}}
          writeClipboardText={async (text) => {
            writes.push(text);
          }}
        />,
      ),
    );
  try {
    await render();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('.shell-activity button.tool-activity-summary')!
        .click(),
    );
    let row = host.querySelector<HTMLElement>('.shell-activity')!;
    expect(row).not.toBeNull();
    const commandNode = row.querySelector('.shell-command-text')!;
    expect(commandNode.textContent).toBe(command);
    expect(row.querySelector('.shell-command-block')?.getAttribute('data-preview')).toBeNull();
    await act(async () =>
      row.querySelector<HTMLButtonElement>('[data-slot="code-block-copy-button"]')!.click(),
    );
    expect(writes).toEqual([command]);
    expect(host.textContent).not.toContain('命令执行成功');

    facts = { ...facts, presentation: { ...facts.presentation!, liveTools: [{ ...liveFact }] } };
    await render();
    expect(host.querySelector('.shell-activity') === row).toBe(true);
    expect(row.querySelector('.shell-command-text') === commandNode).toBe(true);

    facts = { ...facts, presentation: { ...facts.presentation!, liveTools: [] } };
    await render();
    expect(host.querySelector('.shell-activity') === null).toBe(true);
    expect(host.querySelector('[data-slot="code-block-copy-button"]') === null).toBe(true);

    const preview = `${command}…`;
    facts = {
      ...facts,
      presentation: {
        ...facts.presentation!,
        liveTools: [
          {
            ...liveFact,
            target: preview,
            shellInput: { operation: 'execute', shellId: 'original-shell' },
          },
        ],
      },
    };
    await render();
    row = host.querySelector('.shell-activity')!;
    expect(row.querySelector('.shell-command-text')?.textContent).toBe(preview);
    expect(row.querySelector('.shell-command-preview-label')?.textContent).toContain('命令摘要');
    expect(row.querySelector('[data-slot="code-block-copy-button"]')).toBeNull();

    const previewNode = row.querySelector('.shell-command-text')!;
    const receipt: Message = {
      id: 'saved-receipt',
      sessionId: 'child',
      runId: item.childRun!.id,
      seq: '1',
      role: 'tool',
      status: 'complete',
      content: 'original saved Tool receipt',
      sourceIds: [execution.id],
      toolCallId: 'original-call',
    };
    facts = {
      ...facts,
      upperSeq: '1',
      messages: [receipt],
      presentation: {
        ...facts.presentation!,
        tools: [{ ...liveFact, messageId: receipt.id, status: 'succeeded', resultRevision: '1' }],
        executions: [{ ...execution, status: 'succeeded', resultRevision: '1' }],
        liveTools: [],
      },
    };
    await render();
    expect(host.querySelectorAll('.shell-activity')).toHaveLength(1);
    expect(host.querySelector('.shell-activity') === row).toBe(true);
    expect(row.querySelector('.shell-command-text') === previewNode).toBe(true);
    expect(previewNode.textContent).toBe(command);
    expect(row.textContent).toContain('original saved Tool receipt');
    expect(row.querySelector('[data-slot="code-block-copy-button"]')).not.toBeNull();
    expect(writes).toEqual([command]);
  } finally {
    await act(async () => root.unmount());
    restoreLayout();
    dom.window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('retained child history freezes at its last observation and a reopened timeout keeps its reason', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const item = backgroundItem(1, true);
  const original = item.childRun!;
  const createdAt = Date.now() - 59 * 60000;
  const deadlineAt = createdAt + 30 * 60000;
  const observedAt = createdAt + 40000;
  const active = { ...original, createdAt, deadlineAt };
  const stopped = {
    ...active,
    status: 'cancelled' as const,
    isActive: false,
    finishedAt: deadlineAt + 10000,
    reason: 'child_deadline_exceeded',
  };
  const messages: Message[] = [
    {
      id: 'child-assignment',
      sessionId: 'child',
      runId: original.id,
      seq: '1',
      role: 'user',
      status: 'complete',
      content: 'Review the proposal',
    },
    {
      id: 'child-progress',
      sessionId: 'child',
      runId: original.id,
      seq: '2',
      role: 'assistant',
      status: 'incomplete',
      content: 'Saved progress',
    },
  ];
  const render = (run: typeof active, loading: boolean) =>
    act(async () =>
      root.render(
        <NativeChildDetail
          child={{
            scope: 'fixture',
            sessionId: 'child',
            executionId: item.execution.id,
            loading,
            observedAt,
            facts: {
              item: { ...item, childRun: run },
              session: item.childSession!,
              upperSeq: '2',
              messages,
              modelOutputs: [],
              presentation: { runs: [run], tools: [], executions: [] },
            },
          }}
          generation={1}
          storeId="store"
          sessionId="child"
          executionId={item.execution.id}
          readActive
          onTitleChange={() => {}}
        />,
      ),
    );
  try {
    await render(active, true);
    const clock = () => host.querySelector('.agent-turn-running')?.textContent;
    expect(clock()).toBe('进行中 40 秒');
    expect(host.textContent).toContain('Saved progress');
    await render(active, false);
    expect(clock()).toBe('进行中 30 分 0 秒');
    await render(stopped, false);
    expect(clock()).toBeUndefined();
    expect(host.textContent).toContain('子 Agent 达到 30 分钟执行时限，已停止');
    expect(host.textContent).not.toContain('你已停止');
    expect(host.textContent).toContain('用时 30 分 10 秒');
  } finally {
    await act(async () => root.unmount());
    restoreLayout();
    dom.window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

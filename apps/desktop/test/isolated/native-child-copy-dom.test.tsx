import { expect, test } from 'bun:test';
import type { Message, ModelOutputSnapshot } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { NativeBackgroundChild } from '../../src/background-bridge';
import { NativeChildDetail, type NativeChildDetailProps } from '../../src/native-child-detail';
import { NativeDisplayCache } from '../../src/native-display-cache';
import { backgroundItem } from '../background-item.fixture';

const code = 'const complete = true;\nconst second = "雪🙂";\n';
const content = `\`\`\`ts\n${code}\`\`\``;
const preview = '```ts\nconst complete = tr';
function childFacts(
  sessionId = 'child',
  storeId = 'store',
  fullContent = content,
): NativeBackgroundChild {
  const original = backgroundItem(1, true);
  const session = { ...original.childSession!, id: sessionId };
  const item = {
    ...original,
    childSession: session,
    execution: { ...original.execution, childSessionId: sessionId, originStoreId: storeId },
  };
  const snapshot: ModelOutputSnapshot = {
    storeId,
    sessionId,
    rootSessionId: 'root',
    runId: 'run',
    executionId: 'model-execution',
    originCommandId: 'command',
    rootWorkCommandId: 'command',
    rootWorkSeq: '1',
    attempt: 1,
    status: 'succeeded',
    bodyHash: 'a'.repeat(64),
    bodyBytes: '1',
    contentBytes: String(Buffer.byteLength(fullContent)),
    reasoningBytes: '0',
    snapshotCursor: '1',
    output: { content: fullContent, reasoning: '', toolCalls: [], complete: true },
  };
  const message: Message = {
    id: 'model',
    sessionId,
    runId: 'run',
    seq: '1',
    role: 'assistant',
    status: 'complete',
    content: preview,
    outputBody: {
      kind: 'model_output',
      executionId: snapshot.executionId,
      complete: true,
      contentBytes: snapshot.contentBytes,
      reasoningBytes: '0',
      toolCallCount: 0,
    },
  };
  return {
    item,
    session,
    upperSeq: '1',
    messages: [message],
    modelOutputs: [{ messageId: message.id, snapshot }],
    presentation: {
      runs: [
        {
          id: 'run',
          sessionId,
          originStoreId: storeId,
          status: 'completed',
          isActive: false,
          createdAt: 1000,
          finishedAt: 2000,
          reason: null,
        },
      ],
      tools: [],
      executions: [],
    },
  };
}
async function fixture(
  run: (f: {
    host: HTMLElement;
    writes: string[];
    render: (
      facts: NativeBackgroundChild,
      options?: {
        bridge?: NativeChildDetailProps['bridge'];
        outputCache?: NativeChildDetailProps['outputCache'];
        generation?: number;
        executionId?: string;
        storeId?: string;
        readActive?: boolean;
        loading?: boolean;
        renderTurnOutputs?: NativeChildDetailProps['renderTurnOutputs'];
        reportFocus?: NativeChildDetailProps['reportFocus'];
        onReportFocused?: NativeChildDetailProps['onReportFocused'];
      },
    ) => Promise<void>;
    click: (label: string) => Promise<void>;
  }) => Promise<void>,
) {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  Object.defineProperty(dom.window.navigator, 'language', { value: 'zh-CN' });
  const keys = [
    'window',
    'document',
    'HTMLElement',
    'IS_REACT_ACT_ENVIRONMENT',
    'getComputedStyle',
    'requestAnimationFrame',
    'cancelAnimationFrame',
  ] as const;
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host),
    writes: string[] = [];
  const writer = async (text: string) => {
    writes.push(text);
  };
  try {
    await run({
      host,
      writes,
      render: async (facts, options = {}) =>
        act(async () =>
          root.render(
            <NativeChildDetail
              child={{
                scope: 'fixture',
                sessionId: facts.session.id,
                executionId: options.executionId,
                loading: options.loading ?? false,
                facts,
              }}
              bridge={options.bridge}
              outputCache={options.outputCache}
              previewScope={{ viewSelection: 7, historyEpoch: 2 }}
              generation={options.generation ?? 1}
              storeId={options.storeId ?? 'store'}
              sessionId={facts.session.id}
              executionId={options.executionId}
              reportFocus={options.reportFocus}
              onReportFocused={options.onReportFocused}
              readActive={options.readActive ?? true}
              onTitleChange={() => {}}
              writeClipboardText={writer}
              renderTurnOutputs={options.renderTurnOutputs}
            />,
          ),
        ),
      click: async (label) =>
        act(async () => {
          const button = [...host.querySelectorAll('button')].find(
            (node) => node.textContent === label || node.getAttribute('aria-label') === label,
          );
          expect(button).toBeDefined();
          button!.click();
        }),
    });
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test('child model header localizes only the observed effort and stays outside the transcript', async () =>
  fixture(async (f) => {
    const facts = childFacts();
    const runId = facts.item.childRun!.id;
    const executionId = facts.item.execution.id;
    const header = () => f.host.querySelector('.native-child-detail > header');
    await f.render(facts, { executionId });
    expect(header()).toBeNull();
    const conversation = f.host.querySelector('.conversation');
    const show = async (
      model: NonNullable<NativeBackgroundChild['presentation']>['dispatchModel'],
    ) =>
      f.render(
        { ...facts, presentation: { ...facts.presentation!, dispatchModel: model } },
        { executionId },
      );
    const name = 'long-model-name-'.repeat(6);
    await show({ runId, name, reasoningEffort: 'xhigh' });
    const first = header();
    expect(first?.textContent).toBe(`${name}·极高`);
    expect(first?.querySelector('.native-child-model-name')?.getAttribute('title')).toBe(
      `模型：${name}`,
    );
    expect(first?.querySelector('button')).toBeNull();
    expect(conversation?.textContent).not.toContain(name);
    await show({ runId, name, reasoningEffort: 'none' });
    expect(header()).toBe(first);
    expect(header()?.textContent).toBe(`${name}·关闭`);
    await show({ runId, name });
    expect(header()?.textContent).toBe(name);
    await show({ runId: 'different-run', name: 'other', reasoningEffort: 'high' });
    expect(header()).toBeNull();
    expect(f.host.querySelector('.conversation')).toBe(conversation);
  }));

test('child history places assignments and delivered guidance in their original message order', async () =>
  fixture(async (f) => {
    const facts = childFacts();
    const executionId = facts.item.execution.id;
    const run = facts.item.childRun!;
    const original: Message = {
      id: 'exact-instruction',
      sessionId: facts.session.id,
      runId: run.id,
      seq: '2',
      role: 'user',
      status: 'complete',
      inputKind: 'input.follow_up',
      originCommandId: run.originCommandId,
      sourceIds: [run.originCommandId],
      content: '复核补充凭证并注明订单归属月份。',
    };
    facts.messages.unshift(
      {
        ...original,
        id: 'older-instruction',
        runId: 'previous-child-run',
        seq: '1',
        inputKind: undefined,
        originCommandId: 'child-start-previous',
        sourceIds: ['child-start-previous', 'previous'],
        content: '旧派发要求',
      },
      original,
    );
    facts.messages[2]!.seq = '3';
    facts.messages[2]!.runId = run.id;
    const guidanceId = `agent-control-${'a'.repeat(64)}-input`;
    const guidanceText = '补记门店B，保留原始付款时间。';
    const delivered: Message = {
      ...original,
      id: 'delivered-guidance',
      seq: '4',
      inputKind: 'input.steer',
      originCommandId: guidanceId,
      sourceIds: [guidanceId],
      content: JSON.stringify({
        carrierExecutionId: executionId,
        content: guidanceText,
        kind: 'agent_message',
        sourceExecutionId: 'guidance-tool',
        sourceSessionId: 'root',
      }),
    };
    facts.messages.push(delivered, {
      ...delivered,
      id: 'ordinary-user',
      seq: '5',
      sourceIds: ['user-origin'],
      originCommandId: 'user-origin',
      content: '{"example":"这是用户原文"}',
    });
    facts.upperSeq = '5';
    facts.presentation!.steering = [{ messageId: delivered.id, dispatchId: executionId }];
    const focused: number[] = [];
    await f.render(facts, {
      executionId,
      reportFocus: { requestId: 4 },
      onReportFocused: (requestId) => focused.push(requestId),
    });
    expect(f.host.querySelector('[aria-label="任务指令"]')).toBeNull();
    const conversation = f.host.querySelector('.conversation')!;
    expect(
      [...conversation.querySelectorAll('article[data-message-id]')].map((row) =>
        row.getAttribute('data-message-id'),
      ),
    ).toEqual(['older-instruction', original.id, 'model', delivered.id, 'ordinary-user']);
    expect(conversation.querySelector(`[data-message-id="${original.id}"]`)?.textContent).toContain(
      original.content,
    );
    expect(
      conversation.querySelector(`[data-message-id="${delivered.id}"]`)?.textContent,
    ).toContain(guidanceText);
    expect(conversation.textContent).not.toContain('carrierExecutionId');
    expect(conversation.textContent).toContain('{"example":"这是用户原文"}');
    expect(focused).toEqual([4]);
  }));

test('a failed dispatch with no reply opens its original assignment in the message flow', async () =>
  fixture(async (f) => {
    const facts = childFacts();
    const executionId = facts.item.execution.id;
    const run = { ...facts.item.childRun!, status: 'failed' as const, isActive: false };
    facts.item = {
      ...facts.item,
      childRun: run,
      execution: { ...facts.item.execution, status: 'failed' },
    };
    facts.presentation!.runs.push(run);
    const assignment: Message = {
      id: 'failed-assignment',
      sessionId: facts.session.id,
      runId: run.id,
      seq: '2',
      role: 'user',
      status: 'complete',
      content: '核对试点回滚时的账务操作。',
      sourceIds: [run.originCommandId, executionId],
    };
    facts.messages.push(assignment);
    facts.upperSeq = assignment.seq;

    const focuses: number[] = [];
    await f.render(facts, {
      executionId,
      reportFocus: { requestId: 5, runId: run.id },
      onReportFocused: (requestId) => focuses.push(requestId),
    });
    expect(f.host.ownerDocument.activeElement?.getAttribute('data-message-id')).toBe(assignment.id);
    expect(f.host.ownerDocument.activeElement?.textContent).toContain(assignment.content);
    expect(focuses).toEqual([5]);
  }));

test('child automatically shows the verified body and rejected replacement revokes copy until a valid body returns', async () =>
  fixture(async (f) => {
    const facts = childFacts();
    await f.render(facts);
    const oldCode = f.host.querySelector<HTMLButtonElement>(
      '[data-slot="code-block-copy-button"]',
    )!;
    await f.click('复制代码');
    expect(f.writes).toEqual([code]);
    expect(f.host.querySelector('.model-output-message > button')).toBeNull();
    expect(f.host.querySelector('.model-output-message > p')).toBeNull();
    const rejected = childFacts();
    rejected.modelOutputs[0]!.snapshot.executionId = 'wrong-execution';
    await f.render(rejected);
    expect(f.host.querySelector('pre code')?.textContent).toBe('const complete = tr\n');
    expect(
      f.host.querySelector('[data-slot="code-block-copy-button"]')?.getAttribute('aria-disabled'),
    ).toBe('true');
    await f.click('复制本轮Agent回复');
    expect(f.writes).toEqual([code, '']);
    await act(async () => oldCode.click());
    expect(f.writes).toEqual([code, '']);
    await f.render(facts);
    await f.click('复制代码');
    await f.click('复制本轮Agent回复');
    expect(f.writes).toEqual([code, '', code, content]);
  }));

test('child pause preserves disabled copy feedback and code DOM, and resuming keeps automatic body copy accurate', async () =>
  fixture(async (f) => {
    const facts = childFacts();
    await f.render(facts);
    await f.click('复制代码');
    const button = f.host.querySelector<HTMLButtonElement>('[data-slot="code-block-copy-button"]')!;
    const pre = f.host.querySelector('pre');
    await f.render(facts, { loading: true });
    expect(f.host.querySelector('pre')).toBe(pre);
    expect(f.host.querySelector('[data-slot="code-block-copy-button"]') === button).toBe(true);
    expect(button.getAttribute('data-copy-state')).toBe('copied');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await act(async () => button.click());
    expect(f.writes).toEqual([code]);
    await f.render(facts);
    expect(f.host.querySelector('pre')).toBe(pre);
    expect(f.host.querySelector('[data-slot="code-block-copy-button"]') === button).toBe(true);
    expect(button.getAttribute('data-copy-state')).toBe('copied');
    await f.render(facts, { readActive: false });
    expect(f.host.querySelector('[data-slot="code-block-copy-button"]') === button).toBe(true);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await act(async () => button.click());
    expect(f.writes).toEqual([code]);
    expect(f.host.querySelector('.model-output-message > button')).toBeNull();
    await f.render(facts);
    expect(f.host.querySelector('[data-slot="code-block-copy-button"]') === button).toBe(true);
    await act(async () => button.click());
    expect(f.writes).toEqual([code, code]);
  }));

test('child copy eligibility does not survive a rejected replacement snapshot or cross child, store and generation identity', async () =>
  fixture(async (f) => {
    for (const target of ['snapshot', 'child', 'store', 'generation'] as const) {
      await f.render(childFacts());
      expect(f.host.querySelector('[data-slot="code-block-copy-button"]')).not.toBeNull();
      const facts = childFacts(
        target === 'child' ? 'other-child' : 'child',
        target === 'store' ? 'other-store' : 'store',
      );
      // Same message ID and full text, but the reader must reject this snapshot's ownership.
      facts.modelOutputs[0]!.snapshot = {
        ...facts.modelOutputs[0]!.snapshot,
        executionId: 'wrong-execution',
      };
      await f.render(facts, {
        storeId: target === 'store' ? 'other-store' : 'store',
        generation: target === 'generation' ? 2 : 1,
      });
      expect(f.host.querySelector('pre code')?.textContent).toBe('const complete = tr\n');
      expect(
        f.host.querySelector('[data-slot="code-block-copy-button"]')?.getAttribute('aria-disabled'),
      ).toBe('true');
      await f.click('复制本轮Agent回复');
    }
    expect(f.writes).toEqual(['', '', '', '']);
  }));

test('valid child, store, generation and execution replacements retire old controls and publish only the new body', async () =>
  fixture(async (f) => {
    for (const target of ['child', 'store', 'generation', 'execution'] as const) {
      await f.render(childFacts());
      const oldCode = f.host.querySelector<HTMLButtonElement>(
        '[data-slot="code-block-copy-button"]',
      )!;
      const replacementCode = `const replacement = "${target}";\n`;
      const replacementContent = `\`\`\`ts\n${replacementCode}\`\`\``;
      const storeId = target === 'store' ? 'other-store' : 'store';
      const facts = childFacts(
        target === 'child' ? 'other-child' : 'child',
        storeId,
        replacementContent,
      );
      if (target === 'execution') facts.item.execution.id = 'other-execution';
      await f.render(facts, {
        storeId,
        generation: target === 'generation' ? 2 : 1,
        executionId: target === 'execution' ? 'other-execution' : undefined,
      });
      const count = f.writes.length;
      await act(async () => oldCode.click());
      expect(f.writes).toHaveLength(count);
      expect(f.host.querySelector('pre code')?.textContent).toBe(replacementCode);
      await f.click('复制代码');
      expect(f.writes.at(-1)).toBe(replacementCode);
      await f.click('复制本轮Agent回复');
      expect(f.writes.at(-1)).toBe(replacementContent);
    }
  }));

test('child output slot uses the original child turn and preserves the shown card while reading pauses', async () =>
  fixture(async (f) => {
    const facts = childFacts();
    const renderTurnOutputs: NonNullable<NativeChildDetailProps['renderTurnOutputs']> = ({
      turnId,
    }) => <span data-output-turn={turnId}>原子产物</span>;
    await f.render(facts, { renderTurnOutputs });
    const card = f.host.querySelector('[data-output-turn]')!;
    expect(card).not.toBeNull();
    expect(JSON.parse(card.getAttribute('data-output-turn')!)).toEqual([
      'native-run',
      'store',
      'child',
      'run',
    ]);
    await f.render(facts, { renderTurnOutputs, readActive: false });
    expect(f.host.querySelector('[data-output-turn]')).toBe(card);
    await f.render(facts, { renderTurnOutputs, loading: true });
    expect(f.host.querySelector('[data-output-turn]')).toBe(card);
    await f.render(childFacts('other-child'), { renderTurnOutputs });
    expect(
      JSON.parse(f.host.querySelector('[data-output-turn]')!.getAttribute('data-output-turn')!),
    ).toEqual(['native-run', 'store', 'other-child', 'run']);
    expect(f.host.querySelector('[data-output-turn]')).not.toBe(card);
  }));

function liveChild(text: string) {
  const facts = childFacts();
  const message = facts.messages[0]!;
  delete message.outputBody;
  message.content = text;
  message.sourceIds = ['model-execution'];
  message.status = 'incomplete';
  facts.modelOutputs = [];
  Object.assign(facts.presentation!.runs[0]!, {
    status: 'running',
    isActive: true,
    finishedAt: null,
  });
  return facts;
}

test('a remounted child may display its saved prefix without promoting it to a verified copy', async () =>
  fixture(async (f) => {
    const facts = childFacts();
    const message = facts.messages[0]!;
    message.status = 'incomplete';
    message.outputBody!.complete = false;
    facts.modelOutputs = [];
    facts.presentation!.modelHandles = [{ messageId: message.id, handle: 'new-read' }];
    Object.assign(facts.presentation!.runs[0]!, {
      status: 'running',
      isActive: true,
      finishedAt: null,
    });
    const outputCache: NonNullable<NativeChildDetailProps['outputCache']> =
      new NativeDisplayCache();
    const reading = JSON.stringify([1, 'store', 'child', undefined]);
    outputCache.set(
      JSON.stringify([
        reading,
        facts.session.contextSelectionId,
        message.id,
        message.runId,
        message.outputBody!.executionId,
      ]),
      { text: content },
    );
    await f.render(facts, { outputCache });
    expect(f.host.querySelector('pre code')?.textContent).toContain('const second');
    expect(
      f.host.querySelector('[data-slot="code-block-copy-button"]')?.getAttribute('aria-disabled'),
    ).toBe('true');
    await f.render(facts, { outputCache, generation: 2 });
    expect(f.host.textContent).not.toContain('const second');
    await f.render(
      { ...facts, messages: [{ ...message, content: 'different prefix' }] },
      { outputCache },
    );
    expect(f.host.textContent).not.toContain('const second');
  }));

test('child paints public suffixes between saved checkpoints and rejects late previews after pause', async () =>
  fixture(async (f) => {
    const saved = '# 线索\n\n已保存';
    const facts = liveChild(saved);
    const live = `${saved}**实时**`;
    const calls: number[] = [];
    const held = Promise.withResolvers<{ kind: 'reply.preview'; text: string; done: boolean }>();
    const bridge = {
      request: async (input: { method: string; offset: number }) => {
        if (input.method !== 'reply.preview') throw Error('unexpected');
        calls.push(input.offset);
        return input.offset === 0
          ? { kind: 'reply.preview', text: live, done: false }
          : held.promise;
      },
    } as NativeChildDetailProps['bridge'];
    await f.render(facts, { bridge });
    await act(async () => {
      await Bun.sleep(45);
    });
    expect(calls).toEqual([0, live.length]);
    expect(f.host.querySelector('strong')?.textContent).toBe('实时');
    await f.render(facts, { bridge, readActive: false });
    held.resolve({ kind: 'reply.preview', text: '迟到', done: false });
    await act(async () => {
      await Bun.sleep(40);
    });
    expect(f.host.textContent).not.toContain('迟到');
  }));

test('a completed long child reply keeps Markdown when the formatting worker is unavailable', async () =>
  fixture(async (f) => {
    const lead = '# 客户端线索\n\n**简要结论**\n\n|客户端|状态|\n|---|---|\n|TUI|已完成|\n\n';
    const source = lead + '说明内容。'.repeat(1800);
    const worker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      value: class {
        constructor() {
          throw Error('unavailable');
        }
      },
    });
    try {
      await f.render(liveChild(lead));
      expect(f.host.querySelector('h1')?.textContent).toBe('客户端线索');
      const facts = childFacts('child', 'store', source);
      facts.messages[0]!.content = lead;
      await f.render(facts);
      expect(f.host.querySelector('h1')?.textContent).toBe('客户端线索');
      expect(f.host.querySelector('strong')?.textContent).toBe('简要结论');
      expect(f.host.querySelector('td')?.textContent).toBe('TUI');
      expect(f.host.textContent).not.toContain('|---|');
      await f.click('复制本轮Agent回复');
      expect(f.writes).toEqual([source]);
    } finally {
      if (worker) Object.defineProperty(globalThis, 'Worker', worker);
      else Reflect.deleteProperty(globalThis, 'Worker');
    }
  }));

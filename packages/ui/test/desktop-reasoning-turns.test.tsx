import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { BrowserTasksContext } from '../src/desktop/BrowserTaskCard';
import { Conversation } from '../src/desktop/Conversation';
import { ToolActivity } from '../src/desktop/ToolActivity';
import type { Message } from '../src/desktop/types';
import {
  terminal,
  thinking,
  traceHeadings,
  user,
  withConversationRoot,
} from './desktop-reasoning-turns/fixture';
import { registerRenderingTests } from './desktop-reasoning-turns/rendering.cases';

registerRenderingTests();

test('a bound browser card breaks the trace at the first action and keeps subsequent groups in order', async () => {
  await withConversationRoot(async (host, root) => {
    const tool = (id: string, toolName = 'read_file'): Message => ({
      id,
      turnId: 'run',
      role: 'tool',
      text: '',
      toolName,
      target: id,
      settled: true,
      status: 'completed',
    });
    const first = tool('查看页面', 'browser_execute');
    const again = tool('检查路线', 'browser_execute');
    const before = [tool('before.md'), tool('another.md')];
    const after = [tool('after.md'), tool('next.md')];
    const page = { title: 'Example', sequence: 1, controlled: true, control: 'active' as const };
    const draw = (messages: Message[], bound = true) =>
      act(async () => {
        root.render(
          <BrowserTasksContext.Provider value={new Map(bound ? [['run', page]] : [])}>
            <Conversation
              traceTurns
              selected
              connected
              loading={false}
              messages={messages}
              saveReading={() => {}}
              turnActivity={{ turnId: 'run', status: 'running' }}
            />
          </BrowserTasksContext.Provider>,
        );
      });
    const rows = () => [...host.querySelectorAll('.conversation-trace, .browser-task')];
    const toggle = (item: Element) =>
      item.querySelector<HTMLButtonElement>(':scope > .conversation-trace-trigger');
    const start = [...before, first, after[0]!];
    await draw(start, false);
    expect(rows()).toHaveLength(1);
    await draw(start);
    const [preceding, card, following] = rows();
    expect(rows()).toHaveLength(3);
    expect(card?.querySelector('.browser-task-heading')?.textContent).toBe('查看页面');
    expect(card?.closest('.agent-turn-content,.conversation-trace')).toBeNull();
    expect(toggle(preceding!)?.getAttribute('aria-expanded')).toBe('false');
    expect(toggle(following!)).toBeNull();
    expect(following?.querySelector('[data-direct-step]')).not.toBeNull();
    await act(async () => toggle(preceding!)!.click());
    expect(preceding?.textContent).toContain('before.md');
    expect(preceding?.textContent).not.toContain('after.md');
    await draw([...before, first, ...after]);
    expect(rows()[1]).toBe(card);
    expect(toggle(preceding!)?.getAttribute('aria-expanded')).toBe('true');
    expect(toggle(rows()[2]!)?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => toggle(rows()[2]!)!.click());
    expect(rows()[2]?.textContent).toContain('after.md');
    expect(rows()[2]?.textContent).not.toContain('before.md');
    const interleaved = [...before, first, ...after, again, tool('last.md')];
    await draw(interleaved);
    expect(rows()).toHaveLength(4);
    expect(rows()[1]).toBe(card);
    expect(card?.querySelector('.browser-task-caption bdi')?.textContent).toBe('检查路线');
    expect(host.querySelectorAll('.browser-task')).toHaveLength(1);
    expect(host.querySelectorAll('.conversation-trace-process .browser-task')).toHaveLength(0);
    expect(host.querySelectorAll('.browser-task-heading')).toHaveLength(1);
    expect(toggle(rows()[3]!)).toBeNull();
    await draw(
      interleaved.map((item) =>
        item.toolName === 'browser_execute' ? { ...item, executionUnconfirmed: true } : item,
      ),
    );
    expect(rows()).toHaveLength(4);
    expect(rows()[1]).toBe(card);
    expect(card?.querySelector('.browser-task-caption bdi')?.textContent).toBe('检查路线');
    for (const exception of [
      { status: 'failed', settled: true },
      { status: 'unknown', settled: true },
      {
        status: 'queued',
        settled: false,
        dispatchCommitted: false,
        approval: { state: 'awaiting_user', source: 'user' },
      },
    ] as const) {
      await draw([...start, { ...again, ...exception }]);
      expect(rows()[1]).toBe(card);
      expect(rows()).toHaveLength(4);
      expect(rows()[3]?.textContent).toContain(
        exception.status === 'queued' ? '等待审批' : '检查路线',
      );
    }
    await draw(interleaved, false);
    expect(host.querySelector('.browser-task')).toBeNull();
    expect(rows()).toHaveLength(1);
  });
});

test('each browser action separates image galleries while the turn keeps one browser card', async () => {
  await withConversationRoot(async (host, root) => {
    const tool = (id: string, toolName = 'generate_image'): Message => ({
      id,
      role: 'tool',
      turnId: 'run',
      toolName,
      text: id,
      settled: true,
      status: 'completed',
    });
    const page = { title: 'Example', sequence: 1, controlled: false, control: 'released' as const };
    await act(async () => {
      root.render(
        <BrowserTasksContext value={new Map([['run', page]])}>
          <Conversation
            traceTurns
            selected
            connected
            loading={false}
            messages={[
              tool('first'),
              tool('second'),
              tool('open', 'browser_execute'),
              tool('third'),
              tool('fourth'),
              tool('check', 'browser_execute'),
              tool('last'),
            ]}
            saveReading={() => {}}
            renderMessage={(message) => message.id}
          />
        </BrowserTasksContext>,
      );
    });
    const rows = host.querySelectorAll('.generated-images, .browser-task');
    expect([...rows].map((row) => row.querySelectorAll('.generated-image-slide').length)).toEqual([
      2, 0, 2, 1,
    ]);
    expect(rows[1]?.querySelector('.browser-task-heading')?.textContent).toBe('已使用浏览器');
    expect(host.querySelector('.agent-turn-content .generated-images')).toBeNull();
    expect(host.querySelectorAll('.generated-image-rail')).toHaveLength(2);
  });
});

test('thoughts between updates of one browser card form a separate disclosure below it', async () => {
  await withConversationRoot(async (host, root) => {
    const browser = (id: string): Message => ({
      id,
      role: 'tool',
      toolName: 'browser_execute',
      turnId: 'run',
      text: '',
      status: 'completed',
      settled: true,
    });
    const thought = (id: string, settled = true): Message => ({
      ...thinking('run'),
      id,
      reasoningSource: id,
      settled,
    });
    const page = { title: 'Example', sequence: 1, controlled: true, control: 'active' as const };
    const draw = (steps: Message[]) =>
      act(async () => {
        root.render(
          <BrowserTasksContext value={new Map([['run', page]])}>
            <Conversation
              traceTurns
              selected
              connected
              loading={false}
              messages={steps}
              saveReading={() => {}}
              renderReasoning={(message) => <p>{message.id}</p>}
              turnActivity={{ turnId: 'run', status: 'running' }}
            />
          </BrowserTasksContext>,
        );
      });
    const rows = () => [...host.querySelectorAll('.conversation-trace, .browser-task')];
    const start = [
      thought('before'),
      { ...browser('skill'), toolName: 'load_skill', target: 'browser-use' },
      browser('open'),
      thought('one'),
      browser('read'),
      thought('two'),
      browser('click'),
      browser('observe'),
    ];
    await draw([...start, thought('three', false)]);
    expect(rows()).toHaveLength(3);
    const [before, card, after] = rows();
    const heading = after!.querySelector<HTMLButtonElement>(
      ':scope > .conversation-trace-trigger',
    )!;
    expect(heading.textContent).toBe('思考中');
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(card?.querySelector('.browser-task-card')).not.toBeNull();
    for (const status of ['queued', 'running'] as const) {
      await draw([
        ...start,
        thought('three'),
        { ...browser('wait'), status, settled: false, dispatchCommitted: false },
      ]);
      expect(rows()).toHaveLength(3);
      expect(rows()[2]).toBe(after!);
      expect(heading.textContent).toBe('已思考');
    }
    await draw([...start, thought('three'), browser('wait')]);
    expect(rows()).toHaveLength(3);
    expect(rows()[0]).toBe(before!);
    expect(rows()[1]).toBe(card!);
    expect(rows()[2]).toBe(after!);
    expect(heading.textContent).toBe('已思考');
    await act(async () => heading.click());
    expect(after!.querySelectorAll('.conversation-reasoning')).toHaveLength(3);
    expect(before!.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelectorAll('.browser-task-heading')).toHaveLength(1);
    await draw([...start, thought('three'), browser('wait'), thought('four')]);
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    expect(after!.querySelectorAll('.conversation-reasoning')).toHaveLength(4);
    expect(host.textContent).not.toContain('PRIVATE REASONING');
    expect(rows()).toHaveLength(3);
  });
});

test('archived browser cards need a matching tool row and keep the real outcome without an open action', async () => {
  await withConversationRoot(async (host, root) => {
    const task = {
      title: '网页记录',
      sequence: 0,
      controlled: false,
      control: 'released' as const,
    };
    const read: Message = {
      id: 'file',
      role: 'tool',
      turnId: 'run',
      toolName: 'read_file',
      text: '',
      status: 'completed',
      settled: true,
    };
    const browser: Message = {
      ...read,
      id: 'browser',
      toolName: 'browser_execute',
      status: 'failed',
      target: '检查路线',
    };
    const draw = (messages: Message[], archived: 'closed' | 'checking' | 'unavailable') =>
      act(async () => {
        root.render(
          <BrowserTasksContext value={new Map([['run', { ...task, archived }]])}>
            <Conversation
              traceTurns
              selected
              connected
              loading={false}
              messages={messages}
              saveReading={() => {}}
            />
          </BrowserTasksContext>,
        );
      });
    await draw([read], 'closed');
    expect(host.querySelector('.browser-task')).toBeNull();
    const partial = [read, { ...browser, status: 'completed' as const }];
    await draw(partial, 'checking');
    const card = host.querySelector<HTMLButtonElement>('.browser-task-card')!;
    expect(card.disabled).toBe(true);
    const source = () => card.querySelector('.browser-task-surface')?.textContent;
    expect(source()).toBe('内置浏览器');
    expect(card.textContent).not.toContain('已关闭');
    expect(card.textContent).not.toContain('已完成');
    expect(card.textContent).not.toContain('未保留网页预览');
    await draw(partial, 'unavailable');
    expect(source()).toBe('内置浏览器');
    expect(card.textContent).toContain('暂不可用');
    expect(card.textContent).not.toContain('已关闭');
    const messages = [read, browser];
    await draw(messages, 'closed');
    expect(host.querySelector('.browser-task-card')).toBe(card);
    expect(card.querySelector('.browser-task-bar')?.textContent).toBe('内置浏览器');
    expect(card.querySelectorAll('.browser-task-bar svg')).toHaveLength(1);
    expect(source()).toBe('内置浏览器');
    expect(card.textContent).not.toContain('已关闭');
    expect(card.title).toBe('网页已关闭');
    const viewport = card.querySelector('.browser-task-viewport')!;
    expect(viewport?.getAttribute('aria-hidden')).toBe('true');
    expect(viewport.children).toHaveLength(1);
    expect(viewport.querySelector('svg')?.innerHTML).toBe(
      host.querySelector('.browser-task-icon')!.innerHTML,
    );
    expect(card.textContent).not.toContain('未保留网页预览');
    expect(card.querySelector('.browser-task-caption')?.textContent).toBe('');
    expect(card.querySelector('.browser-task-status')?.textContent).toBe('未完成');
    expect(card.hasAttribute('aria-controls')).toBe(false);
    expect(card.querySelector('img')).toBeNull();
    expect(host.textContent).toContain('检查路线');
    await draw(messages, 'checking');
    expect(source()).toBe('内置浏览器');
    expect(card.title).toBe('网页已关闭');
    expect(card.querySelector('.browser-task-status')?.textContent).toBe('未完成');
    const observed: Message = {
      ...browser,
      id: 'observation',
      target: '读取当前页面',
      status: 'completed',
    };
    await draw([...messages, observed], 'closed');
    expect(host.querySelectorAll('.browser-task-card')).toHaveLength(1);
    expect(card.querySelector('.browser-task-status')?.textContent).toBe('部分失败');
    expect(card.querySelector('.browser-task-caption bdi')?.textContent).toBe('读取当前页面');
    expect(host.textContent).toContain('检查路线');
    await draw([{ ...browser, status: 'unknown' }, observed], 'closed');
    expect(card.querySelector('.browser-task-status')?.textContent).toBe('待确认');
    const heading = host.querySelector<HTMLButtonElement>('.browser-task-heading')!;
    await act(async () => heading.click());
    expect(host.querySelector('.browser-task-steps')?.textContent).toContain('待确认');
    expect(card.getAttribute('aria-description')).toBe('待确认');
    await draw([{ ...browser, status: 'completed' }, observed], 'closed');
    expect(card.querySelector('.browser-task-status')?.textContent).toBe('已完成');
  });
});

test('a real browser-use trace keeps the browser heading through dispatch and settlement, with setup receipts inside', async () => {
  await withConversationRoot(async (host, root) => {
    const skill: Message = {
      id: 'skill',
      role: 'tool',
      turnId: 'run',
      toolName: 'load_skill',
      toolSummaryCategory: 'skill',
      text: '',
      target: 'browser-use',
      status: 'completed',
      settled: true,
    };
    const resource: Message = {
      ...skill,
      id: 'resource',
      toolName: 'read_skill_resource',
      toolSummaryCategory: undefined,
      target: 'browser-use · references/browser-api.md',
    };
    const action: Message = {
      ...skill,
      id: 'navigate',
      toolName: 'browser_execute',
      toolSummaryCategory: undefined,
      target: undefined,
    };
    const draw = (messages: Message[], running = false) =>
      act(async () => {
        root.render(
          <Conversation
            traceTurns
            selected
            connected
            loading={false}
            messages={messages}
            saveReading={() => {}}
            turnActivity={{ turnId: 'run', status: running ? 'running' : 'completed' }}
            initialReading={{ top: 0, follow: false, expanded: { 'turn:run:complete': true } }}
          />,
        );
      });
    const heading = () => host.querySelector<HTMLButtonElement>('.conversation-trace > button')!;
    await draw([skill, { ...action, status: 'running', settled: false }], true);
    expect(heading().querySelector('.conversation-trace-progress')).toBeNull();
    const icon = heading().querySelector('svg')!.innerHTML;
    await draw([skill, action], true);
    expect(heading().textContent).toBe('已使用浏览器');
    expect(heading().querySelector('svg')!.innerHTML).toBe(icon);
    await draw([skill, resource, action]);
    expect(heading().textContent).toBe('已使用浏览器');
    expect(heading().querySelector('svg')!.innerHTML).toBe(icon);
    await act(async () => heading().click());
    expect(host.querySelector('.conversation-trace-steps')?.textContent).toContain('browser-use');
    expect(host.querySelector('.conversation-trace-steps')?.textContent).toContain(
      'references/browser-api.md',
    );
    expect(
      host.querySelectorAll('.conversation-trace-steps .tool-activity-kind-icon')[2]?.innerHTML,
    ).toBe(icon);
    await draw([{ ...skill, target: 'another-skill' }, action]);
    expect(heading().textContent).toBe('已加载 1 个技能');
    await draw([skill, { ...action, executionUnconfirmed: true }]);
    expect(heading().textContent).not.toBe('已使用浏览器');
    await draw([skill, { ...action, status: 'failed' }]);
    expect(heading().textContent).not.toBe('已使用浏览器');
  });
});

test('each live Native turn shows its process immediately and retains the reading choice through settlement', async () => {
  for (const manuallyClose of [false, true]) {
    await withConversationRoot(async (host, root) => {
      const tool: Message = {
        id: 'shell-process',
        turnId: 'run',
        role: 'tool',
        text: '',
        toolName: 'shell_execute',
        status: 'running',
        settled: false,
        shell: { operation: 'execute', command: 'pwd', jobStatus: 'running' },
      };
      const reply: Message = {
        id: 'final',
        turnId: 'run',
        role: 'assistant',
        text: 'Final reply',
        settled: true,
        finalReply: true,
      };
      const draw = (status: 'running' | 'waiting' | 'completed', next?: Message) =>
        act(async () => {
          root.render(
            <Conversation
              traceTurns
              selected
              connected
              loading={false}
              messages={[
                user('first'),
                status === 'completed'
                  ? {
                      ...tool,
                      status: 'completed',
                      settled: true,
                      shell: { ...tool.shell!, jobStatus: 'succeeded' },
                    }
                  : tool,
                ...(status === 'completed' ? [reply, terminal('run', 'completed')] : []),
                ...(next ? [user('second'), next] : []),
                ...(next?.status === 'failed' ? [terminal('next', 'failed')] : []),
              ]}
              turnActivity={{
                turnId: next?.turnId ?? 'run',
                status: next ? (next.status === 'failed' ? 'failed' : 'running') : status,
              }}
              saveReading={() => {}}
            />,
          );
        });
      await draw('running');
      const trigger = host.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(trigger.textContent).toContain('进行中');
      expect(trigger.closest('.agent-turn-process')?.getAttribute('data-instant-open')).toBe(
        'true',
      );
      const row = host.querySelector('.shell-activity');
      expect(row).not.toBeNull();
      if (manuallyClose) await act(async () => trigger.click());
      await draw('waiting');
      expect(host.querySelector('button.agent-turn-summary') === trigger).toBe(true);
      expect(trigger.getAttribute('aria-expanded')).toBe(String(!manuallyClose));
      await draw('completed');
      expect(host.querySelector('button.agent-turn-summary') === trigger).toBe(true);
      expect(trigger.textContent).toContain('用时');
      expect(trigger.getAttribute('aria-expanded')).toBe(String(!manuallyClose));
      if (!manuallyClose) expect(host.querySelector('.shell-activity') === row).toBe(true);
      expect(host.querySelector('.agent-turn-content')?.textContent).not.toContain('Final reply');
      expect(host.textContent).toContain('Final reply');
      const next = { ...tool, id: 'next-tool', turnId: 'next' };
      await draw('completed', next);
      const summaries = host.querySelectorAll<HTMLButtonElement>('button.agent-turn-summary');
      expect(summaries[0]?.getAttribute('aria-expanded')).toBe(String(!manuallyClose));
      const nextSummary = summaries[1]!;
      const nextProcess = nextSummary.closest('.agent-turn-process')!;
      expect(nextSummary.getAttribute('aria-expanded')).toBe('true');
      expect(nextProcess.getAttribute('data-instant-open')).toBe('true');
      expect(nextProcess.querySelectorAll('.shell-activity')).toHaveLength(1);
      if (manuallyClose) {
        await act(async () => nextSummary.click());
        expect(nextProcess.hasAttribute('data-instant-open')).toBe(false);
      }
      await draw('completed', { ...next, status: 'failed', settled: true });
      expect(summaries[0]?.getAttribute('aria-expanded')).toBe(String(!manuallyClose));
      expect(nextSummary.isConnected).toBe(false);
      expect(nextProcess.querySelector('.agent-turn-summary-static')?.textContent).toContain(
        '用时',
      );
      expect(nextProcess.getAttribute('data-state')).toBe('open');
      expect(nextProcess.querySelectorAll('.shell-activity')).toHaveLength(1);
    });
  }
});

test('ordinary replies stay in order and mounted when interleaved tools are folded', async () => {
  await withConversationRoot(async (host, root) => {
    const input = user('question');
    const firstReply: Message = {
      id: 'first-reply',
      role: 'assistant',
      turnId: 'run',
      text: 'I will read the configuration.',
      settled: true,
    };
    const secondReply: Message = {
      ...firstReply,
      id: 'second-reply',
      text: 'I found the entry point.',
    };
    const read: Message = {
      id: 'tool:read',
      turnId: 'run',
      role: 'tool',
      toolName: 'shell_execute',
      text: '',
      status: 'running',
      settled: false,
      shell: { operation: 'execute', command: 'rg --files', jobStatus: 'running' },
    };
    const finish = (tool: Message): Message => ({
      ...tool,
      status: 'completed',
      settled: true,
      shell: { ...tool.shell!, jobStatus: 'succeeded' },
    });
    const check: Message = {
      ...read,
      id: 'tool:check',
      shell: { ...read.shell!, command: 'git status' },
    };
    const draw = (messages: Message[], status: 'running' | 'completed' = 'running') =>
      act(async () =>
        root.render(
          <Conversation
            traceTurns
            selected
            connected
            loading={false}
            messages={messages}
            turnActivity={messages.length ? { turnId: 'run', status } : undefined}
            saveReading={() => {}}
          />,
        ),
      );
    const replies = () => [...host.querySelectorAll('.message.assistant')];

    await draw([]);
    await draw([input, firstReply]);
    const firstNode = replies()[0];
    expect(firstNode?.textContent).toContain(firstReply.text);
    await draw([input, firstReply, read]);
    const summary = host.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    expect(replies()[0]).toBe(firstNode);
    expect(host.querySelector('.shell-activity')).not.toBeNull();
    await act(async () => summary.click());
    expect(summary.getAttribute('aria-expanded')).toBe('false');

    await draw([input, firstReply, finish(read), secondReply]);
    const secondNode = replies()[1];
    expect(secondNode?.textContent).toContain(secondReply.text);
    await draw([input, firstReply, finish(read), secondReply, check]);
    expect(replies()[1]).toBe(secondNode);
    await act(async () => summary.click());
    const rowText = [...host.querySelectorAll('.message.assistant, .tool-command')].map(
      (row) => row.textContent,
    );
    expect(rowText).toEqual([
      expect.stringContaining(firstReply.text),
      'rg --files',
      expect.stringContaining(secondReply.text),
      'git status',
    ]);
    const panels = summary
      .getAttribute('aria-controls')!
      .split(' ')
      .map((id) => document.getElementById(id));
    expect(panels).toHaveLength(2);
    expect(panels.every((node) => node?.getAttribute('data-state') === 'open')).toBe(true);

    const final = { ...firstReply, id: 'final', text: 'The check is complete.', finalReply: true };
    await draw(
      [
        input,
        firstReply,
        finish(read),
        secondReply,
        finish(check),
        final,
        terminal('run', 'completed'),
      ],
      'completed',
    );
    expect(summary.textContent).toContain('用时');
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    await act(async () => summary.click());
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    expect(replies()).toHaveLength(3);
    expect(replies()[0]).toBe(firstNode);
    expect(replies()[1]).toBe(secondNode);
    expect(replies()[2]?.textContent).toContain(final.text);
    expect(replies().every((node) => node.closest('.agent-turn-content') === null)).toBe(true);
  });
});

test('reasoning keeps its own disclosure through streaming, tool updates, reconnect and completion', async () => {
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
  const originals = keys.map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  let thought = {
    ...thinking('run'),
    presentationKey: 'stable-thought',
    reasoningSource: 'source',
    settled: true,
  };
  let status: 'running' | 'completed' = 'running';
  let executionUnconfirmed = false;
  let bodyText = 'Existing reasoning';
  let layout = 'grouped';
  const tool: Message = {
    id: 'shell',
    turnId: 'run',
    role: 'tool',
    toolName: 'shell_execute',
    text: '',
    settled: false,
    status: 'running',
  };
  const reading: import('../src/desktop/Conversation').ReadingState[] = [];
  const draw = (tools: Message[]) =>
    root.render(
      <Conversation
        key={layout}
        traceTurns
        messages={[thought, ...tools]}
        selected
        connected
        loading={false}
        saveReading={(value) => reading.push(value)}
        turnActivity={{ turnId: 'run', status, executionUnconfirmed }}
        renderReasoningPreview={(message) => {
          expect(message.reasoningSource).toBe('second-source');
          return 'Preview';
        }}
        renderReasoning={(message, open) => (
          <p data-thought-body={message.reasoningSource} data-reader-active={open}>
            {bodyText}
          </p>
        )}
      />,
    );
  try {
    await act(async () => draw([tool]));
    const groupedTrace = host.querySelector<HTMLButtonElement>('.conversation-trace > button')!;
    expect(groupedTrace.getAttribute('aria-expanded')).toBe('false');
    await act(async () => groupedTrace.click());
    expect(groupedTrace.getAttribute('aria-expanded')).toBe('true');
    const groupedThought = host.querySelector<HTMLButtonElement>(
      '.conversation-reasoning > button',
    )!;
    expect(groupedThought.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('[data-thought-body]')).toBeNull();
    await act(async () => groupedThought.click());
    expect(groupedThought.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-thought-body]')?.textContent).toBe(bodyText);

    layout = 'single';
    thought = { ...thought, settled: false };
    await act(async () => draw([]));
    const singleTrace = host.querySelector<HTMLButtonElement>('.conversation-trace button')!;
    expect(singleTrace.textContent).toBe('思考中');
    expect(host.querySelectorAll('.conversation-trace button')).toHaveLength(1);
    await act(async () => singleTrace.click());
    const body = host.querySelector('[data-thought-body]');
    expect(body).not.toBeNull();
    const reasoning = host.querySelector('.conversation-reasoning')!;
    const button = reasoning.querySelector('button')!;
    const panel = reasoning.querySelector('.conversation-reasoning-body')!;
    expect(button === singleTrace).toBe(true);
    expect(button.textContent).toBe('思考中');
    expect(button.type).toBe('button');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.contains(body)).toBe(true);
    expect(host.querySelectorAll('.conversation-trace [data-trace-line]')).toHaveLength(1);
    expect(host.querySelectorAll('.message.assistant')).toHaveLength(0);
    bodyText += ' streamed';
    await act(async () => draw([]));
    expect(host.querySelector('[data-thought-body]')).toBe(body);
    expect(body!.textContent).toBe('Existing reasoning streamed');
    thought = { ...thought, settled: true };
    await act(async () => draw([tool]));
    expect(host.querySelector('[data-thought-body]')).toBe(body);
    expect(host.querySelector('.conversation-reasoning')!.getAttribute('data-state')).toBe('open');
    expect(
      host.querySelector('.conversation-reasoning .conversation-trace-line')?.textContent,
    ).toBe('已思考');
    expect(host.querySelector('.conversation-reasoning')).toBe(reasoning);
    expect(host.querySelector('.conversation-reasoning > button')).toBe(button);
    expect(host.querySelector('.conversation-trace-steps')?.getAttribute('data-grouped')).toBe(
      'true',
    );
    const done: Message = {
      ...tool,
      status: 'completed',
      settled: true,
      shell: { operation: 'execute', jobStatus: 'succeeded' },
    };
    await act(async () => draw([done]));
    expect(host.querySelector('[data-thought-body]')).toBe(body);
    const summary = host.querySelector<HTMLButtonElement>('.conversation-trace > button')!;
    expect(summary.textContent).toBe('已运行');
    const second: Message = {
      ...thinking('run'),
      id: 'second-thought',
      reasoningSource: 'second-source',
    };
    await act(async () => draw([done, second]));
    expect(summary.textContent).toBe('Preview');
    expect(host.querySelectorAll('.conversation-reasoning')).toHaveLength(2);
    const secondButton = host.querySelectorAll<HTMLButtonElement>(
      '.conversation-reasoning > button',
    )[1]!;
    expect(secondButton.getAttribute('aria-expanded')).toBe('false');
    expect(secondButton.textContent).toBe('思考中');
    await act(async () => secondButton.click());
    expect(secondButton.getAttribute('aria-expanded')).toBe('true');
    expect(summary.textContent).toBe('Preview');
    await act(async () => button.click());
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await act(async () => summary.click());
    expect(summary.textContent).toBe('Preview');
    await act(async () => summary.click());
    expect(
      host.querySelector('.conversation-reasoning > button')?.getAttribute('aria-expanded'),
    ).toBe('false');
    expect(
      host.querySelectorAll('.conversation-reasoning > button')[1]?.getAttribute('aria-expanded'),
    ).toBe('true');

    // A refreshed message ID must keep the original model presentation identity.
    thought = { ...thought, id: 'saved-thought' };
    executionUnconfirmed = true;
    await act(async () => draw([done, second]));
    expect(summary.textContent).toBe('已运行');
    expect(
      host.querySelector('.conversation-reasoning > button')?.getAttribute('aria-expanded'),
    ).toBe('false');
    executionUnconfirmed = false;
    const finishedSecond = { ...second, settled: true };
    await act(async () => draw([done, finishedSecond]));
    expect(summary.textContent).toBe('已运行');
    status = 'completed';
    await act(async () => draw([done, finishedSecond]));
    const completed = host.querySelector<HTMLButtonElement>('.agent-turn-summary')!;
    expect(completed.textContent).toBe('用时未知');
    expect(completed.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('.conversation-trace > button')?.textContent).toBe('已运行 1 条命令');
    const reasoningButtons = host.querySelectorAll('.conversation-reasoning > button');
    expect([...reasoningButtons].map((item) => item.textContent)).toEqual(['已思考', '已思考']);
    expect([...reasoningButtons].map((item) => item.getAttribute('aria-expanded'))).toEqual([
      'false',
      'true',
    ]);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
  expect(reading.at(-1)?.expanded['stable-thought']).toBe(false);
});

test('running trace reports progress before the first model body arrives', () => {
  for (const [status, label] of [
    ['creating_session', '正在创建会话…'],
    ['preparing', '正在准备回复…'],
    ['running', '进行中'],
  ] as const) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <Conversation
          traceTurns
          messages={[]}
          selected
          connected
          loading={false}
          saveReading={() => {}}
          turnActivity={{ turnId: 'run', status }}
        />,
      ),
    );
    const indicator = dom.window.document.querySelector('[role="status"]')!;
    expect(indicator.textContent).toBe(label);
    expect(indicator.classList.contains('motion-safe:shimmer')).toBe(false);
    dom.window.close();
  }
  for (const unavailable of [true, false]) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <Conversation
          traceTurns
          messages={[]}
          selected
          connected
          loading={false}
          saveReading={() => {}}
          turnActivity={{
            turnId: 'run',
            status: 'running',
            unavailable,
            executionUnconfirmed: !unavailable,
          }}
        />,
      ),
    );
    expect(dom.window.document.querySelector('[role="status"]')).toBeNull();
    dom.window.close();
  }
});

test('temporary read failure retains the permitted Run timer and an ownership loss hides it', () => {
  const timing: Message = {
    id: 'timing',
    turnId: 'run',
    role: 'system',
    systemKind: 'turn_timing',
    text: '',
    turnStartedAtMs: Date.now() + 60_000,
    settled: false,
  };
  for (const executionUnconfirmed of [false, true]) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <Conversation
          traceTurns
          messages={[timing]}
          selected
          connected
          loading={false}
          saveReading={() => {}}
          turnActivity={{
            turnId: 'run',
            status: 'running',
            unavailable: true,
            executionUnconfirmed,
          }}
        />,
      ),
    );
    expect(dom.window.document.querySelector('.agent-turn-running')?.textContent).toBe(
      executionUnconfirmed ? undefined : '进行中 1 秒',
    );
    expect(
      dom.window.document.querySelector('.agent-turn-running [class~="motion-safe:shimmer"]'),
    ).toBeNull();
    dom.window.close();
  }
});

test('first reply preparation respects execution observation and real waiting states', () => {
  for (const [status, expected] of [
    ['preparing', '正在准备回复…'],
    ['queued', '等待处理'],
    ['waiting', '正在等待'],
    ['recovery_required', '需要恢复'],
    ['cancelling', '正在停止'],
    ['cancelled', '你已停止'],
    ['completed', undefined],
  ] as const) {
    for (const responsePhase of [undefined, 'preparing'] as const) {
      const dom = new JSDOM(
        renderToStaticMarkup(
          <Conversation
            traceTurns
            messages={[]}
            selected
            connected
            loading={false}
            saveReading={() => {}}
            turnActivity={{ turnId: 'first-submission', status, responsePhase }}
          />,
        ),
      );
      expect(dom.window.document.querySelector('.conversation-turn-notice')?.textContent).toBe(
        expected,
      );
      expect(dom.window.document.querySelector('.response-status')).toBeNull();
      expect(dom.window.document.querySelector('.agent-turn-running')).toBeNull();
      dom.window.close();
    }
  }
  for (const status of ['preparing', 'running'] as const) {
    for (const unavailable of [false, true]) {
      const dom = new JSDOM(
        renderToStaticMarkup(
          <Conversation
            traceTurns
            messages={[]}
            selected
            connected
            loading={false}
            saveReading={() => {}}
            turnActivity={{
              turnId: 'first-submission',
              status,
              responsePhase: 'preparing',
              unavailable,
              executionUnconfirmed: !unavailable,
            }}
          />,
        ),
      );
      expect(dom.window.document.querySelector('.conversation-turn-notice')).toBeNull();
      expect(dom.window.document.querySelector('.response-status')).toBeNull();
      dom.window.close();
    }
  }
});

test('a connection notice separates a tool result from later reasoning', () => {
  const tool: Message = {
    id: 'shell',
    turnId: 'run',
    role: 'tool',
    toolName: 'shell_execute',
    shell: { operation: 'execute', jobStatus: 'succeeded' },
    text: '',
    settled: true,
    status: 'completed',
  };
  const messages: Message[] = [
    tool,
    {
      id: 'reconnect',
      turnId: 'run',
      role: 'system',
      systemKind: 'model_connection',
      text: '',
      status: 'running',
      settled: false,
    },
    { ...thinking('run'), id: 'next-thought' },
  ];
  for (const executionUnconfirmed of [false, true]) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <Conversation
          traceTurns
          messages={messages}
          selected
          connected
          loading={false}
          saveReading={() => {}}
          turnActivity={{ turnId: 'run', status: 'running', executionUnconfirmed }}
        />,
      ),
    );
    const titles = traceHeadings(dom.window.document).map((node) => node.textContent);
    expect(titles).toEqual(['运行了命令', executionUnconfirmed ? '已思考' : '思考中']);
    expect(dom.window.document.querySelectorAll('.model-connection')).toHaveLength(1);
    dom.window.close();
  }
});

test.each([
  'completed',
  'failed',
  'cancelled',
  'aborted',
] as const)('reopening a %s Turn preserves its process rules and recorded reconnect', async (status) => {
  await withConversationRoot(async (host, root) => {
    const failed = status === 'failed';
    const completed = status === 'completed';
    const reconnect: Message = {
      id: 'reconnect-visible',
      turnId: 'run',
      role: 'system',
      systemKind: 'model_connection',
      title: failed ? '重连失败' : '已重新连接模型服务',
      text: failed ? '第 5/5 次重连' : '第 1/5 次重连',
      status: failed ? 'failed' : 'completed',
      settled: true,
      ...(failed ? { modelConnectionFailure: { description: '连接模型服务超时' } } : {}),
    };
    const messages: Message[] = [
      { ...user('original request'), turnId: 'run' },
      {
        id: 'elapsed',
        turnId: 'run',
        role: 'system',
        systemKind: 'turn_timing',
        turnStartedAtMs: 1000,
        turnFinishedAtMs: 8000,
        text: '',
        settled: true,
      },
      {
        id: 'read-step',
        turnId: 'run',
        role: 'tool',
        toolName: 'read_file',
        status: 'completed',
        text: 'saved tool result',
        settled: true,
      },
      reconnect,
      {
        id: 'reply-after-retry',
        turnId: 'run',
        role: 'assistant',
        text: 'saved reply',
        finalReply: true,
        settled: true,
      },
      {
        id: 'completed-state',
        turnId: 'run',
        role: 'system',
        systemKind: 'turn_terminal',
        turnTerminalStatus: status,
        text: '',
        settled: true,
      },
    ];
    const initialReading = { top: 0, follow: true, expanded: { 'turn:run:complete': false } };
    const render = (active = false) =>
      act(async () =>
        root.render(
          <Conversation
            traceTurns
            messages={active ? messages.slice(0, -2) : messages}
            turnActivity={active ? { turnId: 'run', status: 'running' } : undefined}
            initialReading={initialReading}
            selected
            connected
            loading={false}
            saveReading={() => {}}
          />,
        ),
      );
    const summary = () => host.querySelector<HTMLElement>('.agent-turn-summary')!;
    const process = () => host.querySelector<HTMLElement>('.agent-turn-process')!;
    const row = () => host.querySelector('.model-connection');
    const expectFinishedProcess = () => {
      expect(summary().textContent).toBe('用时 7 秒');
      expect(summary().matches('button')).toBe(completed);
      expect(process().getAttribute('data-state')).toBe(completed ? 'closed' : 'open');
      expect(summary().getAttribute('aria-expanded')).toBe(completed ? 'false' : null);
    };

    await render(true);
    expect(process().getAttribute('data-state')).toBe('closed');
    const originalRow = row();
    await render();
    expectFinishedProcess();
    expect(row()).toBe(originalRow);
    expect(originalRow).not.toBeNull();
    expect(originalRow?.textContent).toContain(reconnect.text);
    expect(originalRow?.closest('.agent-turn-content')).toBeNull();
    expect(host.querySelector('.agent-turn-final')?.textContent).toContain('saved reply');
    await act(async () => summary().click());
    expect(process().getAttribute('data-state')).toBe('open');
    expect(process().querySelectorAll('.conversation-trace')).toHaveLength(1);
    expect(row()).toBe(originalRow);
    if (completed) await act(async () => summary().click());
    expectFinishedProcess();
    expect(row()).toBe(originalRow);

    await act(async () => root.render(null));
    await render();
    expectFinishedProcess();
    expect(host.querySelectorAll('.model-connection')).toHaveLength(1);
    expect(row()?.textContent).toContain(reconnect.text);
    if (failed) {
      const details = row()!.querySelector<HTMLButtonElement>(
        'button[aria-label="展开重连失败详情"]',
      )!;
      await act(async () => details.click());
      expect(row()?.querySelector('[aria-label="重连失败详情"]')?.textContent).toContain(
        '连接模型服务超时',
      );
      expectFinishedProcess();
    }
  });
});

test('Model and Tool handoff markers have no activity row of their own', () => {
  for (const tracePending of ['reasoning', 'tool'] as const) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <Conversation
          traceTurns
          messages={[{ ...thinking('run'), text: '', tracePending }]}
          selected
          connected
          loading={false}
          saveReading={() => {}}
          turnActivity={{ turnId: 'run', status: 'running' }}
        />,
      ),
    );
    expect(dom.window.document.querySelector('.conversation-trace')).toBeNull();
    expect(dom.window.document.querySelector('.agent-turn-running')?.textContent).toBe('进行中');
    dom.window.close();
  }
});

test('streaming native reasoning uses its source even when the body is loaded separately', () => {
  for (const [settled, executionUnconfirmed, expected] of [
    [false, false, '思考中'],
    [true, false, '已思考'],
    [false, true, '已思考'],
  ] as const) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <Conversation
          traceTurns
          messages={[
            { ...thinking('run'), text: '', reasoningSource: 'native-model-message', settled },
          ]}
          selected
          connected
          loading={false}
          saveReading={() => {}}
          turnActivity={{ turnId: 'run', status: 'running', executionUnconfirmed }}
          renderReasoning={() => <span>Model reasoning loaded from its output source</span>}
        />,
      ),
    );
    expect(traceHeadings(dom.window.document).map((line) => line.textContent)).toEqual([expected]);
    dom.window.close();
  }
  let readerCalls = 0;
  const missing = new JSDOM(
    renderToStaticMarkup(
      <Conversation
        traceTurns
        messages={[{ ...thinking('run'), settled: true }]}
        loading={false}
        selected
        connected
        turnActivity={{ turnId: 'run', status: 'running' }}
        renderReasoning={() => {
          readerCalls++;
          return <p>Unavailable detail</p>;
        }}
        saveReading={() => {}}
      />,
    ),
  );
  const trace = missing.window.document.querySelector('.conversation-trace')!;
  expect(traceHeadings(missing.window.document).map((line) => line.textContent)).toEqual([
    '已思考',
  ]);
  expect(trace.querySelectorAll('button, [aria-expanded]')).toHaveLength(0);
  expect(trace.textContent).not.toContain('PRIVATE REASONING');
  expect(readerCalls).toBe(0);
  missing.window.close();
});

test('exact pending answers and approvals outrank parallel activity and withdraw with lost observation', () => {
  const thought: Message = {
    ...thinking('run'),
    reasoningActive: true,
    reasoningSource: 'original-thinking',
  };
  const tool: Message = {
    id: 'active',
    turnId: 'run',
    role: 'tool',
    text: '',
    toolName: 'read_file',
    status: 'running',
    settled: false,
  };
  const question: Message = {
    ...tool,
    id: 'question',
    toolName: 'ask_user',
    questionState: 'pending',
  };
  const approval: Message = {
    ...tool,
    id: 'approval',
    status: 'queued',
    toolName: 'write_file',
    dispatchCommitted: false,
    approval: { state: 'awaiting_user', source: 'user' },
  };
  for (const [steps, unconfirmed, expected] of [
    [[tool, thought], false, '读取文件'],
    [[thought], false, '思考中'],
    [[tool, thought, question], false, '等待回答'],
    [[tool, thought, approval], false, '等待审批'],
    [[tool, thought, question, approval], false, '等待回答 · 等待审批'],
    [[tool, { ...question, questionState: 'submitted' }, approval], false, '等待审批'],
    [[tool, { ...question, questionState: 'submitted' }], false, '已提交，待确认'],
    [[tool, thought, question, approval], true, '写入'],
    [[tool, { ...approval, approval: { state: 'checking', source: 'auto' } }], false, '读取文件'],
    [[{ ...approval, toolName: 'edit_file' }], false, '等待审批'],
    [[{ ...approval, toolName: 'read_file' }], false, '等待审批'],
  ] as const) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <Conversation
          traceTurns
          selected
          connected
          loading={false}
          messages={[...steps]}
          turnActivity={{ turnId: 'run', status: 'running', executionUnconfirmed: unconfirmed }}
          saveReading={() => {}}
          initialReading={{ top: 0, follow: false, expanded: { 'trace-turn:turn:run': true } }}
        />,
      ),
    );
    const title = traceHeadings(dom.window.document)[0];
    expect(title?.textContent).toBe(expected);
    if (steps.some((step) => step === approval) && expected === '等待审批') {
      expect(title?.querySelector('[data-tool-glyph="write"]')).toBeTruthy();
    }
    if (expected === '等待回答') {
      expect(title?.querySelector('[data-tool-glyph="ask"]')).toBeTruthy();
    }
    if (expected.startsWith('等待') || unconfirmed) {
      expect(title?.getAttribute('data-status')).not.toBe('running');
      expect(title?.querySelector('.conversation-trace-progress')).toBeNull();
    }
    const row = dom.window.document.querySelector(
      '.conversation-reasoning [data-slot="trace-title"]',
    );
    if (steps.some((step) => step.id === thought.id))
      expect(row?.textContent).toBe(unconfirmed ? '已思考' : '思考中');
    dom.window.close();
  }
});

test('Agent work creation and plan review are independent while other Agent actions remain in Trace details', () => {
  const tool = (toolName: string, title: string): Message => ({
    id: toolName,
    turnId: 'run',
    role: 'tool',
    toolName,
    title,
    text: '原结果',
    status: 'completed',
    settled: true,
  });
  const dom = new JSDOM(
    renderToStaticMarkup(
      <Conversation
        traceTurns
        selected
        connected
        loading={false}
        messages={[
          tool('spawn_agent', '创建子 Agent'),
          tool('send_agent_message', '发送 Agent 消息'),
          tool('wait_agent_events', '等待 Agent 事件'),
          tool('read_file', '读取'),
          {
            ...tool('planning.review', '审阅请求未确认'),
            id: 'first-review',
            status: 'unknown',
          },
          { ...tool('planning.read', '读取最新计划'), id: 'second-read' },
          tool('planning.review', '请求计划审阅'),
          tool('planning.update', '更新计划进度'),
          { ...tool('planning.review', '另一轮方案'), id: 'other-review', turnId: 'other' },
        ]}
        initialReading={{
          top: 0,
          follow: false,
          expanded: { 'turn:run:complete': true, 'trace-after:spawn_agent': true },
        }}
        turnActivity={{ turnId: 'run', status: 'completed' }}
        saveReading={() => {}}
      />,
    ),
  );
  const document = dom.window.document;
  const trace = document.querySelectorAll('.conversation-trace');
  expect(trace).toHaveLength(2);
  expect(document.querySelectorAll('[data-before-plan-review]')).toHaveLength(1);
  expect(document.querySelector('[data-before-plan-review]')).toBe(
    trace[0]?.closest('.agent-turn') ?? null,
  );
  expect(trace[0]?.textContent).toContain('发送 Agent 消息');
  expect(trace[0]?.textContent).toContain('等待 Agent 事件');
  const originalTrace = trace[0]?.textContent ?? '';
  expect(originalTrace).toContain('审阅请求未确认');
  expect(originalTrace.indexOf('审阅请求未确认')).toBeLessThan(originalTrace.indexOf('已读取计划'));
  for (const name of ['创建子 Agent', '已请求审核计划']) {
    const row = [...document.querySelectorAll('.tool-activity-title')].find(
      (node) => node.textContent === name,
    );
    expect(row).toBeDefined();
    expect(row?.closest('.conversation-trace')).toBeNull();
  }
  dom.window.close();
});

test('cold and completed traces restore explicit reasoning choices without reclassifying real prose', () => {
  for (const status of ['running', 'completed'] as const) {
    for (const reasoningOpen of [undefined, true, false]) {
      const thought: Message = {
        ...thinking('run'),
        presentationKey: 'reasoning-model',
        settled: status === 'completed',
        reasoningSource: 'model-output',
      };
      const prose: Message = {
        id: 'actual-prose',
        turnId: 'run',
        role: 'assistant',
        text: 'I need to make sure that the output filename is set correctly.',
        settled: status === 'completed',
        finalReply: status === 'completed',
      };
      const dom = new JSDOM(
        renderToStaticMarkup(
          <Conversation
            traceTurns
            selected
            connected
            loading={false}
            messages={[user('first'), thought, prose]}
            turnActivity={{ turnId: 'run', status }}
            saveReading={() => {}}
            initialReading={{
              top: 42,
              follow: false,
              expanded: {
                'turn:run:complete': true,
                'trace-turn:turn:run': true,
                ...(reasoningOpen === undefined ? {} : { 'reasoning-model': reasoningOpen }),
              },
            }}
            renderMessage={(message) => <p data-original-message={message.id}>{message.text}</p>}
            renderReasoning={() => <p data-public-reasoning>Reasoning from model output only</p>}
          />,
        ),
      );
      const document = dom.window.document;
      const expectedOpen = reasoningOpen !== false;
      const reasoning = document.querySelector('.conversation-reasoning')!;
      const trigger = reasoning.querySelector('button')!;
      expect(trigger.getAttribute('aria-expanded')).toBe(String(expectedOpen));
      expect(reasoning.querySelector('[data-public-reasoning]') !== null).toBe(expectedOpen);
      expect(reasoning.querySelector('[data-original-message]')).toBeNull();
      const actual = document.querySelector('[data-original-message="actual-prose"]')!;
      expect(actual.textContent).toBe(prose.text);
      expect(actual.closest('.conversation-reasoning')).toBeNull();
      expect(document.querySelectorAll('[data-original-message="actual-prose"]')).toHaveLength(1);
      expect(document.body.textContent).not.toContain('PRIVATE REASONING');
      dom.window.close();
    }
  }
});

test('single MCP and Skill traces keep their tool title until the trace ends', async () => {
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
  const originals = keys.map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  try {
    for (const [category, title, target, expected] of [
      ['mcp', 'MCP · qa-names-7e · add', undefined, '调用了 MCP 工具'],
      ['skill', '加载技能', 'private-skill-name', '加载了技能'],
    ] as const) {
      const tool: Message = {
        id: category,
        turnId: 'run',
        role: 'tool',
        text: 'Original result',
        toolName: category === 'skill' ? 'load_skill' : undefined,
        toolSummaryCategory: category,
        title,
        target,
        status: 'running',
        settled: false,
      };
      const draw = (
        status: NonNullable<Message['status']>,
        turnStatus: 'running' | 'completed',
        cold = false,
      ) =>
        root.render(
          <Conversation
            key={`${category}:${cold}`}
            traceTurns
            selected
            connected
            loading={false}
            messages={[{ ...tool, status, settled: status !== 'running' }]}
            turnActivity={{ turnId: 'run', status: turnStatus }}
            saveReading={() => {}}
            initialReading={{ top: 0, follow: false, expanded: { 'turn:run:complete': true } }}
          />,
        );
      const heading = () => host.querySelector<HTMLElement>('.tool-activity [data-trace-line]')!;
      const expectDirect = (summary = false) => {
        const trace = host.querySelector('.conversation-trace')!;
        expect(trace.querySelectorAll(':scope > .conversation-trace-trigger')).toHaveLength(0);
        expect(trace.querySelectorAll('[data-trace-line]')).toHaveLength(1);
        if (summary) expect(heading().textContent).toBe(expected);
        else {
          expect(heading().textContent).toContain(title);
          if (target) expect(heading().textContent).toContain(target);
        }
      };
      await act(async () => draw('running', 'running'));
      expectDirect();
      const originalHeading = heading();
      await act(async () => heading().click());
      expect(heading().getAttribute('aria-expanded')).toBe('true');
      await act(async () => draw('completed', 'running'));
      expect(heading() === originalHeading).toBe(true);
      expectDirect();
      expect(heading().getAttribute('data-status')).not.toBe('running');
      expect(host.querySelector('.tool-activity-content')?.textContent).toContain(
        'Original result',
      );
      await act(async () => heading().click());
      await act(async () => draw('completed', 'completed'));
      const turn = host.querySelector<HTMLButtonElement>('.agent-turn-summary')!;
      if (turn.getAttribute('aria-expanded') === 'false') await act(async () => turn.click());
      expectDirect(true);
      expect(heading().getAttribute('aria-expanded')).toBe('false');
      await act(async () => heading().click());
      expect(heading().getAttribute('aria-expanded')).toBe('true');
      expect(host.querySelector('.tool-activity-content')?.textContent).toContain(
        'Original result',
      );
      expect(host.querySelector('.tool-activity-content')?.textContent).toContain(title);
      await act(async () => draw('completed', 'completed', true));
      expectDirect(true);
      expect(heading().getAttribute('aria-expanded')).toBe('false');
      await act(async () => heading().click());
      expect(host.querySelector('.tool-activity-content')?.textContent).toContain(
        'Original result',
      );
      for (const status of ['failed', 'cancelled', 'unknown', 'not_executed', 'queued'] as const) {
        await act(async () => draw(status, 'completed', true));
        if (status === 'failed' && category === 'skill') {
          expect(heading().textContent).toContain('技能加载失败');
          expect(heading().textContent).toContain(target);
        } else expectDirect();
      }
    }
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('separate completed traces keep category order, ordinary summaries and original expanded tool identities', () => {
  const tool = (id: string, category?: 'mcp' | 'skill'): Message => ({
    id,
    turnId: 'run',
    role: 'tool',
    text: '',
    settled: true,
    status: 'completed',
    toolSummaryCategory: category,
    title: category === 'mcp' ? `MCP · provider · ${id}` : '加载技能',
    target: category === 'skill' ? id : undefined,
  });
  const boundary: Message = {
    id: 'boundary',
    turnId: 'run',
    role: 'assistant',
    text: 'Between traces',
    settled: true,
  };
  const dom = new JSDOM(
    renderToStaticMarkup(
      <Conversation
        traceTurns
        selected
        connected
        loading={false}
        saveReading={() => {}}
        turnActivity={{ turnId: 'run', status: 'completed' }}
        initialReading={{
          top: 0,
          follow: false,
          expanded: {
            'turn:run:complete': true,
            'trace-turn:turn:run': true,
            'trace-after:boundary': true,
          },
        }}
        messages={[
          { ...thinking('run'), settled: true },
          tool('sources', 'mcp'),
          tool('connect', 'mcp'),
          tool('remote', 'mcp'),
          { ...tool('read'), title: '读取', toolName: 'read_file', target: 'read.txt' },
          boundary,
          { ...thinking('run'), id: 'second-thought', settled: true },
          tool('skill-one', 'skill'),
          tool('skill-two', 'skill'),
          tool('second-remote', 'mcp'),
        ]}
      />,
    ),
  );
  const summaries = [...dom.window.document.querySelectorAll('.conversation-trace > button')];
  expect(summaries.map((node) => node.textContent)).toEqual([
    '调用了 3 个 MCP 工具 · 已读取 1 个文件',
    '已加载 2 个技能 · 调用了 1 个 MCP 工具',
  ]);
  expect(summaries.every((node) => !node.textContent?.includes('provider'))).toBe(true);
  const details = dom.window.document.querySelectorAll('.conversation-trace-steps');
  expect(details[0]?.textContent).toContain('MCP · provider · sources');
  expect(details[1]?.textContent).toContain('MCP · provider · second-remote');
  expect(dom.window.document.body.textContent).not.toContain('PRIVATE REASONING');
  dom.window.close();
});

test('completed Trace summaries preserve original single-step disclosure and detail data', () => {
  const completed = (id: string, toolName?: string, extra: Partial<Message> = {}): Message => ({
    id,
    turnId: 'run',
    role: 'tool',
    text: 'Original result',
    status: 'completed',
    settled: true,
    toolName,
    ...extra,
  });
  const renderSummary = (messages: Message[], open = false) =>
    new JSDOM(
      renderToStaticMarkup(
        <Conversation
          traceTurns
          selected
          connected
          loading={false}
          messages={messages}
          saveReading={() => {}}
          turnActivity={{ turnId: 'run', status: 'completed' }}
          initialReading={{
            top: 0,
            follow: false,
            expanded: {
              'turn:run:complete': true,
              'trace-turn:turn:run': open,
              ...Object.fromEntries(messages.map((message) => [`activity:${message.id}`, open])),
            },
          }}
        />,
      ),
    );
  for (const [message, label] of [
    [completed('read', 'read_file', { target: '已完成.txt' }), '已读取文件'],
    [completed('write', 'write_file', { target: '已完成.txt' }), '已写入'],
    [completed('create', 'write_file', { fileCreated: true, target: '已完成.txt' }), '已创建文件'],
    [
      completed('shell', 'shell_execute', {
        shell: { operation: 'execute', jobStatus: 'succeeded', command: 'echo 已完成' },
        target: '报告完成情况',
      }),
      '运行了命令',
    ],
    [
      completed('edit', 'edit_file', {
        title: '修改',
        target: '已完成.txt',
        changeConfirmed: true,
        toolResult: { ok: true, stdout: '+new' },
      }),
      '已编辑',
    ],
  ] as const) {
    for (const open of [false, true]) {
      const dom = renderSummary([message], open);
      const trace = dom.window.document.querySelector('.conversation-trace')!;
      expect(trace.querySelectorAll(':scope > .conversation-trace-trigger')).toHaveLength(0);
      expect(trace.querySelectorAll('[data-trace-line]')).toHaveLength(1);
      expect(trace.querySelector('.tool-label')?.textContent).toBe(label);
      if (message.id === 'shell') {
        expect(trace.querySelector('.tool-command')?.textContent).toBe('echo 已完成');
        expect(trace.querySelector('.tool-detail-status')).toBeNull();
        expect(trace.textContent).not.toContain(message.target!);
      } else if (message.target) expect(trace.textContent).toContain(message.target);
      if (message.id === 'edit') expect(trace.textContent).not.toContain('+new');
      expect(trace.querySelectorAll('.conversation-trace-steps[data-grouped]')).toHaveLength(0);
      dom.window.close();
    }
  }
  const noDiffEdit = renderSummary([
    completed('edit', 'edit_file', { title: '修改', target: 'original-no-diff.ts' }),
  ]);
  expect(noDiffEdit.window.document.querySelector('.conversation-trace')?.textContent).toContain(
    'original-no-diff.ts',
  );
  expect(noDiffEdit.window.document.querySelector('.tool-diff-toggle')).toBeNull();
  noDiffEdit.window.close();
  for (const [toolName, label] of [
    [undefined, '原工具标题'],
    ['browser_execute', '已使用浏览器'],
    ['git.worktree', '原工具标题'],
    ['planning.write', '已写入方案'],
    ['wait_agent_events', '原工具标题'],
    ['tool_search', '原工具标题'],
    ['mcp.tools.search', '已搜索工具'],
    ['mcp.resources.read', '已读取 MCP 资源'],
  ] as const) {
    const dom = renderSummary([completed('omitted', toolName, { title: '原工具标题' })]);
    const trace = dom.window.document.querySelector('.conversation-trace')!;
    expect(trace.querySelector(':scope > button')).toBeNull();
    expect(trace.querySelector('[data-direct-trace-tool] .tool-label')?.textContent).toBe(label);
    dom.window.close();
  }
  const send = renderSummary([completed('send', 'send_agent_message', { title: '发送消息' })]);
  const sendTrace = send.window.document.querySelector('.conversation-trace')!;
  expect(sendTrace.querySelector(':scope > button')).toBeNull();
  expect(
    sendTrace.querySelector('button.tool-activity-summary')?.getAttribute('aria-expanded'),
  ).toBe('false');
  expect(sendTrace.textContent).not.toContain('Original result');
  send.window.close();
  const wait = renderSummary(
    [completed('wait', 'wait_agent_events', { title: '等待 Agent 事件', agentWait: true })],
    true,
  );
  const waitTrace = wait.window.document.querySelector('.conversation-trace')!;
  expect(waitTrace.querySelector(':scope > button')).toBeNull();
  expect(waitTrace.querySelector('.tool-label')?.textContent).toBe('等待 Agent 事件');
  expect(waitTrace.querySelector('.tool-detail')?.textContent).toBe('Original result');
  wait.window.close();
  for (const message of [
    completed('resource', 'read_skill_resource', {
      title: '读取技能资料',
      target: 'private-skill · reference.md',
      text: 'ORIGINAL RESOURCE BODY',
    }),
    completed('question', 'ask_user', {
      title: '询问用户',
      ask: {
        questions: [{ id: 'q', question: 'ORIGINAL QUESTION' }],
        answers: { q: 'ORIGINAL ANSWER' },
      },
    }),
  ]) {
    const dom = renderSummary([message], true);
    const trace = dom.window.document.querySelector('.conversation-trace');
    if (message.toolName === 'read_skill_resource') {
      expect(trace?.querySelector(':scope > button')).toBeNull();
      expect(trace?.querySelector('.tool-label')?.textContent).toBe('已读取技能资料');
      expect(trace?.querySelector('.tool-activity-summary')?.textContent).toContain(
        message.target!,
      );
      expect(trace?.textContent).toContain('ORIGINAL RESOURCE BODY');
    } else {
      expect(trace?.querySelector(':scope > button')).toBeNull();
      expect(trace?.querySelector('.tool-label')?.textContent).toBe('询问了用户');
      expect(trace?.querySelector('.tool-activity-summary')?.textContent).toContain(
        'ORIGINAL QUESTION',
      );
      expect(trace?.querySelector('.tool-activity-content')?.textContent).toContain(
        'ORIGINAL ANSWER',
      );
    }
    dom.window.close();
  }
  for (const operation of ['execute', 'read'] as const) {
    const message = completed('shell-identity', `shell.${operation}`, {
      target: operation === 'read' ? 'original-shell-id' : 'original-command-description',
      shell: { operation, jobStatus: 'succeeded', command: 'printf original-command' },
    });
    const dom = renderSummary([message], true);
    const trace = dom.window.document.querySelector('.conversation-trace')!;
    if (operation === 'execute') {
      expect(trace.querySelector(':scope > button')).toBeNull();
      expect(trace.querySelector('.tool-label')?.textContent).toBe('运行了命令');
      expect(trace.querySelector('.tool-command')?.textContent).toBe('printf original-command');
      expect(trace.textContent).not.toContain(message.target!);
    } else {
      expect(trace.querySelector(':scope > button')).toBeNull();
      expect(trace.querySelector('.tool-label')?.textContent).toBe('已读取输出');
      expect(trace.querySelector('.tool-command')?.textContent).toBe('original-shell-id');
    }
    expect(trace.querySelector('.tool-activity-content')?.textContent).toContain(
      'printf original-command',
    );
    dom.window.close();
  }
  const edit = (id: string) => completed(id, 'edit_file', { target: id + '.txt' });
  const recovered = renderSummary([
    completed('failed', 'read_file', { status: 'failed' }),
    edit('changed'),
  ]);
  const heading = traceHeadings(recovered.window.document)[0]!;
  expect(heading.textContent).toBe('已编辑 1 个文件');
  expect(heading.querySelector('[data-tool-glyph="edit"]')).toBeTruthy();
  recovered.window.close();
  const edits = renderSummary([edit('one'), edit('two')]);
  const editsHeading = edits.window.document.querySelector('.conversation-trace > button');
  expect(editsHeading?.textContent).toBe('已编辑 2 个文件');
  edits.window.close();
  const mixed = renderSummary(
    [
      { ...thinking('run'), settled: true },
      completed('edit', 'edit_file', { title: '修改', target: 'first.ts', changeConfirmed: true }),
      completed('edit-other', 'edit_file', { title: '修改', target: 'second.ts' }),
      completed('read', 'read_file', { target: 'read.txt' }),
      completed('images', 'view_images', { toolImageCount: 2 }),
    ],
    true,
  );
  expect(mixed.window.document.querySelector('.conversation-trace > button')?.textContent).toBe(
    '已编辑 2 个文件 · 已读取 1 个文件',
  );
  const details = mixed.window.document.querySelector('.conversation-trace-steps');
  expect(details?.textContent).toContain('已编辑');
  expect(details?.textContent).toContain('已编辑second.ts');
  expect(details?.textContent).not.toContain('已查看 2 张图像');
  expect(mixed.window.document.querySelector('.tool-image-activity')?.textContent).toContain(
    '已查看 2 张图像',
  );
  mixed.window.close();
  for (const status of ['failed', 'cancelled', 'unknown', 'not_executed'] as const) {
    const dom = renderSummary([
      { ...thinking('run'), settled: true },
      completed('unknown', undefined, { status, title: 'Original tool' }),
    ]);
    expect(dom.window.document.querySelector('.conversation-trace > button')?.textContent).toBe(
      '工具执行',
    );
    dom.window.close();
  }
});

test('view_images keeps its own row through live results and the surrounding Turn disclosure', async () => {
  await withConversationRoot(async (host, root) => {
    const view: Message = {
      id: 'image-live',
      presentationKey: 'image-key',
      turnId: 'run',
      role: 'tool',
      toolName: 'view_images',
      text: '',
      status: 'running',
      settled: false,
    };
    const reply: Message = {
      id: 'reply',
      turnId: 'run',
      role: 'assistant',
      text: '原回复',
      settled: true,
      finalReply: true,
    };
    const read: Message = {
      id: 'read',
      turnId: 'run',
      role: 'tool',
      toolName: 'read_file',
      text: '',
      status: 'completed',
      settled: true,
    };
    const render = async (messages: Message[], status: 'running' | 'completed') =>
      act(async () => {
        root.render(
          <Conversation
            traceTurns
            selected
            connected
            loading={false}
            messages={messages}
            saveReading={() => {}}
            turnActivity={{ turnId: 'run', status }}
            renderToolActivity={(tools, controls) => (
              <ToolActivity
                {...controls}
                messages={tools}
                renderChildren={() => null}
                renderImages={(_tool, readOpen) => (
                  <img src="data:image/png;base64,AA==" alt="图片" data-read-open={readOpen} />
                )}
              />
            )}
          />,
        );
      });
    const thought: Message = { ...thinking('run'), settled: true };
    await render([thought, view], 'running');
    const image = host.querySelector('.tool-image-activity')!;
    const imageButton = image.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    expect(image.textContent).toContain('查看图像');
    expect(imageButton.getAttribute('aria-expanded')).toBe('true');
    expect(image.closest('.conversation-trace-process')).not.toBeNull();
    expect(image.closest('.conversation-trace')).toBeNull();
    const saved = {
      ...view,
      id: 'image-saved',
      status: 'completed' as const,
      settled: true,
      toolImageCount: 2,
    };
    await render([thought, saved, read, reply], 'completed');
    const trace = host.querySelectorAll('.conversation-trace');
    expect(trace).toHaveLength(2);
    const following = host.ownerDocument.defaultView!.Node.DOCUMENT_POSITION_FOLLOWING;
    expect(trace[0]!.compareDocumentPosition(image) & following).toBeTruthy();
    expect(image.compareDocumentPosition(trace[1]!) & following).toBeTruthy();
    expect(host.querySelector('.tool-image-activity')).toBe(image);
    expect(image.textContent).toContain('已查看 2 张图像');
    expect(imageButton.getAttribute('aria-expanded')).toBe('true');
    const process = host.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
    const panel = image.closest<HTMLElement>('.agent-turn-content')!;
    // JSDOM has no CSS animations. Hold the exit to check both sides of the unmount.
    const exit = Promise.withResolvers<void>();
    panel.getAnimations = () => [
      {
        animationName: 'collapsible-motion-collapse',
        finished: exit.promise,
      } as unknown as Animation,
    ];
    await act(async () => process.click());
    expect(process.getAttribute('aria-expanded')).toBe('false');
    expect(image.closest('.agent-turn-content')?.getAttribute('data-state')).toBe('closed');
    expect(image.querySelector('img')?.getAttribute('data-read-open')).toBe('false');
    await act(async () => exit.resolve());
    expect(panel.hidden).toBe(true);
    expect(host.querySelector('.tool-image-activity')).toBeNull();
    expect(host.textContent).toContain(reply.text);
    await act(async () => process.click());
    expect(host.querySelector('.tool-image-activity')?.textContent).toContain('已查看 2 张图像');
  });
});

test('cold image-only turns own a process disclosure and restore only explicit tool choices', () => {
  const image: Message = {
    id: 'saved-image',
    turnId: 'run',
    role: 'tool',
    toolName: 'view_images',
    text: '',
    status: 'completed',
    settled: true,
    toolImageCount: 1,
  };
  for (const expanded of [undefined, false, true]) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <Conversation
          traceTurns
          selected
          connected
          loading={false}
          messages={[image]}
          saveReading={() => {}}
          turnActivity={{ turnId: 'run', status: 'completed' }}
          initialReading={{
            top: 0,
            follow: false,
            expanded: {
              'turn:run:complete': true,
              ...(expanded !== undefined && { 'activity:saved-image': expanded }),
            },
          }}
          renderToolActivity={(tools, controls) => (
            <ToolActivity
              {...controls}
              messages={tools}
              renderChildren={() => null}
              renderImages={() => <img src="data:image/png;base64,AA==" alt="图片" />}
            />
          )}
        />,
      ),
    );
    const doc = dom.window.document;
    const card = doc.querySelector('.conversation-trace-process .tool-image-activity')!;
    expect(card.closest('.conversation-trace')).toBeNull();
    expect(card.querySelector('button')?.getAttribute('aria-expanded')).toBe(
      String(expanded ?? false),
    );
    expect(card.querySelectorAll('img')).toHaveLength(expanded ? 1 : 0);
    dom.window.close();
  }
});

test('one visible stop tool has its own row beside a standalone child creation', () => {
  const stop: Message = {
    id: 'stop-child',
    turnId: 'run',
    role: 'tool',
    toolName: 'interrupt_agent',
    title: '停止『旧平板状态』 · 已停止',
    text: '',
    status: 'completed',
    settled: true,
  };
  const dom = new JSDOM(
    renderToStaticMarkup(
      <Conversation
        traceTurns
        selected
        connected
        loading={false}
        messages={[
          stop,
          { ...thinking('run'), tracePending: 'tool' },
          { ...stop, id: 'hidden-call', role: 'assistant', presentation: 'hidden' },
          {
            ...stop,
            id: 'rollback-child',
            toolName: 'spawn_agent',
            title: '试点回滚核查',
          },
        ]}
        initialReading={{ top: 0, follow: false, expanded: { 'turn:run:complete': true } }}
        turnActivity={{ turnId: 'run', status: 'completed' }}
        saveReading={() => {}}
      />,
    ),
  );
  const rows = [...dom.window.document.querySelectorAll('.tool-activity-title')];
  expect(rows.map((row) => row.textContent)).toEqual([
    '停止『旧平板状态』 · 已停止',
    '试点回滚核查',
  ]);
  expect(dom.window.document.querySelector('.conversation-trace > button')).toBeNull();
  expect(dom.window.document.querySelector('.conversation-trace-steps')).toBeNull();
  expect(rows[0]?.closest('[data-direct-trace-tool]')).not.toBeNull();
  expect(rows[1]?.closest('.conversation-trace')).toBeNull();
  dom.window.close();
});

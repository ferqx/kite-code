import { expect, test } from 'bun:test';
import { act } from 'react';
import { BrowserTasksContext } from '../src/desktop/BrowserTaskCard';
import { Conversation } from '../src/desktop/Conversation';
import type { Message } from '../src/desktop/types';
import { terminal, thinking, user, withConversationRoot } from './desktop-reasoning-turns/fixture';

test('one browser trace contains actions, intervening thoughts, and real failure receipts', async () => {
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
    const draw = (steps: Message[], status: 'running' | 'completed' = 'running') =>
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
              turnActivity={{ turnId: 'run', status }}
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
    expect(after?.closest('.browser-task')).toBe(card!);
    for (const status of ['queued', 'running'] as const) {
      await draw([
        ...start,
        thought('three'),
        { ...browser('wait'), status, settled: false, dispatchCommitted: false },
      ]);
      expect(rows()).toHaveLength(3);
      expect(rows()[2]).toBe(after!);
      expect(heading.textContent).toBe('浏览器操作');
    }
    await draw([...start, thought('three'), browser('wait')]);
    expect(rows()).toHaveLength(3);
    expect(rows()[0]).toBe(before!);
    expect(rows()[1]).toBe(card!);
    expect(rows()[2]).toBe(after!);
    expect(heading.textContent).toBe('浏览器操作 · 已完成');
    await act(async () => heading.click());
    expect(after!.querySelectorAll('.conversation-reasoning')).toHaveLength(3);
    expect(before!.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelectorAll('.browser-task-heading')).toHaveLength(0);
    await draw(
      [
        ...start,
        thought('three'),
        browser('wait'),
        thought('four'),
        { ...browser('failed'), status: 'failed', target: '填写差值' },
      ],
      'completed',
    );
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    expect(after!.querySelectorAll('.conversation-reasoning')).toHaveLength(4);
    expect(heading.textContent).toBe('已执行浏览器操作');
    expect(after!.textContent).toContain('填写差值');
    expect(rows()).toHaveLength(3);
  });
});

test('the open browser disclosure survives a later failed action and keeps its original receipt', async () => {
  await withConversationRoot(async (host, root) => {
    const step = (id: string, status: Message['status'] = 'completed'): Message => ({
      id,
      turnId: 'run',
      role: 'tool',
      toolName: 'browser_execute',
      text: '',
      settled: true,
      status,
      target: id,
    });
    const page = { title: 'Example', sequence: 1, controlled: false, control: 'released' as const };
    const draw = (messages: Message[]) =>
      act(async () => {
        root.render(
          <BrowserTasksContext value={new Map([['run', page]])}>
            <Conversation
              traceTurns
              selected
              connected
              loading={false}
              messages={messages}
              saveReading={() => {}}
              turnActivity={{ turnId: 'run', status: 'completed' }}
            />
          </BrowserTasksContext>,
        );
      });
    const first = step('打开复测页');
    await draw([first]);
    const preview = host.querySelector('.browser-task')!;
    await act(async () => host.querySelector<HTMLButtonElement>('.browser-task-heading')!.click());
    expect(preview.textContent).toContain(first.target!);
    await draw([first, step('填写差值', 'failed')]);
    expect(host.querySelector('.browser-task')).toBe(preview);
    expect(preview.querySelector('.browser-task-heading')).toBeNull();
    const heading = preview.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
    expect(heading.textContent).toBe('已执行浏览器操作');
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    expect(preview.querySelector('.conversation-trace-steps')?.textContent).toContain('打开复测页');
    expect(preview.querySelector('.conversation-trace-steps')?.textContent).toContain('填写差值');
  });
});

test('a visible browser chain expands on its own while the outer turn remains folded', async () => {
  await withConversationRoot(async (host, root) => {
    const browser = (id: string, status: Message['status']): Message => ({
      id,
      presentationGroupId: 'host-group-' + id,
      turnId: 'run',
      role: 'tool',
      toolName: 'browser_execute',
      text: '',
      status,
      target: id,
      settled: true,
    });
    const first = browser('打开指定页面', 'completed');
    const page = {
      title: 'Example',
      sequence: 1,
      controlled: false,
      control: 'released' as const,
      archived: 'closed' as const,
    };
    await act(async () => {
      root.render(
        <BrowserTasksContext value={new Map([['run', page]])}>
          <Conversation
            traceTurns
            selected
            connected
            loading={false}
            messages={[
              user('request'),
              { ...first, id: 'skill', toolName: 'load_skill', target: 'browser-use' },
              first,
              { ...thinking('run'), settled: true },
              browser('填写差值', 'failed'),
              {
                id: 'reply',
                turnId: 'run',
                role: 'assistant',
                text: '未提交',
                settled: true,
                finalReply: true,
              },
              terminal('run', 'completed'),
            ]}
            saveReading={() => {}}
            historyEntryFacts={() => []}
          />
        </BrowserTasksContext>,
      );
    });
    const outer = host.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
    if (outer.getAttribute('aria-expanded') === 'true') await act(async () => outer.click());
    expect(outer.getAttribute('aria-expanded')).toBe('false');
    const chain = host.querySelector<HTMLButtonElement>(
      '.browser-task .conversation-trace-trigger',
    )!;
    await act(async () => chain.click());
    expect(chain.getAttribute('aria-expanded')).toBe('true');
    expect(outer.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('.browser-task .conversation-trace-steps')?.textContent).toContain(
      '打开指定页面',
    );
    expect(host.querySelector('.browser-task .conversation-trace-steps')?.textContent).toContain(
      '填写差值',
    );
  });
});

test('a retained page after a failed browser chain has one visible trace heading, not an icon-only card', async () => {
  await withConversationRoot(async (host, root) => {
    const step = (
      id: string,
      target?: string,
      status: Message['status'] = 'completed',
    ): Message => ({
      id,
      turnId: 'run',
      role: 'tool',
      toolName: 'browser_execute',
      text: '',
      status,
      settled: true,
      ...(target ? { target } : {}),
    });
    const page = {
      title: '',
      sequence: 11,
      controlled: false,
      control: 'released' as const,
      open: () => {},
    };
    await act(async () => {
      root.render(
        <BrowserTasksContext value={new Map([['run', page]])}>
          <Conversation
            traceTurns
            selected
            connected
            loading={false}
            messages={[
              user('request'),
              step('open', '打开并核对本机审批模拟页'),
              step('region', '填写 Region 并核对草稿'),
              step('difference', '填写 +9 差值并核对草稿'),
              {
                ...step('failed', undefined, 'failed'),
                text: '{"error":"browser_script_failed","actionExecuted":false,"replayAllowed":false}',
              },
              {
                id: 'reply',
                turnId: 'run',
                role: 'assistant',
                text: '未提交',
                settled: true,
                finalReply: true,
              },
              terminal('run', 'completed'),
            ]}
            saveReading={() => {}}
          />
        </BrowserTasksContext>,
      );
    });
    const group = host.querySelector<HTMLElement>(
      '.browser-task[data-browser-trace][data-compact]',
    )!;
    expect(group).not.toBeNull();
    const pageButton = group.querySelector<HTMLButtonElement>('.browser-task-card')!;
    expect(pageButton.hidden).toBe(true);
    const heading = group.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
    expect(heading.textContent).toBe('已执行浏览器操作');
    expect(group.querySelectorAll('.conversation-trace-trigger')).toHaveLength(1);
    await act(async () => heading.click());
    const history = group.querySelector('.conversation-trace-steps')?.textContent ?? '';
    expect(history).toContain('打开并核对本机审批模拟页');
    expect(history).toContain('填写 +9 差值并核对草稿');
    expect(history.indexOf('打开并核对本机审批模拟页')).toBeLessThan(
      history.indexOf('填写 +9 差值并核对草稿'),
    );
    expect(history).toContain('浏览器操作失败');
    const failed = group.querySelector(
      '[data-browser-operation] .tool-activity-summary[data-status="error"]',
    );
    expect(failed?.textContent).toContain('浏览器操作失败');
  });
});

const startupUnknownReceipt = JSON.stringify({
  error: 'browser_startup_outcome_unknown',
  actionExecuted: 'unknown',
  recoverable: false,
  recovery: 'Stop and report the limitation. Preserve previous effects and any unresolved outcome.',
  replayAllowed: false,
  operations: [['browser.open', 'accepted']],
  message:
    'The browser lost confirmation while binding the target page or starting its navigation. The target page may have closed or its control connection may have been interrupted. The last action sent to the browser may or may not have completed; its result remains unknown. Do not replay it, retry it under another key, or automatically create or refresh a replacement page.',
});

for (const mode of ['retained', 'cold', 'no-page', 'mixed'] as const)
  test(`startup unknown has one truthful expandable receipt (${mode})`, async () => {
    await withConversationRoot(async (host, root) => {
      let opened = 0;
      const unknown: Message = {
        id: '16559838-6f52-492a-8aff-96b7c8e658dc',
        turnId: 'run',
        role: 'tool',
        toolName: 'browser_execute',
        status: 'unknown',
        settled: true,
        dispatchCommitted: true,
        text: startupUnknownReceipt,
        target: '检查本机模拟页标记与表单',
      };
      const page = {
        title: '新标签页',
        sequence: 1,
        controlled: false,
        control: 'released' as const,
        ...(mode === 'cold' ? { archived: 'closed' as const } : { open: () => opened++ }),
      };
      const draw = async () =>
        act(async () => {
          root.render(
            <BrowserTasksContext value={new Map(mode === 'no-page' ? [] : [['run', page]])}>
              <Conversation
                traceTurns
                selected
                connected
                loading={false}
                messages={[
                  user('request'),
                  { ...user('North +9'), turnId: 'run', inputKind: 'input.steer' },
                  ...(mode === 'mixed'
                    ? [
                        {
                          ...unknown,
                          id: 'prior',
                          text: '',
                          status: 'completed' as const,
                          target: '核对原表单',
                        },
                        { ...thinking('run'), settled: true },
                      ]
                    : []),
                  unknown,
                  {
                    id: 'reply',
                    turnId: 'run',
                    role: 'assistant',
                    text: '未填写或提交',
                    settled: true,
                    finalReply: true,
                  },
                  terminal('run', 'completed'),
                ]}
                saveReading={() => {}}
              />
            </BrowserTasksContext>,
          );
        });
      await draw();
      expect(host.querySelectorAll('.browser-task-heading')).toHaveLength(0);
      const outer = host.querySelector<HTMLButtonElement>('button.agent-turn-summary');
      if (outer?.getAttribute('aria-expanded') === 'false') await act(async () => outer.click());
      const trace = [
        ...host.querySelectorAll<HTMLButtonElement>('.conversation-trace-trigger'),
      ].find((node) =>
        node.textContent?.includes(mode === 'mixed' ? '已执行浏览器操作' : '结果未知'),
      );
      if (trace?.getAttribute('aria-expanded') === 'false') await act(async () => trace.click());
      const items = [
        ...host.querySelectorAll<HTMLElement>('[data-browser-operation].tool-activity'),
      ].filter((node) => node.textContent?.includes(unknown.target!));
      expect(items).toHaveLength(1);
      const item = items[0]!;
      const toggle = item.querySelector<HTMLButtonElement>('button.tool-activity-summary');
      if (toggle?.getAttribute('aria-expanded') !== 'true') await act(async () => toggle?.click());
      expect(item.textContent).toContain('结果未知');
      expect(item.textContent).toContain(
        '浏览器已受理打开请求，但未确认导航完成。请先核对原页面状态。',
      );
      expect(host.textContent).not.toContain('browser_startup_outcome_unknown');
      expect(host.textContent).not.toContain('已使用浏览器');
      expect(item.textContent).not.toContain('等待审批');
      expect(unknown.text).toBe(startupUnknownReceipt);
      expect(opened).toBe(0);
    });
  });

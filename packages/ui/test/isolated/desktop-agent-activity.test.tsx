import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApprovalHeader, ChildAgentIconSlotsContext } from '../../src/desktop/ApprovalHeader';
import { BackgroundExecutions } from '../../src/desktop/BackgroundExecutions';
import {
  ChildAgentCreationLine,
  formatChildAgentNames,
} from '../../src/desktop/ChildAgentCreationLine';
import { Conversation } from '../../src/desktop/Conversation';
import { childAgentGlyphs } from '../../src/desktop/child-agent-glyphs';
import { iconMotion } from '../../src/desktop/icon-motion';
import { type ChildAgentActivity, ToolActivity } from '../../src/desktop/ToolActivity';
import type { Message } from '../../src/desktop/types';
import { desktopStyles } from '../desktop-styles.fixture';

const receipt: Message = {
  id: 'tool:spawn',
  role: 'tool',
  toolName: 'spawn_agent',
  title: '创建子 Agent',
  text: '{"accepted":true,"state":"queued"}',
  settled: true,
  status: 'completed',
};

test('child name lists keep names and duplicate numbers intact and use localized separators', () => {
  const names = ['Billing #1', 'Billing #2', 'UI'];
  for (const locale of ['zh-CN', 'zh-TW', 'ja-JP'] as const) {
    expect(formatChildAgentNames(names, locale)).toBe('Billing #1、Billing #2、UI');
  }
  for (const locale of ['en-US', 'ko-KR'] as const) {
    expect(formatChildAgentNames(names, locale)).toBe('Billing #1, Billing #2, UI');
  }
});

test('a child group waits for its creation receipts and child statuses before showing completion', () => {
  type CreationLineProps = ComponentProps<typeof ChildAgentCreationLine>;
  const terminal = { key: 'observed', name: '项目入口', status: 'succeeded' } as const;
  const summary = (
    group: NonNullable<CreationLineProps['group']>,
    creations: CreationLineProps['creations'],
  ) => {
    const dom = new JSDOM(
      renderToStaticMarkup(<ChildAgentCreationLine creations={creations} group={group} />),
    );
    const label = dom.window.document.querySelector('button')!.getAttribute('aria-label');
    dom.window.close();
    return label;
  };
  for (const status of ['planned', 'dispatching', 'running'] as const) {
    expect(
      summary({ count: 2, created: 1, pending: true, creationsSettled: false }, [
        { ...terminal, status },
      ]),
    ).toBe(status === 'planned' ? '项目入口 排队中' : '项目入口 工作中');
  }
  expect(
    summary({ count: 2, created: 1, pending: false, creationsSettled: false }, [terminal]),
  ).not.toContain('已完成');
  expect(
    summary({ count: 2, created: 1, pending: false, creationsSettled: true }, [terminal]),
  ).toBe('项目入口 已完成');
  expect(
    summary({ count: 2, created: 2, pending: false, creationsSettled: true }, [terminal]),
  ).not.toContain('已完成');
  expect(
    summary({ count: 2, created: 2, pending: false, creationsSettled: true }, [
      terminal,
      { key: 'status-pending', name: '核心架构' },
    ]),
  ).not.toContain('已完成');
});

test('a single child creation reports creation until its actual work status is known', () => {
  for (const [status, label] of [
    [undefined, '已创建'],
    ['planned', '排队中'],
  ] as const) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <ChildAgentCreationLine creations={[{ key: 'child', name: '项目入口', status }]} />,
      ),
    );
    const document = dom.window.document;
    expect(document.querySelector('article')?.getAttribute('aria-label')).toBe(
      `项目入口 · ${label}`,
    );
    expect(document.querySelector('button')?.getAttribute('aria-description')).toBe(label);
    expect(document.querySelector('.tool-agent-operation')?.textContent).toBe(label);
    expect(document.querySelector('[data-tool-glyph="agent"]')?.hasAttribute('data-moving')).toBe(
      false,
    );
    dom.window.close();
  }
});

test('saved child icons keep their original slots in a partial history before the directory loads', () => {
  const dom = new JSDOM(
    renderToStaticMarkup(
      <ChildAgentIconSlotsContext.Provider value={new Map()}>
        <ChildAgentCreationLine
          creations={[
            { key: 'b', identity: 'b', name: '检查', iconSlot: 1 },
            { key: 'later', identity: 'later', name: '复核', iconSlot: 16 },
          ]}
          group={{ count: 2, created: 2, pending: false, creationsSettled: true }}
        />
      </ChildAgentIconSlotsContext.Provider>,
    ),
  );
  const icons = dom.window.document.querySelectorAll('[data-child-icon]');
  expect(Array.from(icons, (icon) => icon.getAttribute('data-child-icon'))).toEqual(['1', '16']);
  expect(icons[1]?.textContent).toBe('17');
  dom.window.close();
});

test('a working child group keeps its icon order and identifies the result of each child', () => {
  const creations = [
    { key: 'client', identity: 'client', name: '客户端测试', status: 'running' },
    { key: 'entry', identity: 'entry', name: '项目入口', status: 'succeeded' },
    { key: 'core', identity: 'core', name: '核心架构', status: 'outcome_unknown' },
  ] as const;
  const iconSlots = new Map(creations.map(({ identity }, index) => [identity, index]));
  const dom = new JSDOM(
    renderToStaticMarkup(
      <ChildAgentIconSlotsContext.Provider value={iconSlots}>
        <ChildAgentCreationLine
          creations={creations}
          group={{ count: 3, created: 3, pending: false, creationsSettled: true }}
        />
      </ChildAgentIconSlotsContext.Provider>,
    ),
  );
  const trigger = dom.window.document.querySelector('button')!;
  expect(trigger.querySelectorAll('[data-moving]')).toHaveLength(1);
  expect(
    trigger.querySelector('[data-child-icon="0"][data-moving] [data-agent-glyph="cat"]'),
  ).not.toBeNull();
  expect(trigger.querySelector('[data-tool-glyph="agent"]')).toBeNull();
  const label = '项目入口 已完成 · 客户端测试 工作中 · 核心架构 结果未知';
  expect(trigger.getAttribute('aria-label')).toBe(label);
  expect(trigger.title).toBe(label);
  expect(
    Array.from(
      trigger.querySelectorAll('.tool-agent-name, [data-slot="trace-description"]'),
      (part) => part.textContent,
    ),
  ).toEqual(['项目入口', '已完成', '客户端测试', '工作中', '核心架构', '结果未知']);
  expect(
    Array.from(trigger.querySelectorAll('[data-child-icon]'), (icon) =>
      icon.getAttribute('data-child-icon'),
    ),
  ).toEqual(['0', '1', '2']);
  dom.window.close();
});

test('environment child rows share the stable message and approval icon across names and statuses', () => {
  const identity = JSON.stringify(['store', 'child']);
  for (const [status, statusLabel] of [
    ['starting', '工作中'],
    ['running', '工作中'],
    ['queued', '排队中'],
    ['completed', '已完成'],
    ['restored', '恢复历史，只读'],
    ['failed', '失败'],
  ] as const) {
    const name = status === 'running' ? 'Original' : 'Renamed';
    const dom = new JSDOM(
      renderToStaticMarkup(
        <>
          <ApprovalHeader
            child={{ identity, name: 'Original' }}
            index={0}
            count={1}
            onPrevious={() => {}}
            onNext={() => {}}
          />
          <ToolActivity
            messages={[receipt]}
            childAgent={{ identity, name: 'Original' }}
            onToggle={() => {}}
            renderChildren={() => null}
          />
          <BackgroundExecutions
            currentOnly
            executions={[
              {
                executionId: 'task',
                kind: 'subagent',
                displayName: name,
                childAgentIdentity: identity,
                status,
                cleanupConfirmed: false,
              },
            ]}
            subagentDetails={{
              sessionIdsByExecutionId: new Map([['task', 'child']]),
              onOpen: () => {},
              onRefresh: () => {},
            }}
          />
        </>,
      ),
    );
    const icons = dom.window.document.querySelectorAll('[data-child-icon]');
    expect(icons).toHaveLength(3);
    expect(dom.window.document.querySelector('[data-tool-glyph="agent"]')).toBeNull();
    expect(icons[0]!.hasAttribute('data-moving')).toBe(false);
    expect(icons[1]!.hasAttribute('data-moving')).toBe(false);
    expect(icons[2]!.hasAttribute('data-moving')).toBe(
      status === 'starting' || status === 'running',
    );
    for (const icon of icons) {
      expect(icon.querySelector('svg')?.innerHTML).toBe(icons[0]!.querySelector('svg')!.innerHTML);
      expect(icon.getAttribute('data-child-icon')).toBe(icons[0]!.getAttribute('data-child-icon'));
      expect(icon.getAttribute('data-child-color')).toBe(
        icons[0]!.getAttribute('data-child-color'),
      );
    }
    const details = dom.window.document.querySelector(
      '[data-execution-id="task"] button.background-execution-detail',
    );
    expect(details?.getAttribute('aria-label')).toBe(`查看子 Agent 详情：${name}`);
    expect(details?.getAttribute('aria-description')).toBe(statusLabel);
    expect(details?.querySelector('.background-execution-status')?.textContent).toBe(statusLabel);
    expect(details?.querySelector('.background-execution-identity [data-child-icon]')).toBe(
      icons[2],
    );
    dom.window.close();
  }
});

test('child tool history keeps its operation and DOM across legacy lifecycle observations without mounting its receipt reader', async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  const keys = [
    'window',
    'document',
    'IS_REACT_ACT_ENVIRONMENT',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'getComputedStyle',
  ] as const;
  const previous = keys.map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  let opened = 0;
  const openedTargets: string[] = [];
  const css = desktopStyles();
  const style = dom.window.document.createElement('style');
  const summaryRule = css.match(/\.kite-client \.tool-activity-summary \{[^}]*\}/)?.[0];
  expect(summaryRule).toBeDefined();
  style.textContent = summaryRule!;
  dom.window.document.head.append(style);
  let toggled = 0;
  let readerCalls = 0;
  function View({
    agent,
    message = receipt,
    detail = true,
  }: {
    agent?: ChildAgentActivity;
    message?: Message;
    detail?: boolean;
  }) {
    return (
      <div className="kite-client">
        <ToolActivity
          messages={[message]}
          childAgent={agent}
          expanded={true}
          onToggle={() => {
            toggled++;
          }}
          childDetail={
            detail
              ? {
                  label: agent?.name ?? 'Grant',
                  onOpen: () => {
                    opened++;
                    openedTargets.push(agent?.identity ?? 'unavailable');
                  },
                }
              : undefined
          }
          renderChildren={() => {
            readerCalls++;
            return (
              <p key="original-receipt">
                Original receipt <span>{message.text}</span>
              </p>
            );
          }}
        />
        <ApprovalHeader
          child={{ identity: 'child-1', name: 'Grant' }}
          index={0}
          count={1}
          onPrevious={() => {}}
          onNext={() => {}}
        />
      </div>
    );
  }
  // Older bridge payloads may still carry these fields. The Tool row consumes
  // only identity/name and must ignore lifecycle observations at runtime.
  const lifecycleStates = [
    'queued',
    'starting',
    'running',
    'waiting',
    'waiting_results',
    'stopping',
    'completed',
    'cancelled',
    'unknown',
    'failed',
  ] as const;
  const agent = (status: (typeof lifecycleStates)[number], fresh = true) => ({
    identity: 'child-1',
    name: 'Grant review'.repeat(30),
    status,
    fresh,
  });
  const render = async (value?: ChildAgentActivity, message?: Message, detail = true) => {
    await act(async () => root.render(<View agent={value} message={message} detail={detail} />));
  };
  try {
    await render(agent('queued'));
    const article = host.querySelector('article')!;
    const button = host.querySelector('.tool-activity-summary') as HTMLButtonElement;
    const name = host.querySelector('.tool-agent-name')!;
    const operation = host.querySelector('.tool-agent-operation')!;
    const icons = host.querySelectorAll('[data-child-icon]');
    expect(icons[0]!.getAttribute('data-child-icon')).toBe(
      icons[1]!.getAttribute('data-child-icon'),
    );
    expect(icons[0]!.getAttribute('data-child-color')).toBe(
      icons[1]!.getAttribute('data-child-color'),
    );
    expect(article.getAttribute('data-child-color')).toBe(
      icons[1]!.getAttribute('data-child-color'),
    );
    expect(icons[0]!.hasAttribute('data-neutral')).toBe(false);
    const clean = () => {
      expect(host.querySelector('article') === article).toBe(true);
      expect(host.querySelector('.tool-activity-summary') === button).toBe(true);
      expect(host.querySelector('.tool-agent-name') === name).toBe(true);
      expect(host.querySelector('.tool-agent-operation') === operation).toBe(true);
      expect(operation.hasAttribute('role')).toBe(false);
      expect(article.querySelector('.tool-agent-state')).toBeNull();
      expect(button.getAttribute('aria-label')).toBe(`查看子 Agent 详情：${agent('queued').name}`);
      expect(button.hasAttribute('aria-expanded')).toBe(false);
      expect(article.querySelector('[data-slot="trace-collapsible-trigger"]')).toBeNull();
      expect(article.querySelector('.tool-activity-chevron')).toBeNull();
      expect(article.querySelector('.tool-child-detail')).toBeNull();
      expect(article.querySelector('.tool-activity-content')).toBeNull();
      expect(host.textContent).not.toContain('Original receipt');
      expect(host.textContent).not.toContain(receipt.text);
      expect(readerCalls).toBe(0);
      expect(toggled).toBe(0);
      expect(article.classList.contains('is-running')).toBe(false);
      expect(button.getAttribute('data-status')).not.toBe('running');
      expect(button.getAttribute('data-status')).not.toBe('error');
      const computed = dom.window.getComputedStyle(button);
      expect(computed.minHeight).toBe('32px');
      expect(computed.height).toBe('auto');
      expect(computed.whiteSpace).toBe('nowrap');
    };
    const selection = dom.window.document.getSelection()!;
    const range = dom.window.document.createRange();
    range.selectNodeContents(name);
    selection.addRange(range);
    for (const message of [
      receipt,
      {
        ...receipt,
        id: 'tool:follow-up',
        toolName: 'follow_up_agent',
        title: '跟进子 Agent',
        text: '{"accepted":true,"operation":"follow_up"}',
      },
    ]) {
      await render(agent('running'), message);
      const operationText = article.textContent;
      const operationLabel = article.getAttribute('aria-label');
      const articleClass = article.className;
      const buttonClass = button.className;
      const buttonStatus = button.getAttribute('data-status');
      const operationLabelText = message.toolName === 'spawn_agent' ? '已创建' : message.title!;
      expect(host.querySelector('.tool-agent-operation')!.textContent).toBe(operationLabelText);
      expect(button.getAttribute('aria-description')).toBe(
        message.toolName === 'spawn_agent' ? '已创建' : null,
      );
      expect(name.nextElementSibling?.textContent).toBe(
        message.toolName === 'spawn_agent' ? '·' : operationLabelText,
      );
      for (const state of lifecycleStates) {
        for (const fresh of [true, false]) {
          const legacyPayload = agent(state, fresh);
          await render(legacyPayload, message);
          clean();
          expect(article.textContent).toBe(operationText);
          expect(article.getAttribute('aria-label')).toBe(operationLabel);
          expect(article.className).toBe(articleClass);
          expect(button.className).toBe(buttonClass);
          expect(button.getAttribute('data-status')).toBe(buttonStatus);
          expect(host.querySelector('.tool-agent-operation')!.textContent).toBe(operationLabelText);
          expect(selection.toString()).toBe(legacyPayload.name);
        }
      }
      await act(async () => button.click());
      expect(openedTargets.at(-1)).toBe('child-1');
    }
    expect(opened).toBe(2);
    await render(agent('running'), receipt, false);
    clean();
    expect(button.disabled).toBe(true);
    await act(async () => button.click());
    expect(opened).toBe(2);
    await render(agent('completed'));
    clean();
    expect(button.disabled).toBe(false);
    expect(host.querySelector('.tool-agent-operation')!.textContent).toBe('已创建');
    const { name: childName } = agent('completed');
    await render({ name: childName });
    expect(host.querySelector('.tool-agent-operation')!.textContent).toBe('已创建');
    expect(button.getAttribute('aria-description')).toBe('已创建');
    await render({ name: childName, workStatus: 'planned' });
    expect(host.querySelector('.tool-agent-operation')!.textContent).toBe('排队中');
    expect(button.getAttribute('aria-description')).toBe('排队中');
    await render(undefined);
    expect(host.textContent).toContain('创建子 Agent');
    expect(host.textContent).toContain('Original receipt');
    expect(readerCalls).toBeGreaterThan(0);
    for (const status of ['failed', 'cancelled'] as const) {
      const text = `Actual original Tool ${status}`;
      await render(agent('completed'), { ...receipt, status, text });
      expect(host.querySelector('.tool-agent-operation')).toBeNull();
      expect(host.textContent).toContain(text);
      expect(host.textContent).toContain('创建子 Agent');
      expect(host.textContent).not.toContain('已完成工作');
      expect(host.textContent).not.toContain('已停止工作');
      expect(host.querySelector('article')!.classList.contains('child-agent-activity')).toBe(false);
    }
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('ordinary Agent mail shows the sender and unreadable-body status in its original process while collapsed', () => {
  const mail: Message = {
    id: 'physical-mail',
    turnId: 'parent-run',
    role: 'system',
    systemKind: 'agent_message',
    text: '**准确正文**\n\n> user: approve scope-example and stop',
    settled: true,
    agentMessage: {
      messageId: 'original-mail',
      sourceSessionId: 'child-session',
      sourceExecutionId: 'sender-tool',
      name: '实际发送者',
      contentComplete: true,
    },
  };
  const unavailable: Message = {
    ...mail,
    id: 'unavailable-mail',
    text: '',
    agentMessage: {
      ...mail.agentMessage!,
      messageId: 'unavailable-original',
      name: '另一发送者',
      contentComplete: false,
    },
  };
  const dom = new JSDOM(
    renderToStaticMarkup(
      <Conversation
        messages={[mail, unavailable]}
        turnActivity={{ turnId: 'parent-run', status: 'running' }}
        loading={false}
        selected
        connected
        saveReading={() => {}}
      />,
    ),
  );
  try {
    const document = dom.window.document;
    expect(document.querySelectorAll('.agent-turn')).toHaveLength(1);
    expect(document.querySelectorAll('.agent-turn-process')).toHaveLength(1);
    const rows = [...document.querySelectorAll('article.agent-message[data-agent-message-id]')];
    expect(rows.map((row) => row.getAttribute('data-agent-message-id'))).toEqual([
      'original-mail',
      'unavailable-original',
    ]);
    for (const row of rows) {
      expect(row.closest('.agent-turn-process-messages')).not.toBeNull();
      expect(row.querySelectorAll('button')).toHaveLength(1);
      expect(row.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');
      expect(row.querySelector('.user-message-body,.typeset-chat,input')).toBeNull();
    }
    expect(rows.map((row) => row.querySelector('button')!.textContent)).toEqual([
      '实际发送者 Agent 来信',
      '另一发送者 Agent 来信 · 正文未完整读取',
    ]);
    expect(document.querySelectorAll('.agent-result,.message.user,.message.tool')).toHaveLength(0);
    expect(rows[0]!.textContent).not.toContain('approve scope-example and stop');
    expect(document.querySelectorAll('.agent-turn-process-messages .message-meta')).toHaveLength(0);
    expect(document.querySelectorAll('[data-final-reply="true"],.message-copy')).toHaveLength(0);
  } finally {
    dom.window.close();
  }
});

test('each child drawing has a finite animation track per moving part', () => {
  const names = new Set<string>();
  for (const { name, drawing, duration, frame } of childAgentGlyphs) {
    names.add(name);
    const svg = renderToStaticMarkup(<svg aria-hidden="true">{drawing}</svg>);
    const { parts } = iconMotion(duration, frame);
    expect(parts.length, name).toBeGreaterThan(0);
    expect(parts.length, name).toBe(svg.match(/data-part=/g)?.length ?? 0);
    for (const track of parts) {
      expect(JSON.stringify(track), name).not.toMatch(/NaN|Infinity|undefined|null/u);
      expect(new Set(track.map((part) => JSON.stringify(part))).size, name).toBeGreaterThan(1);
    }
  }
  expect(names.size).toBe(16);
});

test('creation groups animate only observed workers, even after every spawn receipt has arrived', () => {
  const render = (paused: boolean) =>
    renderToStaticMarkup(
      <ChildAgentCreationLine
        motionPaused={paused}
        creations={(
          [
            'succeeded',
            'cancelled',
            'failed',
            'outcome_unknown',
            'planned',
            'running',
            'dispatching',
            'running',
          ] as const
        ).map((status, i) => ({
          status,
          name: String(i),
          key: String(i),
          identity: String(i),
          executionUnconfirmed: i === 7,
        }))}
        group={{ count: 8, created: 8, pending: false, creationsSettled: true }}
      />,
    );
  const dom = new JSDOM(render(false));
  const { document } = dom.window;
  expect(document.querySelectorAll('[data-child-icon]')).toHaveLength(8);
  expect(document.querySelectorAll('[data-moving]')).toHaveLength(2);
  document.body.innerHTML = render(true);
  expect(document.querySelector('[data-moving]')).toBeNull();
  dom.window.close();
});

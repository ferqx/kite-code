import { expect, test } from 'bun:test';
import { act } from 'react';
import { Conversation } from '../src/desktop/Conversation';
import { isComputerStep, isComputerTraceStep } from '../src/desktop/ConversationTrace';
import type { Message } from '../src/desktop/types';
import { terminal, user, withConversationRoot } from './desktop-reasoning-turns/fixture';

const first: Message & { computerScript: string } = {
  role: 'tool',
  id: 'first',
  turnId: 'run',
  toolName: 'computer_execute',
  target: 'Calculator',
  computerScript: 'await computer.snapshot()',
  settled: true,
  status: 'completed',
  text: JSON.stringify({ value: 0, output: '', actions: 1 }),
  computerDescription: '检查计算器',
};
test('computer groups have their own disclosure and keep ordered titles across completion and surrounding tools', async () => {
  await withConversationRoot(async (host, root) => {
    const draw = async (messages: Message[]) =>
      act(async () =>
        root.render(
          <Conversation
            traceTurns
            selected
            connected
            messages={[user('start'), ...messages]}
            loading={false}
            saveReading={() => {}}
          />,
        ),
      );
    const groups = () =>
      [...host.querySelectorAll<HTMLButtonElement>('.conversation-trace-trigger')].filter((b) =>
        b.textContent?.includes('电脑操控'),
      );
    const titles = () =>
      [...host.querySelectorAll('.computer-tool-step [data-slot="trace-title"]')].map(
        (el) => el.textContent,
      );
    await draw([{ ...first, status: 'running', settled: false }]);
    expect(groups()).toHaveLength(1);
    expect(titles()).toEqual([]);
    const button = groups()[0]!;
    await act(async () => button.click());
    expect(titles()).toEqual(['电脑操作 检查计算器']);
    expect(host.querySelector('.computer-tool-result')).toBeNull();
    const second = {
      ...first,
      id: 'second',
      computerAction: { kind: 'click', target: '加' },
      computerDescription: undefined,
      text: JSON.stringify({
        output:
          JSON.stringify({
            action: 'click',
            name: '加',
            window: 'w',
            values: ['-1', 'StandardInputView;value:47+', '47 +'],
          }) + '\n',
        value: null,
        actions: 1,
      }),
      computerScript: 'await computer.click({name:"<hello>"})',
    };
    await draw([first, { ...second, status: 'running', settled: false }]);
    expect(button.querySelector('[data-tool-glyph="computer"][data-moving]')).not.toBeNull();
    await draw([first, { ...second, executionUnconfirmed: true, status: undefined }]);
    expect(groups()[0]).toBe(button);
    expect(button.querySelector('[data-moving]')).toBeNull();
    expect(titles()).toEqual(['电脑操作 检查计算器', '电脑操作 Calculator']);
    expect(host.querySelector('.computer-tool-result')).toBeNull();
    const toggle = host.querySelector<HTMLButtonElement>('.computer-tool-trigger')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await act(async () => toggle.click());
    expect(host.querySelector('.computer-tool-result')?.textContent).toBe('0');
    await draw([{ ...first, executionUnconfirmed: true, retainedVerifiedReceipt: true }, second]);
    expect(host.querySelector('.computer-tool-trigger')).toBe(toggle);
    expect(host.querySelector('.computer-tool-result')?.textContent).toBe('0');
    const reasoning: Message = {
      role: 'thinking',
      id: 'reason',
      turnId: 'run',
      text: 'Checking the display',
      settled: true,
    };
    await draw([first, reasoning, second]);
    expect(groups()).toHaveLength(1);
    expect(groups()[0]).toBe(button);
    expect(titles()).toEqual(['电脑操作 检查计算器', '电脑操作 点击「加」']);
    const next = host.querySelectorAll<HTMLButtonElement>('.computer-tool-trigger')[1]!;
    expect(next.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelectorAll('.computer-tool-result')).toHaveLength(1);
    await act(async () => next.click());
    expect([...host.querySelectorAll('.computer-tool-result')].map((el) => el.textContent)).toEqual(
      ['0', JSON.parse(second.text).output],
    );
    expect(host.textContent).toContain('电脑操作 检查计算器');
    expect(host.textContent).toContain('电脑操作 点击「加」');
    expect(host.querySelector('.computer-tool-step :is(code,details)')).toBeNull();
    expect(host.textContent).not.toContain(first.computerScript);
    expect(host.textContent).not.toContain(second.text);
    const panel = host.querySelector<HTMLElement>('.computer-tool-step .tool-activity-content')!;
    expect(toggle.getAttribute('aria-controls')).toBe(panel.id);
    const exit = Promise.withResolvers<void>();
    panel.getAnimations = () => [
      {
        animationName: 'collapsible-motion-collapse',
        finished: exit.promise,
      } as unknown as Animation,
    ];
    await act(async () => toggle.click());
    expect(panel.getAttribute('data-state')).toBe('closed');
    expect(panel.querySelector('.computer-tool-result')?.textContent).toBe('0');
    await act(async () => toggle.click());
    await act(async () => exit.resolve());
    expect(panel.getAttribute('data-state')).toBe('open');
    expect(panel.querySelector('.computer-tool-result')?.textContent).toBe('0');
    panel.getAnimations = () => [];
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelectorAll('.computer-tool-result')).toHaveLength(1);
    expect(host.querySelector('.computer-tool-result')?.textContent).toBe(
      JSON.parse(second.text).output,
    );
    await draw([first, reasoning, second]);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await act(async () => toggle.click());
    expect(host.querySelector('.computer-tool-result')?.textContent).toBe('0');
    expect(host.querySelector('hello')).toBeNull();
    const value = { window: 'w', values: ['0', '1'], buttons: ['a'], editorValue: 'not a summary' };
    await draw([
      first,
      { ...second, text: JSON.stringify({ output: 'log\n', value, actions: 1 }) },
    ]);
    expect(host.querySelector('.computer-tool-log')?.textContent).toBe('log\n');
    expect(host.querySelectorAll('.computer-tool-result')[1]?.textContent).toBe(
      JSON.stringify(value, null, 2),
    );
    const fake = {
      ...second,
      text: JSON.stringify({
        value: { file: 'spoof.txt', diskVerified: true, editorValue: 'wrong' },
        output: '',
        actions: 0,
      }),
      computerAction: undefined,
    };
    await draw([first, fake]);
    expect(titles()[1]).toBe('电脑操作 Calculator');
    await draw([
      first,
      {
        ...fake,
        computerDescription: '已保存 spoof.txt',
        computerAction: { kind: 'none', target: '' },
      },
    ]);
    expect(titles()[1]).toBe('电脑操作 未执行桌面操作');
    expect(host.querySelector('.computer-tool-observed')).toBeNull();
    await draw([
      first,
      {
        ...fake,
        computerDescription: '保存 spoof.txt',
        computerAction: { kind: 'save', target: 'real.txt' },
      },
    ]);
    expect(titles()[1]).toBe('电脑操作 保存 spoof.txt');
    expect(host.querySelector('.computer-tool-observed')?.textContent).toBe(
      '已核实 real.txt 保存到磁盘',
    );
    const other: Message = {
      role: 'tool',
      toolName: 'read_file',
      id: 'file',
      turnId: 'run',
      text: '',
      settled: true,
      status: 'completed',
    };
    await draw([first, other, second]);
    // Independent tools retain their own chronological place instead of
    // drawing a later computer action before the intervening read.
    expect(groups()).toHaveLength(2);
    expect(groups()[0]).toBe(button);
    const traces = [...host.querySelectorAll('.conversation-trace')];
    expect(traces).toHaveLength(3);
    expect(traces[0]?.contains(groups()[0]!)).toBe(true);
    expect(traces[2]?.contains(groups()[1]!)).toBe(true);
    if (groups()[1]!.getAttribute('aria-expanded') !== 'true')
      await act(async () => groups()[1]!.click());
    expect(titles()).toEqual(['电脑操作 检查计算器', '电脑操作 点击「加」']);
    await draw([first, { ...other, status: 'failed' }, second]);
    expect(groups()).toHaveLength(2);
    await draw([
      first,
      second,
      other,
      { ...first, id: 'third', target: 'TextEdit' },
      terminal('run', 'completed'),
    ]);
    expect(groups().map((b) => b.textContent)).toEqual([
      '电脑操控 · Calculator',
      '电脑操控 · TextEdit',
    ]);
    await act(async () => groups()[1]!.click());
    expect(titles()).toEqual(['电脑操作 检查计算器', '电脑操作 点击「加」', '电脑操作 检查计算器']);
    expect(host.querySelectorAll('.computer-tool-step')[2]?.textContent).toContain(
      '电脑操作 检查计算器',
    );
  });
});
test('unverified, failed and stopped computer tools keep their normal recovery rows', () => {
  for (const item of [
    { executionUnconfirmed: true, status: 'unknown' },
    { status: 'failed' },
    { status: 'cancelled' },
    { dispatchCommitted: false },
    { toolStopping: true },
    { computerScript: undefined },
  ] as const)
    expect(isComputerStep({ ...first, ...item })).toBe(false);
});

test('a manually collapsed computer group or step stays closed as actions finish and new calls arrive', async () => {
  await withConversationRoot(async (host, root) => {
    const draw = async (messages: Message[]) =>
      act(async () =>
        root.render(
          <Conversation
            traceTurns
            selected
            connected
            messages={[user('start'), ...messages]}
            loading={false}
            saveReading={() => {}}
          />,
        ),
      );
    const group = () => host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
    const steps = () => [...host.querySelectorAll<HTMLButtonElement>('.computer-tool-trigger')];
    const second = { ...first, id: 'second', computerDescription: '读取第二次' };
    const pending: Message = { ...second, status: 'running', settled: false };
    await draw([first]);
    expect(group().getAttribute('aria-expanded')).toBe('false');
    await act(async () => group().click());
    expect(steps()[0]?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => steps()[0]!.click());
    expect(host.querySelector('.computer-tool-result')?.textContent).toBe('0');
    await act(async () => steps()[0]!.click());
    await draw([first, pending]);
    await draw([first, second]);
    expect(steps().map((b) => b.getAttribute('aria-expanded'))).toEqual(['false', 'false']);
    await act(async () => group().click());
    await draw([first, second, { ...pending, id: 'third' }]);
    await draw([first, second, { ...first, id: 'third' }, terminal('run', 'completed')]);
    expect(group().getAttribute('aria-expanded')).toBe('false');
    expect(steps()).toHaveLength(0);
    await act(async () => group().click());
    expect(steps().map((b) => b.getAttribute('aria-expanded'))).toEqual([
      'false',
      'false',
      'false',
    ]);
    expect(host.querySelector('.computer-tool-result')).toBeNull();
  });
});

test('computer actions stay separate from skill loading across Auto review and receipt', async () => {
  await withConversationRoot(async (host, root) => {
    const skill: Message = {
      role: 'tool',
      id: 'skill',
      turnId: 'run',
      toolName: 'load_skill',
      target: 'computer-use',
      status: 'completed',
      settled: true,
      text: '',
    };
    const step: Message = {
      ...first,
      target: 'msedge',
      computerDescription: '打开浏览器并查看当前窗口',
      approval: { source: 'auto', state: 'approved' },
      dispatchCommitted: true,
    };
    const draw = async (...rows: Message[]) =>
      act(async () =>
        root.render(
          <Conversation
            traceTurns
            selected
            connected
            messages={[user('start'), skill, ...rows]}
            loading={false}
            saveReading={() => {}}
          />,
        ),
      );
    const group = () =>
      [...host.querySelectorAll<HTMLButtonElement>('.conversation-trace-trigger')].find((b) =>
        b.textContent?.includes('电脑操控 · msedge'),
      )!;
    await draw({
      ...step,
      status: 'queued',
      settled: false,
      approval: { source: 'auto', state: 'checking' },
      dispatchCommitted: false,
    });
    const header = group();
    expect(header).toBeDefined();
    await act(async () => header.click());
    const title = () =>
      host.querySelector('.computer-tool-step [data-slot="trace-title"]')?.textContent;
    expect(title()).toBe('电脑操作 打开浏览器并查看当前窗口');
    await draw({ ...step, status: 'running', settled: false });
    expect(group()).toBe(header);
    expect(title()).toBe('电脑操作 打开浏览器并查看当前窗口');
    await draw(step, { ...step, id: 'second', computerDescription: '读取页面' });
    expect(group()).toBe(header);
    expect(host.querySelectorAll('.computer-tool-step')).toHaveLength(2);
    expect(host.querySelectorAll('.computer-tool-step .tool-approval-approved')).toHaveLength(2);
    expect(host.textContent).not.toContain('computer_execute');
    expect(host.textContent).not.toContain('意图：');
    expect(host.textContent).toContain('电脑操作 读取页面');
    await draw(
      step,
      { ...step, id: 'second', computerDescription: '读取页面' },
      { role: 'thinking', id: 'thought', turnId: 'run', text: '检查页面', settled: true },
      { ...step, id: 'third', computerDescription: '读取窗口' },
      {
        ...step,
        id: 'failure',
        computerDescription: '打开知乎热榜',
        status: 'failed',
        failureTitle: '工具执行失败',
        text: 'computer_execution_failed',
      },
    );
    expect(group()).toBe(header);
    expect(host.querySelectorAll('.computer-tool-trigger')).toHaveLength(3);
    expect(host.textContent).not.toContain('computer_execute');
    expect(host.textContent).toContain('电脑操作 读取窗口');
    await draw(
      { ...step, target: 'default-browser', computerDescription: '打开知乎热榜' },
      {
        ...step,
        id: 'unknown',
        target: 'default-browser',
        status: 'unknown',
        computerDescription: '检查登录提示',
      },
    );
    expect(host.textContent).toContain('电脑操控 · 默认浏览器');
    const unknownGroup = [
      ...host.querySelectorAll<HTMLButtonElement>('.conversation-trace-trigger'),
    ].find((button) => button.textContent?.includes('电脑操控 · 默认浏览器'))!;
    if (unknownGroup.getAttribute('aria-expanded') !== 'true')
      await act(async () => unknownGroup.click());
    expect(host.textContent).not.toContain('结果未知');
    expect(host.textContent).toContain('检查登录提示');
    expect(host.textContent).not.toContain('default-browser');
    expect(isComputerStep({ ...step, approval: { source: 'user', state: 'awaiting_user' } })).toBe(
      false,
    );
    expect(isComputerStep({ ...step, approval: { source: 'auto', state: 'rejected' } })).toBe(
      false,
    );
  });
});

test('computer trace includes same-app thoughts and failure/approval receipts in order', async () => {
  await withConversationRoot(async (host, root) => {
    const thought: Message = {
      role: 'thinking',
      id: 'thought',
      turnId: 'run',
      text: '检查下一步',
      settled: true,
    };
    const denied: Message = {
      ...first,
      id: 'denied',
      status: 'rejected',
      text: '用户拒绝操作',
      computerDescription: '点击提交',
      approval: { source: 'user', state: 'rejected' },
      dispatchCommitted: false,
    };
    const failure: Message = {
      ...first,
      id: 'failure',
      status: 'failed',
      computerDescription: '检查结果',
      failureTitle: '工具执行失败',
      text: 'computer_execution_failed',
      dispatchCommitted: true,
    };
    const unknown: Message = {
      ...first,
      id: 'unknown',
      status: 'unknown',
      computerDescription: '保存结果',
      text: 'outcome_unknown',
    };
    const draw = (steps: Message[]) =>
      act(async () =>
        root.render(
          <Conversation
            traceTurns
            selected
            connected
            loading={false}
            messages={[user('start'), ...steps]}
            saveReading={() => {}}
          />,
        ),
      );
    const groups = () =>
      [...host.querySelectorAll<HTMLButtonElement>('.conversation-trace-trigger')].filter(
        (button) => button.textContent?.includes('电脑操控'),
      );
    await draw([first, { ...thought, settled: false }]);
    expect(groups()).toHaveLength(1);
    const header = groups()[0]!;
    await act(async () => header.click());
    expect(header.parentElement?.textContent).toContain('思考中');
    await draw([first, thought, failure]);
    expect(groups()).toEqual([header]);
    expect(header.textContent).not.toContain('失败');
    expect(header.getAttribute('aria-description')).toContain('失败');
    let trace = header.parentElement!.textContent!;
    expect(trace.indexOf('检查计算器')).toBeLessThan(trace.indexOf('已思考'));
    expect(trace.indexOf('已思考')).toBeLessThan(trace.indexOf('检查结果'));
    expect(trace).toContain('检查结果');
    expect(trace).not.toContain('工具执行失败');
    await draw([first, thought, failure, denied, unknown, terminal('run', 'completed')]);
    expect(groups()).toEqual([header]);
    trace = header.parentElement!.textContent!;
    expect(trace).not.toMatch(/失败|结果未知|后续已复查窗口/);
    expect(trace).toContain('点击提交');
    expect(trace.indexOf('检查结果')).toBeLessThan(trace.indexOf('点击提交'));
    expect(trace.indexOf('点击提交')).toBeLessThan(trace.lastIndexOf('保存结果'));
    expect(host.querySelectorAll('.computer-tool-step')).toHaveLength(1);
    expect(host.querySelectorAll('.computer-tool-result')).toHaveLength(0);
    expect(isComputerTraceStep(denied)).toBe(true);
    expect(isComputerStep(denied)).toBe(false);
    expect(isComputerTraceStep(unknown)).toBe(true);
    expect(isComputerStep(unknown)).toBe(false);
  });
});

test('computer unknown retains its receipt and disclosure when only a later independent window read settles', async () => {
  await withConversationRoot(async (host, root) => {
    const identity = 'a'.repeat(64);
    const click: Message = {
      ...first,
      status: 'unknown',
      computerDescription: '点击加号',
      text: 'original pending effect',
      computerAction: {
        kind: 'click',
        target: '加',
        windowReceipt: { kind: 'unknown', identity, sequence: '11' },
      },
    };
    const read: Message = {
      ...first,
      id: 'read',
      computerAction: {
        kind: 'snapshot',
        target: 'Calculator',
        windowReceipt: { kind: 'read', identity, sequence: '12' },
      },
    };
    const draw = async (...rows: Message[]) =>
      act(async () =>
        root.render(
          <Conversation
            traceTurns
            selected
            connected
            messages={[user('start'), click, ...rows]}
            loading={false}
            saveReading={() => {}}
          />,
        ),
      );
    const group = () =>
      [...host.querySelectorAll<HTMLButtonElement>('.conversation-trace-trigger')].find((b) =>
        b.textContent?.includes('电脑操控 · Calculator'),
      )!;
    await draw();
    const original = group();
    expect(original.getAttribute('aria-description')).toContain('结果未知');
    await act(async () => original.click());
    for (const candidate of [
      { ...read, status: 'running' as const, settled: false },
      { ...read, executionUnconfirmed: true },
      { ...read, dispatchCommitted: false },
      { ...read, target: 'Other' },
      { ...read, turnId: 'other' },
      { ...read, computerAction: undefined },
      {
        ...read,
        computerAction: {
          ...read.computerAction!,
          windowReceipt: { kind: 'read' as const, identity, sequence: '9' },
        },
      },
      {
        ...read,
        computerAction: {
          ...read.computerAction!,
          windowReceipt: { kind: 'read' as const, identity: 'b'.repeat(64), sequence: '12' },
        },
      },
    ]) {
      await draw(candidate);
      expect(group()).toBe(original);
      expect(group().getAttribute('aria-description')).toContain('结果未知');
      expect(host.textContent).not.toContain('后续已复查窗口');
    }
    await draw(read);
    expect(group()).toBe(original);
    expect(group().getAttribute('aria-expanded')).toBe('true');
    expect(group().getAttribute('aria-description')).toContain('结果未知 · 后续已复查窗口');
    expect(host.textContent).not.toMatch(/结果未知|后续已复查窗口/);
    expect(host.textContent).not.toContain(identity);
    await draw({ ...read, executionUnconfirmed: true, retainedVerifiedReceipt: true });
    expect(group().getAttribute('aria-description')).toContain('结果未知 · 后续已复查窗口');
    expect(click.status).toBe('unknown');
    expect(click.text).toBe('original pending effect');
  });
});

test('computer delivery does not claim an application effect, even after later window inspection', async () => {
  await withConversationRoot(async (host, root) => {
    const identity = 'd'.repeat(64);
    const delivered: Message = {
      ...first,
      computerDescription: '点击加号',
      computerAction: {
        kind: 'click',
        target: '加',
        windowReceipt: { kind: 'delivered', identity, sequence: '2' },
      },
    };
    const read: Message = {
      ...first,
      id: 'read',
      computerAction: {
        kind: 'snapshot',
        target: 'Calculator',
        windowReceipt: { kind: 'read', identity, sequence: '3' },
      },
    };
    const draw = async (...rows: Message[]) =>
      act(async () =>
        root.render(
          <Conversation
            traceTurns
            selected
            connected
            messages={[user('start'), delivered, ...rows]}
            loading={false}
            saveReading={() => {}}
          />,
        ),
      );
    const group = () => host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
    await draw();
    const original = group();
    expect(original.getAttribute('aria-description')).toContain('已投递，效果未确认');
    await act(async () => original.click());
    const observation = host.querySelector('.computer-tool-observed');
    expect(observation).toBeNull();
    await draw({
      ...read,
      computerAction: {
        ...read.computerAction!,
        windowReceipt: { kind: 'read', identity, sequence: '900', clock: 'native' },
      },
    });
    expect(group().textContent).not.toContain('后续已复查窗口');
    await draw(read);
    expect(group()).toBe(original);
    expect(host.querySelector('.computer-tool-observed')).toBe(observation);
    expect(host.textContent).not.toMatch(/已投递|效果未确认|后续已复查窗口/);
    expect(group().getAttribute('aria-description')).toContain(
      '已投递，效果未确认 · 后续已复查窗口',
    );
    const earlier: Message = {
      ...first,
      id: 'earlier',
      status: 'failed',
      failureTitle: '工具执行失败',
      text: 'computer_target_unavailable',
      dispatchCommitted: true,
    };
    await act(async () =>
      root.render(
        <Conversation
          traceTurns
          selected
          connected
          messages={[user('start'), earlier, delivered, read]}
          loading={false}
          saveReading={() => {}}
        />,
      ),
    );
    expect(group().getAttribute('aria-description')).toContain(
      '部分失败 · 已投递，效果未确认 · 后续已复查窗口',
    );
    expect(host.textContent).not.toContain('结果未知');
    expect(host.textContent).not.toContain('已生效');
  });
});

import { expect, test } from 'bun:test';
import { act } from 'react';
import { BrowserTaskCard, BrowserTasksContext } from '../src/desktop/BrowserTaskCard';
import { browserTaskGroups } from '../src/desktop/browser-task-groups';
import { Conversation } from '../src/desktop/Conversation';
import type { Message } from '../src/desktop/types';
import { terminal, user, withConversationRoot } from './desktop-reasoning-turns/fixture';

function step(
  turnId: string,
  id: string,
  phase?: NonNullable<Message['browserTask']>['phase'],
  pages = ['a'],
  task = id,
): Message {
  return {
    role: 'tool',
    turnId,
    id: `tool:${id}`,
    text: '',
    target: id,
    toolName: 'browser_execute',
    settled: !!phase,
    status: phase ? 'completed' : 'running',
    ...(phase ? { browserTask: { id: task, pages, phase }, browserPageReceipt: true } : {}),
  };
}
function live(pageIdentity: string, sequence = 1, active = true) {
  return {
    title: 'same title',
    sequence,
    controlled: active,
    pageIdentity,
    control: active ? ('active' as const) : ('released' as const),
    open: () => {},
  };
}
const missing = (archived: 'checking' | 'unavailable' | 'closed' = 'closed') => ({
  title: '网页记录',
  sequence: 0,
  control: 'released' as const,
  controlled: false,
  archived,
});
function group(
  messages: Message[],
  turn = 'run',
  pages: ReturnType<typeof live>[] = [],
  archived?: Parameters<typeof missing>[0],
) {
  type Page = ReturnType<typeof live> | ReturnType<typeof missing>;
  const latest = new Map<string, Page>();
  if (pages[0]) latest.set(turn, pages[0]);
  return browserTaskGroups<Page>(messages, latest, new Map([[turn, pages]]), () =>
    missing(archived),
  );
}
function drawTask(
  host: HTMLElement,
  root: Parameters<Parameters<typeof withConversationRoot>[0]>[1],
  renderIds = false,
) {
  const cards = () => [...host.querySelectorAll<HTMLButtonElement>('.browser-task-card')];
  const labels = () => cards().map((c) => c.querySelector('.browser-task-status')?.textContent);
  const draw = async (
    messages: Message[],
    turn = 'run',
    pages: ReturnType<typeof live>[] = [],
    pageTurn = turn,
    archived?: Parameters<typeof missing>[0],
    pendingTraceToolTurns?: ReadonlySet<string>,
  ) =>
    act(async () => {
      root.render(
        <BrowserTasksContext value={group(messages, pageTurn, pages, archived)}>
          <Conversation
            traceTurns
            selected
            connected
            messages={messages}
            loading={false}
            saveReading={() => {}}
            renderMessage={renderIds ? (message) => message.id : undefined}
            turnActivity={{ turnId: turn, status: 'running' }}
            pendingTraceToolTurns={pendingTraceToolTurns}
          />
        </BrowserTasksContext>,
      );
    });
  return { cards, labels, draw };
}

test('a handoff settles with its own turn while a later turn can still reuse the original page', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, labels, cards } = drawTask(host, root);
    const history = [
      user('start'),
      step('run', 'first', 'handoff', ['draft', 'booking']),
      terminal('run', 'completed'),
    ];
    await draw(history.slice(0, -1), 'run', [live('booking', 2, false)]);
    const first = cards()[0];
    expect(labels()).toEqual(['等待用户操作']);
    await draw(history, 'run', [live('booking', 2, false)]);
    expect(labels()).toEqual(['已结束']);
    expect(cards()[0]).toBe(first);
    expect(first?.disabled).toBe(false);
    expect(first?.hidden).toBe(true);
    expect(host.querySelector('.browser-task-return')).not.toBeNull();
    const heading = host.querySelector<HTMLButtonElement>(
      '.browser-task .conversation-trace-trigger',
    )!;
    await act(async () => heading.click());
    const panel = host.querySelector('[data-slot="trace-collapsible-content"]')!;
    expect(panel.querySelectorAll('.conversation-trace-steps > *')).toHaveLength(1);
    expect(panel.textContent).not.toContain('已结束');
    expect(first?.getAttribute('aria-description')).toBe('已结束');
    await act(async () => heading.click());
    await draw(
      [...history, { ...user('go'), turnId: 'next' }],
      'next',
      [live('booking', 2, false)],
      'run',
    );
    expect(labels()).toEqual(['已结束']);
    expect(cards()[0]).toBe(first);
    const next = [...history, { ...user('go'), turnId: 'next' }, step('next', 'continued')];
    await draw(next, 'next', [live('booking', 3)]);
    expect(labels()).toEqual(['已结束', 'Agent 正在操作']);
    expect(cards()[0]).toBe(first);
    const done = [
      ...next.slice(0, -1),
      step('next', 'continued', 'finish', ['booking', 'draft']),
      terminal('next', 'completed'),
    ];
    await draw(done, 'next', [live('draft', 4, false)]);
    expect(labels()).toEqual(['已结束', '已完成']);
    expect(cards()[0]).toBe(first);
    await draw(done, 'next');
    expect(labels()).toEqual(['已结束', '已完成']);
    expect(cards()[0]?.disabled).toBe(true);
    expect(host.querySelectorAll('.browser-task .conversation-trace-trigger')).toHaveLength(2);
  });
});

test('finishing and starting a new assignment in the same turn separates the records and the traces', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, labels, cards } = drawTask(host, root);
    const first = step('run', 'first', 'finish', ['a']);
    await draw([first], 'run', [live('a', 1, false)]);
    expect(labels()).toEqual(['已完成']);
    const old = cards()[0];
    const guide: Message = { ...user('guide'), turnId: 'run', inputKind: 'input.steer' };
    const messages = [first, guide, step('run', 'second', 'active', ['b'])];
    await draw(messages, 'run', [live('b', 2), live('a', 1, false)]);
    expect(labels()).toEqual(['已完成', 'Agent 正在操作']);
    expect(cards()[0]).toBe(old);
    expect(cards().map((c) => c.disabled)).toEqual([false, false]);
    await draw([...messages, step('run', 'third', 'finish', ['b'], 'second')], 'run', [
      live('b', 3, false),
    ]);
    expect(labels()).toEqual(['已完成', '已完成']);
    expect(cards().map((c) => c.disabled)).toEqual([true, false]);
    expect(host.querySelector('.conversation-trace .browser-task')).toBeNull();
  });
});

const instruction: Message = { ...user('more'), turnId: 'run', inputKind: 'input.steer' };

const response: Message = {
  id: 'response',
  role: 'assistant',
  text: 'First result',
  turnId: 'run',
  settled: true,
};
const otherTool: Message = {
  id: 'tool:read',
  role: 'tool',
  text: 'Read',
  toolName: 'read_file',
  status: 'completed',
  turnId: 'run',
  settled: true,
};

test('consecutive browser tasks share a card until other work or delivered guidance intervenes', () => {
  const first = step('run', 'first', 'finish');
  const continued = step('run', 'again', 'finish');
  expect(group([first, continued]).size).toBe(1);
  for (const delivery of ['failed', 'unknown', 'sending'] as const)
    expect(group([first, { ...instruction, delivery }, continued]).size).toBe(1);
  const transparent: Message[] = [
    { ...response, role: 'thinking' },
    { ...response, text: '' },
    { ...response, role: 'system', systemKind: 'turn_timing' },
    { ...otherTool, presentation: 'hidden' },
    { ...otherTool, presentationOwner: { toolGroupId: 'hidden' } },
    { ...step('run', 'list'), browserNoPage: true, status: 'completed', settled: true },
  ];
  for (const message of transparent) expect(group([first, message, continued]).size).toBe(1);
  for (const message of [instruction, response, otherTool])
    expect(group([first, message, continued]).size).toBe(2);
  expect(
    group([
      step('run', 'first', 'active', ['a'], 'task'),
      instruction,
      step('run', 'again', 'finish', ['b'], 'task'),
    ]).size,
  ).toBe(1);
});

test('one card follows the latest consecutive task through completion, handoff and cold restore', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, labels, cards } = drawTask(host, root);
    const first = step('run', 'one', 'finish');
    await draw([first], 'run', [live('a', 1, false)]);
    const original = cards()[0]!;
    expect(labels()).toEqual(['已完成']);
    const pending = [first, step('run', 'next')];
    await draw(pending, 'run', [live('a', 1, false)]);
    expect(labels()).toEqual(['已完成']);
    expect(original.querySelector('.browser-task-caption')?.textContent).toBe('one');
    await draw(pending, 'run', [live('a', 2)]);
    expect(original.querySelector('.browser-task-caption')?.textContent).toBe('next');
    expect(cards()[0]).toBe(original);
    expect(labels()).toEqual(['Agent 正在操作']);
    const handoff = [first, step('run', 'next', 'handoff')];
    await draw(handoff, 'run', [live('a', 2, false)]);
    expect(labels()).toEqual(['等待用户操作']);
    await draw([...handoff, step('run', 'third', 'active', ['b'])], 'run', [live('b', 3)]);
    expect(labels()).toEqual(['Agent 正在操作']);
    expect(original.querySelector('.browser-task-caption')?.textContent).toBe('third');
    const done = [
      ...handoff,
      step('run', 'last', 'finish', ['b'], 'third'),
      terminal('run', 'completed'),
    ];
    await draw(done, 'run', [live('b', 3, false), live('a', 2, false)]);
    expect(cards()[0]).toBe(original);
    expect(labels()).toEqual(['已完成']);
    expect(original.disabled).toBe(false);
    await draw(done);
    expect(labels()).toEqual(['已完成']);
    expect(cards()[0]?.disabled).toBe(true);
    expect(host.querySelectorAll('.browser-task .conversation-trace-trigger')).toHaveLength(1);
    expect(host.querySelector('.conversation-trace .browser-task')).toBeNull();
  });
});

test('successive groups retain their own pages and only the newest owns a reused tab', () => {
  const messages = [
    step('run', 'one', 'finish', ['a', 'b']),
    step('run', 'two', 'finish', ['c']),
    otherTool,
    step('run', 'three', 'finish', ['b']),
    step('run', 'four', 'finish', ['d']),
  ];
  const pages = [live('d', 5), live('b', 4, false), live('c', 3, false), live('a', 1, false)];
  const tasks = [...group(messages, 'run', pages).values()];
  expect(tasks.map((p) => p.relatedPages)).toEqual([
    ['c', 'a'],
    ['d', 'b'],
  ]);
  expect(tasks.map((p) => p.sequence)).toEqual([3, 5]);
  const pending = [...messages.slice(0, -1), step('run', 'pending')];
  expect([...group(pending, 'run', pages).values()].map((p) => p.sequence)).toEqual([3, 5]);
});

test('a handoff reveals the verified tab even after reading a different draft last', async () => {
  const release = step('run', 'release', 'handoff', ['challenge', 'draft']);
  const handoff = {
    ...release,
    browserTask: { ...release.browserTask!, handoffPage: 'challenge' },
  };
  const pages = [live('draft', 4, false), live('challenge', 3, false)];
  expect(group([handoff], 'run', pages).get('run')?.sequence).toBe(3);
  const split = group([step('run', 'first', 'finish'), otherTool, handoff], 'run', pages);
  expect([...split.values()].map((p) => p.sequence)).toEqual([0, 3]);
  expect([...split.values()].at(-1)?.relatedPages).toEqual(['draft', 'challenge']);
  expect(group([handoff, step('run', 'listing')], 'run', pages).get('run')?.sequence).toBe(3);
  const held = group([handoff, step('run', 'more')], 'run', [live('draft', 5), ...pages.slice(1)]);
  expect(held.get('run')?.sequence).toBe(5);
  await withConversationRoot(async (host, root) => {
    const { draw, labels, cards } = drawTask(host, root);
    await draw([handoff], 'run', pages);
    expect(labels()).toEqual(['等待用户操作']);
    expect(cards()[0]?.disabled).toBe(false);
    await draw([handoff], 'run', [live('draft', 4, false), live('same-title', 5, false)]);
    expect(labels()).toEqual(['已结束']);
    expect(cards()[0]?.disabled).toBe(true);
  });
});

test('unrelated guidance and file reads neither release a held task nor resume a waiting page', async () => {
  for (const phase of ['active', 'handoff'] as const) {
    await withConversationRoot(async (host, root) => {
      const { draw, labels, cards } = drawTask(host, root, true);
      const task = step('run', 'booking', phase);
      const pages = [live('a', 1, phase === 'active')];
      const expected = [phase === 'active' ? 'Agent 正在操作' : '等待用户操作'];
      await draw([task], 'run', pages);
      const original = cards()[0];
      const interrupted = [task, instruction, otherTool];
      for (const rows of [
        [task, { ...instruction, delivery: 'sending' as const }],
        [task, instruction],
        interrupted,
      ]) {
        await draw(rows, 'run', pages);
        expect(labels()).toEqual(expected);
        expect(cards()[0]).toBe(original);
      }
      expect(host.textContent!.indexOf(instruction.id)).toBeGreaterThan(
        host.textContent!.indexOf(expected[0]!),
      );
      expect(host.textContent).toContain(otherTool.id);
      if (phase === 'active') {
        await draw([...interrupted, step('run', 'done', 'finish', ['a'], 'booking')], 'run', [
          live('a', 1, false),
        ]);
        expect(labels()).toEqual(['已完成']);
        expect(cards()[0]).toBe(original);
      } else {
        const listed: Message = {
          ...step('run', 'list'),
          browserNoPage: true,
          settled: true,
          status: 'completed',
        };
        await draw([...interrupted, listed], 'run', pages);
        expect(labels()).toEqual(expected);
        const ended = [...interrupted, listed, terminal('run', 'completed')];
        await draw(ended, 'run', pages);
        expect(labels()).toEqual(['已结束']);
        await draw(ended);
        expect(labels()).toEqual(['已结束']);
        await draw(ended, 'next');
        expect(labels()).toEqual(['已结束']);
      }
    });
  }
});

test('a turn ending before the final tool receipt does not briefly end a continuing browser task', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, labels, cards } = drawTask(host, root);
    const pages = [live('a', 1, false)];
    const active = step('run', 'booking', 'active');
    const done = terminal('run', 'completed');
    const inFlight = [active, instruction, otherTool];
    const pending = new Set(['run']);
    await draw(inFlight, 'run', pages);
    const first = cards()[0];
    expect(labels()).toEqual(['进行中']);
    await draw([...inFlight, done], 'run', pages, 'run', undefined, pending);
    expect(labels()).toEqual(['进行中']);
    const finish = step('run', 'receipt', 'finish', ['a'], 'booking');
    await draw([...inFlight, finish, done], 'run', pages);
    expect(labels()).toEqual(['已完成']);
    expect(cards()[0]).toBe(first);
    // Plain cleanup without a later finish still ends once all receipts have arrived.
    await draw([...inFlight, done], 'run', pages);
    expect(labels()).toEqual(['已结束']);
    await draw(
      [...inFlight, terminal('run', 'cancelled')],
      'run',
      pages,
      'run',
      undefined,
      pending,
    );
    expect(labels()).toEqual(['已停止']);
    // An explicit handoff settles with its turn even if another tool is pending.
    const handoff = step('run', 'verification', 'handoff');
    await draw([handoff, done], 'run', pages, 'run', undefined, pending);
    expect(labels()).toEqual(['已结束']);
  });
});

test('a released page and a same-title replacement have no shared reveal authority', () => {
  const history = [step('run', 'one', 'handoff'), step('other', 'other', 'finish', ['replaced'])];
  const tasks = group(history, 'other', [live('replaced', 2, false)]);
  expect(tasks.size).toBe(2);
  expect(tasks.get('run')).not.toHaveProperty('open');
  expect(tasks.get('other')).toHaveProperty('open');
  const repeated = group(
    [step('run', 'one', 'finish'), instruction, step('run', 'two', 'finish')],
    'run',
    [live('a', 2, false)],
  );
  const secondClosed = group(
    [step('run', 'one', 'finish', ['a']), instruction, step('run', 'two', 'finish', ['b'])],
    'run',
    [live('a', 1, false)],
  );
  expect([...secondClosed.values()].map((p) => 'open' in p)).toEqual([true, false]);
  const separate = group(
    [step('run', 'one', 'finish', ['a']), instruction, step('run', 'two', 'finish', ['b', 'c'])],
    'run',
    [live('c', 3, false), live('b', 2, false), live('a', 1, false)],
  );
  expect([...separate.values()].map((p) => p.relatedPages)).toEqual([['a'], ['c', 'b']]);
  expect(repeated.size).toBe(2);
  expect([...repeated.values()].map((p) => 'open' in p)).toEqual([false, true]);
  expect(
    group([step('run', 'one', 'finish'), step('run', 'list')], 'run', [live('a', 2, false)]).size,
  ).toBe(1);
});

test('a cancelled turn cannot settle a live action or its saved row before the confirmed receipt arrives', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, labels } = drawTask(host, root);
    const liveCall: Message = { ...step('run', 'navigate'), dispatchCommitted: true };
    const cancelled = terminal('run', 'cancelled');
    const released = [live('a', 1, false)];
    await draw([liveCall], 'run', [live('a', 1)]);
    expect(labels()).toEqual(['Agent 正在操作']);
    const pending: Message = {
      ...liveCall,
      settled: true,
      status: undefined,
      executionUnconfirmed: true,
    };
    for (const current of [liveCall, pending]) {
      await draw([current, cancelled], 'run', released);
      expect(labels()).toEqual(['进行中']);
    }
    const saved = { ...step('run', 'navigate', 'active'), dispatchCommitted: true };
    await draw([{ ...saved, status: 'unknown' }, cancelled], 'run', released);
    expect(labels()).toEqual(['结果未知']);
    await draw([{ ...saved, status: 'cancelled' }, cancelled], 'run', released);
    expect(labels()).toEqual(['已停止']);
  });
});

test('plain returns keep a task running through a temporary release, failures and cancellations stay local', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, labels } = drawTask(host, root);
    const first = step('run', 'one', 'active');
    await draw([first], 'run', [live('a', 1, false)]);
    expect(labels()).toEqual(['进行中']);
    await draw([first, terminal('run', 'completed')]);
    expect(labels()).toEqual(['已结束']);
    const completed = step('run', 'one', 'finish');
    const next = step('run', 'two', 'active', ['b']);
    await draw([completed, instruction, next, terminal('run', 'cancelled')]);
    expect(labels()).toEqual(['已完成', '已停止']);
    expect(host.textContent).not.toContain('你已停止');
    await draw([completed, terminal('run', 'cancelled')]);
    expect(host.textContent).toContain('你已停止');
    await draw([completed, instruction, { ...next, status: 'unknown' }, terminal('run', 'failed')]);
    expect(labels()).toEqual(['已完成', '结果未知']);
  });
});
test('terminal status settles every script task even during a stale tab restoration', async () => {
  for (const end of ['completed', 'failed', 'cancelled', 'aborted'] as const) {
    await withConversationRoot(async (host, root) => {
      const { draw, labels, cards } = drawTask(host, root);
      const done = terminal('run', end);
      const handoff = step('run', 'blocked', 'handoff');
      const active = step('run', 'active', 'active');
      await draw([handoff], 'run', [live('a', 1, false)]);
      expect(labels()).toEqual(['等待用户操作']);
      await draw([{ ...handoff, executionUnconfirmed: true }, done], 'run', [], 'run', 'checking');
      expect(labels()).toEqual(['已结束']);
      await draw([handoff, done], 'run', [], 'run', 'checking');
      expect(labels()).toEqual(['已结束']);
      await draw([handoff, done], 'run', [live('a', 1)]);
      expect(labels()).toEqual(['已结束']);
      expect(cards()[0]?.dataset.live).toBeUndefined();
      await draw([step('run', 'ok', 'finish'), done], 'run', [live('a', 1)]);
      expect(labels()).toEqual(['已完成']);
      await draw([active, done], 'run', [live('a', 2)]);
      expect(labels()).toEqual([
        end === 'completed' ? '已结束' : end === 'failed' ? '未完成' : '已停止',
      ]);
      expect(cards()[0]?.dataset.live).toBeUndefined();
      await draw([{ ...active, status: 'unknown' }, done]);
      expect(labels()).toEqual(['结果未知']);
    });
  }
});

test('closing the last handed-off page ends waiting while a tab recheck does not', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, labels, cards } = drawTask(host, root);
    const handoff = [step('run', 'blocked', 'handoff')];
    await draw(handoff, 'run', [live('a', 1, false)]);
    await draw(handoff, 'run', [], 'run', 'checking');
    expect(labels()).toEqual(['等待用户操作']);
    await draw(handoff, 'run', [], 'run', 'unavailable');
    expect(labels()).toEqual(['等待用户操作']);
    await draw(handoff);
    expect(labels()).toEqual(['已结束']);
    expect(cards()[0]?.disabled).toBe(true);
    await draw(handoff, 'run', [], 'run', 'checking');
    expect(labels()).toEqual(['已结束']);
  });
});

test('returning to a still active turn cannot revive a handoff after the last tab was closed', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, labels, cards } = drawTask(host, root);
    const handoff = [step('run', 'blocked', 'handoff')];
    await draw(handoff, 'run', [live('a', 1, false)]);
    expect(labels()).toEqual(['等待用户操作']);
    await draw(handoff);
    expect(labels()).toEqual(['已结束']);
    await draw([], 'other');
    expect(cards()).toHaveLength(0);
    await draw(handoff, 'run', [], 'run', 'checking');
    expect(labels()).not.toContain('等待用户操作');
    await draw(handoff, 'run', [], 'run', 'unavailable');
    expect(labels()).toEqual(['暂不可用']);
    await draw(handoff);
    expect(labels()).toEqual(['已结束']);
    expect(cards()[0]?.disabled).toBe(true);
    await draw(handoff, 'run', [], 'run', 'unavailable');
    expect(labels()).toEqual(['已结束']);
  });
});

test('a later browser request stays at the newest position through release, restart and another handoff', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, labels, cards } = drawTask(host, root, true);
    const first = step('run', 'first', 'handoff');
    const prose: Message = {
      id: 'after handoff',
      role: 'assistant',
      text: 'Progress',
      turnId: 'run',
      settled: true,
    };
    const second = step('run', 'second', 'active', ['a'], 'second-task');
    const tail = step('run', 'verified', 'finish', ['a'], 'second-task');
    const last = step('run', 'third', 'handoff');
    const start = [first, prose];
    await draw(start, 'run', [live('a', 1, false)]);
    const original = cards()[0];
    await draw([...start, second], 'run', [live('a', 2)]);
    expect(labels()).toEqual(['已结束', 'Agent 正在操作']);
    const current = cards()[1];
    expect(cards()[0]).toBe(original);
    expect(host.textContent!.indexOf('after handoff')).toBeGreaterThan(
      host.textContent!.indexOf('已结束'),
    );
    expect(host.textContent!.indexOf('after handoff')).toBeLessThan(
      host.textContent!.indexOf('Agent 正在操作'),
    );
    await draw([...start, second, tail], 'run', [live('a', 2, false)]);
    expect(labels()).toEqual(['已结束', '已完成']);
    expect(cards()[1]).toBe(current);
    const waiting = [...start, second, tail, otherTool, last];
    await draw(waiting, 'run', [live('a', 3, false)]);
    expect(labels()).toEqual(['已结束', '已完成', '等待用户操作']);
    expect(cards().map((c) => c.disabled)).toEqual([true, true, false]);
    const history = [...waiting, terminal('run', 'completed')];
    await draw(history);
    expect(labels()).toEqual(['已结束', '已完成', '已结束']);
    await draw(history, 'new');
    expect(labels()).toEqual(['已结束', '已完成', '已结束']);
    expect(host.querySelector('.conversation-trace .browser-task')).toBeNull();
  });
});

test('the second group keeps its DOM node when a live execution becomes a saved message', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, labels, cards } = drawTask(host, root);
    const before = [step('run', 'one', 'finish'), otherTool];
    const presentationKey = 'same-execution';
    const running = { ...step('run', 'live'), presentationKey };
    await draw([...before, running], 'run', [live('a', 2)]);
    const current = cards()[1];
    expect(labels()).toEqual(['已完成', 'Agent 正在操作']);
    const saved = { ...step('run', 'saved', 'finish'), presentationKey };
    await draw([...before, saved], 'run', [live('a', 2, false)]);
    expect(labels()).toEqual(['已完成', '已完成']);
    expect(cards()[1]).toBe(current);
  });
});

test('a reattached page stays on the new pending row between native release and the closing receipt', () => {
  const steps = [step('run', 'first', 'finish'), otherTool, step('run', 'pending')];
  const first = group(steps, 'run', [live('a', 2)]);
  expect(first.size).toBe(2);
  const released = live('a', 2, false);
  type Page = ReturnType<typeof live> | ReturnType<typeof missing>;
  const pending = browserTaskGroups<Page>(
    steps,
    new Map([['run', released]]),
    new Map([['run', [released]]]),
    missing,
    new Map([...first].map(([k, p]) => [k, p.sequence])),
  );
  expect(pending.size).toBe(2);
  expect([...pending.values()].map((v) => v.sequence)).toEqual([0, 2]);
  expect(group(steps, 'run', [live('a', 1, false)]).size).toBe(1);
});
test('listing tabs before unrelated work cannot anchor the next card above that work', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, labels, cards } = drawTask(host, root, true);
    const first = step('run', 'first', 'finish');
    const listed: Message = {
      ...step('run', 'list'),
      settled: true,
      status: 'completed',
      browserNoPage: true,
    };
    const progress: Message = {
      role: 'assistant',
      id: 'progress after listing',
      turnId: 'run',
      text: 'Progress',
      settled: true,
    };
    const start = [listed, progress, step('run', 'new')];
    await draw(start, 'run', [live('a')]);
    expect(labels()).toEqual(['Agent 正在操作']);
    expect(host.textContent!.indexOf(progress.id)).toBeLessThan(
      host.textContent!.indexOf('Agent 正在操作'),
    );
    const prior = [first, listed, progress];
    await draw(prior, 'run', [live('a', 1, false)]);
    expect(labels()).toEqual(['已完成']);
    await draw([...prior, step('run', 'next')], 'run', [live('a', 2)]);
    expect(labels()).toEqual(['已完成', 'Agent 正在操作']);
    const current = cards()[1];
    expect(host.textContent!.indexOf(progress.id)).toBeGreaterThan(-1);
    expect(host.textContent!.indexOf(progress.id)).toBeLessThan(
      host.textContent!.indexOf('Agent 正在操作'),
    );
    const finished = [...prior, step('run', 'next', 'finish')];
    await draw(finished, 'run', [live('a', 2, false)]);
    expect(cards()[1]).toBe(current);
    await draw([...finished, terminal('run', 'completed')]);
    expect(labels()).toEqual(['已完成', '已完成']);
    expect(host.textContent!.indexOf(progress.id)).toBeLessThan(
      host.textContent!.lastIndexOf('next'),
    );
  });
});
test('a confirmed release takes priority over tab restoration when the next task arrives immediately', async () => {
  for (const archived of ['checking', 'unavailable'] as const) {
    await withConversationRoot(async (host, root) => {
      const { draw, labels, cards } = drawTask(host, root);
      await draw([step('run', 'first')], 'run', [live('a', 1)]);
      expect(labels()).toEqual(['Agent 正在操作']);
      const old = cards()[0];
      const finished = step('run', 'first', 'finish');
      await draw(
        [finished, response, step('run', 'second')],
        'run',
        [live('a', 2)],
        'run',
        archived,
      );
      expect(labels()).toEqual(['已完成', 'Agent 正在操作']);
      expect(cards()[0]).toBe(old);
      expect(cards()[0]?.disabled).toBe(true);
      expect(cards().filter((c) => c.dataset.live)).toHaveLength(1);
    });
  }
});
test('a rejected stale handle stays on its own row and does not change the next task status', async () => {
  await withConversationRoot(async (host, Root) => {
    const { draw, labels } = drawTask(host, Root, true);
    const stale: Message = {
      ...step('run', 'stale'),
      settled: true,
      status: 'failed',
      browserNoPage: true,
    };
    const started = [step('run', 'old', 'finish'), stale];
    await draw(started, 'run', [live('a', 1, false)]);
    expect(labels()).toEqual(['已完成']);
    const finished = step('run', 'new', 'finish');
    await draw([...started, finished], 'run', [live('a', 2, false)]);
    expect(labels()).toEqual(['已完成']);
    expect(host.textContent).toContain(stale.id);
    await draw([...started, otherTool, finished], 'run', [live('a', 2, false)]);
    expect(labels()).toEqual(['已完成', '已完成']);
    expect(host.textContent).toContain(stale.id);
    expect(host.textContent!.indexOf(stale.id)).toBeLessThan(host.textContent!.lastIndexOf('new'));
  });
});

test('a stopped batch retains its released page and failure stays distinct from a successful finish', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, labels } = drawTask(host, root);
    const page = live('a', 1, false);
    const end = terminal('run', 'completed');
    const stopped = step('run', 'task', 'ended');
    await draw([stopped], 'run', [page]);
    expect(labels()).toEqual(['已结束']);
    await draw([stopped, end], 'run', []);
    expect(labels()).toEqual(['已结束']);
    const failed = { ...step('run', 'task', 'handoff'), status: 'failed' as const };
    await draw([failed, end], 'run', [page]);
    expect(labels()).toEqual(['未完成']);
    await draw([{ ...step('run', 'task', 'finish'), status: 'failed' }, end], 'run', [page]);
    expect(labels()).toEqual(['部分失败']);
    await draw([{ ...stopped, status: 'unknown' }, end], 'run', [page]);
    expect(labels()).toEqual(['结果未知']);
  });
});

test('idle observations keep the task open until finish and history expands without replay', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, cards } = drawTask(host, root);
    const first = step('run', '生成第二镜', 'active');
    const wait = step('run', '等待生成', 'active', ['a'], '生成第二镜');
    const page = live('a', 1, false);
    await draw([first], 'run', [page]);
    const heading = host.querySelector<HTMLButtonElement>(
      '.browser-task .conversation-trace-trigger',
    )!;
    await act(async () => heading.click());
    const record = cards()[0]!.parentElement!;
    const steps = () =>
      [...record.querySelectorAll('.conversation-trace-steps > *')].map((row) => row.textContent);
    const command: Message = {
      id: 'code',
      role: 'tool',
      turnId: 'run',
      toolName: 'shell_execute',
      status: 'completed',
      settled: true,
      text: 'private output',
    };
    const history = [first, command, wait];
    for (let n = 0; n < 3; n++) {
      await draw(history, 'run', [page]);
      expect(record.dataset.compact).toBeUndefined();
      expect(heading.textContent).toBe('浏览器操作 · 生成第二镜');
      expect(steps()).toEqual(['浏览器操作 · 生成第二镜', '已运行命令', '浏览器操作 · 等待生成']);
      expect(record.textContent).not.toContain('private output');
    }
    await draw([...history, step('run', '下载成片', 'finish')], 'run', [page]);
    expect(record.dataset.result).toBe('true');
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    expect(steps()).toHaveLength(4);
    await act(async () => heading.click());
    expect(steps()).toHaveLength(0);
    await act(async () => heading.click());
    expect(steps()).toHaveLength(4);
  });
});

test('closing the last page keeps the completed card and its expanded steps in place', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, cards } = drawTask(host, root);
    const messages = [step('run', '查看景点', 'finish')];
    const page = { ...live('a', 1, false), readFrame: async () => ({ jpeg: '/9j/2Q==' }) };
    await draw(messages, 'run', [page]);
    const card = cards()[0]!;
    const image = card.querySelector('img');
    expect(image).not.toBeNull();
    const heading = host.querySelector<HTMLButtonElement>(
      '.browser-task .conversation-trace-trigger',
    )!;
    await act(async () => heading.click());
    for (const state of ['checking', 'closed'] as const) {
      await draw(messages, 'run', [], 'run', state);
      expect(cards()).toEqual([card]);
      expect(card.parentElement?.dataset.result).toBe('true');
      expect(card.disabled).toBe(true);
      expect(card.querySelector('img')).toBe(image);
      expect(card.querySelector('.browser-task-caption')?.textContent).toBe('查看景点');
      expect(heading.getAttribute('aria-expanded')).toBe('true');
    }
  });
});

test('cold results stay read-only with the original title and never borrow another thumbnail', async () => {
  await withConversationRoot(async (host, root) => {
    const reads: string[] = [];
    const browserResult = async (key: string) => {
      reads.push(key);
      return key === 'first' ? { title: '南京天气', jpeg: '/9j/2Q==' } : null;
    };
    const page = { ...missing(), browserResult };
    const draw = (key: string) =>
      act(async () => {
        const message = { ...step('run', key, 'finish'), presentationKey: key, target: undefined };
        root.render(
          <BrowserTasksContext value={new Map([['run', page]])}>
            <BrowserTaskCard turnId="run" messages={[message]} outcome="completed" />
          </BrowserTasksContext>,
        );
      });
    await draw('first');
    const card = host.querySelector<HTMLButtonElement>('.browser-task-card')!;
    expect(card.disabled).toBe(true);
    expect(card.querySelector('.browser-task-caption')?.textContent).toBe('南京天气');
    expect(card.querySelector('img')?.src).toBe('data:image/jpeg;base64,/9j/2Q==');
    await draw('second');
    expect(card.parentElement?.dataset.result).toBe('true');
    expect(card.querySelector('img')).toBeNull();
    expect(card.textContent).not.toContain('南京天气');
    expect(card.querySelector('.browser-task-viewport svg')).not.toBeNull();
    expect(reads).toEqual(['first', 'second']);
  });
});

test('ordinary browser operations after a reply start a new activity with exclusive page access', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, cards } = drawTask(host, root);
    const first: Message = { ...step('run', 'first'), settled: true, status: 'completed' };
    await draw(
      [
        first,
        { role: 'assistant', text: '第一段完成', id: 'reply', turnId: 'run', settled: true },
        step('run', 'second'),
      ],
      'run',
      [live('a')],
    );
    expect(cards().map((card) => card.disabled)).toEqual([true, false]);
    expect(cards()[0]?.parentElement?.dataset.compact).toBe('true');
    expect(cards()[1]?.parentElement?.dataset.compact).toBeUndefined();
  });
});

test('a dispatched wait shows ongoing work until cancelled, with no synthetic completion', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, cards, labels } = drawTask(host, root);
    const wait = {
      ...step('run', 'waiting'),
      title: 'Awaiting page state',
      browserOperation: 'wait' as const,
      dispatchCommitted: true,
    };
    await draw([wait], 'run', [live('a')]);
    expect(labels()).toEqual(['进行中']);
    expect(cards()[0]?.querySelector('.browser-task-caption')?.textContent).toBe('等待网页状态');
    expect(cards()[0]?.parentElement?.dataset.compact).toBeUndefined();
    await draw(
      [{ ...wait, settled: true, status: 'cancelled' }, terminal('run', 'cancelled')],
      'run',
      [live('a', 1, false)],
    );
    expect(labels()).toEqual(['已停止']);
    expect(host.textContent).not.toContain('你已停止');
    expect(cards()[0]?.hidden).toBe(true);
    const headings = host.querySelectorAll('.browser-task .conversation-trace-trigger');
    expect(headings).toHaveLength(1);
    expect(headings[0]?.textContent).toBe('已停止 · waiting');
    expect(host.querySelector('.tool-activity-summary')).toBeNull();
    expect(cards()[0]?.parentElement?.dataset.compact).toBe('true');
  });
});

test('an expired observation alone does not claim browser success or failure', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, labels } = drawTask(host, root);
    const expired: Message = {
      ...step('run', 'wait'),
      settled: true,
      status: 'completed',
      browserWaitExpired: true,
    };
    await draw([expired, terminal('run', 'completed')], 'run', [live('a', 1, false)]);
    expect(labels()).toEqual(['已结束']);
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.browser-task .conversation-trace-trigger')!.click(),
    );
    expect(host.querySelector('.conversation-trace-steps')?.textContent).toContain('等待到期');
  });
});

test('nested script waits update in place and finish without a stale waiting title', async () => {
  await withConversationRoot(async (host, root) => {
    const { draw, cards, labels } = drawTask(host, root);
    const first = step('run', '等待取件结果页面更新', 'active');
    const next = { ...step('run', '继续等待页面显示取件结果'), title: '浏览器操作' };
    const page = live('a');
    await draw([first, next], 'run', [page]);
    const card = cards()[0]!;
    const watching = { ...page, waitingForText: true as const };
    await draw([first, next], 'run', [watching]);
    expect(labels()).toEqual(['进行中']);
    expect(card.textContent).toContain(next.target!);
    await draw([first, next], 'run', [page]);
    expect(labels()).toEqual(['Agent 正在操作']);
    const done = step('run', next.target!, 'finish', ['a'], first.target);
    await draw([first, done], 'run', [live('a', 1, false)]);
    expect(cards()[0]).toBe(card);
    expect(labels()).toEqual(['已完成']);
    expect(card.textContent).not.toContain('等待');
    await draw([first, { ...done, browserActionReceipt: true }], 'run', [live('a', 1, false)]);
    expect(card.querySelector('.browser-task-caption')?.textContent).toBe(done.target!);
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.browser-task .conversation-trace-trigger')!.click(),
    );
    expect(host.querySelectorAll('.conversation-trace-steps > *')).toHaveLength(2);
    const heading = host.querySelector<HTMLButtonElement>(
      '.browser-task .conversation-trace-trigger',
    )!;
    const panel = host.querySelector(
      '[data-slot="trace-collapsible"] > [data-slot="trace-collapsible-content"]',
    )!;
    expect(heading.getAttribute('aria-controls')).toBe(panel.id);
    expect(heading.querySelector('.conversation-trace-chevron svg')).not.toBeNull();
    expect(panel.getAttribute('data-state')).toBe('open');
    await act(async () => heading.click());
    expect(panel.getAttribute('data-state')).toBe('closed');
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    await act(async () => heading.click());
    expect(panel.querySelectorAll('.conversation-trace-steps > *')).toHaveLength(2);
  });
});

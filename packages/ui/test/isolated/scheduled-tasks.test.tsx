import { afterAll, afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type {
  ScheduledTaskDraft,
  ScheduledTaskSummary,
  ScheduledTasksProps,
} from '../../src/desktop/ScheduledTasks';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.defineProperty(dom.window, 'ResizeObserver', {
  configurable: true,
  value: TestResizeObserver,
});
Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', {
  configurable: true,
  value: () => null,
});
Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', {
  configurable: true,
  value: () => {},
});
dom.window.requestAnimationFrame = (callback) => dom.window.setTimeout(() => callback(0), 0);
dom.window.cancelAnimationFrame = (handle) => dom.window.clearTimeout(handle);
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLFormElement: dom.window.HTMLFormElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  HTMLCanvasElement: dom.window.HTMLCanvasElement,
  Node: dom.window.Node,
  NodeFilter: dom.window.NodeFilter,
  Element: dom.window.Element,
  Event: dom.window.Event,
  CustomEvent: dom.window.CustomEvent,
  MouseEvent: dom.window.MouseEvent,
  KeyboardEvent: dom.window.KeyboardEvent,
  MutationObserver: dom.window.MutationObserver,
  DOMRect: dom.window.DOMRect,
  getComputedStyle: dom.window.getComputedStyle,
  ResizeObserver: TestResizeObserver,
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (handle: number) => clearTimeout(handle),
  IS_REACT_ACT_ENVIRONMENT: true,
};
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries(globals)) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
let root: import('react-dom/client').Root | undefined;
afterEach(async () => {
  if (root) await act(() => root?.unmount());
  // Radix releases modal focus and body pointer state on its next timer turn.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  root = undefined;
  document.body.innerHTML = '';
});
afterAll(() => {
  dom.window.close();
  for (const [key, original] of originals) {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  }
});
const { SessionPage } = await import('../../src/desktop/SessionPage');
const { createRoot } = await import('react-dom/client');
const { ScheduledTaskEditor, ScheduledTasks, validScheduledTaskDraft } = await import(
  '../../src/desktop/ScheduledTasks'
);

const draft: ScheduledTaskDraft = {
  name: 'Daily review',
  prompt: 'Review local changes',
  workspaceId: 'w',
  modelId: 'm',
  environment: 'local',
  schedule: { frequency: 'weekly', weekday: 2, time: '14:35' },
};
const task: ScheduledTaskSummary = {
  id: 't',
  name: draft.name,
  prompt: draft.prompt,
  workspaceLabel: 'Project',
  scheduleLabel: 'Tuesday',
  environment: 'local',
  status: 'active',
  draft,
  runs: [
    {
      id: 'r',
      status: 'completed',
      sessionId: 's',
      sessionTitle: 'Review conversation',
      startedAt: '2026-10-15T01:00:00Z',
    },
  ],
};
const base: ScheduledTasksProps = {
  tasks: [task],
  workspaces: [{ id: 'w', label: 'Project', state: 'loaded', sessions: [], sessionCount: 0 }],
  models: [
    { id: 'm', provider: 'Provider', name: 'Model', reasoningEffortChoices: ['low', 'high'] },
  ],
};
async function render(element: React.ReactNode) {
  root = createRoot(document.body);
  await act(() => root!.render(element));
}
async function click(label: string) {
  const button = [
    ...document.querySelectorAll<HTMLElement>(
      'button, a[href], [role="menuitem"], [role="menuitemradio"]',
    ),
  ].find((item) => item.textContent === label || item.getAttribute('aria-label') === label);
  expect(button).toBeDefined();
  await act(async () => {
    button!.click();
  });
}
const taskMenuTrigger = (name = task.name) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${name}的更多操作"]`)!;

async function openTaskMenu(name?: string) {
  await act(async () => {
    taskMenuTrigger(name).dispatchEvent(
      new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }),
    );
  });
}
async function chooseTaskAction(label: string, name?: string) {
  await openTaskMenu(name);
  await click(label);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
const taskEntry = () => document.querySelector<HTMLButtonElement>('.scheduled-card-open')!;

async function openTaskDetails() {
  await act(async () => taskEntry().click());
}

async function closeTaskDetails() {
  await click('返回定时任务');
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
async function submit() {
  await act(async () => {
    document
      .querySelector('form')!
      .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  });
}

test('schedule draft validates HH:mm, weekly weekday without a renderer time zone', () => {
  expect(validScheduledTaskDraft(draft)).toBe(true);
  for (const change of [
    { time: '24:00' },
    { time: '9:00' },
    { weekday: 7 },
    { weekday: undefined },
  ]) {
    expect(validScheduledTaskDraft({ ...draft, schedule: { ...draft.schedule, ...change } })).toBe(
      false,
    );
  }
  expect(validScheduledTaskDraft({ ...draft, modelId: '' })).toBe(false);
});
const gitProject = {
  repository: true,
  hasHead: true,
  worktreeAvailable: true,
  current: 'main',
  label: 'main',
  branches: ['main', 'release/next'],
};
async function openScheduleMenu(label: string) {
  await act(async () => {
    document
      .querySelector('button[aria-label="' + label + '"]')!
      .dispatchEvent(
        new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }),
      );
  });
}
async function chooseScheduleOption(label: string, value: string) {
  if (label === '项目') await click(label);
  else await openScheduleMenu(label);
  await click(value);
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}
test('editor persists the inline schedule zone and isolated project execution', async () => {
  const saved: ScheduledTaskDraft[] = [];
  const props = {
    ...base,
    readBranches: async () => gitProject,
    onUpdate: (_id: string, value: ScheduledTaskDraft) => {
      saved.push(value);
    },
  };
  await render(<ScheduledTaskEditor task={task} props={props} onClose={() => {}} />);
  const controls = document.querySelector('.scheduled-time-controls')!;
  expect(controls.querySelector('input[type="time"]')!.nextElementSibling).toBe(
    controls.querySelector('button[aria-label="时区"]'),
  );
  expect(document.querySelector('[aria-label="错过运行时"]')).toBeNull();
  expect(document.querySelector('[aria-label="运行位置"]')).toBeNull();
  await chooseScheduleOption('时区', 'Asia/Shanghai');
  await click('更多设置');
  expect(document.querySelector('[aria-label="起始分支"]')).toBeNull();
  await click('新建工作树');
  expect(document.querySelector('button[aria-label="起始分支"]')?.textContent).toBe('跟随当前分支');
  await chooseScheduleOption('起始分支', 'release/next');
  expect(document.querySelector('.new-conversation-worktree-summary')?.textContent).toBe(
    '工作树 · release/next',
  );
  await submit();
  expect(saved[0]).toEqual({
    ...draft,
    reasoningEffort: 'low',
    environment: 'worktree',
    worktreeBranch: 'release/next',
    schedule: { ...draft.schedule, fixedTimeZone: 'Asia/Shanghai' },
  });
  await act(async () =>
    root!.render(
      <ScheduledTaskEditor
        key="reopen"
        task={{ ...task, draft: saved[0] }}
        props={props}
        onClose={() => {}}
      />,
    ),
  );
  expect(document.querySelector('[aria-label="错过运行时"]')).toBeNull();
  expect(document.querySelector('button[aria-label="时区"]')?.textContent).toBe('Asia/Shanghai');
  await submit();
  expect(saved[1]).toEqual(saved[0]);
  expect(validScheduledTaskDraft({ ...saved[0]!, environment: 'local' })).toBe(false);
  expect(validScheduledTaskDraft({ ...saved[0]!, workspaceId: null })).toBe(false);
});

test('async edit preserves complete fields on failure, blocks duplicate save, and closes only on success', async () => {
  let reject!: (error: Error) => void;
  let resolve!: () => void;
  let calls = 0;
  let closed = 0;
  const saved: ScheduledTaskDraft[] = [];
  await render(
    <ScheduledTaskEditor
      task={task}
      props={{
        ...base,
        onUpdate: (id, value) => {
          expect(id).toBe('t');
          saved.push(value);
          calls++;
          return new Promise<void>((yes, no) => {
            resolve = yes;
            reject = no;
          });
        },
      }}
      onClose={() => {
        closed++;
      }}
    />,
  );
  expect((document.querySelector('input[name="name"]') as HTMLInputElement).value).toBe(
    'Daily review',
  );
  await submit();
  await submit();
  expect(calls).toBe(1);
  expect(closed).toBe(0);
  expect(document.querySelector('form')!.getAttribute('aria-busy')).toBe('true');
  const save = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(save.querySelector('[data-button-spinner][data-active]')).not.toBeNull();
  expect((document.querySelector('input[type="time"]') as HTMLInputElement).disabled).toBe(true);
  await act(async () => reject(new Error('offline')));
  expect(save.querySelector('[data-button-spinner][data-active]')).toBeNull();
  expect(document.querySelector('[role="alert"]')!.textContent).toContain('offline');
  expect((document.querySelector('input[type="time"]') as HTMLInputElement).disabled).toBe(false);
  expect((document.querySelector('input[type="time"]') as HTMLInputElement).value).toBe('14:35');
  expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe(draft.prompt);
  await submit();
  expect(calls).toBe(2);
  expect(saved[1]).toEqual({ ...draft, reasoningEffort: 'low' });
  await act(async () => resolve());
  expect(closed).toBe(1);
});

test.each([
  { configured: undefined, choices: undefined, expected: 'medium', label: '中' },
  { configured: 'xhigh', choices: undefined, expected: 'xhigh', label: '极高' },
  { configured: undefined, choices: ['high', 'ultar'], expected: 'high', label: '高' },
] as const)('the task editor saves its displayed default without adjusting effort: %j', async ({
  configured,
  choices,
  expected,
  label,
}) => {
  const saved: ScheduledTaskDraft[] = [];
  await render(
    <ScheduledTaskEditor
      task={task}
      props={{
        ...base,
        models: [
          {
            id: 'm',
            provider: 'Provider',
            name: 'Model',
            reasoningEffort: configured,
            reasoningEffortChoices: choices,
          },
        ],
        onUpdate: (_id, value) => {
          saved.push(value);
        },
      }}
      onClose={() => {}}
    />,
  );
  expect(document.querySelector('[data-model-trigger] .model-effort-summary')?.textContent).toBe(
    label,
  );
  expect(document.body.textContent).not.toContain('未指定');
  await submit();
  expect(saved).toEqual([{ ...draft, reasoningEffort: expected }]);
});
test('task card edit, pause, run now, exact history session and explicit delete use host callbacks', async () => {
  const actions: string[] = [];
  const deletion = Promise.withResolvers<void>();
  await render(
    <ScheduledTasks
      {...base}
      onUpdate={() => {}}
      onToggle={(id, active) => {
        actions.push(`toggle:${id}:${active}`);
      }}
      onRunNow={(id) => {
        actions.push(`run:${id}`);
      }}
      onOpenRun={(id, run) => {
        actions.push(`open:${id}:${run}`);
      }}
      onDelete={(id) => {
        actions.push(`delete:${id}`);
        return deletion.promise;
      }}
    />,
  );
  expect(
    [...document.querySelectorAll('.scheduled-card button')].map((button) => button.textContent),
  ).not.toContain('编辑');
  expect(
    [...document.querySelectorAll('.scheduled-card button')].map((button) => button.textContent),
  ).not.toContain('立即运行');
  await chooseTaskAction('编辑');
  expect(nameInput().value).toBe(task.name);
  await click('取消');
  await chooseTaskAction('暂停');
  await chooseTaskAction('立即运行');
  await openTaskDetails();
  await click('Review conversation');
  await click('打开会话');
  await closeTaskDetails();
  await chooseTaskAction('删除');
  expect(actions).not.toContain('delete:t');
  await click('取消');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Daily review的更多操作');
  await chooseTaskAction('删除');
  await click('删除');
  const confirmation = document.querySelector('.scheduled-delete-confirm')!;
  expect(confirmation.querySelector('button[aria-busy="true"]')?.textContent).toBe('删除');
  expect(confirmation.querySelector('[data-button-spinner][data-active]')).not.toBeNull();
  expect(taskMenuTrigger().querySelector('[data-slot="spinner"]')).toBeNull();
  await act(async () => deletion.resolve());
  expect(document.querySelector('.scheduled-delete-confirm')).toBeNull();
  expect(actions).toEqual(['toggle:t:false', 'run:t', 'open:t:r', 'open:t:r', 'delete:t']);
});
test('run history labels every scheduler state and preserves failed and unknown outcomes', async () => {
  const states = [
    ['queued', '排队中'],
    ['creating', '创建会话中'],
    ['starting', '启动中'],
    ['running', '运行中'],
    ['waiting', '等待中'],
    ['completed', '已完成'],
    ['failed', '运行失败'],
    ['unknown', '结果未知'],
    ['cancelled', '已停止'],
    ['future-status', '状态未知'],
  ] as const;
  await render(
    <ScheduledTasks
      {...base}
      tasks={[
        {
          ...task,
          runs: states.map(([status]) => ({
            id: status,
            status,
            startedAt: '10:00',
            ...(status === 'failed' ? { finishedAt: '10:03', error: '模型服务不可用' } : {}),
            ...(status === 'unknown' ? { error: '运行结果尚未确认' } : {}),
          })),
        },
      ]}
    />,
  );
  const entry = taskEntry();
  const summary = entry.closest('.scheduled-card')!.querySelector('.scheduled-card-history')!;
  expect(summary.querySelector('.scheduled-count')?.textContent).toBe('10 次运行');
  expect(summary.querySelector('.scheduled-run-status')).toBeNull();
  expect(document.querySelector('.scheduled-detail')).toBeNull();
  await openTaskDetails();
  const history = document.querySelector('.scheduled-detail')!;
  expect(document.activeElement).toBe(history.querySelector('h1'));
  expect(document.querySelector('.scheduled-scroll[inert]')).not.toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector('.scheduled-card .scheduled-history-row')).toBeNull();
  const rows = history.querySelectorAll('ol > li.scheduled-history-row');
  expect(rows).toHaveLength(states.length);
  for (const [index, [status, label]] of states.entries()) {
    expect(rows[index]!.textContent).toContain('开始 10:00');
    expect(rows[index]!.textContent).toContain(label);
    expect(rows[index]!.textContent).not.toContain(status);
  }
  expect(rows[6]!.textContent).toContain('模型服务不可用');
  expect(rows[6]!.textContent).toContain('结束 10:03');
  expect(rows[7]!.textContent).toContain('运行结果尚未确认');
  expect(rows[7]!.textContent).not.toContain('运行失败');
  await closeTaskDetails();
  expect(document.querySelector('.scheduled-detail')).toBeNull();
  expect(document.activeElement).toBe(entry);
});
test('a service shutdown explains the unknown result without inventing a finish or losing its session', async () => {
  const opened: string[][] = [];
  const interrupted = {
    id: 'interrupted',
    sessionId: 's',
    sessionTitle: 'Review conversation',
    status: 'unknown',
    error: 'service_shutdown',
    startedAt: '2026/12/9 09:00:00',
  };
  await render(
    <ScheduledTasks
      {...base}
      tasks={[{ ...task, nextRunAt: '2026/12/14 09:00', runs: [interrupted] }]}
      onOpenRun={(taskId, runId) => {
        opened.push([taskId, runId]);
      }}
    />,
  );
  await openTaskDetails();
  const detail = document.querySelector('.scheduled-detail')!;
  const prompt = detail.querySelector<HTMLElement>('.scheduled-detail-prompt')!;
  expect(prompt.hidden).toBe(true);
  await click('查看说明');
  expect(prompt.hidden).toBe(false);
  expect(prompt.textContent).toBe(task.prompt);
  await click('收起说明');
  expect(prompt.hidden).toBe(true);
  expect(detail.querySelector('.scheduled-detail-facts')!.textContent).toContain(
    '2026/12/14 09:00',
  );
  const row = detail.querySelector('.scheduled-history-row')!;
  expect(row.querySelector('.scheduled-run-status')!.textContent).toBe('结果未知');
  const reason = row.querySelector<HTMLElement>('.scheduled-run-reason')!;
  expect(reason.hidden).toBe(true);
  await click('结果未知');
  expect(reason.hidden).toBe(false);
  expect(reason.textContent).toBe('Kite 服务在本次运行期间关闭。');
  await click('结果未知');
  expect(reason.hidden).toBe(true);
  expect(row.textContent).not.toContain('service_shutdown');
  expect(row.querySelectorAll('.scheduled-run-time')).toHaveLength(1);
  expect(row.textContent).toContain('开始 2026/12/9 09:00:00');
  expect(row.textContent).not.toContain('结束');
  await click('打开会话');
  expect(opened).toEqual([['t', 'interrupted']]);
  expect(interrupted.error).toBe('service_shutdown');
});

async function selectTaskModel() {
  const trigger = document.querySelector<HTMLElement>('[data-model-trigger]')!;
  expect(trigger.textContent).toBe('选择模型');
  await act(async () => trigger.click());
  await act(async () => document.querySelector<HTMLElement>('[aria-label="选择模型 m"]')!.click());
  await act(async () => {
    document
      .querySelector('.model-effort-popover')!
      .dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}
test('a projectless host can create a task without any registered project', async () => {
  const saved: ScheduledTaskDraft[] = [];
  await render(
    <ScheduledTaskEditor
      props={{
        ...base,
        workspaces: [],
        canStartProjectless: true,
        onCreate: (draft) => {
          saved.push(draft);
        },
      }}
      onClose={() => {}}
    />,
  );
  const project = document.querySelector('button[aria-label="项目"]');
  expect(project?.textContent).toBe('不关联项目');
  expect(project?.querySelectorAll('.pill-select-leading svg[aria-hidden="true"]')).toHaveLength(1);
  await changeField('input[name="name"]', 'No project');
  await changeField('textarea[name="prompt"]', 'Review');
  await submit();
  expect(saved).toHaveLength(0);
  await selectTaskModel();
  await submit();
  expect(saved).toHaveLength(1);
  expect(saved[0]!.workspaceId).toBeNull();
});

test('new tasks default to a chat even with projects and clear the branch when leaving a project', async () => {
  const saved: ScheduledTaskDraft[] = [];
  const probes: string[] = [];
  await render(
    <ScheduledTaskEditor
      props={{
        ...base,
        canStartProjectless: true,
        readBranches: async (workspace) => {
          probes.push(workspace);
          return gitProject;
        },
        onCreate: (draft) => {
          saved.push(draft);
        },
      }}
      onClose={() => {}}
    />,
  );
  expect(document.querySelector('button[aria-label="项目"]')?.textContent).toBe('不关联项目');
  expect(document.querySelector('[aria-label="更多设置"]')).toBeNull();
  expect(probes).toEqual([]);
  await changeField('input[name="name"]', 'Chat');
  await changeField('textarea[name="prompt"]', 'Summarize');
  await selectTaskModel();
  await chooseScheduleOption('项目', 'Project');
  await click('更多设置');
  await click('新建工作树');
  await chooseScheduleOption('起始分支', 'main（当前分支）');
  await submit();
  expect(saved[0]).toMatchObject({
    workspaceId: 'w',
    environment: 'worktree',
    worktreeBranch: 'main',
  });
  await chooseScheduleOption('项目', '不关联项目');
  expect(document.querySelector('[aria-label="更多设置"]')).toBeNull();
  await submit();
  expect(saved[1]).toMatchObject({
    name: 'Chat',
    prompt: 'Summarize',
    workspaceId: null,
    modelId: 'm',
    environment: 'local',
  });
  expect(saved[1]).not.toHaveProperty('worktreeBranch');
  expect(probes).toEqual(['w']);
});

test('saved worktree tasks keep their branch through failed reads and require a live selection', async () => {
  const saved: ScheduledTaskDraft[] = [];
  let reads = 0;
  await render(
    <ScheduledTaskEditor
      task={{ ...task, draft: { ...draft, environment: 'worktree', worktreeBranch: 'deleted' } }}
      props={{
        ...base,
        readBranches: async () => {
          if (++reads === 1) throw Error('unavailable');
          return gitProject;
        },
        onUpdate: (_id, draft) => {
          saved.push(draft);
        },
      }}
      onClose={() => {}}
    />,
  );
  await submit();
  expect(saved).toHaveLength(0);
  expect(document.querySelector('.new-conversation-worktree-summary')?.textContent).toContain(
    'deleted',
  );
  await click('更多设置');
  await click('刷新分支');
  expect(document.querySelector('button[aria-label="起始分支"]')?.textContent).toBe('deleted');
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('所选起始分支已不可用');
  await submit();
  expect(saved).toHaveLength(0);
  await chooseScheduleOption('起始分支', '跟随当前分支');
  await submit();
  expect(saved[0]?.environment).toBe('worktree');
  expect(saved[0]).not.toHaveProperty('worktreeBranch');
  await click('新建工作树');
  await submit();
  expect(saved[1]?.environment).toBe('local');
  expect(saved[1]).not.toHaveProperty('worktreeBranch');
});

test('late branch replies from a previous project cannot enable a worktree on a plain folder', async () => {
  const pending = Promise.withResolvers<typeof gitProject>();
  await render(
    <ScheduledTaskEditor
      task={task}
      props={{
        ...base,
        workspaces: [...base.workspaces, { ...base.workspaces[0]!, id: 'plain', label: 'Plain' }],
        readBranches: async (id) =>
          id === 'plain' ? { repository: false, branches: [], label: '' } : pending.promise,
      }}
      onClose={() => {}}
    />,
  );
  await chooseScheduleOption('项目', 'Plain');
  await act(async () => pending.resolve(gitProject));
  expect(document.querySelector('[aria-label="更多设置"]')).toBeNull();
  expect(document.querySelector('button[aria-label="项目"]')?.textContent).toBe('Plain');
});

test('a removed project cannot save', async () => {
  await render(
    <ScheduledTaskEditor
      task={task}
      props={{
        ...base,
        workspaces: [],
        onUpdate: () => {
          throw new Error('must not save');
        },
      }}
      onClose={() => {}}
    />,
  );
  expect(document.querySelector('button[aria-label="项目"]')!.hasAttribute('disabled')).toBe(true);
  expect(
    [...document.querySelectorAll('button')].find((item) => item.textContent === '保存')!.disabled,
  ).toBe(true);
  await submit();
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

test('card pending prevents repeat run and a failed action is visible without losing history', async () => {
  let reject!: (error: Error) => void;
  let calls = 0;
  await render(
    <ScheduledTasks
      {...base}
      onRunNow={() => {
        calls++;
        return new Promise<void>((_resolve, no) => {
          reject = no;
        });
      }}
    />,
  );
  await chooseTaskAction('立即运行');
  expect(document.activeElement).toBe(taskMenuTrigger());
  await openTaskMenu();
  const run = document.querySelector('[role="menuitem"]')!;
  expect(run.getAttribute('aria-disabled')).toBe('true');
  await click('立即运行');
  expect(calls).toBe(1);
  await act(async () => reject(new Error('service unavailable')));
  expect(document.querySelector('[role="alert"]')!.textContent).toContain('service unavailable');
  expect(document.querySelector('.scheduled-card-history')!.textContent).toBe('1 次运行');
  expect(run.getAttribute('aria-disabled')).toBeNull();
  await click('Daily review');
  expect(document.querySelector('.scheduled-history-list')!.textContent).toContain('已完成');
});

test('a run-now request that creates no occurrence explains the result and retains history', async () => {
  await render(
    <ScheduledTasks
      {...base}
      onRunNow={() => {
        throw Error('scheduled_task_not_started');
      }}
    />,
  );
  await chooseTaskAction('立即运行');
  const message = document.querySelector('[role="alert"]')!.textContent;
  expect(message).toContain('本次未新建运行');
  expect(message).not.toContain('scheduled_task_not_started');
  const alert = document.querySelector('[role="alert"]')!;
  for (const [locale, expected] of [
    ['en-US', 'No new run started. Check the run history.'],
    ['zh-CN', '本次未新建运行'],
  ] as const) {
    await act(() => {
      Object.defineProperty(dom.window.navigator, 'language', {
        configurable: true,
        value: locale,
      });
      dom.window.dispatchEvent(new dom.window.Event('languagechange'));
    });
    expect(document.querySelector('[role="alert"]')).toBe(alert);
    expect(alert.textContent).toContain(expected);
  }
  expect(document.querySelector('.scheduled-card-history')!.textContent).toBe('1 次运行');
  await click('Daily review');
  expect(document.querySelector('.scheduled-history-list')!.textContent).toContain('已完成');
});

async function changeField(selector: string, value: string) {
  await act(async () => {
    const field = document.querySelector(selector)!;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
}

test('status and text filters compose, recover from no matches, and do not change task facts', async () => {
  const paused = {
    ...task,
    id: 'paused',
    name: 'Weekly digest',
    workspaceLabel: 'Backend',
    status: 'paused' as const,
  };
  await render(<ScheduledTasks {...base} tasks={[task, paused]} onCreate={() => {}} />);
  const cards = () =>
    [...document.querySelectorAll('.scheduled-card')].map((card) =>
      card.getAttribute('aria-label'),
    );
  expect(cards()).toEqual(['Daily review', 'Weekly digest']);
  const pausedTab = document.querySelector<HTMLElement>(
    '[role="tab"][aria-label="已暂停定时任务"]',
  )!;
  await act(async () =>
    pausedTab.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0 })),
  );
  expect(pausedTab.getAttribute('aria-selected')).toBe('true');
  expect(cards()).toEqual(['Weekly digest']);
  await changeField('input[type="search"]', 'BACKEND');
  expect(cards()).toEqual(['Weekly digest']);
  await changeField('input[type="search"]', 'not here');
  expect(cards()).toEqual([]);
  expect(document.querySelector('.scheduled-filter-empty')!.textContent).toContain(
    '无匹配定时任务',
  );
  await click('清除筛选');
  expect(
    document
      .querySelector('[role="tab"][aria-label="全部定时任务"]')!
      .getAttribute('aria-selected'),
  ).toBe('true');
  expect(cards()).toEqual(['Daily review', 'Weekly digest']);
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  expect(search.value).toBe('');
  expect(document.activeElement).toBe(search);
  expect(paused.status).toBe('paused');
});

test('shared project and model-effort selectors save selected IDs and effort with weekly Sunday', async () => {
  const saved: ScheduledTaskDraft[] = [];
  await render(
    <ScheduledTaskEditor
      props={{
        ...base,
        workspaces: [...base.workspaces, { ...base.workspaces[0]!, id: 'w2', label: 'Backend' }],
        models: [
          ...base.models!,
          {
            id: 'm2',
            provider: 'Provider',
            name: 'Second model',
            reasoningEffort: 'low',
            reasoningEffortChoices: ['low', 'high', 'ultar'],
          },
          {
            id: 'limited',
            provider: 'Other',
            name: 'Limited model',
            reasoningEffort: 'medium',
            reasoningEffortChoices: ['medium', 'high', 'max'],
          },
        ],
        onCreate: (value) => {
          saved.push(value);
        },
      }}
      onClose={() => {}}
    />,
  );
  await changeField('[name="name"]', 'Nightly checks');
  await changeField('textarea', 'Inspect changes');
  expect(
    [...document.querySelectorAll('button')].some((button) => button.textContent === '高级'),
  ).toBe(false);
  expect(document.querySelector('[aria-label="运行设置"]')!.textContent).toContain('项目');
  expect(document.querySelector('[aria-label="运行设置"]')!.textContent).toContain('模型');
  expect(document.querySelector('[data-effort-trigger]')).toBeNull();
  expect(document.querySelector('[aria-label="运行设置"]')!.textContent).not.toContain(
    '请选择模型。',
  );
  await click('项目');
  const search = document.querySelector<HTMLInputElement>('.project-search-field input')!;
  await changeField('.project-search-field input', '  ACKenD  ');
  expect(document.querySelector('.project-search-option')?.textContent).toBe('Backend');
  await act(async () => {
    search.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
  expect(document.querySelector('.project-search-menu')).toBeNull();
  expect(document.querySelector('button[aria-label="项目"]')?.textContent).toBe('Backend');
  expect(saved).toHaveLength(0);
  await act(async () => document.querySelector<HTMLElement>('[data-model-trigger]')!.click());
  expect(document.querySelector('.model-effort-switch')).toBeNull();
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((item) => item.textContent === 'Second model')!
      .click(),
  );
  const model = document.querySelector('[data-model-trigger]')!;
  expect(model.getAttribute('aria-label')).toBe('模型：Second model，思考程度：轻度');
  const slider = document.querySelector('[role="slider"]')!;
  expect(slider.getAttribute('aria-valuetext')).toBe('轻度');
  await act(async () => {
    slider.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
  });
  expect(slider.getAttribute('aria-valuetext')).toBe('高');
  expect(model.getAttribute('aria-label')).toBe('模型：Second model，思考程度：高');
  for (const name of ['Model', 'Second model']) {
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((item) => item.textContent === name)!
        .click(),
    );
    expect(model.getAttribute('aria-label')).toBe(`模型：${name}，思考程度：高`);
    expect(slider.getAttribute('aria-valuetext')).toBe('高');
  }
  await act(async () => {
    slider.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  });
  expect(slider.getAttribute('aria-valuetext')).toBe('Ultar');
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((item) => item.textContent === 'Limited model')!
      .click(),
  );
  expect(model.getAttribute('aria-label')).toBe('模型：Limited model，思考程度：Max');
  expect(slider.getAttribute('aria-valuetext')).toBe('Max');
  await act(async () => {
    slider.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(document.querySelector('.model-effort-popover')).toBeNull();
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
  await act(async () =>
    document
      .querySelector('button[aria-label="重复频率"]')!
      .dispatchEvent(
        new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }),
      ),
  );
  await click('每周');
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () =>
    document
      .querySelector('button[aria-label="运行星期：星期一"]')!
      .dispatchEvent(
        new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }),
      ),
  );
  await click('星期日');
  const timeInput = document.querySelector<HTMLInputElement>('input[type="time"]')!;
  expect(timeInput.form).toBe(document.querySelector('form'));
  expect(timeInput.getAttribute('aria-label')).toBe('时间');
  expect(document.querySelector('button[aria-label="时间"]')).toBeNull();
  await changeField('input[type="time"]', '23:45');
  expect(timeInput.value).toBe('23:45');
  expect(document.querySelector('[role="dialog"][aria-label="选择时间"]')).toBeNull();
  await submit();
  expect(saved).toEqual([
    {
      name: 'Nightly checks',
      prompt: 'Inspect changes',
      workspaceId: 'w2',
      modelId: 'limited',
      reasoningEffort: 'max',
      permissionMode: 'auto',
      environment: 'local',
      schedule: { frequency: 'weekly', weekday: 0, time: '23:45' },
    },
  ]);
});

test('cancel history remains concise and an empty time blocks save without losing other fields', async () => {
  await render(
    <ScheduledTasks
      {...base}
      tasks={[
        { ...task, runs: [{ id: 'cancel', status: 'cancelled', error: 'cancel_requested' }] },
      ]}
    />,
  );
  await openTaskDetails();
  expect(document.querySelector('.scheduled-history-row')!.textContent).toContain('已停止');
  expect(document.querySelector('.scheduled-history-row')!.textContent).not.toContain(
    '已按请求停止',
  );
  expect(document.querySelector('.scheduled-history-row')!.textContent).not.toContain(
    'cancel_requested',
  );
  await act(async () =>
    root!.render(
      <ScheduledTaskEditor
        task={task}
        props={{
          ...base,
          onUpdate: () => {
            throw Error('must not save');
          },
        }}
        onClose={() => {}}
      />,
    ),
  );
  expect(document.querySelector('input[placeholder="Asia/Shanghai"]')).toBeNull();
  expect(document.querySelector('input[type="time"]')!.getAttribute('data-slot')).toBe('input');
  await changeField('input[type="time"]', '');
  await submit();
  expect((document.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(document.querySelector('[name="name"]')!.getAttribute('value')).toBe(task.name);
  expect(document.querySelector('textarea')!.textContent).toBe(task.prompt);
  expect((document.querySelector('input[type="time"]') as HTMLInputElement).value).toBe('');
  await changeField('input[type="time"]', '07:20');
  expect((document.querySelector('input[type="time"]') as HTMLInputElement).value).toBe('07:20');
  expect((document.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(
    false,
  );
});

test('one create editor keeps its intent key after a failed edited retry and a new editor gets another key', async () => {
  const keys: (string | undefined)[] = [];
  const props: ScheduledTasksProps = {
    ...base,
    onCreate: (_draft, key) => {
      keys.push(key);
      throw Error('reply_lost');
    },
  };
  await render(<ScheduledTaskEditor key="first" props={props} onClose={() => {}} />);
  async function fill() {
    await act(async () => {
      for (const [selector, value] of [
        ['input[name="name"]', 'Review'],
        ['textarea', `Changed prompt ${keys.length}`],
      ]) {
        const input = document.querySelector(selector!)!;
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      }
    });
  }
  await selectTaskModel();
  await fill();
  await submit();
  await fill();
  await submit();
  expect(typeof keys[0]).toBe('string');
  expect(keys[1]).toBe(keys[0]);
  await act(async () =>
    root!.render(<ScheduledTaskEditor key="next" props={props} onClose={() => {}} />),
  );
  await selectTaskModel();
  await fill();
  await submit();
  expect(keys[2]).not.toBe(keys[0]);
});

test('scheduled list failures suppress empty results and preserve filters until recovery', async () => {
  const view = (error?: string) => <ScheduledTasks {...base} onCreate={() => {}} error={error} />;
  await render(view());
  await changeField('input[type="search"]', 'not here');
  expect(document.querySelector('.scheduled-filter-empty')).not.toBeNull();
  await act(() => root!.render(view('Could not load tasks.')));
  expect(document.querySelector('.scheduled-page [role="alert"]')?.textContent).toBe(
    'Could not load tasks.',
  );
  expect(document.querySelector('.scheduled-empty')).toBeNull();
  await act(() => root!.render(view()));
  expect(document.querySelector('.scheduled-filter-empty')).not.toBeNull();
  expect(document.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe('not here');
});

test('a failed schedule refresh belongs to the visible history and keeps confirmed rows', async () => {
  const view = (runs: ScheduledTaskSummary['runs'], error?: string) => (
    <ScheduledTasks
      {...base}
      tasks={[{ ...task, runs }]}
      error={error}
      detailNavigation={{ taskId: task.id, onChange: () => {} }}
    />
  );
  await render(view([], 'Could not load tasks.'));
  expect(document.querySelectorAll('.scheduled-error')).toHaveLength(1);
  expect(document.querySelector('.scheduled-detail-history [role="alert"]')?.textContent).toBe(
    'Could not load tasks.',
  );
  expect(document.querySelector('.scheduled-history-empty')).toBeNull();
  await act(() => root!.render(view(task.runs, 'Could not load tasks.')));
  expect(document.querySelectorAll('.scheduled-history-list li')).toHaveLength(1);
  await act(() => root!.render(view([])));
  expect(document.querySelector('.scheduled-error')).toBeNull();
  expect(document.querySelector('.scheduled-history-empty')).not.toBeNull();
});

function schedulePage(tasks: ScheduledTasksProps = base) {
  return (
    <SessionPage
      workspaces={base.workspaces}
      sessionLabel="Review"
      readingKey="review"
      messages={[]}
      loading={false}
      connected={true}
      connectionLabel="local"
      actions={{}}
      scheduledTasks={tasks}
    />
  );
}
const editorVisible = () => Boolean(document.querySelector('.scheduled-dialog'));
const nameInput = () =>
  document.querySelector<HTMLInputElement>('.scheduled-editor [name="name"]')!;

for (const next of ['different task', 'same task', 'new task'] as const) {
  for (const outcome of ['success', 'failure'] as const) {
    test(`An earlier save ${outcome} cannot close or overwrite a reopened ${next} editor`, async () => {
      let resolve!: () => void, reject!: (error: Error) => void;
      const saved: string[] = [];
      const later = {
        ...task,
        id: 'later',
        name: 'Later task',
        draft: { ...draft, name: 'Later task' },
      };
      const page = schedulePage({
        ...base,
        tasks: [task, later],
        onCreate: () => {},
        onUpdate: (id) => {
          saved.push(id);
          return new Promise<void>((yes, no) => {
            resolve = yes;
            reject = no;
          });
        },
      });
      await render(page);
      await chooseTaskAction('编辑');
      await submit();
      expect(saved).toEqual(['t']);
      await click('取消');
      expect(editorVisible()).toBe(true);
      expect(document.querySelector('[data-button-spinner][data-active]')).not.toBeNull();
      // Replace the page while its save is still in flight.
      await act(async () => root!.render(null));
      await act(async () => root!.render(page));
      if (next === 'new task') await click('新建');
      else await chooseTaskAction('编辑', next === 'same task' ? task.name : later.name);
      expect(nameInput().value).toBe(
        next === 'same task' ? 'Daily review' : next === 'different task' ? 'Later task' : '',
      );
      expect(document.querySelector('form')!.getAttribute('aria-busy')).toBe('false');
      nameInput().focus();
      const focus = document.activeElement;
      await act(async () => (outcome === 'success' ? resolve() : reject(Error('old save failed'))));
      expect(editorVisible()).toBe(true);
      expect(focus).toBe(nameInput());
      expect(nameInput().value).toBe(
        next === 'same task' ? 'Daily review' : next === 'different task' ? 'Later task' : '',
      );
      expect(document.activeElement).toBe(focus);
      expect(document.querySelector('[role="alert"]')).toBeNull();
      expect(saved).toEqual(['t']);
    });
  }
}

test('The current editor successful save closes its own dialog and restores its trigger focus', async () => {
  let resolve!: () => void;
  await render(
    schedulePage({
      ...base,
      onCreate: () => {},
      onUpdate: () =>
        new Promise<void>((yes) => {
          resolve = yes;
        }),
    }),
  );
  expect(document.querySelector('.scheduled-page h1')?.textContent).toBe('定时任务');
  expect(document.querySelector('.session-header .breadcrumb')?.textContent).toBe('');
  const trigger = taskMenuTrigger();
  await chooseTaskAction('编辑');
  await submit();
  expect(editorVisible()).toBe(true);
  await act(async () => resolve());
  await act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(editorVisible()).toBe(false);
  expect(document.activeElement === trigger).toBe(true);
});

test('Escape cannot dismiss the editor during save', async () => {
  let resolve!: () => void;
  await render(
    schedulePage({
      ...base,
      onCreate: () => {},
      onUpdate: () =>
        new Promise<void>((yes) => {
          resolve = yes;
        }),
    }),
  );
  await chooseTaskAction('编辑');
  await submit();
  await act(async () =>
    document.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  );
  await act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(editorVisible()).toBe(true);
  expect(document.querySelector('.scheduled-editor')?.getAttribute('aria-busy')).toBe('true');
  await act(async () => resolve());
  expect(editorVisible()).toBe(false);
});

test('Leaving the scheduled page invalidates the old save before another editor opens', async () => {
  let resolve!: () => void;
  const props = {
    ...base,
    onUpdate: () =>
      new Promise<void>((yes) => {
        resolve = yes;
      }),
  };
  await render(schedulePage(props));
  await chooseTaskAction('编辑');
  await submit();
  await act(async () =>
    root!.render(
      <SessionPage
        workspaces={base.workspaces}
        sessionLabel="Conversation"
        readingKey="conversation"
        messages={[]}
        loading={false}
        connected={true}
        connectionLabel="local"
        actions={{}}
      />,
    ),
  );
  await act(async () => root!.render(schedulePage(props)));
  await chooseTaskAction('编辑');
  nameInput().focus();
  const focus = document.activeElement;
  await act(async () => resolve());
  expect(editorVisible()).toBe(true);
  expect(document.activeElement).toBe(focus);
  expect(document.querySelector('form')!.getAttribute('aria-busy')).toBe('false');
});

test('schedule headings and run counts switch languages without losing the task row', async () => {
  const rows = [
    task,
    {
      ...task,
      id: 'two',
      name: 'Second',
      runs: [...task.runs!, { ...task.runs![0]!, id: 'second' }],
    },
  ];
  await render(<ScheduledTasks {...base} tasks={rows} />);
  const original = document.querySelector('[data-scheduled-task-id="t"]');
  expect(original).not.toBeNull();
  try {
    for (const [locale, title, one, two] of [
      ['en-US', 'Schedules', '1 run', '2 runs'],
      ['zh-TW', '排程任務', '已執行 1 次', '已執行 2 次'],
      ['ja-JP', '定期タスク', '実行 1 回', '実行 2 回'],
      ['ko-KR', '예약 작업', '실행 1회', '실행 2회'],
      ['zh-CN', '定时任务', '1 次运行', '2 次运行'],
    ] as const) {
      await act(() => {
        Object.defineProperty(dom.window.navigator, 'language', {
          configurable: true,
          value: locale,
        });
        dom.window.dispatchEvent(new dom.window.Event('languagechange'));
      });
      expect(document.querySelector('h1')?.textContent).toBe(title);
      expect(document.querySelector('[data-scheduled-task-id="t"]')).toBe(original);
      expect(
        Array.from(
          document.querySelectorAll('.scheduled-card-history'),
          (el) => el.textContent,
        ).sort(),
      ).toEqual([one, two].sort());
      if (locale === 'en-US') {
        expect(document.querySelector('[aria-label="New task"]')).not.toBeNull();
        expect(document.querySelector('[aria-label="Active tasks"]')).not.toBeNull();
      }
    }
  } finally {
    Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  }
});

test('detached task can be edited but cannot be started or enabled until a model is selected', async () => {
  await render(
    <ScheduledTasks
      {...base}
      tasks={[{ ...task, status: 'paused', draft: { ...draft, modelId: '' } }]}
      onUpdate={() => {}}
      onToggle={() => {}}
      onRunNow={() => {}}
    />,
  );
  await openTaskMenu();
  const items = Array.from(document.querySelectorAll('[role=menuitem]'));
  for (const text of ['立即运行', '启用'])
    expect(items.find((item) => item.textContent === text)?.getAttribute('aria-disabled')).toBe(
      'true',
    );
  await click('编辑');
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(nameInput().value).toBe(task.name);
  expect(document.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(true);
});

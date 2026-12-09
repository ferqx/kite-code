import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Message } from '../../src/desktop/types';

// Radix chooses its layout-effect implementation at module initialization.
// Importing it as SSR would leave that hook permanently disabled after JSDOM
// is installed, hiding real disclosure lifecycle behavior from these DOM tests.
const bootstrap = new JSDOM('<!doctype html>');
const bootstrapGlobals = (['window', 'document'] as const).map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
);
Object.defineProperty(globalThis, 'window', {
  value: bootstrap.window,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, 'document', {
  value: bootstrap.window.document,
  configurable: true,
  writable: true,
});
const { Conversation } = await import('../../src/desktop/Conversation');
const { DesktopDiagnosticsProvider } = await import('../../src/desktop/diagnostics');
const {
  completedToolActions,
  completedToolSummary,
  toolIcon,
  toolTraceTitle,
  ToolActivity,
  ToolRow,
} = await import('../../src/desktop/ToolActivity');
for (const [key, descriptor] of bootstrapGlobals) {
  if (descriptor) Object.defineProperty(globalThis, key, descriptor);
  else Reflect.deleteProperty(globalThis, key);
}
bootstrap.window.close();

const tool = (id: string, status: NonNullable<Message['status']> = 'queued'): Message => ({
  id: `tool:${id}`,
  turnId: 'run',
  role: 'tool',
  toolName: 'read_file',
  target: `${id}.ts`,
  presentation: 'exploration',
  presentationGroupId: `batch:${id}`,
  text: '',
  status,
  settled: ['completed', 'failed'].includes(status),
});

test('image receipts show verified counts, retain thumbnails beside their disclosure and never count unsuccessful calls', () => {
  const image: Message = {
    ...tool('image', 'completed'),
    toolName: 'view_images',
    toolImageCount: 1,
  };
  for (const [messages, label] of [
    [[image], '已查看 1 张图像'],
    [[image, { ...image, id: 'image-2' }], '已查看 2 张图像'],
    [[{ ...image, status: 'running', settled: false }], '查看图像'],
    [[{ ...image, status: 'failed' }], '查看图像'],
    [[{ ...image, status: 'cancelled' }], '查看图像'],
  ] as const) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <ToolActivity
          messages={messages}
          defaultImageOpen
          onToggle={() => {}}
          renderChildren={() => null}
          renderImages={(message) =>
            message.status === 'completed' ? (
              <img src="data:image/png;base64,AA==" alt="已验证图像" />
            ) : null
          }
        />,
      ),
    );
    try {
      expect(dom.window.document.querySelector('.tool-activity-title')?.textContent).toBe(label);
      expect(dom.window.document.querySelectorAll('.tool-image-thumbnails img')).toHaveLength(
        messages.filter((item) => item.status === 'completed').length,
      );
      expect(dom.window.document.querySelector('.tool-activity-summary')?.tagName).toBe('BUTTON');
    } finally {
      dom.window.close();
    }
  }
});

test('image disclosure hides and restores one thumbnail per original message without showing raw success metadata', () => {
  const messages: Message[] = [1, 2].map((id) => ({
    ...tool(String(id), 'completed'),
    toolName: 'view_images',
    toolImageCount: 1,
    text: 'PRIVATE_IMAGE_METADATA',
  }));
  for (const expanded of [false, true]) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <ToolActivity
          messages={messages}
          expanded={expanded}
          onToggle={() => {}}
          renderChildren={() => null}
          renderImages={(message) => <img src="data:image/png;base64,AA==" alt={message.id} />}
        />,
      ),
    );
    try {
      expect(dom.window.document.querySelectorAll('img')).toHaveLength(expanded ? 2 : 0);
      expect(dom.window.document.body.textContent).not.toContain('PRIVATE_IMAGE_METADATA');
    } finally {
      dom.window.close();
    }
  }
});

async function withConversation(
  inspect: (fixture: {
    host: HTMLElement;
    render: (messages: Message[]) => Promise<void>;
    click: (element: Element) => Promise<void>;
  }) => Promise<void>,
  extra: Partial<ComponentProps<typeof Conversation>> = {},
) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const keys = [
    'window',
    'document',
    'navigator',
    'IS_REACT_ACT_ENVIRONMENT',
    'getComputedStyle',
    'HTMLElement',
    'ResizeObserver',
    'requestAnimationFrame',
    'cancelAnimationFrame',
  ] as const;
  const previous = keys.map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    HTMLElement: dom.window.HTMLElement,
    ResizeObserver: ResizeObserverStub,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  }))
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  try {
    await inspect({
      host,
      render: (messages) =>
        act(async () => {
          root.render(
            <Conversation
              messages={messages}
              loading={false}
              selected
              connected
              turnActivity={{ turnId: 'run', status: 'running' }}
              saveReading={() => {}}
              renderToolActivity={(group, state) => (
                <ToolActivity
                  messages={group}
                  {...state}
                  renderChildren={(_, open) =>
                    group.length === 1 && !group[0]!.toolName && open ? (
                      <pre key={group[0]!.id}>ORIGINAL_TOOL_RECORD</pre>
                    ) : null
                  }
                />
              )}
              {...extra}
            />,
          );
        }),
      click: (element) =>
        act(async () => {
          element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
        }),
    });
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

function summary(host: HTMLElement) {
  const button = host.querySelector<HTMLButtonElement>('.tool-activity-summary[aria-expanded]');
  expect(button).not.toBeNull();
  return button!;
}

test('an image stays visible when an ordinary sibling arrives in the same activity', async () => {
  const image: Message = {
    ...tool('image', 'completed'),
    toolName: 'view_images',
    toolImageCount: 1,
    presentationGroupId: 'batch:shared',
  };
  await withConversation(
    async ({ host, render }) => {
      await render([image]);
      expect(summary(host).getAttribute('aria-expanded')).toBe('true');
      expect(host.querySelectorAll('img')).toHaveLength(1);
      await render([image, { ...tool('next', 'running'), presentationGroupId: 'batch:shared' }]);
      expect(summary(host).getAttribute('aria-expanded')).toBe('true');
      expect(host.querySelectorAll('img')).toHaveLength(1);
    },
    {
      renderToolActivity: (messages, state) => (
        <ToolActivity
          {...state}
          messages={messages}
          aggregate
          defaultImageOpen
          renderChildren={() => null}
          renderImages={(message) =>
            message.toolName === 'view_images' ? (
              <img src="data:image/png;base64,AA==" alt={message.id} />
            ) : null
          }
        />
      ),
    },
  );
});

test('the shared task adapter retains exact child navigation inside a mixed aggregate', async () => {
  const opened: string[] = [];
  await withConversation(
    async ({ host, render, click }) => {
      await render([
        { ...tool('task', 'completed'), toolName: 'task' },
        tool('read', 'running'),
        {
          id: 'subagent:child-task',
          role: 'subagent',
          turnId: 'run',
          parentToolCallId: 'task',
          title: 'Child',
          text: 'Child result',
          settled: true,
        },
      ]);
      await click(summary(host));
      const detail = host.querySelector('[aria-label="查看子 Agent 详情：Child"]');
      expect(detail).not.toBeNull();
      await click(detail!);
      expect(opened).toEqual(['child-session']);
    },
    {
      renderToolActivity: undefined,
      childSessionIdsByTaskId: new Map([['child-task', 'child-session']]),
      onOpenChildSession: (id) => opened.push(id),
    },
  );
});

test('the first tool owns one stable aggregate through mixed calls and delayed metadata', async () => {
  await withConversation(async ({ host, render, click }) => {
    const first: Message = {
      id: 'tool:a',
      turnId: 'run',
      role: 'tool',
      text: 'PRIVATE_RECEIPT',
      presentationGroupId: 'continuous-tools',
      settled: true,
    };
    await render([first]);
    const activity = host.querySelector('.tool-activity-aggregate');
    const button = summary(host);
    expect(host.querySelector('.conversation-viewport')?.classList.contains('scroll-fade-y')).toBe(
      false,
    );
    expect(button.textContent).toBe('使用工具');
    expect(host.textContent).not.toContain('PRIVATE_RECEIPT');
    await click(button);
    const names = [
      'read_file',
      'write_file',
      'edit_file',
      'shell_execute',
      'mcp_tool',
      'spawn_agent',
      undefined,
    ];
    const mixed = names.map(
      (toolName, index): Message => ({
        ...tool(index === 0 ? 'a' : String(index), index === 0 ? 'completed' : 'running'),
        toolName,
        presentation: 'standalone',
        presentationGroupId: 'continuous-tools',
        target: index === 3 ? 'bun test' : `target-${index}`,
        text: index === 6 ? 'UNKNOWN_TOOL_RECORD' : '',
      }),
    );
    await render(mixed);
    expect(host.querySelector('.tool-activity-aggregate')).toBe(activity);
    expect(summary(host)).toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.textContent).toContain(
      '读取文件编辑文件运行命令调用 MCP 工具创建子 Agent使用工具',
    );
    expect(button.textContent).not.toContain('执行中');
    expect(button.textContent).not.toContain('target-');
    expect(host.querySelectorAll('.tool-activity-aggregate')).toHaveLength(1);
    expect(
      host.querySelectorAll(
        '.tool-activity-steps > .tool-activity, .tool-activity-steps > .tool-activity-step',
      ),
    ).toHaveLength(7);
    expect(host.textContent).not.toContain('UNKNOWN_TOOL_RECORD');
    await click(button);
    await render(mixed.map((message) => ({ ...message, status: 'completed', settled: true })));
    expect(summary(host)).toBe(button);
    expect(host.querySelector('.tool-activity-aggregate')).toBe(activity);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.textContent).toBe('读取文件编辑文件运行命令调用 MCP 工具创建子 Agent使用工具');
    expect(host.querySelector('.tool-activity-steps')).toBeNull();
  });
});

test('readable narration and a new Turn delimit mixed tool activities', async () => {
  await withConversation(async ({ host, render }) => {
    await render([
      tool('a', 'completed'),
      { ...tool('b', 'completed'), toolName: 'write_file', presentation: 'standalone' },
      { id: 'narration', role: 'assistant', turnId: 'run', settled: true, text: '下一步检查' },
      { ...tool('c', 'running'), toolName: 'shell_execute', presentation: 'standalone' },
      { ...tool('d', 'running'), turnId: 'next-run', toolName: 'mcp_tool' },
    ]);
    expect(host.querySelectorAll('.tool-activity-aggregate')).toHaveLength(3);
    expect(host.querySelectorAll('.tool-activity-aggregate')[0]?.textContent).toContain(
      '读取文件编辑文件',
    );
    expect(host.textContent).toContain('下一步检查');
  });
});

test('a host-proven empty tool declaration never splits or remounts a collapsed activity', async () => {
  await withConversation(async ({ host, render }) => {
    const declaration: Message = {
      id: 'model-tools',
      role: 'assistant',
      turnId: 'run',
      text: '',
      settled: false,
      presentation: 'hidden',
    };
    const messages = (settled: boolean) => [
      tool('a', 'completed'),
      { ...declaration, settled },
      { ...tool('b', 'running'), presentationGroupId: 'same-continuous-block' },
    ];
    await render(messages(false));
    const activity = host.querySelector('.tool-activity-aggregate');
    const button = summary(host);
    expect(host.querySelectorAll('.tool-activity-aggregate')).toHaveLength(1);
    expect(host.querySelector('[data-message-id="model-tools"]')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await render(messages(true));
    expect(host.querySelectorAll('.tool-activity-aggregate')).toHaveLength(1);
    expect(host.querySelector('.tool-activity-aggregate')).toBe(activity);
    expect(summary(host)).toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('.tool-activity-steps')).toBeNull();
  });
});

test('mixed aggregate headings contain only the action label for every approval and execution state', () => {
  const messages: Message[] = [
    { ...tool('done', 'completed'), toolName: 'write_file' },
    { ...tool('run', 'running'), toolName: 'shell_execute' },
    tool('queue'),
    { ...tool('auto', 'running'), approval: { state: 'checking', source: 'auto' } },
    { ...tool('human', 'waiting'), approval: { state: 'awaiting_user', source: 'user' } },
    tool('failed', 'failed'),
    tool('unknown', 'unknown'),
    tool('stopped', 'cancelled'),
    { ...tool('refresh', 'not_executed'), decisionRefresh: 'context_refresh_required' },
    { ...tool('unverified'), status: undefined },
  ];
  const dom = new JSDOM(
    renderToStaticMarkup(
      <ToolActivity messages={messages} onToggle={() => {}} renderChildren={() => null} />,
    ),
  );
  try {
    const text = dom.window.document.body.textContent;
    expect(text).toBe('编辑文件运行命令读取文件');
    for (const label of [
      '正在自动审批',
      '等待人工审批',
      '执行中',
      '等待执行',
      '失败',
      '结果未知',
      '已停止',
      '重新评估',
    ])
      expect(text).not.toContain(label);
    expect(dom.window.document.querySelector('.tool-activity-title')?.textContent).not.toMatch(
      /[了、]/,
    );
    expect(text).not.toContain('已完成 10 项');
    expect(dom.window.document.querySelector('.tool-activity-count')).toBeNull();
    expect(dom.window.document.querySelector('.tool-activity-state')).toBeNull();
    expect(dom.window.document.querySelector('.tool-activity')?.getAttribute('aria-label')).toBe(
      text,
    );
    expect(
      dom.window.document.querySelector('.tool-activity-marker-content')?.getAttribute('title'),
    ).toBe(text);
    expect(dom.window.document.querySelector('button')?.getAttribute('aria-expanded')).toBe(
      'false',
    );
  } finally {
    dom.window.close();
  }
});

test('completed tool actions use past tense and only successful Skill reads show a completion', () => {
  for (const [toolName, action, completed, failed] of [
    ['read_file', '读取', '已读取', '已读取'],
    ['write_file', '写入', '已写入', '已写入'],
    ['edit_file', '修改', '已编辑', '已修改'],
    ['load_skill', '加载技能', '已加载技能', '加载技能'],
    ['read_skill_resource', '读取技能资料', '已读取技能资料', '读取技能资料'],
  ]) {
    for (const status of ['queued', 'running', 'completed', 'failed', 'not_executed'] as const) {
      for (const dispatchCommitted of [undefined, false]) {
        const message: Message = { ...tool('past-tense', status), toolName, dispatchCommitted };
        const dom = new JSDOM(renderToStaticMarkup(<ToolRow message={message} />));
        try {
          const outcomes = { completed, failed };
          const hasOutcome = status === 'completed' || status === 'failed';
          const label = dispatchCommitted !== false && hasOutcome ? outcomes[status] : action;
          expect(dom.window.document.querySelector('.tool-step-title')?.textContent).toBe(label);
        } finally {
          dom.window.close();
        }
      }
    }
  }
});

test('a running Shell row settles in place with a neutral failure title and original error output', async () => {
  await withConversation(async ({ host, render, click }) => {
    const message: Message = {
      ...tool('failed-command', 'failed'),
      toolName: 'shell_execute',
      target: 'pwd; ls; git status --short',
      toolResult: { ok: false, stderr: 'Original execution error', exitCode: 1 },
    };
    await render([{ ...message, status: 'running', settled: false, toolResult: undefined }]);
    await click(summary(host));
    const row = host.querySelector('.shell-activity')!;
    const button = row.querySelector<HTMLButtonElement>('.tool-activity-summary')!;
    expect(button.textContent).toBe(`运行命令${message.target}`);
    expect(button.getAttribute('data-status')).toBe('running');
    await click(button);
    button.focus();
    const viewport = row.querySelector('.shell-output-viewport');
    expect(viewport).not.toBeNull();
    await render([message]);
    expect(row.querySelector('.tool-activity-summary')).toBe(button);
    expect(row.querySelector('.shell-output-viewport')).toBe(viewport);
    expect(host.ownerDocument.activeElement).toBe(button);
    expect(host.querySelectorAll('.shell-activity')).toHaveLength(1);
    expect(button.textContent).toBe(`命令执行失败${message.target}`);
    expect(button.getAttribute('data-status')).toBeNull();
    expect(row.getAttribute('aria-label')).toBe('命令执行失败');
    expect(host.querySelector('.shell-output-viewport')?.textContent).toContain(
      'Original execution error',
    );
    expect(host.querySelector('.shell-result')?.textContent).toBe('失败 · 退出码 1');
  });
});

test('approval rows use icons and preserve independent execution outcomes', () => {
  const cases: {
    message: Partial<Message>;
    approval?: string;
    result?: string;
  }[] = [
    {
      message: { status: 'failed', approval: { source: 'auto', state: 'rejected' } },
      approval: '自动审批未通过',
    },
    {
      message: { status: 'failed', approval: { source: 'user', state: 'rejected' } },
      approval: '人工审批已拒绝',
    },
    {
      message: { status: 'cancelled', approval: { source: 'auto', state: 'cancelled' } },
      approval: '自动审批已停止',
    },
    {
      message: { status: 'cancelled', approval: { source: 'user', state: 'cancelled' } },
      approval: '审批已取消',
    },
    {
      message: { status: 'cancelled', approval: { source: 'auto', state: 'checking' } },
      approval: '自动审批已停止',
    },
    {
      message: {
        status: 'queued',
        settled: false,
        approval: { source: 'user', state: 'awaiting_user' },
      },
      approval: '等待人工审批',
    },
    {
      message: {
        status: 'auto_checking',
        settled: false,
        approval: { source: 'auto', state: 'checking' },
      },
      approval: '正在自动审批',
    },
    ...(['running', 'failed', 'unknown', 'cancelled'] as const).map((status, index) => ({
      message: {
        status,
        settled: status !== 'running',
        dispatchCommitted: true,
        approval: { source: 'auto' as const, state: 'approved' as const },
      },
      approval: '已自动批准',
      result: ['执行中', '失败', '结果未知', '已停止'][index],
    })),
    ...(['once', 'scope'] as const).map((optionKind) => ({
      message: {
        status: 'running' as const,
        settled: false,
        dispatchCommitted: true,
        approval: {
          source: 'user' as const,
          state: 'approved' as const,
          optionId: optionKind === 'once' ? 'once' : 'scope-example',
          optionKind,
          presentation: {
            label: optionKind === 'once' ? '仅此次' : '本会话相同命令',
            details: ['原完整命令'],
          },
        },
      },
      approval: optionKind === 'scope' ? '已人工批准 · 本会话相同命令' : '已人工批准',
      result: '执行中',
    })),
    {
      message: { status: 'unknown', approval: { source: 'auto', state: 'rejected' } },
      approval: '自动审批未通过',
      result: '结果未知',
    },
    {
      message: {
        status: 'failed',
        approval: { source: 'auto', state: 'rejected' },
        toolResult: { ok: false, status: 'error', terminationReason: 'timed_out' },
      },
      approval: '自动审批未通过',
      result: '执行超时',
    },
    {
      message: { status: 'unknown', approval: { source: 'auto', state: 'unavailable' } },
      approval: '自动审批结果未知',
      result: '结果未知',
    },
    {
      message: { status: 'not_executed', decisionRefresh: 'context_refresh_required' },
      result: '上下文已更新，此次未执行',
    },
  ];
  for (const toolName of ['read_file', 'edit_file', 'custom.remote', 'shell_execute']) {
    for (const item of cases) {
      const message: Message = {
        ...tool('approval-row', 'failed'),
        toolName,
        dispatchCommitted: false,
        ...item.message,
      };
      for (const render of [
        <ToolRow key="row" message={message} />,
        <ToolActivity
          key="activity"
          messages={[message]}
          onToggle={() => {}}
          renderChildren={() => null}
        />,
      ]) {
        const dom = new JSDOM(renderToStaticMarkup(render));
        try {
          const root = dom.window.document;
          const approval = root.querySelector('.tool-approval');
          expect(approval?.getAttribute('aria-label')).toBe(item.approval);
          if (item.approval) {
            expect(approval?.getAttribute('role')).toBe('img');
            expect(approval?.textContent).toBe('');
            expect(approval?.querySelector('svg')).not.toBeNull();
            expect(approval?.closest('[data-slot="trace-title"]')).toBeNull();
            expect(root.querySelector('button .tool-approval[tabindex]')).toBeNull();
            expect(root.body.textContent).not.toContain(item.approval);
          }
          expect(root.querySelector('.tool-step-status,.tool-activity-state')).toBeNull();
          if (item.result) {
            if (item.result === '失败' && root.querySelector('.shell-activity')) {
              expect(root.querySelector('.tool-activity-title')?.textContent).toBe('命令执行失败');
              expect(
                root.querySelector('.tool-activity-summary')?.getAttribute('data-status'),
              ).toBeNull();
            } else expect(root.body.textContent).not.toContain(item.result);
            expect(
              root.querySelector('.tool-activity, .tool-activity-step')?.getAttribute('aria-label'),
            ).toContain(item.result);
          }
          if (!item.result) expect(root.body.textContent).not.toContain('未执行');
        } finally {
          dom.window.close();
        }
      }
      if (toolName === 'shell_execute' && message.approval) {
        const dom = new JSDOM(
          renderToStaticMarkup(
            <ToolActivity
              messages={[message]}
              expanded
              onToggle={() => {}}
              renderChildren={() => null}
            />,
          ),
        );
        try {
          expect(dom.window.document.querySelector('.shell-result')?.textContent).toBe(item.result);
          expect(
            [...dom.window.document.querySelectorAll('.tool-approval')].map((element) =>
              element.getAttribute('aria-label'),
            ),
          ).toEqual(item.approval ? [item.approval] : []);
        } finally {
          dom.window.close();
        }
      }
    }
  }
});

test('Shell cards retain the original command and output while the header stays a compact status summary', async () => {
  const command = `python3 - <<'PY'\nprint('旅程🙂')\n# ${'长命令'.repeat(250)}\nPY`;
  const original: Message = {
    ...tool('shell-card', 'running'),
    toolName: 'shell_execute',
    target: '运行旅程校验',
    shell: {
      operation: 'execute',
      command,
      jobStatus: 'running',
      stdout: '第一行\n',
      outputComplete: false,
    },
  };
  await withConversation(async ({ host, render, click }) => {
    await render([original]);
    await click(summary(host));
    const button = host.querySelector('.shell-activity .tool-activity-summary')!;
    expect(button.querySelector('.tool-activity-title')?.textContent).toBe('运行命令');
    expect(button.getAttribute('data-status')).toBe('running');
    const preview = `${command.replace(/\s+/g, ' ').slice(0, 512)}…`;
    expect(button.querySelector('.tool-command')?.textContent).toBe(preview);
    expect(button.textContent).not.toContain(original.target!);
    await click(button);
    const viewport = host.querySelector('.shell-output-viewport')!;
    expect(host.querySelector('.shell-output-header .shell-command-text')?.textContent).toBe(
      command,
    );
    expect(viewport.querySelector('.shell-command-text')).toBeNull();
    expect(
      host.querySelector('.shell-output-header [data-slot="code-block-copy-button"]'),
    ).not.toBeNull();
    expect(host.querySelector('.shell-command-text')?.textContent).toBe(command);
    expect(host.querySelector('.shell-console-output')?.textContent).toBe('第一行\n');
    expect(host.querySelector('.shell-result-icon')).toBeNull();
    await render([
      {
        ...original,
        status: 'completed',
        settled: true,
        shell: {
          ...original.shell!,
          jobStatus: 'succeeded',
          stdout: '第一行\n第二行🙂\n',
          exitCode: 0,
          outputComplete: true,
        },
      },
    ]);
    expect(host.querySelector('.shell-output-viewport')).toBe(viewport);
    expect(host.querySelector('.shell-activity .tool-activity-summary')).toBe(button);
    expect(button.querySelector('.tool-activity-title')?.textContent).toBe('已运行');
    expect(button.querySelector('.tool-command')?.textContent).toBe(preview);
    expect(button.textContent).not.toContain(original.target!);
    expect(host.querySelector('.shell-command-text')?.textContent).toBe(command);
    expect(host.querySelector('.shell-console-output')?.textContent).toBe('第一行\n第二行🙂\n');
    expect(host.querySelector('.shell-result')?.textContent).toBe('成功');
    expect(host.querySelector('.shell-result-icon')).not.toBeNull();
    expect(host.querySelector('button button')).toBeNull();
  });
});

test('Shell result cards distinguish process outcomes from acceptance, reads, waiting and cancellation requests', () => {
  const cases: {
    shell: NonNullable<Message['shell']>;
    status?: Message['status'];
    text?: string;
    title?: string;
    label: string;
    success?: boolean;
    body?: string;
    reason?: string;
  }[] = [
    { shell: { operation: 'launch', accepted: true }, label: '已受理' },
    { shell: { operation: 'launch' }, status: 'failed', title: '命令启动失败', label: '失败' },
    {
      shell: { operation: 'execute', jobStatus: 'failed', stdout: '{"errors":4}', exitCode: 1 },
      status: 'failed',
      label: '已执行 · 非零退出 · 退出码 1',
      body: '{"errors":4}',
    },
    {
      shell: { operation: 'execute', jobStatus: 'failed', exitCode: 1 },
      status: 'failed',
      text: 'independent failure diagnosis',
      label: '已执行 · 非零退出 · 退出码 1',
      reason: 'independent failure diagnosis',
    },
    {
      shell: { operation: 'execute', jobStatus: 'outcome_unknown', stdout: 'partial', exitCode: 1 },
      status: 'unknown',
      label: '结果未知 · 退出码 1',
      body: 'partial',
    },
    {
      shell: {
        operation: 'read',
        jobStatus: 'running',
        output: 'first\nerror\ndone\n',
        outputComplete: false,
      },
      label: '执行中',
      body: 'first\nerror\ndone\n',
    },
    {
      shell: { operation: 'wait', jobStatus: 'running', timedOut: true },
      label: '等待超时 · 命令仍在运行',
    },
    {
      shell: { operation: 'stop', jobStatus: 'running', cancelRequested: true },
      label: '已请求停止，等待结束',
    },
    {
      shell: { operation: 'read', jobStatus: 'failed', outputComplete: false },
      text: 'ORIGINAL_JOB_FAILURE_DETAIL',
      label: '失败',
      reason: 'ORIGINAL_JOB_FAILURE_DETAIL',
    },
    {
      shell: { operation: 'read', jobStatus: 'outcome_unknown' },
      text: 'ORIGINAL_UNKNOWN_DETAIL',
      label: '结果未知',
      reason: 'ORIGINAL_UNKNOWN_DETAIL',
    },
    {
      shell: { operation: 'execute', jobStatus: 'cancelled', timedOut: true, exitCode: 143 },
      status: 'failed',
      title: '命令执行超时',
      label: '执行超时 · 退出码 143',
    },
    {
      shell: { operation: 'execute', jobStatus: 'cancelled', outputComplete: false },
      status: 'cancelled',
      label: '已停止',
    },
    {
      shell: { operation: 'execute', jobStatus: 'planned', command: 'Get-Location' },
      status: 'cancelled',
      text: 'tool_dispatch_cancelled',
      label: '操作已取消',
    },
    {
      shell: { operation: 'launch' },
      text: 'ORIGINAL_UNVERIFIED_LAUNCH',
      label: '启动结果未提供',
      body: 'ORIGINAL_UNVERIFIED_LAUNCH',
    },
    ...(['read', 'wait', 'stop'] as const).map((operation) => ({
      shell: { operation },
      text: `ORIGINAL_UNVERIFIED_${operation}`,
      label: { read: '读取结果未提供', wait: '等待结果未提供', stop: '停止结果未提供' }[operation],
      body: `ORIGINAL_UNVERIFIED_${operation}`,
    })),
    {
      shell: { operation: 'execute', jobStatus: 'outcome_unknown', stdout: 'partial\n' },
      status: 'unknown',
      text: 'shell_owned_cleanup_unconfirmed: cleanupConfirmed=false',
      label: '结果未知',
      body: 'partial\n',
      reason: 'shell_owned_cleanup_unconfirmed: cleanupConfirmed=false',
    },
    {
      shell: { operation: 'execute', jobStatus: 'failed', stderr: 'process output', exitCode: 7 },
      status: 'failed',
      text: 'supervisorFailure: supervisorErrno=5',
      label: '已执行 · 非零退出 · 退出码 7',
      body: 'process output',
      reason: 'supervisorFailure: supervisorErrno=5',
    },
    {
      shell: { operation: 'execute' },
      text: 'ORIGINAL_UNVERIFIED_EXECUTION',
      label: '命令结果未提供',
      body: 'ORIGINAL_UNVERIFIED_EXECUTION',
    },
    {
      shell: { operation: 'execute', jobStatus: 'succeeded', outputComplete: false },
      label: '成功',
      success: true,
      body: '本次记录未包含完整输出。',
    },
    {
      shell: { operation: 'execute', jobStatus: 'succeeded', outputComplete: true },
      label: '成功',
      success: true,
      body: '命令执行成功，无输出。',
    },
  ];
  for (const [index, item] of cases.entries()) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <ToolActivity
          messages={[
            {
              ...tool(`shell-result-${index}`, item.status ?? 'completed'),
              toolName: 'shell_execute',
              text: item.text ?? '',
              settled: true,
              shell: item.shell,
            },
          ]}
          expanded
          onToggle={() => {}}
          renderChildren={() => null}
        />,
      ),
    );
    try {
      const root = dom.window.document;
      if (item.title) {
        expect(root.querySelector('.tool-activity-summary')?.textContent).toBe(item.title);
        expect(
          root.querySelector('.tool-activity-summary')?.getAttribute('data-status'),
        ).toBeNull();
      } else
        expect(root.querySelector('.tool-activity-summary')?.textContent).not.toContain(item.label);
      expect(root.querySelector('.shell-result')?.textContent).toBe(item.label);
      if (item.label.startsWith('已执行 · 非零退出'))
        expect(root.querySelector('.shell-output')?.getAttribute('data-status')).toBe('failed');
      expect(Boolean(root.querySelector('.shell-result-icon'))).toBe(!!item.success);
      if (item.body)
        expect(root.querySelector('.shell-console-output')?.textContent).toBe(item.body);
      if (item.reason) {
        expect(root.querySelector('.shell-failure-reason')?.textContent).toBe(item.reason);
        expect(root.querySelector('.shell-console-output')?.textContent).not.toContain(item.reason);
      }
      if (!item.success)
        expect(root.querySelector('.shell-console-output')?.textContent).not.toContain(
          '成功，无输出',
        );
    } finally {
      dom.window.close();
    }
  }
});

test('a completed command read replaces its preview without replacing the Shell viewport or the manual reading position', async () => {
  const command = "python3 - <<'PY'\nprint('完整命令🙂')\nPY";
  const message: Message = {
    ...tool('shell-command-read', 'completed'),
    toolName: 'shell_execute',
    shell: {
      operation: 'execute',
      commandPreview: 'python3 -',
      jobStatus: 'succeeded',
      stdout: '原输出\n',
      outputComplete: true,
    },
  };
  await withConversation(async ({ host, render, click }) => {
    await render([message]);
    await click(summary(host));
    const button = host.querySelector('.shell-activity .tool-activity-summary')!;
    await click(button);
    const viewport = host.querySelector<HTMLElement>('.shell-output-viewport')!;
    expect(host.querySelector('.shell-command-preview-label')?.textContent).toContain('命令摘要');
    Object.defineProperties(viewport, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 100 },
    });
    viewport.scrollTop = 50;
    await act(async () =>
      viewport.dispatchEvent(
        new viewport.ownerDocument.defaultView!.Event('scroll', { bubbles: true }),
      ),
    );
    await render([
      { ...message, shell: { ...message.shell!, command, commandPreview: undefined } },
    ]);
    expect(host.querySelector('.shell-output-viewport')).toBe(viewport);
    expect(host.querySelector('.shell-activity .tool-activity-summary')).toBe(button);
    expect(viewport.scrollTop).toBe(50);
    expect(host.querySelector('.shell-command-text')?.textContent).toBe(command);
    expect(host.querySelector('.shell-command-preview-label')).toBeNull();
    expect(host.querySelector('.shell-console-output')?.textContent).toBe('原输出\n');
    expect(host.querySelector('.shell-latest')).toBeNull();
    expect(host.textContent).not.toContain('回到最新输出');
  });
});

test('finished activity describes the combined actions once without a tool counter', () => {
  const messages = [
    { ...tool('edit', 'completed'), toolName: 'edit_file' },
    { ...tool('write', 'completed'), toolName: 'write_file' },
    tool('read-a', 'completed'),
    tool('read-b', 'completed'),
    { ...tool('shell', 'completed'), toolName: 'shell_execute' },
  ];
  const dom = new JSDOM(
    renderToStaticMarkup(
      <ToolActivity messages={messages} onToggle={() => {}} renderChildren={() => null} />,
    ),
  );
  try {
    expect(dom.window.document.querySelector('.tool-activity-summary')?.textContent).toBe(
      '编辑文件读取文件运行命令',
    );
  } finally {
    dom.window.close();
  }
});

test('automatic approval success reasons stay hidden through execution, failure, unknown and restored tool details', async () => {
  const approvedReason = 'AUTO_APPROVAL_SUCCESS_REASON_MUST_NOT_RENDER';
  const cases: Message[] = [
    {
      ...tool('fetch', 'failed'),
      toolName: undefined,
      title: 'web_fetch · 1',
      text: 'web_destination_denied',
    },
    {
      ...tool('shell', 'failed'),
      toolName: 'shell_execute',
      text: 'actual command failed',
      toolResult: { ok: false, status: 'error', stderr: 'ACTUAL_SHELL_FAILURE' },
    },
    { ...tool('unknown', 'unknown'), text: 'ACTUAL_UNKNOWN_OUTCOME', settled: true },
    { ...tool('running', 'running') },
    { ...tool('done', 'completed'), text: 'ACTUAL_SUCCESS' },
  ];
  const messages: Message[] = cases.map((message) => ({
    ...message,
    approval: { source: 'auto', state: 'approved', reason: approvedReason },
  }));
  await withConversation(async ({ host, render, click }) => {
    await render(messages);
    await click(summary(host));
    expect(host.querySelectorAll('.tool-approval-approved')).toHaveLength(messages.length);
    expect(host.textContent).not.toContain(approvedReason);
    for (const index of [0, 1, 2]) {
      const item = host.querySelector('.tool-activity-steps')!.children[index]!;
      await click(item.querySelector('.tool-activity-summary')!);
      expect(item.textContent).toContain(
        ['web_destination_denied', 'ACTUAL_SHELL_FAILURE', 'ACTUAL_UNKNOWN_OUTCOME'][index]!,
      );
      expect(host.textContent).not.toContain(approvedReason);
    }
    await render(structuredClone(messages));
    expect(host.textContent).toContain('web_destination_denied');
    expect(host.textContent).not.toContain(approvedReason);
    expect(messages.every((message) => message.approval?.reason === approvedReason)).toBe(true);
  });
});

test('Web Fetch rows distinguish site paths, keep failed status accessible without a visible suffix, and retain the individual timeout reason', async () => {
  const web: Message = {
    ...tool('web', 'running'),
    toolName: 'web_fetch',
    title: 'web_fetch · 1',
    target: 'https://github.com/AppFlowy-IO/AppFlowy?token=PRIVATE_QUERY#PRIVATE_FRAGMENT',
    presentation: undefined,
    settled: false,
  };
  await withConversation(async ({ host, render, click }) => {
    await render([web]);
    const aggregate = host.querySelector('.tool-activity-aggregate');
    await click(summary(host));
    const inner = () => host.querySelector('.tool-activity-steps .tool-activity-summary')!;
    const line = inner();
    expect(line.textContent).toContain('读取网页');
    expect(line.textContent).toContain('github.com/AppFlowy-IO/AppFlowy');
    expect(line.textContent).not.toContain('web_fetch');
    expect(line.textContent).not.toContain('PRIVATE_');
    expect(line.getAttribute('data-status')).toBe('running');
    const title = line.querySelector(':scope > [data-slot="trace-title"]');
    expect(title?.querySelector('.tool-activity-title')?.textContent).toBe('读取网页');
    expect(title?.querySelector('.tool-step-target')?.textContent).toContain('github.com');
    expect(line.textContent).not.toContain('执行中');
    await render([{ ...web, status: 'failed', settled: true, text: 'web_timeout' }]);
    const failed = inner();
    expect(host.querySelector('.tool-activity-aggregate')).toBe(aggregate);
    expect(failed.getAttribute('data-status')).toBe('error');
    expect(summary(host).getAttribute('data-status')).not.toBe('error');
    expect(failed.textContent).not.toContain('失败');
    expect(failed.closest('article')?.getAttribute('aria-label')).toContain('失败');
    await click(failed);
    expect(host.textContent).toContain('网页读取超时');
    expect(host.textContent).toContain('web_timeout');
    await render([{ ...web, status: 'unknown', settled: true, text: 'ACTUAL_UNKNOWN' }]);
    expect(inner().getAttribute('data-status')).not.toBe('error');
    expect(inner().textContent).not.toContain('结果未知');
    expect(host.textContent).toContain('结果未知');
    await render([{ ...web, status: 'completed', settled: true, text: 'COMPLETE_WEB_BODY' }]);
    expect(inner().getAttribute('data-status')).not.toBe('error');
    expect(inner().querySelector('.tool-activity-state')).toBeNull();
    expect(inner().hasAttribute('aria-expanded')).toBe(false);
    expect(inner().querySelector('.tool-activity-chevron')).toBeNull();
    expect(host.textContent).not.toContain('COMPLETE_WEB_BODY');
  });
});

test('each failed or refused tool exposes its complete error only through its own retained disclosure', async () => {
  const longError = `READ_ERROR_BEGIN\n${'完整错误正文🙂'.repeat(80)}\nREAD_ERROR_END`;
  const messages: Message[] = [
    {
      ...tool('read-error', 'failed'),
      text: longError,
      toolResult: { ok: false, status: 'error', stderr: longError, stdout: 'READ_STDOUT' },
    },
    {
      ...tool('write-denied', 'failed'),
      toolName: 'write_file',
      text: 'Automatic approval did not authorize this tool. AUTO_DENIAL_REASON',
      approval: { source: 'auto', state: 'rejected', reason: 'AUTO_DENIAL_REASON' },
    },
    {
      ...tool('shell-error', 'failed'),
      toolName: 'shell_execute',
      toolResult: { ok: false, status: 'error', stdout: 'SHELL_STDOUT', stderr: 'SHELL_STDERR' },
      text: 'SHELL_FAILURE_TEXT',
      approval: { source: 'auto', state: 'rejected', reason: 'SHELL_DENIAL_REASON' },
    },
    {
      ...tool('custom-error', 'failed'),
      toolName: 'custom.remote',
      text: 'CUSTOM_FAILURE_TEXT',
      toolResult: { ok: false, status: 'error', stdout: 'CUSTOM_STDOUT', stderr: 'CUSTOM_STDERR' },
    },
    {
      ...tool('read-wait', 'queued'),
      approval: { source: 'user', state: 'awaiting_user', reason: 'HUMAN_PENDING_REASON' },
    },
    { ...tool('read-unknown', 'unknown'), settled: true, text: 'UNKNOWN_ORIGINAL_FACT' },
  ];
  const privateText = [
    longError,
    'READ_STDOUT',
    'AUTO_DENIAL_REASON',
    'SHELL_STDOUT',
    'SHELL_STDERR',
    'SHELL_FAILURE_TEXT',
    'SHELL_DENIAL_REASON',
    'CUSTOM_FAILURE_TEXT',
    'CUSTOM_STDOUT',
    'CUSTOM_STDERR',
    'HUMAN_PENDING_REASON',
    'UNKNOWN_ORIGINAL_FACT',
  ];
  await withConversation(async ({ host, render, click }) => {
    await render(messages);
    const aggregate = summary(host);
    const label = '读取文件编辑文件运行命令使用工具';
    expect(aggregate.textContent).toBe(label);
    expect(host.querySelector('.tool-activity-aggregate')?.getAttribute('aria-label')).toBe(label);
    expect(aggregate.querySelector('[title]')?.getAttribute('title')).toBe(label);
    await click(aggregate);
    const region = host.querySelector('.tool-activity-steps')!;
    const viewport = region.closest('[data-slot="scroll-area-viewport"]')!;
    expect(viewport.getAttribute('role')).toBe('region');
    expect(viewport.getAttribute('aria-label')).toBe('工具执行明细');
    expect(viewport.getAttribute('tabindex')).toBe('0');
    expect(viewport.classList.contains('scroll-fade-y')).toBe(true);
    expect(region.children).toHaveLength(messages.length);
    expect(host.querySelector('.tool-step-preview')).toBeNull();
    for (const text of privateText) expect(region.textContent).not.toContain(text);
    const item = (index: number) => host.querySelector('.tool-activity-steps')!.children[index]!;
    const itemButton = (index: number) => item(index).querySelector('.tool-activity-summary')!;
    for (const [index, expected] of [
      [0, [longError, 'READ_STDOUT']],
      [1, ['AUTO_DENIAL_REASON', 'Automatic approval did not authorize this tool']],
      [2, ['SHELL_STDOUT', 'SHELL_STDERR', 'SHELL_FAILURE_TEXT', 'SHELL_DENIAL_REASON']],
      [3, ['CUSTOM_FAILURE_TEXT', 'CUSTOM_STDOUT', 'CUSTOM_STDERR']],
      [4, ['HUMAN_PENDING_REASON']],
      [5, ['UNKNOWN_ORIGINAL_FACT']],
    ] as const) {
      await click(itemButton(index));
      const detail = item(index).querySelector('pre');
      expect(detail).not.toBeNull();
      expect(detail?.closest('[data-slot="scroll-area-viewport"]')).not.toBeNull();
      expect(
        detail?.closest('[data-slot="scroll-area-viewport"]')?.classList.contains('scroll-fade-y'),
      ).toBe(true);
      if (index === 2) {
        expect(detail?.textContent).toBe('SHELL_STDOUT\nSHELL_STDERR');
        const reason = item(index).querySelector('.shell-failure-reason');
        expect(reason?.textContent).toContain('SHELL_FAILURE_TEXT');
        expect(reason?.textContent).toContain('SHELL_DENIAL_REASON');
      } else for (const text of expected) expect(detail?.textContent).toContain(text);
      if (index === 0) expect(detail?.textContent?.match(/READ_ERROR_BEGIN/g)).toHaveLength(1);
      if (index === 1) expect(detail?.textContent?.match(/AUTO_DENIAL_REASON/g)).toHaveLength(1);
      await click(itemButton(index));
      expect(item(index).querySelector('pre')).toBeNull();
      for (const text of expected) expect(item(index).textContent).not.toContain(text);
    }
    expect(item(4).querySelector('.tool-approval')?.getAttribute('aria-label')).toBe(
      '等待人工审批',
    );
    expect(item(4).textContent).not.toContain('等待人工审批');
    expect(itemButton(5).textContent).not.toContain('结果未知');
    expect(item(5).getAttribute('aria-label')).toContain('结果未知');
    await click(itemButton(0));
    await click(itemButton(3));
    await click(aggregate);
    for (const text of privateText) expect(host.textContent).not.toContain(text);
    await render([...messages, { ...tool('new-read', 'completed') }]);
    expect(summary(host)).toBe(aggregate);
    expect(aggregate.textContent).toBe(label);
    await click(aggregate);
    expect(item(0).querySelector('pre')?.textContent).toContain(longError);
    expect(item(3).querySelector('pre')?.textContent).toContain('CUSTOM_FAILURE_TEXT');
    expect(item(1).querySelector('pre')).toBeNull();
  });
});

test('failed Shell details retain each progress stream omitted by the final result', async () => {
  const messages: Message[] = [
    {
      ...tool('partial-stderr', 'failed'),
      toolName: 'shell_execute',
      toolProgress: { stdout: 'SAVED_PROGRESS_STDOUT', stderr: 'OLD_STDERR' },
      toolResult: { ok: false, status: 'error', stderr: 'FINAL_STDERR' },
      text: 'FAILED_SHELL_REASON',
    },
    {
      ...tool('partial-stdout', 'failed'),
      toolName: 'shell_execute',
      toolProgress: { stdout: 'OLD_STDOUT', stderr: 'SAVED_PROGRESS_STDERR' },
      toolResult: { ok: false, status: 'error', stdout: 'FINAL_STDOUT' },
      text: 'SECOND_FAILED_SHELL_REASON',
    },
  ];
  await withConversation(async ({ host, render, click }) => {
    await render(messages);
    await click(summary(host));
    const items = host.querySelectorAll('.tool-activity-steps > .tool-activity');
    for (const [index, output, reason] of [
      [0, 'SAVED_PROGRESS_STDOUT\nFINAL_STDERR', 'FAILED_SHELL_REASON'],
      [1, 'FINAL_STDOUT\nSAVED_PROGRESS_STDERR', 'SECOND_FAILED_SHELL_REASON'],
    ] as const) {
      expect(items[index]?.querySelector('pre')).toBeNull();
      await click(items[index]!.querySelector('.tool-activity-summary')!);
      expect(items[index]!.querySelector('.shell-console-output')?.textContent).toBe(output);
      expect(items[index]!.querySelector('.shell-failure-reason')?.textContent).toBe(reason);
    }
  });
});

test('successful file readers and confirmed file diffs retain their existing file actions', async () => {
  const opened: string[] = [];
  await withConversation(
    async ({ host, render, click }) => {
      await render([
        tool('success-read', 'completed'),
        {
          ...tool('success-write', 'completed'),
          toolName: 'write_file',
          changeConfirmed: true,
          toolResult: { ok: true, status: 'success', stdout: '1 -old\n1 +new' },
        },
      ]);
      await click(summary(host));
      const region = host.querySelector('.tool-activity-steps')!;
      const readPath = region.querySelector('.file-link')!;
      expect(readPath.textContent).toBe('success-read.ts');
      await click(readPath);
      const diff = region.querySelector('.tool-file-disclosure')!;
      expect(region.querySelector('.diff-output')).toBeNull();
      await click(diff);
      const writePath = region.querySelector('.file-diff .file-link')!;
      expect(writePath.textContent).toBe('success-write.ts');
      await click(writePath);
      expect(opened).toEqual(['success-read.ts', 'success-write.ts']);
      expect(region.querySelector('.diff-output')?.textContent).toContain('new');
      expect(region.querySelector('.tool-detail')).toBeNull();
    },
    { renderToolActivity: undefined, openFile: (path) => opened.push(path) },
  );
});

for (const toolName of ['write_file', 'edit_file'] as const) {
  test(`${toolName} keeps one reading choice through running, confirmed completion and later activity`, async () => {
    const copied: string[] = [];
    const opened: string[] = [];
    const path = `src/${toolName}.ts`;
    const body =
      'Line diff (bounded alignment; unchanged gaps omitted)\n3 -const old = 1;\n3 +const next = 2;';
    const running: Message = {
      ...tool('file-transition', 'running'),
      toolName,
      target: path,
      changedFile: path,
      presentation: 'standalone',
    };
    await withConversation(
      async ({ host, render, click }) => {
        await render([running]);
        await click(summary(host));
        const activity = host.querySelector('.tool-activity-steps > .tool-activity')!;
        expect(activity.textContent).not.toContain('已编辑的文件');
        expect(activity.querySelector('.tool-diff-toggle')).toBeNull();
        expect(activity.querySelector('.file-diff')).toBeNull();

        const completed: Message = {
          ...running,
          status: 'completed',
          settled: true,
          changeConfirmed: true,
          toolResult: { ok: true, status: 'success', stdout: body },
        };
        await render([completed]);
        expect(host.querySelector('.tool-activity-steps > .tool-activity')).toBe(activity);
        expect(activity.textContent).toContain('已编辑的文件');
        const toggle = activity.querySelector<HTMLButtonElement>('.tool-file-disclosure')!;
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(activity.querySelector('.file-diff')).toBeNull();
        toggle.focus();
        expect(host.ownerDocument.activeElement).toBe(toggle);
        await click(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        const card = activity.querySelector<HTMLElement>('.file-diff[data-inline]')!;
        expect(card).not.toBeNull();
        expect(card.querySelector('.file-diff-path')?.textContent).toBe(`${toolName}.ts`);
        expect(card.querySelector('.file-diff-counts')?.textContent).toContain('+1');
        expect(card.querySelector('.file-diff-counts')?.textContent).toContain('-1');
        expect(card.querySelector('.diff-removed .file-diff-number')?.textContent).toBe('3');
        expect(card.querySelector('.diff-added .file-diff-number')?.textContent).toBe('3');
        expect(card.querySelectorAll('[aria-label="文件差异"]')).toHaveLength(1);
        await click(card.querySelector('[aria-label="复制差异"]')!);
        expect(copied).toEqual([body]);
        await click(card.querySelector('button.file-link')!);
        expect(opened).toEqual([path]);

        await render([
          completed,
          { ...tool('later', 'running'), presentationGroupId: running.presentationGroupId },
        ]);
        expect(summary(host).getAttribute('aria-expanded')).toBe('true');
        expect(host.querySelector('.tool-file-disclosure')?.getAttribute('aria-expanded')).toBe(
          'true',
        );
        expect(host.querySelector('.file-diff[data-inline]')).toBe(card);
        await click(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(activity.querySelector('.file-diff')).toBeNull();
      },
      {
        renderToolActivity: undefined,
        openFile: (value) => opened.push(value),
        writeClipboardText: async (value) => void copied.push(value),
      },
    );
  });

  test(`${toolName} running to failed exposes the error without claiming a confirmed change`, async () => {
    const running: Message = { ...tool('file-failure', 'running'), toolName, target: 'failed.ts' };
    await withConversation(
      async ({ host, render, click }) => {
        await render([running]);
        await click(summary(host));
        const activity = host.querySelector('.tool-activity-steps > .tool-activity')!;
        expect(activity.textContent).not.toContain('已编辑的文件');
        await render([
          {
            ...running,
            status: 'failed',
            settled: true,
            toolResult: { ok: false, status: 'error', stderr: 'ORIGINAL_FILE_FAILURE' },
          },
        ]);
        expect(host.querySelector('.tool-activity-steps > .tool-activity')).toBe(activity);
        expect(activity.getAttribute('aria-label')).toContain('失败');
        expect(activity.textContent).not.toContain('已编辑的文件');
        expect(activity.querySelector('.tool-diff-toggle, .file-diff')).toBeNull();
        await click(activity.querySelector('.tool-activity-summary')!);
        expect(activity.textContent).toContain('ORIGINAL_FILE_FAILURE');
      },
      { renderToolActivity: undefined },
    );
  });
}

test('conflicting file-change metadata never turns an unfinished or uncommitted call into a success card', () => {
  for (const toolName of ['write_file', 'edit_file'] as const) {
    for (const [status, dispatchCommitted] of [
      ['running', true],
      ['failed', true],
      ['completed', false],
      [undefined, true],
    ] as const) {
      const message: Message = {
        ...tool('conflicting', status ?? 'queued'),
        status,
        toolName,
        target: 'target.ts',
        changeConfirmed: true,
        dispatchCommitted,
        toolResult: { ok: true, status: 'success', stdout: '1 +private' },
      };
      const dom = new JSDOM(
        renderToStaticMarkup(
          <ToolActivity messages={[message]} onToggle={() => {}} renderChildren={() => null} />,
        ),
      );
      try {
        expect(dom.window.document.body.textContent).not.toContain('已编辑的文件');
        expect(dom.window.document.querySelector('.tool-file-disclosure, .file-diff')).toBeNull();
      } finally {
        dom.window.close();
      }
    }
  }
});

test('public lightweight ToolRow never publishes exception or approval reason previews', () => {
  for (const toolName of ['read_file', 'write_file', 'custom.remote']) {
    const markup = renderToStaticMarkup(
      <ToolRow
        message={{
          ...tool('private', 'failed'),
          toolName,
          text: 'PRIVATE_FAILURE',
          approval: { state: 'rejected', source: 'auto', reason: 'PRIVATE_APPROVAL_REASON' },
        }}
        showReadFailure
      />,
    );
    expect(markup).not.toContain('PRIVATE_FAILURE');
    expect(markup).not.toContain('PRIVATE_APPROVAL_REASON');
    expect(markup).toContain('自动审批未通过');
    expect(markup).not.toContain('tool-step-preview');
  }
});

test('question receipts keep their answers while failed question tools retain their separate error detail', async () => {
  await withConversation(async ({ host, render, click }) => {
    await render([
      {
        ...tool('answered', 'completed'),
        toolName: 'ask_user',
        ask: { questions: [{ id: 'q', question: '原问题' }], answers: { q: '原答复' } },
      },
      {
        ...tool('question-failed', 'failed'),
        toolName: 'ask_user',
        ask: { questions: [{ id: 'q2', question: '失败前的问题' }] },
        text: 'QUESTION_TOOL_FAILURE',
      },
    ]);
    await click(summary(host));
    const rows = host.querySelector('.tool-activity-steps')!.children;
    expect(host.textContent).not.toContain('QUESTION_TOOL_FAILURE');
    await click(rows[0]!.querySelector('.tool-activity-summary')!);
    expect(rows[0]!.querySelector('.tool-activity-summary')?.textContent).toContain('原问题');
    expect(
      Array.from(rows[0]!.querySelectorAll('.tool-ask-text'), (node) => node.textContent),
    ).toEqual(['原答复']);
    await click(rows[1]!.querySelector('.tool-activity-summary')!);
    expect(rows[1]!.querySelector('.tool-detail')?.textContent).toBe('QUESTION_TOOL_FAILURE');
    expect(rows[0]!.querySelector('.tool-ask-answers')?.textContent).toContain('原答复');
  });
});

test('question summaries normalize only the title separator and preserve custom answer punctuation', () => {
  const text = '用户说： :原样保留\n下一行';
  const summary = `选择颜色：: ${text}\n选择饮品: 茶, 苹果汁`;
  const answers = { q1: text, q2: '茶, 苹果汁' };
  const base = { ...tool('answered', 'completed'), toolName: 'ask_user' };
  const variants: [Message, string[]][] = [
    [
      {
        ...base,
        ask: {
          questions: [
            { id: 'q1', question: '选择颜色： :' },
            { id: 'q2', question: '选择饮品:' },
          ],
          answers,
        },
      },
      [`选择颜色：${text}`, '选择饮品：茶, 苹果汁'],
    ],
    [
      { ...base, ask: { questions: [], summary, answers } },
      [`选择颜色: ${text}\n选择饮品: 茶, 苹果汁`],
    ],
    [
      {
        ...base,
        toolResult: {
          ok: true,
          stdout: JSON.stringify({ answer: summary, answers: { q1: text, q2: ['茶', '苹果汁'] } }),
        },
      },
      [`选择颜色: ${text}\n选择饮品: 茶, 苹果汁`],
    ],
  ];
  for (const [message, expected] of variants) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <ToolActivity
          messages={[message]}
          expanded
          onToggle={() => {}}
          renderChildren={() => null}
        />,
      ),
    );
    try {
      expect(
        Array.from(
          dom.window.document.querySelectorAll('.tool-ask-text'),
          (node) => node.textContent,
        ),
      ).toEqual(expected);
    } finally {
      dom.window.close();
    }
  }
});

for (const initial of ['queued', 'running'] as const)
  test(`a ${initial} exploration group remains closed as tools progress, arrive and finish`, async () => {
    await withConversation(async ({ host, render }) => {
      const states = [
        [tool('a', initial), tool('b', initial)],
        [tool('a', 'running'), tool('b', 'queued')],
        [tool('a', 'running'), tool('b', 'running'), tool('c')],
        [tool('a', 'completed'), tool('b', 'running'), tool('c', 'running')],
        [tool('a', 'completed'), tool('b', 'completed'), tool('c', 'completed')],
      ];
      for (const messages of states) {
        await render(messages);
        expect(summary(host).getAttribute('aria-expanded')).toBe('false');
        expect(host.querySelector('.tool-activity-steps')).toBeNull();
      }
    });
  });

test('an exploration group keeps the reader choice when tools arrive or finish', async () => {
  await withConversation(async ({ host, render, click }) => {
    await render([tool('a', 'running'), tool('b')]);
    await click(summary(host));
    expect(summary(host).getAttribute('aria-expanded')).toBe('true');
    await render([tool('a', 'completed'), tool('b', 'running'), tool('c')]);
    expect(summary(host).getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelectorAll('.tool-activity-step')).toHaveLength(3);
    await click(summary(host));
    expect(summary(host).getAttribute('aria-expanded')).toBe('false');
    await render([tool('a', 'completed'), tool('b', 'completed'), tool('c', 'running'), tool('d')]);
    expect(summary(host).getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('.tool-activity-steps')).toBeNull();
  });
});

test('opening an unverified single record does not open the exploration group it later joins', async () => {
  await withConversation(async ({ host, render, click }) => {
    const unverified: Message = {
      id: 'tool:a',
      turnId: 'run',
      role: 'tool',
      text: '',
      settled: true,
    };
    await render([unverified]);
    expect(summary(host).getAttribute('aria-expanded')).toBe('false');
    await click(summary(host));
    expect(summary(host).getAttribute('aria-expanded')).toBe('true');
    expect(host.textContent).toContain('ORIGINAL_TOOL_RECORD');

    // Verified metadata changes the same first receipt into a lightweight
    // exploration item while another adjacent result joins its aggregation.
    await render([tool('a', 'completed'), tool('b', 'running')]);
    expect(summary(host).getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('.tool-activity-steps')).toBeNull();
    expect(host.textContent).not.toContain('ORIGINAL_TOOL_RECORD');

    await click(summary(host));
    await render([tool('a', 'completed'), tool('b', 'completed'), tool('c', 'running')]);
    expect(summary(host).getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelectorAll('.tool-activity-step')).toHaveLength(3);
  });
});

test('Trace aggregation preserves Shell disclosure, output following and real stopped status', async () => {
  await withConversation(async ({ host, render, click }) => {
    const shell = (stdout: string, status: Message['status'] = 'running'): Message => ({
      ...tool('shell', status),
      toolName: 'shell_execute',
      target: 'bun test',
      toolProgress: { stdout, stderr: '' },
      settled: status === 'cancelled',
    });
    const messages = (stdout: string, status: Message['status'] = 'running') => [
      tool('read', 'completed'),
      shell(stdout, status),
    ];
    await render(messages('first line'));
    await click(summary(host));
    const details = host.querySelector<HTMLElement>('[aria-label="工具执行明细"]')!;
    expect(details.getAttribute('data-native-scrollbars')).toBe('true');
    expect(details.hasAttribute('data-radix-scroll-area-viewport')).toBe(false);
    expect(
      details.parentElement!.querySelector('[data-slot="scroll-area-scrollbar"]') === null,
    ).toBe(true);
    details.scrollTop = 77;
    expect(host.querySelector('.tool-activity-steps')?.getAttribute('data-slot')).toBe('trace');
    const shellSummary = () => host.querySelector('.shell-activity .tool-activity-summary')!;
    expect(shellSummary().getAttribute('data-slot')).toBe('trace-collapsible-trigger');
    expect(shellSummary().querySelector('[data-slot="trace-title"]')).not.toBeNull();
    await click(shellSummary());
    const output = () => host.querySelector<HTMLElement>('[aria-label="Shell 执行输出"]')!;
    expect(output().tagName).toBe('DIV');
    expect(output().getAttribute('role')).toBe('region');
    expect(output().getAttribute('tabindex')).toBe('0');
    expect(output().getAttribute('data-slot')).toBe('scroll-area-viewport');
    expect(output().classList.contains('scroll-fade-y')).toBe(true);
    expect(output().querySelector('pre')?.getAttribute('data-slot')).toBe('code-block-content');
    expect(output().querySelector('pre')?.getAttribute('tabindex')).toBe('-1');
    expect(host.querySelector('.shell-output-header .shell-command-text')?.textContent).toBe(
      'bun test',
    );
    expect(output().querySelector('.shell-command-text')).toBeNull();
    expect(output().querySelector('.shell-console-output')?.textContent).toBe('first line');
    Object.defineProperties(output(), {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 100 },
    });
    output().scrollTop = 500;
    await act(async () => {
      const scroll = output().ownerDocument.createEvent('Event');
      scroll.initEvent('scroll', true, false);
      output().dispatchEvent(scroll);
    });
    await render(messages('first line\nsecond line'));
    expect(host.querySelector('[aria-label="工具执行明细"]') === details).toBe(true);
    expect(details.scrollTop).toBe(77);
    expect(output().scrollTop).toBe(500);
    expect(host.querySelector('.shell-latest')).toBeNull();
    output().scrollTop = 900;
    await act(async () => output().dispatchEvent(new window.Event('scroll', { bubbles: true })));
    await render(messages('first line\nsecond line\nthird line'));
    expect(output().scrollTop).toBe(1000);
    expect(host.querySelector('.shell-latest')).toBeNull();

    // Less than 24 px from the end resumes following; exactly 24 px pauses it.
    for (const [top, paused] of [
      [876, true],
      [877, false],
    ] as const) {
      output().scrollTop = top;
      await act(async () => {
        const scroll = output().ownerDocument.createEvent('Event');
        scroll.initEvent('scroll', true, false);
        output().dispatchEvent(scroll);
      });
      await render(messages(`first line\nsecond line\noutput ${top}`));
      expect(output().scrollTop).toBe(paused ? top : 1000);
      expect(host.querySelector('.shell-latest')).toBeNull();
    }
    await click(summary(host));
    await click(summary(host));
    expect(shellSummary().getAttribute('aria-expanded')).toBe('true');
    expect(output().textContent).toContain('second line');
    await render(messages('first line\nsecond line', 'cancelled'));
    expect(output().textContent).toContain('second line');
    expect(host.querySelector('.shell-result')?.textContent).toContain('已停止');
    expect(host.querySelector('.shell-activity [data-status="error"]')).toBeNull();
    expect(host.querySelector('button button')).toBeNull();
  });
});

test('unconfirmed unfinished tools preserve facts and stop queued, running and review activity until held', () => {
  for (const toolName of ['read_file', 'write_file', 'shell_execute', 'task'])
    for (const status of ['queued', 'running', 'auto_checking', 'auto_reviewing'] as const) {
      const original: Message = {
        ...tool('pending', status),
        toolName,
        ...(status === 'auto_checking' || status === 'auto_reviewing'
          ? {
              approval: {
                state: status === 'auto_checking' ? 'checking' : 'reviewing',
                source: 'auto',
              } as const,
            }
          : {}),
      };
      const render = (messages: Message[]) =>
        new JSDOM(
          renderToStaticMarkup(
            <ToolActivity messages={messages} onToggle={() => {}} renderChildren={() => null} />,
          ),
        );
      const unknown = render([{ ...original, executionUnconfirmed: true }]);
      try {
        expect(unknown.window.document.body.textContent).not.toContain('执行状态待核实');
        expect(unknown.window.document.body.textContent).not.toMatch(/等待执行|正在自动审批/);
        expect(
          unknown.window.document.querySelectorAll(
            '.is-running, [data-status="running"], [data-status="pending"]',
          ),
        ).toHaveLength(0);
      } finally {
        unknown.window.close();
      }
      const held = render([original]);
      try {
        expect(held.window.document.body.textContent).not.toContain('执行状态待核实');
        if (status === 'queued') {
          expect(held.window.document.body.textContent).not.toContain('等待执行');
          expect(held.window.document.querySelector('[data-status="pending"]')).not.toBeNull();
        }
        if (status === 'auto_checking' || status === 'auto_reviewing') {
          expect(held.window.document.body.textContent).not.toContain('正在自动审批');
          expect(
            held.window.document.querySelector('.tool-approval')?.getAttribute('aria-label'),
          ).toBe('正在自动审批');
        }
      } finally {
        held.window.close();
      }
      const completed = render([
        {
          ...original,
          status: 'completed',
          settled: true,
          approval: undefined,
          executionUnconfirmed: true,
        },
      ]);
      try {
        expect(completed.window.document.body.textContent).not.toContain('执行状态待核实');
      } finally {
        completed.window.close();
      }
      expect(original.status).toBe(status);
      expect(original.settled).toBe(false);
    }
});

test('an unconfirmed exploration group retains successful items without advertising pending work', () => {
  const messages = [
    { ...tool('done', 'completed'), executionUnconfirmed: true },
    { ...tool('waiting', 'queued'), executionUnconfirmed: true },
    { ...tool('active', 'running'), executionUnconfirmed: true },
  ];
  const dom = new JSDOM(
    renderToStaticMarkup(
      <ToolActivity messages={messages} onToggle={() => {}} renderChildren={() => null} />,
    ),
  );
  try {
    expect(dom.window.document.body.textContent).not.toContain('执行状态待核实');
    expect(dom.window.document.body.textContent).not.toMatch(/等待执行|正在执行|正在读取/);
    expect(dom.window.document.querySelectorAll('.is-running')).toHaveLength(0);
    expect(messages.map((message) => [message.status, message.settled])).toEqual([
      ['completed', true],
      ['queued', false],
      ['running', false],
    ]);
  } finally {
    dom.window.close();
  }
});

test('an expanded unconfirmed Shell retains output and only resumes waiting after ownership is confirmed', async () => {
  await withConversation(async ({ host, render, click }) => {
    const shell = (executionUnconfirmed: boolean, text = ''): Message => ({
      ...tool('shell', 'running'),
      toolName: 'shell_execute',
      presentation: 'standalone',
      presentationGroupId: undefined,
      text,
      executionUnconfirmed,
    });
    await render([shell(true)]);
    await click(summary(host));
    const output = () => host.querySelector('[aria-label="Shell 执行输出"]');
    expect(output()?.querySelector('.shell-console-output')?.textContent).toBe('');
    expect(host.textContent).not.toContain('等待输出…');
    await render([shell(true, 'original output')]);
    expect(output()?.querySelector('.shell-console-output')?.textContent).toBe('original output');
    await render([shell(false)]);
    expect(output()?.querySelector('.shell-console-output')?.textContent).toBe('');
    expect(host.querySelectorAll('.shell-activity.is-running')).toHaveLength(1);
  });
});

test('only explicit diagnostics show missing observation labels while actual tool failures and stops remain readable', () => {
  for (const diagnostics of [false, true])
    for (const [message, unverified, warning] of [
      [{ ...tool('unknown'), status: undefined, presentation: 'standalone' }, true, '状态待核对'],
      [{ ...tool('owner'), executionUnconfirmed: true }, false, '执行状态待核实'],
      [
        {
          ...tool('shell', 'running'),
          toolName: 'shell_execute',
          presentation: 'standalone',
          executionUnconfirmed: true,
        },
        false,
        '执行状态待核实',
      ],
    ] as [Message, boolean, string][]) {
      const content = renderToStaticMarkup(
        <DesktopDiagnosticsProvider value={diagnostics}>
          <ToolActivity
            messages={[message]}
            expanded
            unverified={unverified}
            onToggle={() => {}}
            renderChildren={() => null}
          />
        </DesktopDiagnosticsProvider>,
      );
      if (diagnostics) expect(content).toContain(warning);
      else expect(content).not.toContain(warning);
    }
  for (const status of ['failed', 'cancelled', 'unknown'] as const) {
    const content = renderToStaticMarkup(
      <ToolActivity
        messages={[
          {
            ...tool('actual', status),
            toolName: 'shell_execute',
            presentation: 'standalone',
            settled: true,
            text: 'ORIGINAL TOOL RESULT',
            toolResult: { ok: status !== 'failed', stdout: 'ORIGINAL TOOL RESULT' },
            executionUnconfirmed: true,
          },
        ]}
        expanded
        onToggle={() => {}}
        renderChildren={() => null}
      />,
    );
    expect(content).toContain('ORIGINAL TOOL RESULT');
    expect(content).not.toContain('执行状态待核实');
  }
});

test('completed Trace categories deduplicate in first-action order without borrowing success or remote labels', () => {
  const mcp: Message = {
    ...tool('remote', 'completed'),
    toolName: undefined,
    toolSummaryCategory: 'mcp',
    title: 'MCP · private provider · secret_tool',
    target: 'private target',
  };
  const skill: Message = {
    ...tool('skill', 'completed'),
    toolName: 'load_skill',
    toolSummaryCategory: 'skill',
    title: '加载技能',
    target: 'private_skill',
  };
  expect(
    completedToolActions([
      mcp,
      tool('read', 'completed'),
      { ...mcp, id: 'connect', toolName: 'mcp.connect', toolSummaryCategory: undefined },
      skill,
      { ...skill, id: 'skill-2' },
    ]),
  ).toBe('调用了 MCP 工具读取了文件加载了技能');
  expect(completedToolActions([skill, mcp, skill])).toBe('加载了技能调用了 MCP 工具');
  for (const category of [mcp, skill]) {
    for (const status of [
      'failed',
      'cancelled',
      'unknown',
      'not_executed',
      'queued',
      'running',
      'waiting',
      'rejected',
      'interrupted',
      'recovery_required',
    ] as const) {
      const message = { ...category, status };
      expect(completedToolActions([message])).toBe('');
      expect(completedToolSummary(message)).toBeUndefined();
    }
    expect(completedToolActions([{ ...category, dispatchCommitted: false }])).toBe('');
    expect(completedToolSummary({ ...category, dispatchCommitted: false })).toBeUndefined();
  }
  for (const toolName of [
    'list_mcp_tools',
    'list_mcp_resources',
    'read_mcp_resource',
    'mcp.tools.search',
    'mcp.resources.list',
    'mcp.resources.read',
  ])
    expect(completedToolActions([{ ...mcp, toolSummaryCategory: undefined, toolName }])).toBe('');
  expect(
    completedToolActions([{ ...mcp, toolSummaryCategory: undefined, toolName: 'mcp_tool' }]),
  ).toBe('调用了 MCP 工具');
  expect(completedToolActions([{ ...skill, toolSummaryCategory: undefined }])).toBe('加载了技能');
  expect(
    completedToolActions([
      {
        ...skill,
        toolSummaryCategory: undefined,
        toolName: 'read_skill_resource',
        title: '读取技能资料',
      },
    ]),
  ).toBe('');
  expect(
    completedToolActions([
      {
        ...mcp,
        toolSummaryCategory: undefined,
        toolName: 'ordinary',
        title: 'MCP spoofed title',
      },
    ]),
  ).toBe('');
  expect(
    completedToolActions([
      {
        ...tool('shell', 'failed'),
        toolName: 'shell_execute',
        shell: { operation: 'execute', jobStatus: 'failed', exitCode: 7 },
      },
    ]),
  ).toBe('运行了命令');
});

test('retired tools retain original titles, targets, states and results through generic presentation', () => {
  for (const toolName of [
    'activate_skill',
    'read_skill_reference',
    'complete_skill',
    'verify_skill',
    'repair_skill',
    'decide_skill_verification',
    'files.read_path',
    'files.write_path',
    'files.edit_path',
    'files.list',
    'files.glob',
    'files.search',
    'validation.define',
    'validation.check',
    'validation.rebind',
    'validation.auto_check',
    'validation.request_waiver',
    'search_content',
    'search_files',
    'glob',
  ]) {
    for (const status of ['completed', 'failed', 'cancelled', 'unknown'] as const) {
      const original: Message = {
        ...tool('retired', status),
        toolName,
        title: `Original ${toolName}`,
        target: 'original-target.txt',
        text: 'Original saved result',
        arguments: { path: 'original-target.txt', pattern: 'original pattern' },
      };
      const before = structuredClone(original);
      const generic = { ...original, toolName: 'unknown_tool' };
      expect(toolIcon(original)).toBe(toolIcon(generic));
      expect(toolTraceTitle(original)).toBe(`Original ${toolName} original-target.txt`);
      expect(completedToolActions([original])).toBe('');
      expect(completedToolSummary(original)).toBeUndefined();
      const dom = new JSDOM(
        renderToStaticMarkup(
          <ToolActivity
            messages={[original]}
            inTrace
            expanded
            onToggle={() => {}}
            renderChildren={() => null}
          />,
        ),
      );
      try {
        expect(dom.window.document.querySelector('.tool-activity-title')?.textContent).toBe(
          `Original ${toolName}`,
        );
        expect(dom.window.document.body.textContent).toContain('original-target.txt');
        expect(dom.window.document.body.textContent).toContain('Original saved result');
        expect(original).toEqual(before);
      } finally {
        dom.window.close();
      }
    }
    expect(toolTraceTitle({ ...tool('without-title', 'completed'), toolName })).toBe(
      `${toolName} without-title.ts`,
    );
  }
});

test('completed action summaries include only allowlisted actions without rewriting data', () => {
  const matrix: readonly [string | undefined, string][] = [
    ['read_file', '读取了文件'],
    ['read_skill_resource', ''],
    ['view_images', ''],
    ['reinspect_images', ''],
    ['write_file', '写入了文件'],
    ['edit_file', '编辑了文件'],
    ['web_fetch', '读取了网页'],
    ['web_search', '搜索了网页'],
    ['browser_execute', ''],
    ['tool_search', ''],
    ['skill', ''],
    ['task', ''],
    ['spawn_agent', ''],
    ['follow_up_agent', ''],
    ['send_agent_message', ''],
    ['wait_agent_events', ''],
    ['list_agents', ''],
    ['interrupt_agent', ''],
    ['ask_user', '询问了用户'],
    ['write_plan', ''],
    ['update_plan', ''],
    ['request_plan_review', ''],
    ['planning.read', ''],
    ['planning.write', ''],
    ['planning.review', ''],
    ['planning.update', ''],
    ['git.worktree', ''],
    ['unknown-tool', ''],
    ['toString', ''],
    ['constructor', ''],
    ['__proto__', ''],
    ['hasOwnProperty', ''],
    [undefined, ''],
  ];
  for (const [toolName, expected] of matrix) {
    const original: Message = {
      ...tool('original', 'completed'),
      toolName,
      title: '已保存工具',
      target: undefined,
    };
    expect(completedToolActions([original, { ...original, id: 'duplicate' }])).toBe(expected);
    expect(completedToolSummary(original)).toBe(expected || undefined);
    expect(original.title).toBe('已保存工具');

    for (const status of [
      'creating',
      'queued',
      'running',
      'waiting',
      'auto_checking',
      'auto_reviewing',
      'failed',
      'rejected',
      'cancelled',
      'unknown',
      'not_executed',
      'interrupted',
      'recovery_required',
    ] as const) {
      expect(completedToolActions([{ ...original, status }])).toBe('');
      expect(completedToolSummary({ ...original, status })).toBeUndefined();
    }
    expect(completedToolActions([{ ...original, dispatchCommitted: false }])).toBe('');
    expect(completedToolSummary({ ...original, dispatchCommitted: false })).toBeUndefined();
  }
  const read = { ...tool('read', 'completed'), target: '已完成.txt' };
  expect(completedToolSummary(read)).toBe('读取了文件');
  expect(completedToolSummary({ ...read, fileMissing: true })).toBe('检查了文件');
  expect(completedToolActions([read, { ...read, toolName: 'edit_file' }, read])).toBe(
    '读取了文件编辑了文件',
  );
  expect(completedToolSummary({ ...read, toolName: 'write_file', fileCreated: true })).toBe(
    '创建了文件',
  );
  const image = { ...read, toolName: 'view_images', toolImageCount: 7 };
  expect(completedToolSummary(image)).toBe('查看了图片');
  expect(completedToolSummary({ ...image, toolName: 'reinspect_images' })).toBe('查看了图片');
  expect(
    completedToolSummary({
      ...image,
      toolName: 'reinspect_images',
      toolImageCount: 0,
      imageSourcesListed: true,
    }),
  ).toBe('查看了图片来源');
  expect(image.toolImageCount).toBe(7);
  for (const [operation, expected] of [
    ['execute', '运行了命令'],
    ['launch', '运行了命令'],
    ['read', ''],
    ['wait', ''],
    ['stop', ''],
  ] as const) {
    const shell: Message = {
      ...tool('shell', 'completed'),
      toolName: `shell.${operation}`,
      target: undefined,
      shell: { operation, jobStatus: 'succeeded', command: 'printf 已完成' },
    };
    expect(completedToolActions([shell])).toBe(expected);
    expect(completedToolSummary(shell)).toBe(expected || undefined);
  }
  const failed: Message = {
    ...tool('failed', 'failed'),
    toolName: 'shell_execute',
    target: undefined,
    shell: { operation: 'execute', jobStatus: 'failed', exitCode: 7 },
  };
  expect(completedToolSummary(failed)).toBe('运行了命令');
  expect(failed.status).toBe('failed');
  for (const shell of [
    { operation: 'execute' as const },
    { operation: 'execute' as const, jobStatus: 'outcome_unknown' as const },
    { operation: 'execute' as const, timedOut: true },
    { operation: 'execute' as const, jobStatus: 'failed' as const },
    { operation: 'launch' as const, accepted: true },
    { operation: 'launch' as const, accepted: true, jobStatus: 'running' as const },
  ])
    expect(completedToolSummary({ ...failed, status: 'completed', shell })).toBeUndefined();
  expect(completedToolActions([])).toBe('');
});

test('simple Trace summaries group by first occurrence, not command or remote content, and exclude unperformed actions', () => {
  const completed = (id: string, toolName: string, fields: Partial<Message> = {}): Message => ({
    ...tool(id, 'completed'),
    toolName,
    ...fields,
  });
  const messages = [
    completed('read', 'read_file'),
    completed('image', 'view_images', { toolImageCount: 1 }),
    completed('search', 'tool_search'),
    completed('shell', 'shell_execute', {
      target: 'rg needle . && cat result.txt',
      arguments: { command: 'rg needle . && cat result.txt' },
      shell: { operation: 'execute', jobStatus: 'succeeded' },
    }),
    completed('resource-mcp', 'mcp.resources.read'),
    completed('mcp', 'mcp_tool'),
    completed('skill', 'load_skill', { toolSummaryCategory: 'skill', target: 'private_skill' }),
    completed('resource', 'read_skill_resource'),
    completed('retired-search', 'search_files'),
  ];
  const original = structuredClone(messages);
  expect(completedToolActions(messages)).toBe(
    '读取了文件查看了图片运行了命令调用了 MCP 工具加载了技能',
  );
  expect(completedToolActions([...messages].reverse())).toBe(
    '加载了技能调用了 MCP 工具运行了命令查看了图片读取了文件',
  );
  expect(messages).toEqual(original);
  for (const message of messages) {
    const rejected: Message = { ...message, approval: { state: 'rejected', source: 'auto' } };
    expect(completedToolActions([rejected])).toBe('');
    expect(completedToolSummary(rejected)).toBeUndefined();
  }
  for (const shell of [
    { operation: 'execute' as const },
    { operation: 'execute' as const, jobStatus: 'outcome_unknown' as const },
    { operation: 'execute' as const, jobStatus: 'succeeded' as const, timedOut: true },
  ]) {
    const message = completed('uncertain', 'shell_execute', { shell });
    expect(completedToolActions([message])).toBe('');
    expect(completedToolSummary(message)).toBeUndefined();
  }
  for (const operation of ['read', 'wait', 'stop'] as const) {
    const message = completed(operation, `shell.${operation}`, {
      shell: { operation, jobStatus: 'running' },
    });
    expect(completedToolSummary(message)).toBeUndefined();
    expect(message.shell?.jobStatus).toBe('running');
  }
});

test('a human rejection before dispatch is one neutral note for ordinary Search and MCP', () => {
  for (const toolName of ['web_search', 'mcp_tool']) {
    const denied: Message = {
      ...tool('original-rejection', 'failed'),
      toolName,
      target: undefined,
      text: 'approval_denied',
      dispatchCommitted: false,
      approval: { state: 'rejected', source: 'user', interactionId: 'persisted-original-card' },
    };
    for (const body of [
      <ToolRow key="row" message={denied} />,
      <ToolActivity
        key="trace"
        messages={[denied]}
        onToggle={() => {}}
        renderChildren={() => null}
        expanded
        inTrace
        directTraceDetails
      />,
    ]) {
      const dom = new JSDOM(renderToStaticMarkup(body));
      try {
        const d = dom.window.document;
        expect(d.querySelector('[data-status="error"], [aria-label="工具异常详情"]')).toBeNull();
        expect(d.querySelectorAll('.tool-approval')).toHaveLength(1);
        expect(d.querySelector('.tool-approval')?.textContent).toBe('人工审批已拒绝');
        expect(d.body.textContent).not.toContain('approval_denied');
      } finally {
        dom.window.close();
      }
    }
  }
});

test('a cold completed edit batch exposes one neutral denial after both disclosures open', async () => {
  const leader: Message = {
    ...tool('history-batch-leader', 'failed'),
    toolName: 'edit_file',
    target: 'shared.ts',
    presentationGroupId: 'history-batch',
    text: 'approval_denied',
    dispatchCommitted: false,
    approval: { state: 'rejected', source: 'user', interactionId: 'original-batch-card' },
  };
  const companion: Message = {
    ...tool('history-batch-companion', 'failed'),
    toolName: 'edit_file',
    target: 'shared.ts',
    presentationGroupId: leader.presentationGroupId,
    status: 'not_executed',
    fileEditBatchRejectedMember: true,
  };
  await withConversation(
    async ({ host, render, click }) => {
      await render([
        leader,
        companion,
        {
          id: 'history-batch-final',
          role: 'assistant',
          turnId: 'run',
          settled: true,
          finalReply: true,
          text: 'The edit was not applied.',
        },
      ]);
      const turn = host.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
      expect(turn.getAttribute('aria-expanded')).toBe('false');
      expect(host.querySelector('.conversation-trace-trigger')).toBeNull();
      await click(turn);
      const trace = host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
      expect(trace.getAttribute('aria-expanded')).toBe('false');
      await click(trace);
      expect([...host.querySelectorAll('.tool-approval')].map((node) => node.textContent)).toEqual([
        '人工审批已拒绝',
      ]);
      expect(host.querySelector('[data-status="error"], [aria-label="工具异常详情"]')).toBeNull();
      expect(host.textContent).not.toMatch(/未执行|approval_denied/);
    },
    { traceTurns: true, turnActivity: undefined, renderToolActivity: undefined },
  );
});

test('unverified, dispatched, unknown and automatic tool failures keep independent diagnostics', () => {
  const base: Message = {
    ...tool('original-diagnostic', 'failed'),
    toolName: 'mcp_tool',
    target: undefined,
    text: 'approval_denied',
    dispatchCommitted: false,
    approval: { state: 'rejected', source: 'user', interactionId: 'saved-original' },
  };
  const cases: { patch: Partial<Message>; text: string; label?: string }[] = [
    { patch: { dispatchCommitted: undefined }, text: 'approval_denied' },
    { patch: { approval: undefined }, text: 'approval_denied' },
    { patch: { text: 'approval_denied: OWNER_DIAGNOSTIC' }, text: 'OWNER_DIAGNOSTIC' },
    { patch: { dispatchCommitted: true, text: 'REMOTE_FAILURE' }, text: 'REMOTE_FAILURE' },
    {
      patch: { status: 'unknown', text: 'RECOVERY_UNCONFIRMED' },
      text: 'RECOVERY_UNCONFIRMED',
      label: '结果未知',
    },
    {
      patch: {
        approval: { state: 'rejected', source: 'auto', interactionId: 'review-check' },
        text: 'AUTO_REVIEW_FAILURE',
      },
      text: 'AUTO_REVIEW_FAILURE',
    },
  ];
  for (const { patch, text, label } of cases) {
    const dom = new JSDOM(
      renderToStaticMarkup(
        <ToolActivity
          messages={[{ ...base, ...patch }]}
          onToggle={() => {}}
          renderChildren={() => null}
          expanded
          inTrace
          directTraceDetails
        />,
      ),
    );
    try {
      const d = dom.window.document;
      expect(d.querySelector('[aria-label="工具异常详情"]')?.textContent).toContain(text);
      if (label) expect(d.querySelector('article')?.getAttribute('aria-label')).toContain(label);
    } finally {
      dom.window.close();
    }
  }
});

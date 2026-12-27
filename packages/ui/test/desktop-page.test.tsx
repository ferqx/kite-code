import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { SessionPage, type SessionPageProps } from '../src/desktop';

const base: SessionPageProps = {
  workspaces: [
    {
      id: 'w',
      label: 'Workspace',
      state: 'loaded',
      sessionCount: 1,
      sessions: [{ sessionId: 's', displayName: 'Session', status: 'idle' }],
    },
  ],
  selected: 's',
  sessionLabel: 'Session',
  readingKey: 'w/s',
  messages: [
    {
      id: 'm',
      role: 'assistant',
      settled: true,
      text: '[文件](src/main.ts) [网页](https://example.com)',
    },
  ],
  loading: false,
  connected: true,
  connectionLabel: 'connected',
  actions: {},
  onOpen: () => {},
};

test('read-only page permits reading and web links without exposing local or mutation operations', () => {
  const html = renderToStaticMarkup(<SessionPage {...base} readOnlyReason="只读访问" />);
  const dom = new JSDOM(html);
  try {
    const document = dom.window.document;
    const localFile = document.querySelector('button.file-link');
    expect(localFile?.textContent).toBe('文件');
    expect(localFile?.getAttribute('aria-disabled')).toBe('true');
    expect(document.querySelector('a[href="src/main.ts"]')).toBeNull();
    expect(document.querySelector('a[href="https://example.com"]')?.textContent).toBe('网页');
  } finally {
    dom.window.close();
  }
  expect(html).toContain('只读访问');
  expect(html).not.toContain('任务输入');
  expect(html).not.toContain('新对话');
  expect(html).not.toContain('模型与 Provider 设置');
  expect(html).toContain('aria-label="收起侧栏"');
  expect(html).not.toContain('data-tauri-drag-region');
  expect(html).toContain('<strong>Session</strong>');
  expect(html).not.toContain('加载更早的会话');
  expect(html).toContain('data-native-scrollbars="true"');
  expect(html).not.toContain('data-radix-scroll-area-viewport');
  expect(html.match(/<header/g)).toHaveLength(2);
  expect(html).toContain('data-slot="resizable-panel-group"');
  expect(html).not.toContain('focus-visible:ring-0');
  expect(html).toContain('focus-visible:ring-[3px]');
  expect(html.match(/role="separator"/g)).toHaveLength(2);
});

test('the session header shortens long labels and exposes the full text without a hover tooltip', () => {
  const html = renderToStaticMarkup(
    <SessionPage {...base} sessionLabel="请测试一次 ask_user 多问题交互" />,
  );
  const { document } = new JSDOM(html).window;
  const title = document.querySelector('.session-header .breadcrumb strong');
  expect(title?.hasAttribute('title')).toBe(false);
  expect(title?.querySelector('[aria-hidden="true"]')?.textContent).toBe('请测试一次 ask…');
  expect(title?.querySelector('.sr-only')?.textContent).toBe('请测试一次 ask_user 多问题交互');
  expect(
    renderToStaticMarkup(<SessionPage {...base} sessionLabel="正好十个字符标题呀哦" />),
  ).toContain('>正好十个字符标题呀哦</strong>');
});

test('the same page renders granted operations while an unavailable send stays disabled', () => {
  const html = renderToStaticMarkup(
    <SessionPage
      {...base}
      actions={{ newSession: () => {}, openFile: () => {}, settings: () => {} }}
      composer={{
        draft: '保留的草稿',
        onChange: () => {},
        active: false,
        stopping: false,
        disabled: false,
      }}
    />,
  );
  expect(html).toContain('class="file-link"');
  expect(html).toContain('新对话');
  expect(html).toContain('任务输入');
  expect(html).toMatch(/<button[^>]*aria-label="发送消息"[^>]*disabled=""/);
});

test('new and running conversations share one composer prompt', () => {
  for (const { active, draft, action } of [
    { active: false, draft: '开始新任务', action: '发送首条消息' },
    { active: true, draft: '', action: '停止任务' },
    { active: true, draft: '补充要求', action: '排队后续输入' },
  ]) {
    const inputLabel = active ? '当前会话私有草稿' : '新对话草稿';
    const inputPlaceholder = active ? '输入新的想法' : undefined;
    const html = renderToStaticMarkup(
      <SessionPage
        {...base}
        newConversation={
          active
            ? undefined
            : {
                projects: [],
                workspace: '/workspace',
                busy: false,
                onProject: () => {},
                onAddProject: () => {},
                onBranch: () => {},
                onRefreshBranch: () => {},
              }
        }
        composer={{
          draft,
          inputLabel,
          inputPlaceholder,
          sendLabel: active ? '排队后续输入' : '发送首条消息',
          onChange: () => {},
          onSend: () => {},
          onCancel: active ? () => {} : undefined,
          active,
          stopping: false,
          disabled: false,
        }}
      />,
    );
    const dom = new JSDOM(html);
    try {
      const composer = dom.window.document.querySelector('form.composer');
      const inputs = composer?.querySelectorAll<HTMLTextAreaElement>('textarea[role="textbox"]');
      expect(inputs).toHaveLength(1);
      expect(inputs?.[0]?.getAttribute('aria-label')).toBe(inputLabel);
      expect(inputs?.[0]?.getAttribute('placeholder')).toBe(inputPlaceholder ?? inputLabel);
      expect(inputs?.[0]?.value).toBe(draft);
      const buttons = composer?.querySelectorAll<HTMLButtonElement>('.composer-actions button');
      expect(buttons).toHaveLength(1);
      expect(buttons?.[0]?.getAttribute('aria-label')).toBe(action);
      expect(buttons?.[0]?.disabled).toBe(false);
    } finally {
      dom.window.close();
    }
    expect(html).not.toContain('可以先写下下一步要求');
    expect(html).not.toContain('Enter 发送');
    expect(html).not.toContain('仅保留草稿');
  }
});

test('a passive run status notice does not hide the composer', () => {
  const html = renderToStaticMarkup(
    <SessionPage
      {...base}
      statusNotice={<p role="status">正在等待后台结果</p>}
      composer={{
        draft: '继续检查',
        onChange: () => {},
        onSend: () => {},
        onCancel: () => {},
        active: true,
        stopping: false,
        disabled: false,
      }}
    />,
  );
  expect(html).toContain('正在等待后台结果');
  expect(html).toContain('aria-label="任务输入"');
  expect(html).toContain('aria-label="排队后续输入"');
});

test('the primary new-conversation navigation exposes its stable style hook while disabled', () => {
  const html = renderToStaticMarkup(
    <SessionPage {...base} busy actions={{ newSession: () => {} }} />,
  );
  expect(html).toMatch(/class="[^"]*new-session[^"]*"[^>]*disabled=""/);
});

test('an optimistic first message replaces loading and welcome content', () => {
  const html = renderToStaticMarkup(
    <SessionPage
      {...base}
      messages={[
        {
          id: 'optimistic',
          role: 'user',
          text: '正在提交的首条消息',
          settled: false,
          delivery: 'sending',
        },
      ]}
      loading={false}
      composer={{
        draft: '',
        onChange: () => {},
        active: false,
        stopping: false,
        disabled: false,
      }}
    />,
  );
  expect(html).toContain('正在提交的首条消息');
  expect(html).toContain('正在发送');
  expect(html).not.toContain('从一个想法开始');
  expect(html).not.toContain('描述你的目标');
  expect(html).not.toContain('正在加载会话历史');
  expect(html).not.toContain('class="welcome"');
});

test('an uncached conversation keeps the content frame and shows only the centered loading ring', () => {
  const html = renderToStaticMarkup(<SessionPage {...base} loading messages={[]} />);

  expect(html).toContain('class="conversation-loading"');
  expect(html).toContain('aria-label="正在加载聊天"');
  expect(html).toContain('data-slot="spinner"');
  expect(html).not.toContain('正在加载会话历史');
  expect(html).not.toContain('class="welcome"');
});

test('an unsettled assistant message does not render a separate reply status', () => {
  const streaming = renderToStaticMarkup(
    <SessionPage
      {...base}
      messages={[
        {
          id: 'streaming',
          role: 'assistant',
          text: '已经生成的部分',
          settled: false,
        },
      ]}
    />,
  );
  expect(streaming).toContain('aria-busy="true"');
  expect(streaming).toContain('class="message assistant responding"');
  const dom = new JSDOM(streaming);
  expect(dom.window.document.querySelector('.response-status')).toBeNull();
  expect(dom.window.document.querySelector('.message.assistant .message-meta')).toBeNull();
  dom.window.close();
  expect(streaming).toContain('已经生成的部分');

  const settled = renderToStaticMarkup(<SessionPage {...base} />);
  expect(settled).not.toContain('正在回复');
  expect(settled).not.toContain('response-status');
});

test('archived sessions remain accessible while selected, running, waiting or recovering', () => {
  const html = renderToStaticMarkup(
    <SessionPage
      {...base}
      actions={{ sessionSections: [], sessionMenu: { setArchived: () => {} } }}
      workspaces={[
        {
          id: 'w',
          label: 'Workspace',
          state: 'loaded',
          sessionCount: 5,
          sessions: [
            { sessionId: 's', displayName: 'Session', status: 'idle', archived: true },
            {
              sessionId: 'waiting',
              displayName: '需要确认',
              status: 'waiting',
              pendingInteractions: 1,
              archived: true,
            },
            { sessionId: 'running', displayName: '正在测试', status: 'running', archived: true },
            {
              sessionId: 'recover',
              displayName: '需要恢复',
              status: 'recovery_required',
              archived: true,
            },
            { sessionId: 'done', displayName: '已经结束', status: 'completed', archived: true },
          ],
        },
      ]}
    />,
  );
  const dom = new JSDOM(html);
  try {
    const { document } = dom.window;
    const rows = [...document.querySelectorAll('.sidebar .session-row')];
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Session',
      '需要确认',
      '正在测试',
      '需要恢复',
    ]);
    expect(rows[0]!.getAttribute('aria-current')).toBe('page');
    expect(rows[1]!.getAttribute('aria-description')).toContain('待用户输入');
    expect(document.querySelector('.session-title-menu')).not.toBeNull();
  } finally {
    dom.window.close();
  }
});

test('scheduled tasks has a dedicated navigation entry without inventing saved tasks', () => {
  const html = renderToStaticMarkup(
    <SessionPage
      {...base}
      selected={undefined}
      actions={{ scheduledTasks: () => {} }}
      scheduledTasks={{ tasks: [], workspaces: base.workspaces }}
    />,
  );
  const dom = new JSDOM(html);
  try {
    const { document } = dom.window;
    const navigation = document.querySelector('[aria-label="主要导航"]')!;
    const names = (button: Element) =>
      button.getAttribute('aria-label') ?? button.textContent?.trim();
    const buttons = [...navigation.querySelectorAll('button')];
    expect(buttons.map(names)).toEqual(['定时任务']);
    expect(buttons[0]!.getAttribute('aria-current')).toBe('page');
    const titles = [...document.querySelectorAll('h1')].filter(
      (heading) => heading.textContent?.trim() === '定时任务',
    );
    expect(titles).toHaveLength(1);
    const page = titles[0]!.closest('section')!;
    expect(page.querySelector('h2')?.textContent?.trim()).toBe('暂无定时任务');
    const create = [...page.querySelectorAll('button')].filter(
      (button) => names(button) === '新建',
    );
    expect(create).toHaveLength(1);
    expect(create[0]!.getAttribute('aria-haspopup')).toBe('dialog');
    expect(page.querySelector('[aria-label="定时任务列表"]')).toBeNull();
    expect(page.textContent).not.toContain('每日检查 CI');
    expect(document.querySelector('.conversation-footer')).toBeNull();
  } finally {
    dom.window.close();
  }
});

test('tool groups keep their heading plain while individual rows retain freshness and failure facts', async () => {
  const { ToolActivity } = await import('../src/desktop/ToolActivity');
  const deferred = Array.from({ length: 4 }, (_, index) => ({
    id: `deferred-${index}`,
    role: 'tool' as const,
    settled: true,
    toolName: 'read_file',
    title: '读取',
    text: 'context_refresh_required',
    status: 'not_executed' as const,
    decisionRefresh:
      index < 2 ? ('context_refresh_required' as const) : ('capability_refresh_required' as const),
  }));
  const failed = {
    id: 'actual-failed',
    role: 'tool' as const,
    settled: true,
    toolName: 'read_file',
    title: '读取',
    text: 'permission_denied',
    status: 'failed' as const,
  };
  const closed = renderToStaticMarkup(
    <ToolActivity
      onToggle={() => {}}
      messages={[...deferred, failed]}
      renderChildren={() => null}
    />,
  );
  expect(closed).toContain('读取文件');
  expect(closed).not.toContain('已完成');
  expect(closed).not.toContain('重新评估');
  expect(closed).not.toContain('失败');
  const open = renderToStaticMarkup(
    <ToolActivity
      onToggle={() => {}}
      messages={[...deferred, failed]}
      expanded
      renderChildren={() => null}
    />,
  );
  expect(open.match(/上下文已更新，此次未执行/g)).toHaveLength(2);
  expect(open.match(/工具信息已更新，此次未执行/g)).toHaveLength(2);
  expect(open).toContain('失败');
  expect(open).not.toContain('permission_denied');
  expect(open).not.toContain('context_refresh_required');
  const neutral = renderToStaticMarkup(
    <ToolActivity onToggle={() => {}} messages={deferred} renderChildren={() => null} />,
  );
  expect(neutral).not.toContain('重新评估');
  expect(neutral).not.toContain('读取 4 次');
  expect(neutral).not.toContain('data-status="issue"');
  const single = renderToStaticMarkup(
    <ToolActivity onToggle={() => {}} messages={[deferred[0]!]} renderChildren={() => null} />,
  );
  expect(single).toContain('上下文已更新，此次未执行');
  expect(single).not.toContain('context_refresh_required');
  expect(single).not.toContain('data-status="issue"');
});

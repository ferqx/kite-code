import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describeTextOutput, traceActionSummaries } from '../../src/desktop/tool-activity-labels';
import type { Message } from '../../src/desktop/types';
import {
  completedToolActions,
  completedToolSummary,
  DesktopDiagnosticsProvider,
  summary,
  ToolActivity,
  ToolRow,
  tool,
  toolIcon,
  toolTraceTitle,
  withConversation,
} from './desktop-tool-aggregation/fixture';
import { registerGroupingTests } from './desktop-tool-aggregation/grouping.cases';

registerGroupingTests();

test('tool summaries and accessible labels never promote incomplete outcomes to success', async () => {
  await withConversation(async () => {
    const base = tool('receipt', 'completed');
    const cases: [Partial<Message>, string][] = [
      [{ toolName: 'write_file', status: 'failed' }, '文件写入失败'],
      [{ toolName: 'mcp_tool', status: 'failed' }, 'MCP 工具调用失败'],
      [{ toolName: 'read_file', dispatchCommitted: false }, '未执行'],
      [{ toolName: 'ask_user', ask: { questions: [], cancelled: true } }, '已取消回答'],
      [{ toolName: 'load_skill', executionUnconfirmed: true }, '结果未知'],
      [{ toolName: 'load_skill', status: 'cancelled' }, '已停止'],
    ];
    for (const [patch, expected] of cases) {
      const message = { ...base, ...patch };
      expect(completedToolSummary(message)).toBeUndefined();
      const html = renderToStaticMarkup(
        <ToolActivity messages={[message]} onToggle={() => {}} renderChildren={() => null} />,
      );
      const dom = new JSDOM(html);
      try {
        const label = dom.window.document
          .querySelector('.tool-activity')!
          .getAttribute('aria-label')!;
        expect(label).toContain(expected);
        expect(label).not.toContain('成功');
      } finally {
        dom.window.close();
      }
    }
    window.localStorage.setItem('kite.ui.language', 'en-US');
    window.dispatchEvent(new window.Event('kite:languagechange'));
    const missing = { ...base, fileMissing: true as const };
    expect(toolTraceTitle(missing)).toBe('File not found receipt.ts');
    expect(toolTraceTitle({ ...base, toolName: 'planning.write' })).toBe('Saved plan receipt.ts');
  });
});

test('tool summaries separate localized actions and keep distinct completed titles', async () => {
  await withConversation(async () => {
    const read = tool('read', 'completed');
    const skill = {
      ...tool('skill', 'completed'),
      toolName: 'load_skill',
      target: 'webapp-testing',
    };
    for (const [locale, expected] of [
      ['zh-CN', '已读取 1 个文件 · 已加载 1 个技能'],
      ['zh-TW', '已讀取 1 個檔案 · 已載入 1 個技能'],
      ['ja-JP', 'ファイルを1件読み込みました、スキルを1件読み込みました'],
      ['ko-KR', '파일 1개 읽음 · 스킬 1개 불러옴'],
      ['en-US', 'Read 1 file · Loaded 1 skill'],
    ] as const) {
      window.localStorage.setItem('kite.ui.language', locale);
      window.dispatchEvent(new window.Event('kite:languagechange'));
      expect(completedToolActions([read, skill, read])).toBe(expected);
    }
    expect(toolTraceTitle(skill)).toBe('Loaded skill webapp-testing');
    const shell: Message = {
      ...tool('command', 'completed'),
      toolName: 'shell_execute',
      shell: { operation: 'execute', jobStatus: 'succeeded' },
    };
    expect(completedToolActions([read, shell])).toBe('Read 1 file · Ran 1 command');
    expect(
      completedToolActions([read, tool('more', 'completed'), shell, { ...shell, id: 'another' }]),
    ).toBe('Read 2 files · Ran 2 commands');
    expect(toolTraceTitle({ ...skill, status: 'running' })).toBe('Load skill webapp-testing');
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

test('successful file readers and writes retain their verified file actions', async () => {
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
      const writePath = region.querySelector('.tool-edit-heading .file-link')!;
      expect(writePath.textContent).toBe('success-write.ts');
      await click(writePath);
      expect(opened).toEqual(['success-read.ts', 'success-write.ts']);
      expect(region.querySelector('.diff-output')).toBeNull();
      expect(region.querySelector('.tool-detail')).toBeNull();
    },
    { renderToolActivity: undefined, openFile: (path) => opened.push(path) },
  );
});

for (const toolName of ['write_file', 'edit_file'] as const) {
  test(`${toolName} retains its single tool row and file link through completion`, async () => {
    const opened: string[] = [];
    const path = `src/${toolName}.ts`;
    const running: Message = {
      ...tool('file-transition', 'running'),
      toolName,
      target: path,
      presentation: 'standalone',
    };
    await withConversation(
      async ({ host, render, click }) => {
        await render([running]);
        await click(summary(host));
        const activity = host.querySelector('.tool-activity-steps > .tool-activity')!;
        const link = activity.querySelector<HTMLButtonElement>('button.file-link')!;
        const label = activity.querySelector('.tool-label')!;
        expect(label.textContent).toBe(toolName === 'edit_file' ? '编辑' : '写入');
        expect(link.textContent).toBe(path);
        const completed: Message = {
          ...running,
          status: 'completed',
          settled: true,
          changeConfirmed: true,
          toolResult: { ok: true, status: 'success', stdout: '+saved diff' },
        };
        await render([completed]);
        expect(host.querySelector('.tool-activity-steps > .tool-activity') === activity).toBe(true);
        expect(activity.querySelector('button.file-link') === link).toBe(true);
        expect(activity.querySelector('.tool-label') === label).toBe(true);
        expect(label.textContent).toBe(toolName === 'edit_file' ? '已编辑' : '已写入');
        expect(activity.querySelector('[aria-expanded], .file-diff')).toBeNull();
        await click(link);
        expect(opened).toEqual([path]);
        await render([
          completed,
          { ...tool('later', 'running'), presentationGroupId: running.presentationGroupId },
        ]);
        expect(summary(host).getAttribute('aria-expanded')).toBe('true');
        expect(activity.querySelector('button.file-link') === link).toBe(true);
      },
      { renderToolActivity: undefined, openFile: (value) => opened.push(value) },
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
    expect(output().getAttribute('data-native-scrollbars')).toBe('true');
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
    let height = 1000;
    Object.defineProperties(output(), {
      scrollHeight: { configurable: true, get: () => height },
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
    height += 100;
    await render(messages('first line\nsecond line\nthird line'));
    expect(output().scrollTop).toBe(1000);
    expect(host.querySelector('.shell-latest')).toBeNull();

    // A small manual scroll pauses following. Only subpixel rounding at the end is tolerated.
    for (const distance of [24, 23, 20, 2, 0.5, 0]) {
      const top = height - 100 - distance;
      output().scrollTop = top;
      await act(async () => {
        const scroll = output().ownerDocument.createEvent('Event');
        scroll.initEvent('scroll', true, false);
        output().dispatchEvent(scroll);
      });
      height += 100;
      await render(messages(`first line\nsecond line\noutput ${top}`));
      expect(output().scrollTop).toBe(distance > 1 ? top : height - 100);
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
  ).toBe('调用了 1 个 MCP 工具 · 已读取 1 个文件 · 已加载 1 个技能');
  expect(completedToolActions([skill, mcp, skill])).toBe('已加载 1 个技能 · 调用了 1 个 MCP 工具');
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
  ).toBe('调用了 1 个 MCP 工具');
  expect(completedToolActions([{ ...skill, toolSummaryCategory: undefined }])).toBe(
    '已加载 1 个技能',
  );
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
  ).toBe('已运行 1 条命令');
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

test('visualize keeps its label without opening saved or deferred JSON, including a restored disclosure', async () => {
  const receipt = {
    ...tool('canvas', 'completed'),
    toolName: 'visualize',
    target: undefined,
    title: '可视化设计',
    text: '{"saved":true,"version":2}',
  };
  for (const directTraceDetails of [false, true]) {
    const html = renderToStaticMarkup(
      <ToolActivity
        messages={[receipt]}
        expanded
        inTrace
        directTraceDetails={directTraceDetails}
        onToggle={() => {
          throw Error('unexpected_disclosure');
        }}
        hasChildren={() => true}
        renderChildren={() => {
          throw Error('unexpected_result_read');
        }}
      />,
    );
    const doc = new JSDOM(html).window.document;
    expect(doc.querySelector('.tool-label')?.textContent).toBe('可视化设计');
    expect(
      doc.querySelector('button, .tool-activity-chevron, .tool-detail, [aria-expanded]'),
    ).toBeNull();
    expect(doc.body.textContent).not.toContain('saved');
    doc.defaultView?.close();
  }
  await withConversation(async ({ host, render, click }) => {
    const other = {
      ...tool('other', 'completed'),
      toolName: 'custom',
      target: undefined,
      text: '独立结果',
    };
    await render([receipt, other]);
    await click(summary(host));
    const items = host.querySelectorAll('.tool-activity-steps > .tool-activity');
    expect(items.length).toBe(2);
    expect(items[0]?.querySelector('.tool-label')?.textContent).toBe('可视化设计');
    expect(items[0]?.querySelector('button, .tool-activity-chevron')).toBeNull();
    await click(items[1]!.querySelector('button.tool-activity-summary')!);
    expect(host.textContent).toContain('独立结果');
    expect(host.textContent).not.toContain('saved');
  });
});

test('completed action summaries include only allowlisted actions without rewriting data', () => {
  const matrix: readonly [string | undefined, string][] = [
    ['read_file', '读取了文件'],
    ['read_skill_resource', ''],
    ['view_images', ''],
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
    expect(completedToolActions([original, { ...original, id: 'duplicate' }])).toBe('');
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
    '已读取 1 个文件 · 已编辑 1 个文件',
  );
  expect(completedToolSummary({ ...read, toolName: 'write_file', fileCreated: true })).toBe(
    '创建了文件',
  );
  const image = { ...read, toolName: 'view_images', toolImageCount: 7 };
  expect(completedToolSummary(image)).toBe('查看了图片');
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
    expect(completedToolActions([shell])).toBe(expected ? '已运行 1 条命令' : '');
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
    '已读取 1 个文件 · 已运行 1 条命令 · 调用了 1 个 MCP 工具 · 已加载 1 个技能',
  );
  expect(completedToolActions([...messages].reverse())).toBe(
    '已加载 1 个技能 · 调用了 1 个 MCP 工具 · 已运行 1 条命令 · 已读取 1 个文件',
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

test('a human rejection before dispatch is one neutral note for Search, MCP and a verified Shell Job', () => {
  for (const toolName of ['web_search', 'mcp_tool', 'shell_execute']) {
    const denied: Message = {
      ...tool('original-rejection', 'failed'),
      toolName,
      target: undefined,
      text: 'approval_denied',
      dispatchCommitted: false,
      approval: {
        state: 'rejected',
        source: 'user',
        interactionId: toolName === 'shell_execute' ? undefined : 'persisted-original-card',
      },
      ...(toolName === 'shell_execute'
        ? {
            shell: {
              operation: 'execute' as const,
              command: 'git worktree add --detach ../new HEAD',
              jobStatus: 'failed' as const,
              deniedBeforeStart: true as const,
            },
          }
        : {}),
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
        expect(d.body.textContent).not.toContain('命令执行失败');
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

test('finished traces count distinct paths per action and distinct executions of the same command', () => {
  const read = tool('a', 'completed');
  const edit = { ...read, id: 'edit', toolName: 'edit_file' };
  const write = { ...edit, id: 'write', toolName: 'write_file' };
  const command = (id: string, jobExecutionId: string): Message => ({
    ...tool(id, 'completed'),
    toolName: 'shell_execute',
    shell: { operation: 'execute', command: 'bun test', jobStatus: 'succeeded', jobExecutionId },
  });
  const messages = [
    read,
    edit,
    command('first', 'job-1'),
    { ...read, id: 'read-again' },
    tool('b', 'completed'),
    tool('c', 'completed'),
    write,
    command('receipt', 'job-1'),
    command('rerun', 'job-2'),
    { ...tool('unfinished', 'completed'), settled: false },
    { ...tool('unknown', 'completed'), executionUnconfirmed: true },
    tool('failed', 'failed'),
  ];
  expect(completedToolActions(messages)).toBe(
    '已读取 3 个文件 · 已编辑 1 个文件 · 已运行 2 条命令 · 已写入 1 个文件',
  );
  const created = { ...write, id: 'new', target: 'new.ts', fileCreated: true as const };
  expect(completedToolActions([created, edit, write, created])).toBe(
    '已写入 2 个文件 · 已编辑 1 个文件',
  );
  for (const target of [undefined, 'long-path…']) {
    expect(completedToolActions([read, { ...read, id: 'incomplete', target }, edit])).toBe(
      '已编辑 1 个文件',
    );
  }
});

test('a correction under the same tool id invalidates the group label', async () => {
  await withConversation(async () => {
    const summarize = traceActionSummaries();
    const a = { ...tool('a', 'completed'), toolName: 'read_file' };
    const b = { ...tool('b', 'completed'), toolName: 'write_file' };
    const first = summarize([a, b]);
    expect(first).toBe('已读取 1 个文件 · 已写入 1 个文件');
    expect(summarize([a, b], false)).toBe(first);
    expect(summarize([a, b])).toBe(first);
    expect(summarize([a, { ...b, executionUnconfirmed: true }])).toBe(completedToolActions([a]));
    expect(summarize([a, { ...b, status: 'failed' }])).not.toBe(first);
    expect(summarize([a, b])).toBe(first);
  });
});

test('completed trace headings count only the six user-visible actions and retain detailed search labels', () => {
  const read = { ...tool('r', 'completed'), toolName: 'read_file', target: 'sample.txt' };
  const edit = { ...read, id: 'e', toolName: 'edit_file' };
  const write = { ...read, id: 'w', toolName: 'write_file', fileCreated: true as const };
  const command: Message = {
    ...tool('cmd', 'completed'),
    toolName: 'shell_execute',
    shell: { operation: 'execute', jobStatus: 'succeeded', jobExecutionId: 'cmd-job' },
  };
  const remote = { ...tool('mcp-1', 'completed'), toolName: 'mcp_tool' };
  const skill = { ...tool('skill-1', 'completed'), toolName: 'load_skill', target: 'ledger-sort' };
  const search = { ...tool('search-skill', 'completed'), toolName: 'search_skills' };
  const messages = [
    read,
    edit,
    write,
    command,
    remote,
    { ...remote, id: 'mcp-2' },
    remote,
    search,
    skill,
    { ...skill, id: 'skill-2', target: 'another-skill' },
    { ...skill, id: 'skill-repeat' },
    { ...search, id: 'question', toolName: 'ask_user' },
    { ...search, id: 'web', toolName: 'web_search' },
    { ...search, id: 'image', toolName: 'view_images', toolImageCount: 1 },
  ];
  expect(completedToolActions(messages)).toBe(
    '已读取 1 个文件 · 已编辑 1 个文件 · 已写入 1 个文件 · 已运行 1 条命令 · 调用了 2 个 MCP 工具 · 已加载 2 个技能',
  );
  expect(completedToolActions([search])).toBe('');
  expect(toolTraceTitle(search)).toContain('已搜索技能');
  expect(completedToolActions(messages, false)).toBe(completedToolActions(messages));
});

test('skill searches display readable results without rewriting saved JSON receipts', () => {
  const text = JSON.stringify({
    source: 'project_skill_diagnostics',
    items: [
      { scope: 'project', alias: 'note-sort', state: 'available', reason: null },
      { scope: 'project', alias: 'paused', state: 'disabled', reason: null },
    ],
    next_cursor: null,
  });
  const message = { ...tool('skill-search', 'completed'), toolName: 'search_skills', text };
  expect(describeTextOutput(message).text).toBe('note-sort · 可用\npaused · 已禁用');
  expect(message.text).toBe(text);
  expect(describeTextOutput({ ...message, status: 'failed' }).text).toBe(text);
  expect(describeTextOutput({ ...message, toolName: 'mcp_tool' }).text).toBe(text);
  expect(
    describeTextOutput({
      ...message,
      text: JSON.stringify({
        source: 'skill_guides',
        items: [{ skill_id: 'local-guide', name: 'Local Guide' }],
      }),
    }).text,
  ).toBe('local-guide · Local Guide');
});

test('cold skill search disclosure formats the persisted project diagnostic rather than raw JSON', async () => {
  const text = JSON.stringify({
    source: 'project_skill_diagnostics',
    items: [{ scope: 'project', alias: 'note-sort', state: 'available', reason: null }],
    next_cursor: null,
  });
  await withConversation(async ({ host, render, click }) => {
    const search = {
      ...tool('cold-skill-search', 'completed'),
      toolName: 'search_skills',
      target: 'note-sort',
      text,
    };
    await render([search]);
    await click(summary(host));
    const detail = host.querySelector('.tool-activity-steps .tool-activity-summary');
    expect(detail).not.toBeNull();
    await click(detail!);
    expect(host.textContent).toContain('note-sort · 可用');
    expect(host.textContent).not.toContain('project_skill_diagnostics');
    expect(search.text).toBe(text);
  });
});

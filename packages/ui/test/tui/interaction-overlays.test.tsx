import { expect, test } from 'bun:test';
import type { Interaction } from '@kite-ai/client';
import { render } from 'ink-testing-library';
import { TuiApprovalPanel } from '../../src/tui/approval-panel';
import { ComposerBuffer } from '../../src/tui/composer';
import type { QuestionDraft, QuestionForm } from '../../src/tui/question';
import { QuestionPanel, QuestionReviewPanel } from '../../src/tui/question-panel';

const form: QuestionForm = {
  object: true,
  description: 'Exact request context',
  fields: [
    {
      key: 'one',
      title: 'Choose a path',
      description: 'Question description',
      required: true,
      text: true,
      choices: [
        {
          value: 'original',
          title: 'Original path',
          description: 'Original option details',
        },
      ],
    },
    { key: 'two', title: 'Explain', required: true, text: true, choices: [] },
  ],
};
test('question overlay preserves original context, option descriptions, step and selected custom draft', () => {
  const buffer = new ComposerBuffer();
  buffer.sync('literal 🙂 answer');
  const draft: QuestionDraft = {
    step: 0,
    fields: [{ selected: 1, buffer }, { buffer: new ComposerBuffer() }],
  };
  const ui = render(<QuestionPanel form={form} draft={draft} />);
  try {
    const frame = ui.lastFrame()!;
    expect(frame).toContain('Choose a path');
    expect(frame).toContain('1 / 2');
    expect(frame).toContain('Exact request context');
    expect(frame).toContain('Original option details');
    expect(frame).toContain('literal 🙂 answer');
    expect(frame).toContain('Tab');
    expect(buffer.text).toBe('literal 🙂 answer');
  } finally {
    ui.unmount();
  }
});
test('question wizard last step shows exact prompt and submit shortcut without erasing earlier draft', () => {
  const buffer = new ComposerBuffer();
  buffer.sync('earlier draft');
  const draft: QuestionDraft = {
    step: 1,
    fields: [{ selected: 0, buffer }, { buffer: new ComposerBuffer() }],
  };
  const ui = render(<QuestionPanel form={form} draft={draft} />);
  try {
    expect(ui.lastFrame()).toContain('Explain');
    expect(ui.lastFrame()).toContain('2 / 2');
    expect(ui.lastFrame()).toContain('Submit');
    expect(buffer.text).toBe('earlier draft');
  } finally {
    ui.unmount();
  }
});
test('approval overlay displays exact request and only caller offered grants with unknown status', () => {
  const card = {
    kind: 'approval',
    sessionId: 'source-session',
    request: {
      command: 'echo exact original',
      options: [
        {
          optionId: 'once',
          kind: 'once',
          presentation: { label: '仅此次', details: ['Approve this execution only'] },
        },
      ],
    },
  } as unknown as Interaction;
  const ui = render(
    <TuiApprovalPanel
      card={card}
      choices={['approve', 'deny']}
      selected={0}
      busy
      error="original error"
    />,
  );
  try {
    const frame = ui.lastFrame()!;
    expect(frame).toContain('echo exact original');
    expect(frame).toContain('仅此次');
    expect(frame).toContain('Approve this execution only');
    expect(frame).not.toContain('same command');
    expect(frame).toContain('Original outcome pending or unknown');
    expect(frame).toContain('original error');
    ui.rerender(
      <TuiApprovalPanel
        card={card}
        choices={['approve', 'deny']}
        selected={1}
        busy
        error="original error"
      />,
    );
    expect(ui.lastFrame()).toContain('仅此次');
    expect(ui.lastFrame()).toContain('Do not call the tool and end this turn');
  } finally {
    ui.unmount();
  }
});

test('wizard review shows semantic option labels and full original feedback without posting', () => {
  const buffer = new ComposerBuffer();
  buffer.sync('完整\nsecond line 🙂');
  const draft: QuestionDraft = {
    step: 1,
    fields: [{ selected: 0, buffer: new ComposerBuffer() }, { buffer }],
  };
  const ui = render(<QuestionReviewPanel form={form} draft={draft} submitted />);
  try {
    expect(ui.lastFrame()).toContain('Original path');
    expect(ui.lastFrame()).toContain('完整');
    expect(ui.lastFrame()).toContain('second line 🙂');
    expect(ui.lastFrame()).toContain('Answer submitted');
    expect(buffer.text).toBe('完整\nsecond line 🙂');
  } finally {
    ui.unmount();
  }
});

test('actual approval card displays exact canonical tool and target without leaking file body', () => {
  const card = {
    kind: 'approval',
    sessionId: 'source-session',
    definitionId: 'files.write',
    request: {
      definitionId: 'files.write',
      definitionVersion: '3',
      input: { path: '/owned/home/external.txt', content: 'private draft contents', base: null },
      options: [{ optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } }],
      policy: { effects: ['external'] },
    },
  } as unknown as Interaction;
  const ui = render(<TuiApprovalPanel card={card} choices={['approve', 'deny']} selected={0} />);
  try {
    expect(ui.lastFrame()).toContain('files.write');
    expect(ui.lastFrame()).toContain('/owned/home/external.txt');
    expect(ui.lastFrame()).not.toContain('private draft contents');
    expect(ui.lastFrame()).not.toContain('same command');
  } finally {
    ui.unmount();
  }
});

test('Shell scope hint remains visible when a reusable child approval is selected', () => {
  const request = {
    definitionId: 'shell.command',
    definitionVersion: '1',
    input: { command: 'example upload file' },
    policy: {
      kind: 'parent_child_permission_intersection',
      policies: ['parent', 'child'].map((scope) => ({
        scope,
        revision: 'r',
        request: { windowsNativeUserProcess: true },
      })),
    },
    options: [
      { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
      { kind: 'scope', optionId: 'prefix', presentation: { label: '允许类似命令', details: [] } },
    ],
  };
  const card = {
    kind: 'approval',
    sessionId: 's',
    definitionId: 'shell.command',
    definitionVersion: '1',
    request,
  } as unknown as Interaction;
  const ui = render(
    <TuiApprovalPanel card={card} choices={['approve', 'approve prefix', 'deny']} selected={1} />,
  );
  try {
    expect(ui.lastFrame()).toContain('访问工作区外文件');
  } finally {
    ui.unmount();
  }
});

test('Shell checkout approval displays the host target, never an argument hint', () => {
  const card = {
    kind: 'approval',
    sessionId: 's',
    definitionId: 'shell.command',
    definitionVersion: '1',
    request: {
      input: { command: 'git worktree add ../new', shellWorktreeTarget: '/spoof' },
      policy: {
        executionScope: { filesystem: 'workspace_write', network: 'none' },
        shellWorktreeTarget: { action: 'create', path: '/owned/new' },
      },
    },
  } as unknown as Interaction;
  const ui = render(<TuiApprovalPanel card={card} choices={['approve', 'deny']} selected={0} />);
  try {
    expect(ui.lastFrame()).toContain('创建 Git 工作树 /owned/new');
    expect(ui.lastFrame()).not.toContain('/spoof');
  } finally {
    ui.unmount();
  }
});

test('Shell approval displays frozen access instead of model supplied paths', () => {
  const request = {
    definitionId: 'shell.command',
    definitionVersion: '1',
    input: { command: 'build', access: { write_paths: ['/spoof'] } },
    policy: {
      executionScope: { filesystem: 'full_access', network: 'internet' },
      shellAccess: {
        network: 'localhost',
        read_paths: ['C:\\data\\a.csv'],
        write_paths: ['/chosen/report.md'],
      },
    },
  };
  const card = {
    kind: 'approval',
    sessionId: 's',
    definitionId: 'shell.command',
    definitionVersion: '1',
    request,
  } as unknown as Interaction;
  const ui = render(<TuiApprovalPanel card={card} choices={['approve', 'deny']} selected={0} />);
  try {
    expect(ui.lastFrame()).toContain('仅连接本机服务');
    expect(ui.lastFrame()).toContain('读取 C:\\data\\a.csv');
    expect(ui.lastFrame()).toContain('新建 /chosen/report.md');
    expect(ui.lastFrame()).not.toContain('/spoof');
  } finally {
    ui.unmount();
  }
});

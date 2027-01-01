import { expect, test } from 'bun:test';
import type { Execution, Message, Run } from '@kite-ai/client';
import { type Message as DesktopMessage, ToolActivity } from '@kite-ai/ui/desktop';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { nativeLiveShellInputFact, nativeToolMessageFact } from '../../electron/tool-message-fact';
import { estimatedImageProgress } from '../../src/native-generated-image';
import {
  completeNativeToolMessages,
  desktopToolMessage,
  liveToolMessages,
  NativeToolPresentation,
  nativeLiveToolPresentationReady,
} from '../../src/native-tool-messages';
import { desktopTranscript } from '../../src/native-transcript';
import { type NativeRunFact, nativeToolExecution } from '../../src/tool-messages-bridge';
import { prepareDesktopDom } from '../native-page-dom.fixture';

const path = '/工作区/项目 雪🙂/src/说明 文档.md';
const run: NativeRunFact = {
  id: 'child-run',
  originStoreId: 'store',
  sessionId: 'child',
  status: 'running',
  isActive: true,
  createdAt: 1,
  finishedAt: null,
  reason: null,
};

function execution(
  definitionId = 'files.read',
  definitionVersion = '5',
  input: Execution['toolInput'] = { path },
): Execution {
  return {
    id: 'original-tool',
    kind: 'tool',
    originStoreId: 'store',
    sessionId: 'child',
    runId: run.id,
    definitionId,
    definitionVersion,
    toolCallId: 'original-call',
    toolInput: input,
    status: 'planned',
    result: null,
    resultRevision: '0',
    cancelRequestedAt: null,
  };
}

function history(tool: Execution): { model: Message; receipt: Message; saved: Execution } {
  const model: Message = {
    id: 'original-model',
    role: 'assistant',
    status: 'complete',
    sessionId: tool.sessionId,
    runId: tool.runId,
    seq: '1',
    content: '',
    toolCalls: [],
    outputBody: {
      kind: 'model_output',
      executionId: 'original-model-execution',
      complete: true,
      contentBytes: '0',
      reasoningBytes: '0',
      toolCallCount: 1,
    },
  };
  const receipt: Message = {
    id: 'original-receipt',
    role: 'tool',
    status: 'complete',
    sessionId: tool.sessionId,
    runId: tool.runId,
    seq: '2',
    content: 'Original tool result',
    sourceIds: [tool.id],
    toolCallId: tool.toolCallId,
  };
  return {
    model,
    receipt,
    saved: {
      ...tool,
      status: 'succeeded',
      resultRevision: '1',
      result: { outcome: 'succeeded', content: receipt.content },
    },
  };
}

async function fixture(
  verify: (surface: {
    host: HTMLElement;
    readerCalls: readonly string[];
    render: (
      message: DesktopMessage | readonly DesktopMessage[] | undefined,
      grouped?: boolean,
      expanded?: boolean,
    ) => Promise<void>;
  }) => Promise<void>,
) {
  const dom = new JSDOM('<div id="root"/>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const readerCalls: string[] = [];
  try {
    await verify({
      host,
      readerCalls,
      render: async (message, grouped = false, expanded = grouped) => {
        const messages = !message
          ? []
          : Array.isArray(message)
            ? message
            : [message as DesktopMessage];
        await act(async () =>
          root.render(
            (grouped ? [messages] : messages.map((message) => [message])).map((group) => (
              <ToolActivity
                key={group[0]?.presentationKey ?? group[0]?.id}
                messages={group}
                expanded={expanded}
                onToggle={() => {}}
                renderChildren={(id) => {
                  readerCalls.push(id);
                  return null;
                }}
              />
            )),
          ),
        );
      },
    });
  } finally {
    await act(async () => root.unmount());
    restoreLayout();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
}

function live(tool: Execution, projected = false) {
  return liveToolMessages(
    {
      storeId: 'store',
      session: { id: 'child' },
      runs: [run],
      executions: [projected ? nativeToolExecution(tool) : tool],
    },
    [history(tool).model],
  ).find((entry) => nativeLiveToolPresentationReady(entry, []))?.message;
}

test('a running read settles to a neutral missing-file fact and reopens without content, false line counts or error styling', async () => {
  await fixture(async ({ host, render, readerCalls }) => {
    const tool = execution();
    const initial = live({ ...tool, status: 'running' })!;
    await render(initial);
    expect(host.textContent).not.toContain('文件不存在');
    const original = history(tool);
    original.model.toolCalls = [
      { id: tool.toolCallId!, name: 'files.read', arguments: JSON.stringify({ path }) },
    ];
    const content = `File does not exist: ${JSON.stringify(path)}.`;
    const receipt = { ...original.receipt, content };
    const saved = {
      ...original.saved,
      result: { outcome: 'succeeded', content, details: { path, exists: false } },
    };
    const registered = {
      ...run,
      originCommandId: 'work',
      configuration: { tools: [{ id: 'files.read', version: '5', extensionId: 'builtin.files' }] },
    } as Run;
    const fact = nativeToolMessageFact({
      execution: saved,
      run: registered,
      message: receipt,
      messages: [original.model, receipt],
      sessionId: 'child',
    })!;
    expect(fact.fileMissing).toBe(true);
    const result = desktopToolMessage(fact, initial.id, content);
    for (let reopen = 0; reopen < 2; reopen++) {
      await render(result);
      expect(host.querySelector('.tool-activity')?.getAttribute('aria-label')).toContain(
        '文件不存在',
      );
      await render(result, false, true);
      expect(host.textContent).toContain('文件不存在');
      expect(host.textContent).toContain(path);
      expect(host.textContent).not.toMatch(/0 行|读取成功|File does not exist|成功/);
      expect(host.querySelector('[data-status="error"], .failed, .unknown')).toBeNull();
      expect(host.querySelector('.tool-detail') === null).toBe(true);
      expect(readerCalls).toHaveLength(0);
      expect(saved.status).toBe('succeeded');
      await render(undefined);
    }
    for (const status of ['failed', 'unknown', 'cancelled'] as const) {
      await render(
        { ...result, fileMissing: undefined, status, text: status, settled: true },
        false,
        true,
      );
      expect(host.textContent).not.toContain('文件不存在');
      expect(host.querySelector('.tool-detail')?.textContent).toBe(status);
    }
  });
});

test('keyless background Shell shows the original command from live input to exact accepted receipt', async () => {
  await fixture(async ({ host, render }) => {
    const input = {
      command: "printf 'original command\\n'",
      description: '观察任务输出',
      background: true,
    };
    const tool = execution('shell.execute', '1', input);
    const liveFact = nativeLiveShellInputFact(tool)!;
    const entry = liveToolMessages(
      {
        storeId: 'store',
        session: { id: 'child' },
        runs: [run],
        executions: [nativeToolExecution(tool)],
      },
      [],
      false,
      [liveFact],
    )[0]!;
    expect(nativeLiveToolPresentationReady(entry, [liveFact])).toBe(true);
    expect(entry.message.shell).toMatchObject({ operation: 'launch', command: input.command });
    expect(entry.message.shell?.shellId).toBeUndefined();
    await render(entry.message);
    const row = host.querySelector('.tool-activity-summary');
    expect(row?.querySelector('.tool-command')?.textContent).toBe(input.command);
    expect(row?.textContent).not.toContain(input.description);
    expect(host.textContent).not.toContain('成功');

    const { model, receipt, saved } = history(tool);
    model.toolCalls = [
      { id: tool.toolCallId!, name: 'shell.execute', arguments: JSON.stringify(input) },
    ];
    const details = {
      accepted: true,
      shellId: 'runtime-handle',
      shell_id: 'runtime-handle',
      ref: {
        key: 'runtime-handle',
        extensionId: 'builtin.shell',
        sessionId: tool.sessionId,
        originStoreId: 'store',
        commandId: 'original-job-command',
        executionId: 'original-job',
      },
    };
    receipt.content = JSON.stringify(details);
    saved.result = { outcome: 'succeeded', content: receipt.content, details };
    const fact = nativeToolMessageFact({
      execution: saved,
      message: receipt,
      messages: [model, receipt],
      sessionId: 'child',
    })!;
    const accepted = desktopToolMessage(fact, entry.message.id, receipt.content);
    expect(accepted.shell).toMatchObject({
      operation: 'launch',
      accepted: true,
      shellId: 'runtime-handle',
      command: input.command,
    });
    expect(accepted.shell?.jobStatus).toBeUndefined();
    await render({ ...accepted, presentationKey: entry.message.presentationKey }, false, true);
    expect(host.querySelectorAll('.shell-activity')).toHaveLength(1);
    expect(host.querySelector('.tool-activity-summary')).toBe(row);
    expect(row?.querySelector('.tool-command')?.textContent).toBe(input.command);
    expect(row?.textContent).not.toContain(input.description);
    expect(host.querySelector('.shell-command-text')?.textContent).toBe(input.command);
    expect(host.textContent).toContain('已受理');
    expect(host.textContent).not.toContain('命令执行成功');
  });
});

test('expanded tool groups show exact Skill identities and browser purposes in their original rows', async () => {
  await fixture(async ({ host, render }) => {
    const purposes = ['加载浏览器技能', '读取浏览器指南', '打开天气网页', '读取北京天气'];
    const ids = ['skills.load', 'skills.resource', 'browser.execute', 'browser.execute'];
    const messages = purposes.map((description, index) => {
      const tool = {
        ...execution(ids[index]!, '1', {
          description,
          ...(index < 2 ? { id: 'browser-use' } : { code: 'PRIVATE CODE' }),
          ...(index === 1 ? { path: 'references/browser-api.md' } : {}),
        }),
        id: `group-tool-${index}`,
        toolCallId: `group-call-${index}`,
      };
      const { model, receipt, saved } = history(tool);
      const fact = nativeToolMessageFact({
        execution: saved,
        message: receipt,
        messages: [model, receipt],
        sessionId: 'child',
      })!;
      return desktopToolMessage(fact, `group-row-${index}`, receipt.content);
    });
    await render(messages, true);
    expect([...host.querySelectorAll('.tool-step-target')].map((node) => node.textContent)).toEqual(
      ['browser-use', 'browser-use · references/browser-api.md', ...purposes.slice(2)],
    );
    expect(
      [...host.querySelectorAll('.tool-activity-title')].map((node) => node.textContent),
    ).toEqual(['使用工具', '已加载技能', '已读取技能资料', '浏览器操作', '浏览器操作']);
    expect(host.querySelectorAll('.file-link')).toHaveLength(0);
  });
});

test('browser rows hide ordinary execution data even with restored expanded state and retain original errors', async () => {
  await fixture(async ({ host, render, readerCalls }) => {
    const base: DesktopMessage = {
      id: 'tool:browser',
      role: 'tool',
      toolName: 'browser_execute',
      title: '浏览器操作',
      target: '读取北京天气',
      text: '{"value":null,"output":"PRIVATE AX TREE [ref=e1]"}',
      settled: false,
    };
    for (const status of ['queued', 'running', 'completed', 'cancelled'] as const) {
      await render(
        { ...base, status, settled: status !== 'queued' && status !== 'running' },
        false,
        true,
      );
      expect({ status, detail: host.querySelector('.tool-detail')?.textContent }).toEqual({
        status,
        detail: undefined,
      });
      expect(host.querySelector('.tool-activity-chevron') === null).toBe(true);
      expect(host.querySelector('button[aria-expanded]') === null).toBe(true);
      expect(host.textContent).toContain('读取北京天气');
      expect(host.textContent).not.toContain('PRIVATE AX TREE');
      if (status === 'cancelled') {
        expect(host.textContent).toContain('已停止');
        expect(host.querySelector('.tool-activity')?.getAttribute('aria-label')).toContain(
          '已停止',
        );
      }
    }
    expect(readerCalls).toEqual([]);
    for (const status of ['failed', 'rejected', 'unknown'] as const) {
      const error = `Original ${status}: the page was closed. Observe a new page; do not replay unknown actions.`;
      await render({ ...base, status, text: error, settled: true }, false, true);
      expect(host.querySelector('button[aria-expanded="true"]')).not.toBeNull();
      expect(host.querySelector('.tool-detail')?.textContent).toBe(error);
      expect(host.textContent).toContain(
        { failed: '失败', rejected: '拒绝', unknown: '结果未知' }[status],
      );
    }
    await render({ ...base, status: 'completed', settled: true }, false, true);
    expect(host.querySelector('.tool-detail')).toBeNull();
    expect(host.textContent).not.toContain('Original unknown');
    expect(host.textContent).not.toContain('PRIVATE AX TREE');
    await render(
      {
        ...base,
        toolName: 'other',
        text: '普通工具的原取消原因',
        status: 'cancelled',
        settled: true,
      },
      false,
      true,
    );
    expect(host.querySelector('.tool-detail')?.textContent).toBe('普通工具的原取消原因');
  });
});

test('generic Skill arguments retain identity and resource path without the call purpose', async () => {
  await fixture(async ({ host, render }) => {
    for (const [toolName, path, target] of [
      ['load_skill', undefined, 'browser-use'],
      [
        'read_skill_resource',
        'references/browser-api.md',
        'browser-use · references/browser-api.md',
      ],
    ] as const) {
      await render({
        id: `tool:${toolName}`,
        role: 'tool',
        toolName,
        arguments: { skill_id: 'browser-use', ...(path ? { path } : {}), description: '查看天气' },
        text: '',
        status: 'running',
        settled: false,
      });
      expect(host.querySelector('.tool-step-target')?.textContent).toBe(target);
      expect(host.querySelector('.tool-step-target')?.getAttribute('title')).toBe(target);
    }
  });
});

test.each([
  [
    'browser.execute',
    { code: 'PRIVATE CODE', description: '继续等待页面显示取件结果' },
    '浏览器操作',
    '继续等待页面显示取件结果',
    '浏览器操作',
  ],
  ['skills.search', { query: '工作计划' }, '搜索技能', '工作计划', '已搜索技能'],
  [
    'skills.load',
    { id: 'browser-use', description: '加载浏览器技能' },
    '加载技能',
    'browser-use',
    '已加载技能',
  ],
  [
    'skills.resource',
    { id: 'browser-use', path: 'references/browser-api.md', description: '读取浏览器指南' },
    '读取技能资料',
    'browser-use · references/browser-api.md',
    '已读取技能资料',
  ],
] as const)('%s target stays readable through live, readonly child and saved receipt handoff', async (id, input, label, purpose, completedLabel) => {
  await fixture(async ({ host, render }) => {
    const tool = execution(id, '1', input);
    for (const projected of [false, true])
      for (const status of ['planned', 'running'] as const) {
        await render(live({ ...tool, status }, projected));
        expect(host.querySelector('.tool-activity-title')?.textContent).toBe(label);
        expect(host.querySelector('.tool-step-target')?.textContent).toBe(purpose);
        expect(host.querySelector('.tool-step-target')?.getAttribute('title')).toBe(purpose);
        expect(host.textContent).not.toContain('PRIVATE CODE');
        expect(host.querySelector('.file-link')).toBeNull();
      }
    const { model, receipt, saved } = history(tool);
    const fact = nativeToolMessageFact({
      execution: saved,
      message: receipt,
      messages: [model, receipt],
      sessionId: 'child',
    })!;
    await render(desktopToolMessage(fact, receipt.id, receipt.content));
    expect(host.querySelector('.tool-activity-title')?.textContent).toBe(completedLabel);
    expect(host.querySelector('.tool-step-target')?.textContent).toBe(purpose);

    const unknown = {
      ...saved,
      status: 'outcome_unknown' as const,
      result: { outcome: 'outcome_unknown' as const, content: receipt.content },
    };
    const unknownFact = nativeToolMessageFact({
      execution: unknown,
      message: receipt,
      messages: [model, receipt],
      sessionId: 'child',
    })!;
    await render(desktopToolMessage(unknownFact, receipt.id, receipt.content));
    expect(host.querySelector('.tool-activity')?.getAttribute('aria-label')).toContain('结果未知');
    expect(host.querySelector('.tool-step-target')?.textContent).toBe(purpose);

    model.toolCalls = [
      {
        id: tool.toolCallId!,
        name: id,
        arguments: JSON.stringify({
          ...input,
          description: '另外一个目的',
          ...(id === 'skills.search' ? { query: '其他' } : {}),
          ...(id === 'skills.load' ? { id: 'other-skill' } : {}),
          ...(id === 'skills.resource' ? { path: 'references/other.md' } : {}),
        }),
      },
    ];
    const conflict = nativeToolMessageFact({
      execution: saved,
      message: receipt,
      messages: [model, receipt],
      sessionId: 'child',
    })!;
    expect(conflict.target).toBeUndefined();
    await render(
      completeNativeToolMessages(
        [desktopToolMessage(conflict, receipt.id, receipt.content)],
        [conflict],
      ),
    );
    expect(host.querySelector('.tool-activity')).toBeNull();
  });
});

test('legacy browser and Skill rows keep readable names without inventing a purpose or exposing code', async () => {
  await fixture(async ({ host, render }) => {
    for (const [id, input, label, target] of [
      ['browser.execute', { code: 'PRIVATE CODE' }, '浏览器操作 · 已完成', undefined],
      ['skills.load', { id: 'browser-use' }, '已加载技能', 'browser-use'],
      [
        'skills.resource',
        { id: 'browser-use', path: 'references/browser-api.md' },
        '已读取技能资料',
        'browser-use · references/browser-api.md',
      ],
    ] as const) {
      const tool = execution(id, '1', input),
        { model, receipt, saved } = history(tool);
      const fact = nativeToolMessageFact({
        execution: saved,
        message: receipt,
        messages: [model, receipt],
        sessionId: 'child',
      })!;
      await render(desktopToolMessage(fact, receipt.id, receipt.content));
      expect(host.querySelector('.tool-activity-title')?.textContent).toBe(label);
      expect(host.querySelector('.tool-step-target')?.textContent).toBe(target);
      expect(host.textContent).not.toContain('PRIVATE CODE');
    }
  });
});

test('returning to a cached failed skill preserves its title until the exact receipt is refreshed', async () => {
  await fixture(async ({ host, render }) => {
    const { model, receipt, saved } = history(
      execution('skills.load', '1', { id: 'document-before-commit' }),
    );
    saved.status = 'failed';
    saved.result = { outcome: 'failed', content: receipt.content };
    const fact = nativeToolMessageFact({
      execution: saved,
      message: receipt,
      messages: [model, receipt],
      sessionId: 'child',
    })!;
    const row = desktopToolMessage(fact, receipt.id, receipt.content);
    const presentation = new NativeToolPresentation();
    const title = () => host.querySelector('.tool-activity-title')?.textContent;
    await render(presentation.project('child', [row], [fact], []));
    expect(title()).toBe('技能加载失败');
    await render(presentation.project('other', [], [], []));
    const pending = presentation.project('child', [{ ...row, status: undefined }], [], []);
    expect(pending[0]).toMatchObject({ executionUnconfirmed: true, retainedVerifiedReceipt: true });
    await render(pending);
    expect(title()).toBe('技能加载失败');
    expect(host.textContent).toContain('document-before-commit');
    await render(presentation.project('child', [row], [fact], []));
    expect(title()).toBe('技能加载失败');
    const corrected = nativeToolMessageFact({
      execution: {
        ...saved,
        status: 'succeeded',
        resultRevision: '2',
        result: { outcome: 'succeeded', content: receipt.content },
      },
      message: receipt,
      messages: [model, receipt],
      sessionId: 'child',
    })!;
    await render(
      presentation.project(
        'child',
        [desktopToolMessage(corrected, receipt.id, receipt.content)],
        [corrected],
        [],
      ),
    );
    expect(title()).toBe('已加载技能');
  });
});

test('built-in skill names match the catalogue from live activity through history', async () => {
  await fixture(async ({ host, render }) => {
    for (const [definition, input, target] of [
      ['skills.load', { id: 'kite.skill-installer' }, 'skill-installer'],
      ['skills.load', { id: 'kite.skill-creator' }, 'skill-creator'],
      [
        'skills.resource',
        { id: 'kite.skill-installer', path: 'guide.md' },
        'skill-installer · guide.md',
      ],
      ['skills.load', { id: 'office.docx' }, 'docx'],
      ['skills.load', { id: 'kite.custom' }, 'kite.custom'],
    ] as const) {
      const tool = execution(definition, '1', input);
      const { model, receipt, saved } = history(tool);
      for (const status of ['planned', 'running'] as const) {
        const [live] = liveToolMessages(
          {
            storeId: 'store',
            session: { id: 'child' },
            runs: [run],
            executions: [nativeToolExecution({ ...tool, status })],
          },
          [model],
        );
        await render(live?.message);
        expect(host.querySelector('.tool-step-target')?.textContent).toBe(target);
      }
      const fact = nativeToolMessageFact({
        execution: saved,
        message: receipt,
        messages: [model, receipt],
        sessionId: 'child',
      })!;
      await render(desktopToolMessage(fact, receipt.id, receipt.content));
      expect(host.querySelector('.tool-step-target')?.textContent).toBe(target);
    }
  });
});

test('plugin Skill rows keep the saved name through live, failure and history', async () => {
  await fixture(async ({ host, render }) => {
    const id = `plugin-skill-${'1'.repeat(64)}`;
    const name = 'shared-guide';
    const path = '../../references/pre-flight.md';
    const target = `${name} · ${path}`;
    const pinned = {
      ...run,
      originCommandId: 'work',
      configuration: {
        snapshot: {
          configuration: {
            skills: [
              {
                id,
                options: { managedPluginSkill: true },
                path: `kite-plugin-skill:v1/plugin-${'2'.repeat(64)}/${'3'.repeat(40)}/${'4'.repeat(64)}/skills/${name}`,
              },
            ],
          },
        },
      },
    } satisfies Run;
    const tool = execution('skills.resource', '1', { id, path });
    const { model, receipt, saved } = history(tool);
    for (const status of ['planned', 'running'] as const) {
      const current = { ...tool, status };
      for (const candidate of [current, nativeToolExecution(current, pinned)]) {
        const [live] = liveToolMessages(
          {
            storeId: 'store',
            session: { id: 'child' },
            runs: [pinned],
            executions: [candidate],
          },
          [model],
        );
        await render(live?.message);
        expect(host.querySelector('.tool-step-target')?.textContent).toBe(target);
        expect(host.textContent).not.toContain(id);
      }
    }
    receipt.content = 'skill_resource_missing';
    saved.status = 'failed';
    saved.result = { outcome: 'failed', content: receipt.content };
    const read = (historyRun: Run = pinned) =>
      nativeToolMessageFact({
        execution: saved,
        run: historyRun,
        message: receipt,
        messages: [model, receipt],
        sessionId: 'child',
      })!;
    for (const historyRun of [pinned, { ...pinned, isActive: false }]) {
      const fact = read(historyRun);
      await render(desktopToolMessage(fact, receipt.id, receipt.content), false, true);
      expect(host.querySelector('.tool-activity-title')?.textContent).toBe('技能资料读取失败');
      expect(host.querySelector('.tool-step-target')?.getAttribute('title')).toBe(target);
      expect(host.textContent).toContain('已安装的插件版本中缺少这份资料。');
      expect(host.textContent).not.toContain(id);
    }
    expect(read({ ...pinned, originStoreId: 'other' }).target).toBe(path);
    expect(read({ ...pinned, configuration: { snapshot: {} } }).target).toBe(path);

    const load = history(execution('skills.load', '1', { id }));
    const loaded = nativeToolMessageFact({
      execution: load.saved,
      run: pinned,
      message: load.receipt,
      messages: [load.model, load.receipt],
      sessionId: 'child',
    })!;
    await render(desktopToolMessage(loaded, load.receipt.id, load.receipt.content));
    expect(host.querySelector('.tool-step-target')?.textContent).toBe(name);
    expect(host.querySelector('.tool-activity-title')?.textContent).toBe('已加载技能');
  });
});

test('completed browser observation batches keep page results out of the tool disclosure', async () => {
  await fixture(async ({ host, render, readerCalls }) => {
    const tool = execution('browser.structured.observe_pages', '1', {
      items: [{ url: 'https://example.test/report', observe: 'snapshot' }],
    });
    const { model, receipt, saved } = history(tool);
    receipt.content = '{"items":[{"snapshot":"PRIVATE PAGE SNAPSHOT"}]}';
    saved.result = { outcome: 'succeeded', content: receipt.content };
    const fact = nativeToolMessageFact({
      execution: saved,
      message: receipt,
      messages: [model, receipt],
      sessionId: 'child',
    })!;
    const message = desktopToolMessage(fact, receipt.id, receipt.content);
    expect(message.toolName).toBe('browser_execute');
    await render(message, false, true);
    expect(host.querySelector('.tool-activity-title')?.textContent).toBe('浏览器操作 · 已完成');
    expect(host.querySelector('.tool-step-target')).toBeNull();
    expect(host.querySelector('button.tool-activity-summary')).toBeNull();
    expect(host.textContent).not.toContain('PRIVATE PAGE SNAPSHOT');
    expect(readerCalls).toEqual([]);
  });
});

test('file target remains visible from planned to running and ModelOutput receipt in parent and child projections', async () => {
  await fixture(async ({ host, render }) => {
    const tool = execution();
    for (const projected of [false, true]) {
      for (const status of ['planned', 'running'] as const) {
        await render(live({ ...tool, status }, projected));
        expect(host.querySelector('.tool-step-target')?.textContent).toBe(path);
        expect(host.querySelector('.tool-step-target')?.getAttribute('title')).toBe(path);
        expect(host.querySelector('.tool-step-title')?.textContent).toBe('读取文件');
        expect(host.querySelector('button.file-link:disabled')?.textContent).toBe(path);
      }
    }
    const { model, receipt, saved } = history(tool);
    const fact = nativeToolMessageFact({
      execution: saved,
      message: receipt,
      messages: [model, receipt],
      sessionId: 'child',
    })!;
    expect(fact.target).toBe(path);
    await render(desktopToolMessage(fact, receipt.id, receipt.content));
    expect(host.querySelector('.tool-step-target')?.textContent).toBe(path);
    expect(host.querySelector('.tool-step-target')?.getAttribute('title')).toBe(path);
    expect(host.querySelector('button.file-link:disabled')?.textContent).toBe(path);
    expect(host.querySelector('.composer-attachments')).toBeNull();
  });
});

test.each([
  ['mcp.tools.search', '1', { query: 'find project docs 雪🙂' }, 'find project docs 雪🙂'],
  ['mcp.tools.search', '1', { name: 'browser_screenshot' }, 'browser_screenshot'],
  ['mcp.tools.search', '1', { source: 'plugin' }, 'plugin'],
  ['mcp.resources.list', '1', { serverId: 'project-docs' }, 'project-docs'],
  [
    'mcp.resources.read',
    '1',
    { serverId: 'project-docs', uri: 'docs://project/说明 文档' },
    'docs://project/说明 文档',
  ],
] as const)('%s retains verification target but hides routing details from the row', async (id, version, input, expected) => {
  await fixture(async ({ host, render }) => {
    const tool = execution(id, version, input);
    await render(live({ ...tool, status: 'running' }, true));
    if (id === 'mcp.tools.search')
      expect(host.querySelector('.tool-step-target')?.textContent).toContain(expected);
    else expect(host.querySelector('.tool-step-target')).toBeNull();
    const { model, receipt, saved } = history(tool);
    const fact = nativeToolMessageFact({
      execution: saved,
      message: receipt,
      messages: [model, receipt],
      sessionId: 'child',
    })!;
    expect(fact.target).toContain(expected);
    await render(desktopToolMessage(fact, receipt.id, receipt.content));
    if (id === 'mcp.tools.search')
      expect(host.querySelector('.tool-step-target')?.textContent).toContain(expected);
    else expect(host.querySelector('.tool-step-target')).toBeNull();
    expect(host.querySelector('.file-link')).toBeNull();
  });
});

test('retired IDs, missing input and unknown versions do not invent live or saved file targets', async () => {
  await fixture(async ({ host, render }) => {
    for (const tool of [
      execution('files.read', 'future'),
      execution('files.read', '5', {}),
      execution('files.read_path', '2', { path }),
      execution('files.glob', '3', { pattern: '*.md' }),
      execution('files.search', '5', { path, text: 'needle' }),
      execution('files.list', '1', {}),
      execution('files.list', '1', { path }),
    ]) {
      await render(live(tool, true));
      expect(host.querySelector('.tool-step-target')).toBeNull();
      const { model, receipt, saved } = history(tool);
      const fact = nativeToolMessageFact({
        execution: saved,
        message: receipt,
        messages: [model, receipt],
        sessionId: 'child',
      })!;
      expect(fact.target).toBeUndefined();
      await render(
        completeNativeToolMessages([desktopToolMessage(fact, receipt.id, receipt.content)], [fact]),
      );
      expect(host.querySelector('.tool-step-target')).toBeNull();
      expect(host.textContent).not.toContain(path);
    }
  });
});

test('visible duplicate calls and mismatched original call identity cannot supply a saved file target', async () => {
  await fixture(async ({ host, render }) => {
    const tool = execution();
    const { model, receipt, saved } = history(tool);
    const call = {
      id: tool.toolCallId!,
      name: tool.definitionId,
      arguments: JSON.stringify({ path }),
    };
    model.toolCalls = [call, { ...call }];
    const cases: [Execution, Message[]][] = [
      [saved, [model, receipt]],
      [{ ...saved, toolCallId: 'another-call' }, [{ ...model, toolCalls: [] }, receipt]],
      [
        saved,
        [
          {
            ...model,
            toolCalls: [{ ...call, arguments: JSON.stringify({ path: '/wrong/target.md' }) }],
          },
          receipt,
        ],
      ],
    ];
    for (const [record, messages] of cases) {
      const fact = nativeToolMessageFact({
        execution: record,
        message: receipt,
        messages,
        sessionId: 'child',
      })!;
      expect(fact.target).toBeUndefined();
      await render(
        completeNativeToolMessages([desktopToolMessage(fact, receipt.id, receipt.content)], [fact]),
      );
      expect(host.querySelector('.tool-activity')).toBeNull();
      expect(host.querySelector('.tool-step-target')).toBeNull();
      expect(host.textContent).not.toContain(path);
      expect(host.querySelector('.file-link')).toBeNull();
    }
  });
});

test('receipt-first handoff waits for complete metadata before showing the tool with its original target', async () => {
  await fixture(async ({ host, render }) => {
    for (const projected of [false, true]) {
      const tool = execution();
      const { model, receipt, saved } = history(tool);
      await render(live({ ...tool, status: 'running' }, projected));
      expect(host.querySelector('.tool-step-target')?.textContent).toBe(path);
      const pending = desktopTranscript({
        messages: [model, receipt],
        runs: [run],
        tools: [],
        executions: [projected ? nativeToolExecution(saved) : saved],
        storeId: 'store',
        sessionId: 'child',
      }).messages;
      const pendingVisible = completeNativeToolMessages(pending, []);
      expect(pendingVisible.some((message) => message.role === 'tool')).toBe(false);
      await render(pendingVisible.filter((message) => message.role === 'tool'));
      expect(host.querySelector('.tool-activity')).toBeNull();
      expect(host.querySelector('.file-link')).toBeNull();
      const fact = nativeToolMessageFact({
        execution: saved,
        message: receipt,
        messages: [model, receipt],
        sessionId: 'child',
      })!;
      const confirmed = desktopTranscript({
        messages: [model, receipt],
        runs: [run],
        tools: [fact],
        executions: [projected ? nativeToolExecution(saved) : saved],
        storeId: 'store',
        sessionId: 'child',
      }).messages.find((message) => message.id === receipt.id)!;
      expect(confirmed.target).toBe(path);
      expect(confirmed.status).toBe('completed');
      await render(completeNativeToolMessages([confirmed], [fact]));
      expect(host.querySelector('.tool-step-target')?.textContent).toBe(path);
      expect(host.querySelector('button.file-link:disabled')?.textContent).toBe(path);

      const call = {
        id: tool.toolCallId!,
        name: tool.definitionId,
        arguments: JSON.stringify({ path }),
      };
      const rejected: [Execution, Message][] = [
        [saved, { ...model, toolCalls: [call, { ...call }] }],
        [{ ...saved, toolCallId: 'another-call' }, model],
        [
          saved,
          {
            ...model,
            toolCalls: [{ ...call, arguments: JSON.stringify({ path: '/wrong/target.md' }) }],
          },
        ],
      ];
      for (const [record, declaration] of rejected) {
        const unavailable = desktopTranscript({
          messages: [declaration, receipt],
          runs: [run],
          tools: [],
          executions: [projected ? nativeToolExecution(record) : record],
          storeId: 'store',
          sessionId: 'child',
        }).messages;
        const visible = completeNativeToolMessages(unavailable, []).filter(
          (message) => message.role === 'tool',
        );
        expect(visible).toHaveLength(0);
        await render(visible);
        expect(host.querySelector('.tool-activity')).toBeNull();
        expect(host.querySelector('.file-link')).toBeNull();
      }
    }
  });
});

test('batched metadata publishes only complete tool rows and revokes pending or conflicting records without a half row', async () => {
  await fixture(async ({ host, render }) => {
    const tools = Array.from({ length: 9 }, (_, index) => ({
      ...execution(),
      id: `tool-${index}`,
      toolCallId: `call-${index}`,
      toolInput: { path: `${path}/part-${index}` },
    }));
    const saved = tools.map(history);
    const model: Message = {
      ...saved[0]!.model,
      outputBody: { ...saved[0]!.model.outputBody!, toolCallCount: 9 },
    };
    const receipts = saved.map(({ receipt }, index) => ({
      ...receipt,
      id: `receipt-${index}`,
      seq: String(index + 2),
    }));
    const messages = [model, ...receipts];
    const facts = saved.map(
      ({ saved }, index) =>
        nativeToolMessageFact({
          execution: saved,
          message: receipts[index]!,
          messages,
          sessionId: 'child',
        })!,
    );
    const nonTool: DesktopMessage = {
      id: 'ordinary-user',
      role: 'user',
      text: 'Keep the parent text',
      settled: true,
    };
    for (const count of [0, 2, 9]) {
      const complete = facts.slice(0, count);
      const transcript = desktopTranscript({
        messages,
        runs: [run],
        tools: complete,
        executions: saved.map(({ saved }) => nativeToolExecution(saved)),
        storeId: 'store',
        sessionId: 'child',
      }).messages;
      const visible = completeNativeToolMessages([nonTool, ...transcript], complete);
      expect(visible).toContain(nonTool);
      const rows = visible.filter((message) => message.role === 'tool');
      expect(rows).toHaveLength(count);
      await render(rows);
      expect(host.querySelectorAll('.tool-activity')).toHaveLength(count);
      expect(host.querySelectorAll('.tool-step-target')).toHaveLength(count);
      for (const row of rows) expect(row.target).toContain(path);
    }
    const transcript = desktopTranscript({
      messages,
      runs: [run],
      tools: facts,
      storeId: 'store',
      sessionId: 'child',
    }).messages;
    const inputPending = facts.map((fact) => ({ ...fact, inputPending: true }));
    expect(
      completeNativeToolMessages(transcript, inputPending).filter(
        (message) => message.role === 'tool',
      ),
    ).toHaveLength(0);
    const pendingIds = new Set(receipts.map((message) => message.id));
    expect(
      completeNativeToolMessages(transcript, facts, pendingIds).filter(
        (message) => message.role === 'tool',
      ),
    ).toHaveLength(0);
    await render(
      completeNativeToolMessages(transcript, inputPending).filter(
        (message) => message.role === 'tool',
      ),
    );
    expect(host.querySelector('.tool-activity')).toBeNull();
    expect(host.querySelector('.file-link')).toBeNull();
  });
});

test('image progress starts only on confirmed dispatch and follows just that live execution', () => {
  const presentation = new NativeToolPresentation();
  const tool: Execution = {
    ...execution('image.generate', '1', { prompt: 'a kite' }),
    status: 'running',
    authorization: { dispatched: true },
  };
  const project = (overrides: Partial<Execution> = {}, unconfirmed = false, scope = 's') =>
    presentation.project(
      scope,
      [],
      [],
      liveToolMessages(
        {
          storeId: 'store',
          session: { id: 'child' },
          runs: [run],
          executions: [nativeToolExecution({ ...tool, ...overrides })],
        },
        [],
        unconfirmed,
      ),
    )[0];
  expect(project({ status: 'planned' })?.imageGenerationObservedAt).toBeUndefined();
  expect(
    project({ authorization: { dispatched: false } })?.imageGenerationObservedAt,
  ).toBeUndefined();
  expect(project({ authorization: undefined })?.imageGenerationObservedAt).toBeUndefined();
  expect(project({ definitionVersion: 'unknown' })?.imageGenerationObservedAt).toBeUndefined();
  expect(project({ cancelRequestedAt: 5 })?.imageGenerationObservedAt).toBeUndefined();
  expect(project({}, true)?.imageGenerationObservedAt).toBeUndefined();
  const dispatched = project({ status: 'dispatching' })!;
  const start = dispatched.imageGenerationObservedAt;
  expect(typeof start).toBe('number');
  expect(project()?.imageGenerationObservedAt).toBe(start);
  expect(project({}, true)?.imageGenerationObservedAt).toBe(start);
  expect(project({}, true, 'other')?.imageGenerationObservedAt).toBeUndefined();
  expect(project()?.imageGenerationObservedAt).toBe(start);
  expect(project({ status: 'succeeded', toolInput: undefined })?.imageGenerationObservedAt).toBe(
    start,
  );
  const pending = presentation.project(
    's',
    [{ ...dispatched, id: 'receipt', imageGenerationObservedAt: undefined, settled: true }],
    [],
    [],
    undefined,
    new Set(['receipt']),
  );
  expect(pending[0]?.imageGenerationObservedAt).toBe(start);
  expect(presentation.retainsLiveRow(pending[0]!)).toBe(true);
  for (const status of ['failed', 'cancelled', 'outcome_unknown'] as const) {
    expect(project()?.imageGenerationObservedAt).toBeDefined();
    const terminal = project({ status, toolInput: undefined });
    expect(terminal?.settled).toBe(true);
    expect(terminal?.imageGenerationObservedAt).toBeUndefined();
  }
  expect(project()?.imageGenerationObservedAt).toBeDefined();
  expect(project({ id: 'second' }, true)?.imageGenerationObservedAt).toBeUndefined();
});

test('image progress is a monotonic estimate and time alone never reports 100 percent', () => {
  const samples = [-100, 0, 8000, 30_000, 60_000, 180_000, 24 * 3600_000].map(
    estimatedImageProgress,
  );
  expect(samples[0]).toBe(1);
  expect(samples[2]).toBeGreaterThan(samples[1]!);
  expect(samples).toEqual([...samples].sort((a, b) => a - b));
  expect(samples.at(-1)).toBe(99);
});

test('presentation keeps tool positions through out-of-order receipts without crossing readable or Run boundaries', () => {
  const presentation = new NativeToolPresentation();
  const live = liveToolMessages(
    {
      storeId: 'store',
      session: { id: 'child' },
      runs: [run],
      executions: ['a', 'b', 'c'].map((id) => ({
        ...execution(),
        id,
        toolCallId: `call-${id}`,
        status: 'running' as const,
      })),
    },
    [],
  );
  const saved = live.map(({ message }, index) => ({
    ...message,
    id: `receipt-${index}`,
    status: 'completed' as const,
    settled: true,
  }));
  const facts = saved.map((message) => ({
    messageId: message.id,
    definitionId: 'files.read',
    definitionVersion: '5',
    status: 'succeeded' as const,
    resultRevision: '1',
    executionId: message.id,
  }));
  const keys = (messages: readonly DesktopMessage[]) =>
    messages.map((message) => message.presentationKey ?? message.id);
  const initial = presentation.project('a', [], [], live);
  expect(keys(presentation.project('a', [saved[2]!], [facts[2]!], live.slice(0, 2)))).toEqual(
    keys(initial),
  );
  const reversed = [saved[2]!, saved[1]!, saved[0]!];
  expect(keys(presentation.project('a', reversed, facts, []))).toEqual(keys(initial));
  for (const separator of [
    { id: 'narration', role: 'assistant' as const, text: 'Next stage', settled: true },
    {
      id: 'guidance',
      role: 'user' as const,
      inputKind: 'input.steer' as const,
      text: 'Check this',
      settled: true,
    },
    { ...saved[1]!, id: 'other-run', presentationKey: 'other-run', turnId: 'other-run' },
  ]) {
    const messages = [saved[2]!, separator, saved[1]!, saved[0]!];
    const extra = separator.role === 'tool' ? [{ ...facts[1]!, messageId: separator.id }] : [];
    expect(keys(presentation.project('a', messages, [...facts, ...extra], []))).toEqual(
      keys([saved[2]!, separator, saved[0]!, saved[1]!]),
    );
  }
  presentation.project('b', [], [], []);
  expect(keys(presentation.project('a', reversed, facts, []))).toEqual(keys(initial));
  // A fresh session/load starts from its actual history, without another scope's ordering.
  expect(keys(presentation.project('cold', reversed, facts, []))).toEqual(keys(reversed));
});

test('presentation retains only a previously complete exact tool through receipt metadata handoff and clears it across scopes or conflicts', async () => {
  await fixture(async ({ host, render }) => {
    const presentation = new NativeToolPresentation();
    const tool = execution();
    const { model, receipt, saved } = history(tool);
    const unverified = desktopTranscript({
      messages: [model, receipt],
      runs: [run],
      tools: [],
      executions: [nativeToolExecution(saved)],
      storeId: 'store',
      sessionId: 'child',
    }).messages.filter((message) => message.role === 'tool');
    expect(unverified[0]!.target).toBeUndefined();
    const unseen = presentation.project('scope-a', unverified, [], []);
    expect(unseen).toHaveLength(0);
    await render(unseen);
    expect(host.querySelectorAll('.tool-activity')).toHaveLength(0);

    const liveEntries = liveToolMessages(
      {
        storeId: 'store',
        session: { id: 'child' },
        runs: [run],
        executions: [nativeToolExecution({ ...tool, status: 'running' })],
      },
      [model],
    );
    const completeLive = presentation.project('scope-a', [], [], liveEntries);
    expect(completeLive).toHaveLength(1);
    expect(completeLive[0]!.target).toBe(path);
    expect(completeLive[0]!.status).toBe('running');
    await render(completeLive);
    expect(host.querySelector('.tool-step-target')?.textContent).toBe(path);

    const retained = presentation.project('scope-a', unverified, [], []);
    expect(retained).toHaveLength(1);
    expect(retained[0]!.id).toBe(receipt.id);
    expect(retained[0]!.target).toBe(path);
    expect(retained[0]!.status).toBeUndefined();
    expect(retained[0]!.executionUnconfirmed).toBe(true);
    await render(retained);
    expect(host.querySelector('.tool-step-target')?.textContent).toBe(path);
    expect(host.querySelector('button.file-link:disabled')?.textContent).toBe(path);

    const fact = nativeToolMessageFact({
      execution: saved,
      message: receipt,
      messages: [model, receipt],
      sessionId: 'child',
    })!;
    const confirmed = desktopTranscript({
      messages: [model, receipt],
      runs: [run],
      tools: [fact],
      storeId: 'store',
      sessionId: 'child',
    }).messages.filter((message) => message.role === 'tool');
    const accepted = presentation.project('scope-a', confirmed, [fact], []);
    expect(accepted).toHaveLength(1);
    expect(accepted[0]!.target).toBe(path);
    expect(accepted[0]!.status).toBe('completed');
    expect(presentation.retainedFact(accepted[0]!) === fact).toBe(true);
    expect(presentation.retainedFact({ ...accepted[0]!, id: 'different-receipt' })).toBeUndefined();
    await render(accepted);
    expect(host.querySelector('.tool-step-target')?.textContent).toBe(path);

    expect(presentation.project('other-session', [], [], [])).toEqual([]);
    expect(presentation.retainedFact(accepted[0]!)).toBeUndefined();
    const returned = presentation.project('scope-a', unverified, [], []);
    expect(returned).toHaveLength(1);
    expect(returned[0]!.target).toBe(path);
    expect(returned[0]!.executionUnconfirmed).toBe(true);
    expect(presentation.retainedFact(returned[0]!) === fact).toBe(true);
    await render(returned);
    expect(host.querySelector('button.file-link:disabled')?.textContent).toBe(path);

    const bounded = new NativeToolPresentation();
    const bridge = {};
    expect(
      bounded.project('scope-a', confirmed, [fact], [], { bridge, key: 'generation/store' }),
    ).toHaveLength(1);
    expect(
      bounded.project('scope-a', unverified, [], [], { bridge, key: 'new-generation/store' }),
    ).toEqual([]);
    expect(bounded.retainedFact(confirmed[0]!)).toBeUndefined();
    expect(
      bounded.project('scope-a', confirmed, [fact], [], { bridge, key: 'new-generation/store' }),
    ).toHaveLength(1);
    expect(
      bounded.project('scope-a', unverified, [], [], { bridge: {}, key: 'new-generation/store' }),
    ).toEqual([]);

    expect(
      presentation.project(
        'scope-a',
        unverified.map((message) => ({ ...message, presentationKey: 'different-exact-tool' })),
        [],
        [],
      ),
    ).toHaveLength(0);
    expect(presentation.project('scope-b', unverified, [], [])).toHaveLength(0);
    expect(presentation.project('scope-b', [], [], liveEntries)).toHaveLength(1);
    expect(
      presentation.project(
        'scope-b',
        [],
        [],
        liveEntries.map((entry) => ({
          ...entry,
          execution: { ...entry.execution, inputReady: false },
          message: { ...entry.message, target: undefined },
        })),
      ),
    ).toHaveLength(0);
    const beforeConflict = presentation.project('scope-b', confirmed, [fact], []);
    expect(presentation.retainedFact(beforeConflict[0]!) === fact).toBe(true);
    const conflict = presentation.project(
      'scope-b',
      unverified,
      [{ ...fact, inputPending: true }],
      [],
    );
    expect(conflict).toHaveLength(0);
    expect(presentation.retainedFact(beforeConflict[0]!)).toBeUndefined();
    expect(presentation.project('scope-b', unverified, [], [])).toHaveLength(0);
    await render(conflict);
    expect(host.querySelectorAll('.tool-activity')).toHaveLength(0);
  });
});

test('only a host wait receipt can mark the text condition pending', () => {
  for (const id of ['browser.structured.wait', 'browser.execute']) {
    const { model, receipt, saved } = history(
      execution(id, '1', id === 'browser.execute' ? { code: 'return null' } : { text: 'ready' }),
    );
    const details = {
      value: { state: 'pending' },
      operations: [
        { outcome: 'succeeded', executionId: 'controlled', definitionId: 'browser.control' },
      ],
    };
    const read = () =>
      nativeToolMessageFact({
        execution: saved,
        message: receipt,
        messages: [model, receipt],
        sessionId: 'child',
      })!;
    saved.result = { outcome: 'succeeded', content: receipt.content, details };
    expect(read().browserWaitExpired).toBe(id === 'browser.structured.wait' ? true : undefined);
    saved.result = {
      outcome: 'succeeded',
      content: receipt.content,
      details: { ...details, waitExpired: true },
    };
    expect(read().browserWaitExpired).toBe(true);
    expect(read().browserActionReceipt).toBeUndefined();
    for (const action of ['inspect', 'locate', 'waitFor', 'a11y', 'pdf', 'frame', 'check']) {
      const operation = {
        outcome: 'succeeded',
        executionId: 'controlled',
        definitionId: 'browser.control',
        action,
        ...(action === 'check' ? { inputDispatched: false } : {}),
      };
      details.operations.unshift(operation);
      expect(read().browserActionReceipt).toBeUndefined();
      details.operations.shift();
    }
    for (const definitionId of ['browser.open', 'browser.click']) {
      details.operations.unshift({ outcome: 'succeeded', executionId: 'input', definitionId });
      expect(read().browserActionReceipt).toBe(id === 'browser.execute' ? true : undefined);
      details.operations.shift();
    }
  }
});

test('MCP tool search displays the saved title and falls back to the original name', async () => {
  await fixture(async ({ host, render }) => {
    const { model, receipt, saved } = history(
      execution('mcp.tools.search', '1', { query: 'notes' }),
    );
    const items: Record<string, string>[] = [
      { remoteName: 'vault_list', title: 'List Notes', serverName: 'obsidian' },
      { remoteName: 'vault_read', serverName: 'obsidian' },
    ];
    const fact = nativeToolMessageFact({
      execution: {
        ...saved,
        result: {
          outcome: 'succeeded',
          content: receipt.content,
          details: { source: 'selected_tools', items },
        },
      },
      message: receipt,
      messages: [model, receipt],
      sessionId: 'child',
    })!;
    expect(fact.mcpSearch?.items.map((item) => item.name)).toEqual(['List Notes', 'vault_read']);
    await render(desktopToolMessage(fact, receipt.id, receipt.content), false, true);
    expect(host.textContent).toContain('List Notes · obsidian');
    expect(host.textContent).toContain('vault_read · obsidian');
    expect(host.textContent).not.toContain('vault_list');
    expect(host.textContent).toContain('已搜索工具');
  });
});

test('computer requests retain verified application and code from live call to saved receipt', () => {
  const input = {
    app: 'Calculator',
    description: '读取计算器',
    code: 'return await computer.snapshot()',
  };
  const tool = execution('computer.execute', '1', input);
  const expected = {
    toolName: 'computer_execute',
    target: input.app,
    computerDescription: input.description,
    computerScript: input.code,
  };
  for (const projected of [true, false]) expect(live(tool, projected)).toMatchObject(expected);
  const { saved, model, receipt } = history(tool);
  const fact = () =>
    nativeToolMessageFact({
      execution: saved,
      message: receipt,
      messages: [model, receipt],
      sessionId: 'child',
    })!;
  const computerAction = { kind: 'snapshot', target: 'Calculator' };
  saved.result = { outcome: 'succeeded', content: receipt.content, details: { computerAction } };
  expect(desktopToolMessage(fact(), receipt.id, receipt.content).computerAction).toEqual(
    computerAction,
  );
  expect(desktopToolMessage(fact(), receipt.id, receipt.content)).toMatchObject(expected);
  model.toolCalls = [
    {
      id: tool.toolCallId!,
      name: tool.definitionId,
      arguments: JSON.stringify({ ...input, code: 'different()' }),
    },
  ];
  expect(fact().computerScript).toBeUndefined();
  expect(fact().computerAction).toBeUndefined();
  expect(fact().inputPending).toBe(true);
  expect(
    live(execution('computer.execute', 'unknown', input), true)?.computerScript,
  ).toBeUndefined();
});

test('computer readback identity uses only saved host facts and a separately verified model request', () => {
  const input = { app: 'Calculator', code: 'await computer.snapshot()' };
  const tool = execution('computer.execute', '1', input);
  const { saved, model, receipt } = history(tool);
  const binding = { app: input.app, windowId: 'w-22', windowIdentity: 'a'.repeat(64) };
  const click = {
    ...binding,
    kind: 'click',
    target: 'Add',
    applicationEffect: 'unverified',
    delivery: 'delivered_unverified',
    verification: 'same_window_changed',
  };
  const read = { ...binding, kind: 'snapshot', target: input.app, readOnly: true };
  function project(
    status: 'succeeded' | 'outcome_unknown',
    computerAction: Record<string, unknown>,
  ) {
    saved.status = status;
    saved.result = {
      outcome: status,
      content: receipt.content,
      details: { computerAction },
    } as Execution['result'];
    const fact = nativeToolMessageFact({
      execution: saved,
      message: receipt,
      messages: [model, receipt],
      sessionId: 'child',
    })!;
    return desktopToolMessage(fact, receipt.id, receipt.content);
  }
  const unknown = project('outcome_unknown', click);
  expect(unknown.status).toBe('unknown');
  expect(unknown.text).toBe(receipt.content);
  const identity = unknown.computerAction?.windowReceipt?.identity;
  if (!identity) throw Error('missing original window receipt');
  expect(identity).toHaveLength(64);
  expect(JSON.stringify(unknown)).not.toContain(binding.windowIdentity);
  expect(unknown.computerAction?.windowReceipt).toEqual({
    kind: 'unknown',
    identity,
    sequence: '2',
  });
  expect(project('succeeded', click).computerAction?.windowReceipt).toEqual({
    kind: 'delivered',
    identity,
    sequence: '2',
  });
  expect(
    project('outcome_unknown', { ...click, delivery: 'outcome_unknown', verification: undefined })
      .computerAction?.windowReceipt?.kind,
  ).toBe('unknown');
  expect(project('outcome_unknown', { ...click, app: 'Other' }).computerAction).toBeUndefined();
  expect(
    project('outcome_unknown', { ...click, verification: 'verified' }).computerAction,
  ).toBeUndefined();
  expect(project('succeeded', read).computerAction?.windowReceipt).toBeUndefined();
  expect(project('succeeded', { ...read, hostOrder: '131' }).computerAction?.windowReceipt).toEqual(
    { kind: 'read', identity, sequence: '131', clock: 'native' },
  );
  expect(
    project('succeeded', { ...click, hostOrder: '129' }).computerAction?.windowReceipt,
  ).toEqual({ kind: 'delivered', identity, sequence: '129', clock: 'native' });
  expect(
    project('succeeded', { ...read, hostOrder: 'invalid' }).computerAction?.windowReceipt,
  ).toBeUndefined();
  model.seq = '3';
  receipt.seq = '4';
  model.toolCalls = [
    { id: tool.toolCallId!, name: tool.definitionId, arguments: JSON.stringify(input) },
  ];
  expect(project('succeeded', read).computerAction?.windowReceipt).toEqual({
    kind: 'read',
    identity,
    sequence: '3',
  });
  expect(
    project('succeeded', { ...read, windowId: 'w-33' }).computerAction?.windowReceipt?.identity,
  ).not.toBe(identity);
  expect(
    project('succeeded', { ...read, readOnly: false }).computerAction?.windowReceipt,
  ).toBeUndefined();
  receipt.content = JSON.stringify({ value: read, actions: 1, output: '' });
  expect(
    project('succeeded', { kind: 'snapshot', target: input.app }).computerAction?.windowReceipt,
  ).toBeUndefined();
});

import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { Execution, Interaction } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { prepareDesktopDom } from '../native-page-dom.fixture';

// The original Radix Portal selects its layout effect at import time, as in the model-picker fixture.
const bootstrap = new JSDOM('<div></div>', { pretendToBeVisual: true });
const priorBootstrap = {
  window: globalThis.window,
  document: globalThis.document,
  navigator: globalThis.navigator,
};
Object.assign(globalThis, {
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
});
const { createRoot } = await import('react-dom/client');
const { InteractionCard } = await import('@kite-ai/ui');
const { NativeApproval } = await import('../../src/native-approval');
const { desktopToolMessage, NativeToolMessage } = await import('../../src/native-tool-messages');
Object.assign(globalThis, priorBootstrap);
bootstrap.window.close();

function fixture() {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const layout = prepareDesktopDom(dom),
    previous = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  return {
    dom,
    host,
    root,
    async close() {
      await act(async () => root.unmount());
      // Radix FocusScope restores focus on a zero-delay timer after unmount.
      // Keep this window's CustomEvent installed until the restoration completes.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      dom.window.close();
      layout();
      Object.assign(globalThis, previous);
    },
  };
}
const card: Interaction = {
  id: 'approval',
  originStoreId: 'store',
  sessionId: 's',
  runId: 'r',
  executionId: 'tool',
  presentationSessionId: 's',
  ancestry: ['s'],
  attempt: 1,
  kind: 'approval',
  definitionId: 'shell.execute',
  definitionVersion: '1',
  inputDigest: 'original-input',
  policyRevision: 'p1',
  requiredRefs: [],
  request: null,
  answer: null,
  revision: '1',
  acceptedDecisionRevision: null,
  state: 'pending',
};

type ApprovalJson = NonNullable<Interaction['request']>;

test('checkpoint approval identifies a verified restore without changing the offered decision', async () => {
  const f = fixture();
  const definitionId = 'builtin.files/files.checkpoint.restore';
  const request = {
    definitionId,
    definitionVersion: '1',
    options: [{ optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } }],
    policy: {
      reason: 'owner_execution_confirmation',
      confirmation: { reason: 'explicit_file_restore' },
    },
  };
  const render = async (definitionVersion: string) =>
    act(async () =>
      f.root.render(
        <InteractionCard
          compactApproval
          interaction={{ ...card, definitionId, definitionVersion, request }}
          onAnswer={() => {}}
          renderApproval={(props) => <NativeApproval {...props} embedded />}
        />,
      ),
    );
  try {
    await render('1');
    expect(f.host.textContent).toContain('文件检查点恢复');
    expect(f.host.textContent).toContain('按已确认的文件预览还原内容或移除新增文件');
    expect(f.host.textContent).toContain('仅此次');
    await render('2');
    expect(f.host.textContent).not.toContain('文件检查点恢复');
  } finally {
    await f.close();
  }
});

test('the external file read label follows the exact frozen parent and child approval policies', async () => {
  const f = fixture();
  const path = '/finance-archive/guangzhou/签字底稿.md';
  const leaf = { effects: ['read', 'external'], mode: 'accept_edits', reason: 'approval_required' };
  const inner = {
    kind: 'parent_child_permission_intersection',
    policies: [
      { scope: 'parent', revision: 'p1', request: leaf },
      { scope: 'child', revision: 'p2', request: null },
    ],
  };
  const policy = {
    kind: 'parent_child_permission_intersection',
    policies: [
      { scope: 'parent', revision: 'child-intersection/p1', request: inner },
      { scope: 'child', revision: 'p2', request: null },
    ],
  };
  const request = {
    definitionId: 'files.read',
    definitionVersion: '5',
    input: { path },
    policy,
    options: [{ optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } }],
  } satisfies ApprovalJson;
  const read: Interaction = {
    ...card,
    definitionId: 'files.read',
    definitionVersion: '5',
    sessionId: 'child',
    ancestry: ['child', 's'],
    request,
  };
  const answers: unknown[] = [];
  const render = async (interaction: Interaction) =>
    act(async () =>
      f.root.render(
        <InteractionCard
          compactApproval
          interaction={interaction}
          onAnswer={(source, answer) => {
            answers.push({ id: source.id, answer });
          }}
          renderApproval={(props) => <NativeApproval {...props} embedded />}
        />,
      ),
    );
  const label = () =>
    f.host.querySelector('.approval-tool-label, .operation-consent .approval-heading strong')
      ?.textContent;
  const approve = () =>
    f.host.querySelector<HTMLButtonElement>('.approval-actions button.primary')!;

  try {
    await render(read);
    expect(label()).toBe('读取文件');
    expect(f.host.querySelector('.approval-command')?.textContent).toBe(path);
    expect(approve().textContent).toBe('允许一次');
    expect(f.host.querySelector('h3')?.textContent).toBe('允许 Kite 读取以下文件吗？');
    expect(approve().getAttribute('aria-description')).toBe('仅批准此次');
    expect(f.host.querySelector('button[aria-label="更多批准方式"]')).toBeNull();
    await act(async () => approve().click());
    expect(answers).toEqual([
      { id: read.id, answer: { kind: 'approval', decision: 'approve', optionId: 'once' } },
    ]);

    const unmatched: Interaction[] = [
      { ...read, definitionVersion: '4', request: { ...request, definitionVersion: '4' } },
      {
        ...read,
        request: { ...request, policy: { ...policy, kind: 'unrecognized_wrapper' } },
      },
      {
        ...read,
        request: {
          ...request,
          policy: { ...policy, policies: [{ ...policy.policies[0]!, scope: 'other' }] },
        },
      },
      {
        ...read,
        request: { ...request, input: { path, policy }, policy: { effects: ['read'] } },
      },
    ];
    for (const interaction of unmatched) {
      await render(interaction);
      expect(label()).toBe('files.read');
      expect(approve().textContent).toBe('仅此次');
    }
    await render({ ...read, request: { ...request, definitionId: 'files.write' } });
    expect(label()).toBe('files.read');
    expect(approve().disabled).toBe(true);
  } finally {
    await f.close();
  }
});

test('the original Approval form consumes the verified complete request and submits only the original card and offered grant', async () => {
  const deadline = Date.now() + 5000;
  const f = fixture(),
    answers: { id: string; answer: unknown }[] = [];
  const options: ApprovalJson[] = [
    { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
    {
      optionId: 'scope-example',
      kind: 'scope',
      ruleId: 'builtin.shell.command',
      contractId: 'builtin.shell.exact-command',
      scope: { commandDigest: 'sealed-original-command' },
      presentation: {
        label: '本 Session 相同命令',
        details: ['仅限此会话的完整相同命令、环境与执行范围'],
      },
    },
  ];
  const request = {
    definitionId: 'shell.execute',
    definitionVersion: '1',
    options,
    policy: {
      reason: '原人工原因',
      executionScope: { filesystem: 'workspace_write', network: 'internet' },
    },
    input: { command: 'printf "原命令 雪🙂"\r\n' },
  };
  const text = JSON.stringify(request),
    content = new TextEncoder().encode(text);
  const reference = {
    id: 'body',
    mediaType: 'application/json',
    size: String(content.length),
    scope: { kind: 'execution' as const, id: 'tool' },
  };
  const original = {
    ...card,
    request: {
      ...request,
      input: {},
      policy: { check: { kind: 'artifact', complete: true, reference } },
    },
  };
  const render = (interaction = original) =>
    f.root.render(
      <InteractionCard
        interaction={interaction}
        onReadAttachment={async () => ({
          reference: { ...reference, hash: createHash('sha256').update(content).digest('hex') },
          content,
        })}
        onAnswer={(current, answer) => {
          answers.push({ id: current.id, answer });
        }}
        renderApproval={(props) => <NativeApproval {...props} />}
      />,
    );
  try {
    await act(async () => render());
    const approve = (label = '仅此次') =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.textContent === label,
      )!;
    expect(approve().disabled).toBe(true);
    expect(f.host.querySelector('[aria-label="更多批准方式"]')).toBeNull();
    expect(f.host.querySelector('.approval-command')?.hasAttribute('tabindex')).toBe(false);
    await act(async () => approve().click());
    expect(answers).toEqual([]);
    await act(async () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent === '读取完整附件')!
        .click(),
    );
    while (!f.host.querySelector('[data-complete-attachment="verified"]')) {
      if (f.host.querySelector('[role="alert"]')) throw new Error('approval_attachment_unverified');
      if (Date.now() >= deadline) throw new Error('approval_attachment_dom_deadline');
      await act(async () => await Bun.sleep(5));
    }
    const command = f.host.querySelector<HTMLElement>('.approval-command')!;
    expect(command.textContent).toBe(request.input.command);
    await act(async () => command.focus());
    expect(f.dom.window.document.querySelector('.approval-command-tooltip code')?.textContent).toBe(
      request.input.command,
    );
    await act(async () => command.blur());
    expect(approve('允许一次').disabled).toBe(false);
    expect(approve('允许一次').getAttribute('aria-description')).toBe('仅批准此次');
    const menu = f.host.querySelector<HTMLButtonElement>('[aria-label="更多批准方式"]')!;
    await act(async () =>
      menu.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      ),
    );
    const same = f.dom.window.document.querySelectorAll<HTMLElement>('[role="menuitem"]')[1]!;
    expect(same.textContent).toBe('允许此命令后续联网');
    expect(same.getAttribute('aria-description')).toContain('当前会话');
    expect(same.querySelector('small')).toBeNull();
    expect(same.textContent).not.toContain('仅限此会话的完整相同命令、环境与执行范围');
    await act(async () => same.click());
    expect(answers).toEqual([
      {
        id: 'approval',
        answer: { kind: 'approval', decision: 'approve', optionId: 'scope-example' },
      },
    ]);
    await act(async () => render({ ...original, id: 'other-card', revision: '2' }));
    expect(approve().disabled).toBe(true);
    await act(async () => approve().click());
    expect(answers).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('original tool labels distinguish saved, accepted and automatic decisions without converting approval into tool success', async () => {
  const f = fixture();
  const human: NonNullable<Execution['authorization']>['human'] = {
    interactionId: 'original',
    state: 'answered',
    revision: '2',
    acceptedDecisionRevision: null,
    accepted: false,
    decision: 'approve',
    optionId: 'scope-example',
    optionKind: 'scope',
    presentation: { label: '本会话相同命令', details: ['原完整命令'] },
  };
  const render = async (
    authorization: NonNullable<Execution['authorization']>,
    status: Execution['status'] = 'failed',
  ) => {
    const model = desktopToolMessage(
      { definitionId: 'files.write', definitionVersion: '2', status, authorization },
      'original-tool',
      '原结果正文',
    );
    await act(async () => f.root.render(<NativeToolMessage message={model} />));
    return model;
  };
  const expectApproval = (label: string) => {
    const marker = f.host.querySelector('.tool-approval');
    expect(marker?.getAttribute('role')).toBe('img');
    expect(marker?.getAttribute('aria-label')).toBe(label);
    expect(f.host.textContent).not.toContain(label);
  };
  try {
    const saved = await render({ dispatched: false, human });
    expectApproval('审批答复已提交');
    expect(saved.status).toBe('failed');
    await render({
      dispatched: false,
      human: { ...human, accepted: true, acceptedDecisionRevision: '2' },
    });
    expect(
      f.host.querySelector('[role="img"][aria-label="已人工批准 · 本会话相同命令"]'),
    ).not.toBeNull();
    const denied = await render({ dispatched: false, human: { ...human, decision: 'deny' } });
    expectApproval('人工审批已拒绝');
    expect(denied.dispatchCommitted).toBe(false);
    expect(denied.status).toBe('failed');
    expect(f.host.textContent).not.toContain('成功');
    await render({ dispatched: false, human: { ...human, state: 'cancelled' } });
    expectApproval('审批已取消');
    await render({
      dispatched: true,
      check: {
        executionId: 'check',
        status: 'succeeded',
        decision: 'approve_once',
        reason: '原自动批准原因',
        requireApproval: false,
      },
    });
    expect(f.host.querySelector('[role="img"][aria-label="已自动批准"]')).not.toBeNull();
    await render({
      dispatched: false,
      check: {
        executionId: 'check',
        status: 'failed',
        decision: 'unavailable',
        reason: '原结果未知',
        requireApproval: false,
      },
    });
    expectApproval('自动审批结果未知');
    for (const decision of ['ask_user', 'unavailable'] as const) {
      const reason = `原转人工原因 ${decision} 雪🙂`;
      const awaiting = await render(
        {
          dispatched: false,
          human: {
            ...human,
            state: 'pending',
            decision: null,
            optionId: undefined,
            optionKind: undefined,
            presentation: undefined,
          },
          check: {
            executionId: 'check',
            status: decision === 'ask_user' ? 'succeeded' : 'failed',
            decision,
            reason,
            requireApproval: false,
          },
        },
        'planned',
      );
      expectApproval('等待人工审批');
      expect(awaiting.approval?.reason).toBe(reason);
      expect(f.host.textContent).not.toContain('已人工批准');
    }
    await render(
      {
        dispatched: false,
        check: {
          executionId: 'check',
          status: 'running',
          decision: 'unavailable',
          reason: 'check_not_succeeded',
          requireApproval: false,
        },
      },
      'planned',
    );
    expectApproval('正在自动审批');
    await render(
      {
        dispatched: false,
        check: {
          executionId: 'check',
          status: 'cancelled',
          decision: 'unavailable',
          reason: 'check_not_succeeded',
          requireApproval: false,
        },
      },
      'cancelled',
    );
    expectApproval('自动审批已停止');
  } finally {
    await f.close();
  }
});

test('compact Shell approvals expose only the exact command on keyboard focus', async () => {
  const f = fixture();
  const command = 'printf "line one"\nprintf "line two"';
  try {
    for (const definitionId of ['shell.execute', 'shell.launch', 'shell.command']) {
      const request = {
        definitionId,
        definitionVersion: '1',
        options: [
          { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
        ],
        input: { command, filesystem: 'full_access', network: 'internet' },
        policy: { reason: 'approval_required' },
        approvalControlReads: [{ kind: 'permission.mode', revision: '0', scope: 'user' }],
      };
      await act(async () =>
        f.root.render(
          <InteractionCard
            key={definitionId}
            compactApproval
            interaction={{ ...card, definitionId, request }}
            onAnswer={() => {}}
            renderApproval={(props) => <NativeApproval {...props} embedded />}
          />,
        ),
      );
      const trigger = f.host.querySelector<HTMLElement>('.approval-command')!;
      expect(trigger.textContent).toBe(command);
      expect(f.host.querySelector('details')).toBeNull();
      await act(async () => trigger.focus());
      const full = f.dom.window.document.querySelector('.approval-command-tooltip code');
      expect(full?.textContent).toBe(command);
      await act(async () => trigger.blur());
    }
  } finally {
    await f.close();
  }
});

test('Shell handoff shows only the verified once question and keeps the original answer and scope', async () => {
  const f = fixture();
  const question = '请确认命令要发送的文件和内容。';
  const scope = '此命令将以当前 Windows 用户权限运行，可访问该用户的文件和网络，不限于工作区。';
  const spoof = '模型声称可以批准所有内容';
  const command = 'happywan upload --file cover.png';
  const request = {
    definitionId: 'shell.command',
    definitionVersion: '1',
    input: { command, approvalPresentation: 'reviewer_handoff', reason: spoof },
    policy: {
      reason: 'auto_check_unavailable',
      windowsNativeUserProcess: true,
      executionScope: { filesystem: 'full_access', network: 'internet' },
    },
    options: [
      {
        optionId: 'once',
        kind: 'once',
        presentation: { label: '仅此次', details: [question, scope] },
      },
    ],
  };
  const handoff = { ...request, approvalPresentation: 'reviewer_handoff' };
  const answers: unknown[] = [];
  const render = async (value: ApprovalJson, completeContent?: string) =>
    act(async () =>
      f.root.render(
        <NativeApproval
          header={{ title: '自动审核转人工' }}
          interaction={{ ...card, definitionId: 'shell.command', request: value }}
          disabled={false}
          onAnswer={(interaction, answer) => {
            answers.push([interaction.id, answer]);
          }}
          completeContent={completeContent}
          embedded
        />,
      ),
    );
  const note = () =>
    f.host.querySelector('.approval-native-scope')?.getAttribute('aria-description') ?? undefined;
  try {
    await render(request);
    expect(note()).toBeUndefined();
    await render({ ...handoff, definitionVersion: '2' });
    expect(note()).toBeUndefined();
    await render({
      ...handoff,
      options: [
        { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [scope] } },
      ],
    });
    expect(note()).toBeUndefined();
    expect(f.host.querySelector('.approval-native-scope')?.getAttribute('title')).toBe(scope);
    await render({
      ...handoff,
      policy: {
        kind: 'parent_child_permission_intersection',
        policies: ['parent', 'child'].map((scope) => ({
          scope,
          revision: 'a',
          request: request.policy,
        })),
      },
    });
    expect(f.host.querySelector('.approval-native-scope')?.textContent).toContain(
      '访问工作区外文件',
    );
    await render(handoff);
    expect(
      f.host.querySelector('.approval-heading .approval-native-scope')?.getAttribute('title'),
    ).toContain(question);
    expect(note()).toBe(question);
    expect(f.host.textContent).not.toContain(spoof);
    expect(f.host.querySelector('.approval-native-scope')?.getAttribute('title')).toContain(scope);
    expect(f.host.querySelector('.approval-command')?.textContent).toBe(command);
    const attachment = {
      ...handoff,
      input: {},
      policy: {
        check: {
          kind: 'artifact',
          complete: true,
          reference: {
            id: 'body',
            mediaType: 'application/json',
            size: '123',
            scope: { kind: 'execution', id: card.executionId },
          },
        },
      },
    };
    await render(attachment);
    expect(note()).toBeUndefined();
    await render(attachment, JSON.stringify(request));
    expect(note()).toBe(question);
    const button = f.host.querySelector<HTMLButtonElement>('.approval-confirm > button')!;
    await act(async () => button.click());
    expect(answers).toEqual([
      [card.id, { kind: 'approval', decision: 'approve', optionId: 'once' }],
    ]);
  } finally {
    await f.close();
  }
});

test('native Windows user-process scope is visible before deciding and cannot be spoofed by input', async () => {
  const f = fixture();
  try {
    for (const native of [false, true]) {
      const request = {
        definitionId: 'shell.command',
        definitionVersion: '1',
        input: { command: 'printf ok', windowsNativeUserProcess: true },
        policy: {
          reason: 'approval_required',
          ...(native
            ? {
                windowsNativeUserProcess: true,
                executionScope: { filesystem: 'full_access', network: 'internet' },
              }
            : {}),
        },
        options: [
          { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
        ],
      };
      await act(async () =>
        f.root.render(
          <NativeApproval
            interaction={{ ...card, definitionId: 'shell.command', request }}
            disabled={false}
            onAnswer={() => {}}
            embedded
          />,
        ),
      );
      expect(!!f.host.querySelector('.approval-native-scope')).toBe(native);
      if (native)
        expect(f.host.querySelector('.approval-native-scope')!.textContent).toContain(
          '访问工作区外文件',
        );
      expect(f.host.querySelector('.approval-command')?.textContent).toBe('printf ok');
    }
  } finally {
    await f.close();
  }
});

test('a verified macOS graphical approval shows the application and purpose above an empty request row', async () => {
  const f = fixture();
  const command = 'bun run render-fixture.ts --electron';
  const purpose = '运行会话渲染性能测试';
  const longName = 'Electron '.repeat(12).trim();
  const answers: unknown[] = [];
  const leaf = {
    reason: 'approval_required',
    macosGuiShell: true,
    executionScope: { filesystem: 'full_access', network: 'internet' },
  };
  const policy = {
    kind: 'parent_child_permission_intersection',
    policies: [
      { scope: 'parent', revision: 'p1', request: leaf },
      { scope: 'child', revision: 'p2', request: leaf },
    ],
  };
  try {
    for (const [gui, verified, name] of [
      ['Electron', true, 'Electron'],
      [longName, true, longName],
      [true, true, undefined],
      ['Electron', false, undefined],
    ] as const) {
      const request = {
        definitionId: 'shell.command',
        definitionVersion: '1',
        input: { command, gui },
        policy: verified ? policy : { reason: 'approval_required' },
        options: [
          { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
        ],
      } satisfies ApprovalJson;
      await act(async () =>
        f.root.render(
          <NativeApproval
            interaction={{ ...card, definitionId: 'shell.command', request }}
            disabled={false}
            onAnswer={(_, answer) => {
              answers.push(answer);
            }}
            embedded
            header={{}}
            applicationPurpose={purpose}
          />,
        ),
      );
      const application = f.host.querySelector<HTMLElement>(
        '.approval-heading .approval-application',
      );
      expect(application?.querySelector('.approval-application-action')?.textContent).toBe(
        verified ? (name ? '请求操作' : '图形执行') : undefined,
      );
      expect(application?.querySelector('bdi')?.textContent).toBe(name);
      expect(application?.querySelector('.approval-application-purpose')?.textContent).toBe(
        verified ? purpose : undefined,
      );
      expect(f.host.querySelector('.approval-native-scope')).toBeNull();
      expect(f.host.textContent).not.toContain('查看命令');
      const commandLine = f.host.querySelector<HTMLElement>('.approval-command');
      if (verified) {
        expect(commandLine).toBeNull();
        expect(f.host.textContent).not.toContain(command);
        expect(f.host.querySelector('.approval-tool-line[aria-hidden="true"]')?.textContent).toBe(
          '',
        );
        expect(f.host.querySelector('[data-slot="tooltip-trigger"]')).toBeNull();
        expect(application?.hasAttribute('tabindex')).toBe(false);
      } else {
        expect(commandLine?.textContent).toBe(command);
        await act(async () => commandLine!.focus());
        const tooltip = f.dom.window.document.querySelector('.approval-command-tooltip');
        expect(tooltip?.querySelector('code')?.textContent).toBe(command);
        await act(async () => commandLine!.blur());
      }
      const approve = f.host.querySelector<HTMLButtonElement>('.approval-actions .primary')!;
      expect(approve.textContent).toBe(
        name ? `允许操控 ${name}` : verified ? '仅此次允许图形执行' : '仅此次',
      );
      expect(f.host.querySelector('[aria-label="更多批准方式"]')).toBeNull();
      if (gui === 'Electron' && verified) await act(async () => approve.click());
    }
    expect(answers).toEqual([{ kind: 'approval', decision: 'approve', optionId: 'once' }]);
  } finally {
    await f.close();
  }
});

test('a verified app scope submits the session option, independently of once', async () => {
  const f = fixture();
  const answers: unknown[] = [];
  try {
    const request: ApprovalJson = {
      definitionId: 'shell.command',
      definitionVersion: '1',
      input: { command: '"$KITE_AGENT_DESKTOP" status --app Calculator', gui: 'Calculator' },
      policy: {
        reason: 'approval_required',
        macosGuiShell: true,
        executionScope: { filesystem: 'full_access', network: 'internet' },
      },
      options: [
        { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
        {
          optionId: 'scope-calculator',
          kind: 'scope',
          ruleId: 'builtin.shell.application',
          contractId: 'builtin.shell.desktop-application',
          scope: { app: 'Calculator', identity: 'a'.repeat(64) },
          presentation: {
            label: '本会话内允许操控 Calculator',
            details: ['核准输入、保存及关闭新文稿。'],
          },
        },
      ],
    };
    await act(async () =>
      f.root.render(
        <NativeApproval
          interaction={{ ...card, definitionId: 'shell.command', request }}
          disabled={false}
          onAnswer={(_, answer) => {
            answers.push(answer);
          }}
        />,
      ),
    );
    expect(f.host.querySelector('.approval-once-label')?.textContent).toBe('仅此次');
    const button = f.host.querySelector<HTMLButtonElement>('.approval-reuse')!;
    expect(button.textContent).toBe('本会话内允许');
    expect(button.title).toContain('Calculator');
    expect(button.title).toContain('核准输入、保存及关闭新文稿。');
    expect(f.host.querySelector('.approval-application-scope')?.textContent).toBe(button.title);
    await act(async () => button.click());
    expect(answers).toEqual([
      { kind: 'approval', decision: 'approve', optionId: 'scope-calculator' },
    ]);
  } finally {
    await f.close();
  }
});

test('one file batch card shows icon, filename and counts per edit with one approval and keeps its action label after splitting', async () => {
  const f = fixture();
  const answers: unknown[] = [];
  const input = { path: '/work/config.ts', find: 'before 1', replace: 'after 1' };
  const request = {
    definitionId: 'files.edit',
    definitionVersion: '2',
    input,
    fileEditBatch: {
      kind: 'file_edit_batch@1',
      digest: 'a'.repeat(64),
      counts: { added: 12, removed: 4 },
      members: [
        { ...input, callId: 'one', replaceAll: false, counts: { added: 7, removed: 2 } },
        {
          ...input,
          callId: 'two',
          find: 'before 2',
          replace: 'after 2',
          replaceAll: true,
          counts: { added: 5, removed: 2 },
        },
      ],
    },
    options: [{ optionId: 'once', kind: 'once', presentation: { label: '允许编辑', details: [] } }],
  };
  const render = (data: typeof request) =>
    f.root.render(
      <NativeApproval
        interaction={{ ...card, definitionId: 'files.edit', definitionVersion: '2', request: data }}
        disabled={false}
        onAnswer={(_, answer) => {
          answers.push(answer);
        }}
      />,
    );
  try {
    await act(async () => render(request));
    expect(f.host.querySelector('details, pre')).toBeNull();
    expect(f.host.querySelector('.approval-tool-label')).toBeNull();
    const rows = () => [...f.host.querySelectorAll('.approval-edit-list li')];
    expect(rows().map((row) => row.querySelector('.approval-command')?.textContent)).toEqual([
      'config.ts',
      'config.ts',
    ]);
    expect(rows().every((row) => row.querySelector('svg.approval-edit-icon'))).toBe(true);
    expect(
      rows().map((row) => row.querySelector('.approval-edit-line-counts')?.textContent),
    ).toEqual(['+7−2', '+5−2']);
    expect(rows()[0]?.querySelector('.approval-edit-count-description')?.textContent).toBe(
      '新增 7 行，删除 2 行',
    );
    expect(f.host.textContent).not.toMatch(/修改 [12]|\+12|新增 12 行/);
    expect(f.host.textContent).not.toContain(input.find);
    expect(f.host.querySelector('[aria-label="更多批准方式"]')).toBeNull();
    const approve = () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.className.includes('primary'),
      )!;
    expect(approve().disabled).toBe(false);
    expect(approve().textContent).toBe('允许一次');
    expect(f.host.querySelector('h3')?.textContent).toBe('允许 Kite 编辑以下文件吗？');
    await act(async () => approve().click());
    expect(answers).toEqual([{ kind: 'approval', decision: 'approve', optionId: 'once' }]);
    await act(async () =>
      render({
        ...request,
        fileEditBatch: {
          ...request.fileEditBatch,
          members: request.fileEditBatch.members.map((member) =>
            member.callId === 'one' ? { ...member, counts: { added: -3, removed: 2 } } : member,
          ),
        },
      }),
    );
    expect(rows()[0]?.querySelector('.approval-edit-line-counts')).toBeNull();
    expect(rows()[1]?.querySelector('.approval-edit-line-counts')?.textContent).toBe('+5−2');
    expect(f.host.querySelectorAll('.approval-edit-list li')).toHaveLength(2);
    expect(approve().disabled).toBe(false);
    await act(async () => render({ ...request, input: { ...input, find: 'changed' } }));
    expect(f.host.querySelector('details')).toBeNull();
    expect(approve().disabled).toBe(true);

    // The ordinary request may retain the generic wire label. Its verified
    // external edit effect has the same visible action name, with its own ID.
    const { fileEditBatch: _retired, ...independent } = request;
    await act(async () =>
      f.root.render(
        <NativeApproval
          interaction={{
            ...card,
            id: 'after-mode-switch',
            definitionId: independent.definitionId,
            definitionVersion: independent.definitionVersion,
            request: {
              ...independent,
              policy: { effects: ['external'] },
              options: [
                {
                  optionId: 'independent-once',
                  kind: 'once',
                  presentation: { label: '仅此次', details: [] },
                },
              ],
            },
          }}
          disabled={false}
          onAnswer={(interaction, answer) => {
            answers.push({ id: interaction.id, answer });
          }}
        />,
      ),
    );
    expect(rows()).toHaveLength(0);
    const target = f.host.querySelector<HTMLElement>('.approval-command')!;
    await act(async () => target.focus());
    expect(f.dom.window.document.querySelector('.approval-command-tooltip code')?.textContent).toBe(
      input.path,
    );
    await act(async () => target.blur());
    expect(approve().textContent).toBe('允许一次');
    await act(async () => approve().click());
    expect(answers.at(-1)).toEqual({
      id: 'after-mode-switch',
      answer: { kind: 'approval', decision: 'approve', optionId: 'independent-once' },
    });
  } finally {
    await f.close();
  }
});

test('ordinary approval copy reflects frozen scope and preserves original once and reusable option IDs', async () => {
  const f = fixture();
  const once = {
    optionId: 'once',
    kind: 'once',
    presentation: { label: '仅此次', details: [] },
  };
  const fileScope = {
    optionId: 'original-file-binding',
    kind: 'scope',
    ruleId: 'builtin.files.location',
    contractId: 'builtin.files.exact-location',
    scope: { path: 'owned.txt' },
    presentation: { label: '本会话内对此文件编辑和写入', details: ['File scope internals'] },
  };
  const shellScope = {
    optionId: 'original-shell-binding',
    kind: 'scope',
    ruleId: 'builtin.shell.command',
    contractId: 'builtin.shell.exact-command',
    scope: { commandDigest: 'sealed-command' },
    presentation: { label: '本会话内相同命令', details: ['Shell scope internals'] },
  };
  const sessionScope = {
    ...shellScope,
    optionId: 'original-session-binding',
    contractId: 'builtin.shell.session-command',
    presentation: { label: '会话授权', details: ['Session scope internals'] },
  };
  const webScope = {
    optionId: 'original-web-binding',
    kind: 'scope',
    ruleId: 'builtin.web.origin',
    contractId: 'builtin.web.exact-origin',
    scope: { origin: 'https://example.com:8443' },
    presentation: { label: '原站点范围', details: ['Origin scope internals'] },
  };
  const unrelatedScope = {
    ...shellScope,
    optionId: 'unrelated-original-id',
    ruleId: 'some.other.rule',
    contractId: 'some.other.contract',
    presentation: { label: '原范围文案', details: ['原范围详细说明'] },
  };
  const windows = {
    windowsNativeUserProcess: true,
    executionScope: { filesystem: 'full_access', network: 'internet' },
  };
  const external = { effects: ['external'] };
  const shellPolicy = (filesystem: string, network: string) => ({
    executionScope: { filesystem, network },
  });
  const testCases: {
    definitionId?: string;
    definitionVersion?: string;
    policy: ApprovalJson;
    scope?: Record<string, ApprovalJson> & { optionId: string };
    onceLabel: string;
    scopeLabel?: string;
    native?: boolean;
  }[] = [
    {
      definitionId: 'files.write',
      definitionVersion: '3',
      policy: { policies: [external] },
      scope: fileScope,
      onceLabel: '允许编辑',
      scopeLabel: '允许后续编辑',
    },
    {
      definitionId: 'files.edit',
      definitionVersion: '2',
      policy: { kind: 'approval_after_check_timeout', originalRequest: external },
      onceLabel: '允许编辑',
    },
    {
      definitionId: 'files.read',
      definitionVersion: '5',
      policy: external,
      onceLabel: '允许读取',
    },
    {
      policy: shellPolicy('full_access', 'none'),
      scope: shellScope,
      onceLabel: '允许写入工作区外',
      scopeLabel: '允许后续运行此命令',
    },
    {
      policy: { policies: [shellPolicy('full_access', 'internet')] },
      scope: shellScope,
      onceLabel: '允许联网及工作区外写入',
      scopeLabel: '允许后续运行此命令',
    },
    {
      definitionId: 'shell.command',
      policy: windows,
      scope: sessionScope,
      onceLabel: '仅此次',
      scopeLabel: '本会话内允许',
      native: true,
    },
    {
      policy: shellPolicy('workspace_write', 'internet'),
      scope: sessionScope,
      onceLabel: '仅此次',
      scopeLabel: '本会话内允许',
    },
    {
      // A restricted PowerShell approval that offers only "once" must not get a
      // reusable grant just because its host policy allows this call to go online.
      policy: shellPolicy('workspace_write', 'internet'),
      onceLabel: '允许联网',
    },
    {
      policy: shellPolicy('workspace_write', 'none'),
      onceLabel: '允许运行',
    },
    {
      policy: {
        policies: [shellPolicy('full_access', 'none'), shellPolicy('workspace_write', 'internet')],
      },
      onceLabel: '批准（范围未确认）',
    },
    {
      policy: { kind: 'approval_after_check_timeout', originalRequest: windows },
      onceLabel: '仅此次',
      native: true,
    },
    {
      definitionId: 'web_fetch',
      policy: { policies: [{ effects: ['network', 'unknown'] }] },
      scope: webScope,
      onceLabel: '允许联网',
      scopeLabel: '允许后续访问此站点',
    },
    {
      definitionId: 'web_fetch',
      policy: { effects: ['network', 'unknown'] },
      onceLabel: '允许联网',
    },
    {
      definitionId: 'web_fetch',
      policy: { reason: 'legacy unknown scope' },
      onceLabel: '仅此次',
    },
    {
      definitionId: 'git.worktree',
      policy: { ...external, ...shellPolicy('full_access', 'internet') },
      scope: unrelatedScope,
      onceLabel: '仅此次',
      scopeLabel: '原范围文案原范围详细说明',
    },
  ];
  const answerLog: unknown[] = [];
  try {
    for (const [index, current] of testCases.entries()) {
      const definitionId = current.definitionId ?? 'shell.execute';
      const definitionVersion = current.definitionVersion ?? '1';
      const interaction = {
        ...card,
        definitionId,
        definitionVersion,
        request: {
          definitionId,
          definitionVersion,
          input: {
            ...(definitionId === 'web_fetch'
              ? { urls: ['https://example.com:8443/first', 'https://example.com:8443/second'] }
              : { path: '/owned/isolated/owned.txt' }),
            command: 'printf app-fixture',
            filesystem: 'full_access',
            network: 'internet',
            windowsNativeUserProcess: true,
          },
          policy: current.policy,
          options: current.scope ? [once, current.scope] : [once],
        },
      };
      const render = () =>
        f.root.render(
          <InteractionCard
            key={index}
            compactApproval
            interaction={interaction}
            onAnswer={(source, answer) => {
              expect(source).toBe(interaction);
              answerLog.push(answer);
            }}
            renderApproval={(props) => <NativeApproval {...props} embedded />}
          />,
        );
      await act(async () => render());
      expect(!!f.host.querySelector('.approval-native-scope')).toBe(
        !!current.native || current.scope === sessionScope,
      );
      if (definitionId === 'files.write')
        expect(f.host.querySelector('h3')?.textContent).toBe('允许 Kite 写入以下文件吗？');
      if (definitionId.startsWith('files.'))
        expect(f.host.querySelector('.approval-command')?.textContent).toBe(
          '/owned/isolated/owned.txt',
        );
      if (definitionId === 'web_fetch')
        expect(f.host.querySelector('.approval-command')?.textContent).toBe(
          current.onceLabel === '允许联网'
            ? 'https://example.com:8443/first · https://example.com:8443/second'
            : 'legacy unknown scope',
        );
      const approve = [...f.host.querySelectorAll('button')].find(
        (button) =>
          button.textContent ===
          (definitionId.startsWith('files.') ||
          definitionId.startsWith('shell.') ||
          (definitionId === 'web_fetch' && current.onceLabel === '允许联网')
            ? '允许一次'
            : current.onceLabel),
      )!;
      expect(approve.disabled).toBe(false);
      await act(async () => approve.click());
      expect(answerLog.at(-1)).toEqual({
        kind: 'approval',
        decision: 'approve',
        optionId: 'once',
      });
      await act(async () => render());
      const menu = f.host.querySelector<HTMLButtonElement>('[aria-label="更多批准方式"]');

      expect(!!menu).toBe(!!current.scope);
      if (!menu) continue;
      await act(async () =>
        menu.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
        ),
      );
      const items = f.dom.window.document.querySelectorAll<HTMLElement>('[role="menuitem"]');
      const hasOnceItem =
        definitionId.startsWith('files.') ||
        definitionId.startsWith('shell.') ||
        definitionId === 'web_fetch';
      expect(items.length).toBe(hasOnceItem ? 2 : 1);
      if (hasOnceItem) expect(items[0]?.textContent).toBe('允许一次');
      const item = items[hasOnceItem ? 1 : 0]!;
      expect(item.textContent).toBe(current.scopeLabel!);
      if (current.scope !== unrelatedScope) {
        expect(item.querySelector('small')).toBeNull();
        expect(item.getAttribute('aria-description')).toContain(
          current.scope === sessionScope ? '仅限本会话' : '仅限当前会话',
        );
      } else {
        expect(item.querySelector('small')?.textContent).toBe('原范围详细说明');
      }
      if (current.scope === webScope) {
        expect(item.getAttribute('title')).toBe('https://example.com:8443');
        expect(item.getAttribute('aria-description')).toBe(
          '仅限当前会话访问 https://example.com:8443。',
        );
      }
      await act(async () => item.click());
      expect(answerLog.at(-1)).toEqual({
        kind: 'approval',
        decision: 'approve',
        optionId: current.scope?.optionId,
      });
    }
  } finally {
    await f.close();
  }
});

test('Windows Shell displays the frozen prefix in the approval menu with its verified scope', async () => {
  const f = fixture();
  const original: Interaction = {
    ...card,
    definitionId: 'shell.command',
    request: {
      definitionId: 'shell.command',
      definitionVersion: '1',
      input: { command: 'assetctl upload cover.png', prefix: ['spoofed', 'prefix'] },
      policy: {
        windowsNativeUserProcess: true,
        executionScope: { filesystem: 'full_access', network: 'internet' },
      },
      options: [
        { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
        {
          kind: 'scope',
          optionId: 'this-session',
          ruleId: 'builtin.shell.command',
          contractId: 'builtin.shell.session-command',
          scope: { commandDigest: 'c'.repeat(64) },
          presentation: { label: 'Session', details: [] },
        },
        {
          kind: 'scope',
          optionId: 'shared-prefix',
          ruleId: 'builtin.shell.command',
          contractId: 'builtin.shell.persistent-prefix',
          scope: { prefix: ['assetctl', 'upload'], environmentDigest: 'd'.repeat(64) },
          presentation: { label: 'Persistent', details: [] },
        },
      ],
    },
  };
  const answers: unknown[] = [];
  try {
    await act(async () =>
      f.root.render(
        <NativeApproval
          interaction={original}
          disabled={false}
          onAnswer={(_, answer) => {
            answers.push(answer);
          }}
        />,
      ),
    );
    expect(f.host.querySelector('.approval-native-scope')?.textContent).toContain(
      '访问工作区外文件',
    );
    expect(f.host.querySelector('.approval-once-label')?.textContent).toBe('允许一次');
    const trigger = f.host.querySelector<HTMLButtonElement>('[aria-label="更多批准方式"]')!;
    await act(async () =>
      trigger.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      ),
    );
    const similar = [
      ...f.dom.window.document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((el) => el.textContent === '允许类似命令')!;
    expect(similar.textContent).toBe('允许类似命令');
    expect(similar.title).toContain('assetctl upload');
    expect(similar.title).not.toContain('spoofed');
    expect(similar.title).toContain('当前工作区的所有会话');
    expect(f.host.querySelector('.approval-scope-hint')).toBeNull();
    expect(similar.getAttribute('aria-description')).toBe(similar.title);
    expect(
      [...f.host.querySelectorAll('.approval-actions button')].map((button) => button.textContent),
    ).toEqual(['拒绝', '允许一次', '']);
    expect(answers).toEqual([]);
    await act(async () => similar.click());
    expect(answers).toEqual([{ kind: 'approval', decision: 'approve', optionId: 'shared-prefix' }]);
  } finally {
    await f.close();
  }
});

const displayOnlyOnce = {
  optionId: 'original-once-id',
  kind: 'once',
  presentation: { label: '仅此次', details: [] },
};

test('worktree cards distinguish creation from deletion using the original verified action', async () => {
  const f = fixture();
  const base = { ...card, definitionId: 'git.worktree', definitionVersion: '1' };
  const path = '/owned/a-long-workspace-path/for-the-same-worktree';
  const answers: { source: Interaction; answer: unknown }[] = [];
  const requestFor = (input: ApprovalJson) =>
    ({
      definitionId: base.definitionId,
      definitionVersion: base.definitionVersion,
      input,
      policy: { reason: 'approval_required' },
      options: [displayOnlyOnce],
    }) satisfies ApprovalJson;
  const render = async (request: ApprovalJson, phase?: 'loading') => {
    const interaction = { ...base, request };
    await act(async () =>
      f.root.render(
        <NativeApproval
          interaction={interaction}
          disabled={false}
          attachment={phase ? { phase } : undefined}
          onAnswer={(source, answer) => {
            answers.push({ source, answer });
          }}
          embedded
        />,
      ),
    );
    return interaction;
  };
  const approve = (label: string) =>
    [...f.host.querySelectorAll('button')].find((button) => button.textContent === label);
  const label = () =>
    f.host.querySelector('.approval-tool-label, .operation-consent .approval-heading strong')
      ?.textContent;
  const summary = () => f.host.querySelector('.approval-command')?.textContent;
  try {
    for (const [action, title, button] of [
      ['create', '创建 Git 工作树', '允许一次'],
      ['remove', '移除 Git 工作树', '允许一次'],
    ] as const) {
      const interaction = await render(requestFor({ action, path }));
      expect(label()).toBe(title);
      expect(summary()).toBe(path);
      expect(f.host.textContent).not.toContain('git.worktree');
      expect(approve(button)?.getAttribute('aria-description')).toBe('仅批准此次');
      await act(async () => approve(button)!.click());
      expect(answers.at(-1)).toEqual({
        source: interaction,
        answer: { kind: 'approval', decision: 'approve', optionId: 'original-once-id' },
      });
    }
    await render(requestFor({ action: 'create' }));
    expect(label()).toBe('创建 Git 工作树');
    expect(summary()).toBe('默认位置');

    await render(requestFor({ action: 'exit' }));
    expect(f.host.querySelector('h3')?.textContent).toBe('允许 Kite 退出当前 Git 工作树吗？');
    expect(summary()).toContain('保留工作树');
    await render(requestFor({ action: 'exit', path }));
    expect(label()).toBe('Git 工作树');
    expect(approve('允许移除')).toBeUndefined();

    const mismatched = {
      ...requestFor({ action: 'remove', path }),
      definitionVersion: '99',
    };
    await render(mismatched);
    expect(label()).toBe('Git 工作树');
    expect(summary()).toBe('完整审批内容尚不可用');
    expect(f.host.textContent).not.toContain(path);
    expect(approve('仅此次')?.disabled).toBe(true);

    await render(
      {
        ...requestFor({ action: 'remove', path }),
        policy: {
          check: {
            kind: 'artifact',
            complete: true,
            reference: {
              id: 'body',
              mediaType: 'application/json',
              size: '256',
              scope: { kind: 'execution', id: 'tool' },
            },
          },
        },
      },
      'loading',
    );
    expect(label()).toBe('Git 工作树');
    expect(summary()).toBe('正在核对完整审批内容…');
    expect(f.host.textContent).not.toContain(path);
    expect(approve('仅此次')?.disabled).toBe(true);
    expect(answers).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('image generation approval shows the description and possible cost, and binds the original option', async () => {
  const f = fixture();
  const request = {
    definitionId: 'image.generate',
    definitionVersion: '1',
    input: { prompt: 'A blue kite\nabove a lake' },
    policy: { reason: 'approval_required', effects: ['network', 'external'] },
    options: [displayOnlyOnce],
  } satisfies ApprovalJson;
  const interaction = {
    ...card,
    definitionId: request.definitionId,
    definitionVersion: '1',
    request,
  };
  const answers: unknown[] = [];
  try {
    await act(async () =>
      f.root.render(
        <NativeApproval
          interaction={interaction}
          disabled={false}
          embedded
          onAnswer={(source, answer) => {
            answers.push({ source, answer });
          }}
        />,
      ),
    );
    expect(f.host.querySelector('.approval-tool-label')?.textContent).toBe('生成图片');
    expect(f.host.querySelector('.approval-command')?.textContent).toBe('A blue kite above a lake');
    expect(f.host.textContent).toContain('可能消耗生图额度或产生费用');
    const approve = [...f.host.querySelectorAll('button')].find(
      (b) => b.textContent === '允许生成',
    )!;
    await act(async () => approve.click());
    expect(answers).toEqual([
      {
        source: interaction,
        answer: { kind: 'approval', decision: 'approve', optionId: 'original-once-id' },
      },
    ]);
  } finally {
    await f.close();
  }
});
test('ordinary search approval shows only the original bounded query and answers the original option', async () => {
  const f = fixture();
  const policy = { reason: 'approval_required', effects: ['network'] };
  const base = { ...card, definitionId: 'web.search', definitionVersion: '1' };
  const render = async (query: string, extra?: object, version = '1') => {
    const request = {
      definitionId: base.definitionId,
      definitionVersion: version,
      input: { query, ...extra },
      policy,
      options: [displayOnlyOnce],
    } satisfies ApprovalJson;
    const interaction = { ...base, request };
    const answers: { source: Interaction; answer: unknown }[] = [];
    await act(async () =>
      f.root.render(
        <NativeApproval
          interaction={interaction}
          disabled={false}
          onAnswer={(source, answer) => {
            answers.push({ source, answer });
          }}
          embedded
        />,
      ),
    );
    return { interaction, answers };
  };
  const contents = () => f.host.querySelector('.approval-command')!;
  const find = (text: string) =>
    [...f.host.querySelectorAll('button')].find((button) => button.textContent === text);
  try {
    const { interaction, answers } = await render('  社区图书馆\n开放时间\u202e   <b>示例</b>  ');
    const expected = '社区图书馆 开放时间 <b>示例</b>';
    expect(f.host.querySelector('.approval-heading strong')?.textContent).toBe('网页搜索');
    expect(f.host.querySelector('h3')?.textContent).toBe('允许 Kite 搜索以下内容吗？');
    expect(contents().textContent).toBe(expected);
    expect(contents().querySelector('b')).toBeNull();
    expect(f.host.textContent).not.toMatch(/web\.search|approval_required|允许联网/);
    expect(f.host.querySelector('[aria-label="更多批准方式"]')).toBeNull();
    const approve = find('允许一次')!;
    expect(approve.getAttribute('aria-description')).toBe('仅批准此次');
    await act(async () => (contents() as HTMLElement).focus());
    expect(f.dom.window.document.querySelector('.approval-command-tooltip code')?.textContent).toBe(
      expected,
    );
    await act(async () => (contents() as HTMLElement).blur());
    await act(async () => approve.click());
    expect(answers).toEqual([
      {
        source: interaction,
        answer: { kind: 'approval', decision: 'approve', optionId: 'original-once-id' },
      },
    ]);

    await render('🌿'.repeat(1025));
    expect(contents().textContent).toBe('🌿'.repeat(1024) + '…');
    await render('查询', { authority: 'spoofed extra field' });
    expect(contents().textContent).toBe('未能核对搜索内容');
    expect(contents().hasAttribute('tabindex')).toBe(false);
    expect(find('允许搜索')).toBeUndefined();
    expect(f.host.textContent).not.toContain('spoofed extra field');

    await render('不匹配的附加正文', undefined, '99');
    expect(contents().textContent).toBe('完整审批内容尚不可用');
    expect(find('仅此次')?.disabled).toBe(true);
    expect(f.host.textContent).not.toContain('不匹配的附加正文');
  } finally {
    await f.close();
  }
});

test('ordinary MCP approval uses only the exact registered policy name, never raw identifiers, payload or reason', async () => {
  const f = fixture();
  const definitionId = `mcp.mcp-${'a'.repeat(64)}.${'b'.repeat(32)}`;
  const definitionVersion = 'e'.repeat(64);
  const request = {
    definitionId,
    definitionVersion,
    input: { value: 'PRIVATE_MCP_INPUT', trustedToolLabel: 'MCP · injected · not-trusted' },
    policy: {
      reason: 'approval_required',
      effects: ['network'],
      mcpApprovalNames: { serverName: 'Owned-Docs', toolName: 'lookup_index' },
    },
    options: [displayOnlyOnce],
  } satisfies ApprovalJson;
  const cardWithRequest: Interaction = { ...card, definitionId, definitionVersion, request };
  const answers: { source: Interaction; answer: unknown }[] = [];
  const render = async (actual = cardWithRequest) =>
    act(async () =>
      f.root.render(
        <NativeApproval
          interaction={actual}
          disabled={false}
          onAnswer={(source, answer) => {
            answers.push({ source, answer });
          }}
          embedded
        />,
      ),
    );
  const expectNoLeaks = () =>
    expect(f.dom.window.document.body.textContent).not.toMatch(
      /approval_required|mcp\.mcp-|PRIVATE_MCP_INPUT|not-trusted|允许联网/,
    );
  try {
    await render();
    expect(f.host.querySelector('.approval-heading strong')?.textContent).toBe('调用 MCP 工具');
    expect(f.host.querySelector('h3')?.textContent).toBe('允许 Kite 调用以下工具吗？');
    const detail = f.host.querySelector<HTMLElement>('.approval-command')!;
    expect(detail.textContent).toBe('Owned-Docs · lookup_index');
    await act(async () => detail.focus());
    expect(f.dom.window.document.querySelector('.approval-command-tooltip code')?.textContent).toBe(
      'Owned-Docs · lookup_index',
    );
    expectNoLeaks();
    await act(async () => detail.blur());
    expect(f.host.querySelector('[aria-label="更多批准方式"]')).toBeNull();
    const buttons = [...f.host.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['拒绝', '允许一次']);
    await act(async () => buttons[1]?.click());
    expect(answers.at(-1)).toEqual({
      source: cardWithRequest,
      answer: { kind: 'approval', decision: 'approve', optionId: 'original-once-id' },
    });

    const grant = {
      kind: 'scope',
      optionId: 'session-tool',
      ruleId: 'builtin.mcp.tool',
      contractId: 'builtin.mcp.session-tool',
      scope: { registration: 'a'.repeat(64), boundary: 'b'.repeat(64) },
      bindings: [{ kind: 'tool', definitionId, definitionVersion }],
      presentation: { label: 'host', details: [] },
    };
    const granted = {
      ...cardWithRequest,
      request: { ...request, options: [displayOnlyOnce, grant] },
    };
    await render(granted);
    const trigger = f.host.querySelector<HTMLButtonElement>('[aria-label="更多批准方式"]')!;
    await act(async () =>
      trigger.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      ),
    );
    const items = f.dom.window.document.querySelectorAll<HTMLElement>('[role="menuitem"]');
    expect(items[0]?.textContent).toBe('允许一次');
    expect(items[1]?.textContent).toBe('会话内允许此工具');
    expect(items[1]?.title).toContain('参数可能变化');
    expectNoLeaks();
    await act(async () => items[1]!.click());
    expect(answers.at(-1)?.answer).toEqual({
      kind: 'approval',
      decision: 'approve',
      optionId: 'session-tool',
    });
    await render({
      ...granted,
      request: { ...request, options: [displayOnlyOnce, { ...grant, bindings: [] }] },
    });
    expect(f.host.querySelector('[aria-label="更多批准方式"]')).toBeNull();
    await render({
      ...cardWithRequest,
      request: { ...request, policy: { reason: 'approval_required', effects: ['network'] } },
    });
    expect(f.host.querySelector('.approval-command')?.textContent).toBe('工具不可用');
    expect([...f.host.querySelectorAll('button')].some((b) => b.textContent === '允许调用')).toBe(
      false,
    );
    expectNoLeaks();
    await render({
      ...cardWithRequest,
      definitionId: 'mcp.sources.list',
      request: { ...request, definitionId: 'mcp.sources.list' },
    });
    expect(f.host.querySelector('.approval-tool-label')?.textContent).toBe('查看 MCP 服务');
    expect(f.host.textContent).not.toMatch(/mcp\.sources\.list|lookup_index|允许调用/);
    expect(f.host.querySelector('.approval-command')?.hasAttribute('tabindex')).toBe(false);
  } finally {
    await f.close();
  }
});

test('MCP approval uses the same concrete action name as original tool-message receipts, without changing approval binding', async () => {
  const f = fixture();
  const cases = [
    'mcp.connect',
    'mcp.source.connection',
    'mcp.reconnect',
    'mcp.source.register',
    'mcp.sources.list',
    'mcp.tools.search',
    'mcp.catalogue.refresh',
    'mcp.reconnection',
    'mcp.resources.list',
    'mcp.resources.read',
    'mcp.prompts.list',
    'mcp.prompts.get',
    'mcp.result.read',
  ];
  const answers: unknown[] = [];
  const render = (
    definitionId: string,
    definitionVersion = '1',
    input: ApprovalJson = {},
    policy: ApprovalJson = { reason: 'approval_required', effects: ['network'] },
    requestVersion = definitionVersion,
  ) => {
    const original = {
      ...card,
      definitionId,
      definitionVersion,
      request: {
        definitionId,
        definitionVersion: requestVersion,
        input,
        policy,
        options: [displayOnlyOnce],
      },
    } as Interaction;
    return act(async () =>
      f.root.render(
        <NativeApproval
          interaction={original}
          disabled={false}
          onAnswer={(source, answer) => {
            answers.push({ source, answer });
          }}
          embedded
        />,
      ),
    );
  };
  try {
    for (const definitionId of cases) {
      await render(definitionId);
      const receipt = desktopToolMessage(
        { definitionId, definitionVersion: '1', status: 'running' },
        'receipt',
        '',
      );
      expect(f.host.querySelector('.approval-tool-label')?.textContent).toBe(receipt.title);
      expect(receipt.title).not.toBe('MCP 操作');
      expect(f.host.textContent).not.toContain(definitionId);
      const buttons = [...f.host.querySelectorAll('button')];
      expect(buttons.some((button) => button.textContent === '拒绝')).toBe(true);
    }
    for (const definitionId of ['task.spawn', 'skills.load', 'planning.write']) {
      await render(definitionId);
      const receipt = desktopToolMessage(
        { definitionId, definitionVersion: '1', status: 'running' },
        'receipt',
        '',
      );
      expect(f.host.querySelector('.approval-tool-label')?.textContent).toBe(receipt.title);
    }
    await render('builtin.mcp/mcp.connect');
    expect(f.host.querySelector('.approval-tool-label')?.textContent).toBe('连接 MCP 服务');
    const version = 'a'.repeat(64);
    await render('mcp.connection.docs', version, { serverId: 'docs', configDigest: version });
    expect(f.host.querySelector('.approval-tool-label')?.textContent).toBe('连接 MCP 服务');
    const once = [...f.host.querySelectorAll('button')].find(
      (b) => b.textContent === '允许一次' || b.textContent === '仅此次',
    );
    expect(once).toBeDefined();
    await act(async () => once!.click());
    expect(answers).toHaveLength(1);
    await render('mcp.nonexistent');
    expect(f.host.querySelector('.approval-tool-label')?.textContent).toBe('MCP 操作');
    expect(f.host.textContent).not.toContain('mcp.nonexistent');
    await render('mcp.connection.docs', version, { serverId: 'wrong', configDigest: version });
    expect(f.host.querySelector('.approval-tool-label')?.textContent).toBe('MCP 操作');
    const fact = {
      serverId: 'docs',
      serverName: 'Docs integration',
      sourceKind: 'workspace',
      privateDetail: 'PRIVATE_TRANSPORT',
    };
    const named = { mcpConnectionApproval: fact };
    const input = { serverId: 'docs', serverName: 'UNTRUSTED_INPUT_NAME' };
    await render('mcp.connect', '1', input, named);
    expect(f.host.textContent).toContain('Docs integration · 工作区配置');
    expect(f.host.textContent).not.toMatch(/PRIVATE_TRANSPORT|UNTRUSTED_INPUT_NAME/);
    await render('mcp.source.connection', '1', input, {
      kind: 'approval_after_check_timeout',
      originalRequest: named,
    });
    expect(f.host.textContent).toContain('Docs integration · 工作区配置');
    for (const [definition, candidate, supplied, requestVersion] of [
      ['mcp.connect', { serverId: 'different' }, named, '1'],
      ['mcp.connect', input, named, '2'],
      ['mcp.connect', input, { mcpConnectionApproval: { ...fact, sourceKind: 'unknown' } }, '1'],
      ['mcp.tools.search', input, named, '1'],
    ] as const) {
      await render(definition, '1', candidate, supplied, requestVersion);
      expect(f.host.textContent).not.toContain('Docs integration');
    }
  } finally {
    await f.close();
  }
});

for (const [definitionId, app, expected] of [
  ['computer.execute', '', '电脑'],
  ['browser.execute', '', '内置浏览器'],
  ['shell.command', 'Preview', 'Preview'],
  ['computer.execute', 'CalculatorApp', '计算器'],
  ['computer.execute', 'Calculator', '计算器'],
  ['computer.execute', 'calc', '计算器'],
  ['computer.execute', 'default-browser', '默认浏览器'],
  ['computer.execute', 'msedge.exe', 'Microsoft Edge'],
  ['computer.execute', 'OtherApp', 'OtherApp'],
  ['computer.execute', 'EditorAlias', 'editor'],
  ['computer.execute', 'WrongAlias', ''],
  ['computer.execute', 'WrongIdentity', ''],
  ['computer.execute', 'mismatch', ''],
] as const) {
  test(`GUI session consent for ${definitionId} ${app} offers only deny and the bound session option`, async () => {
    const f = fixture();
    const answers: unknown[] = [];
    const job = definitionId === 'shell.command';
    const resolved =
      app === 'calc' || app === 'Calculator'
        ? 'CalculatorApp'
        : ['EditorAlias', 'WrongAlias', 'WrongIdentity'].includes(app)
          ? 'editor'
          : undefined;
    const request: ApprovalJson = {
      definitionId,
      definitionVersion: '1',
      input: job ? { command: 'hidden', gui: app } : { app },
      ...(resolved
        ? {
            policy: {
              guiSession: definitionId,
              guiTarget: {
                requestedApp: app === 'WrongAlias' ? 'unrelated' : app,
                app: resolved,
                identity: (app === 'WrongIdentity' ? 'b' : 'a').repeat(64),
              },
            },
          }
        : {}),
      options: [
        { optionId: 'once', kind: 'once', presentation: { label: 'once', details: [] } },
        {
          optionId: 'session-id',
          kind: 'scope',
          ruleId: 'builtin.gui.session',
          contractId: 'builtin.gui.session',
          scope: app
            ? {
                tool: 'computer.execute',
                app: app === 'mismatch' ? 'OtherApp' : (resolved ?? app),
                identity: 'a'.repeat(64),
              }
            : { tool: definitionId },
          bindings: [{ kind: job ? 'job' : 'tool', definitionId, definitionVersion: '1' }],
          presentation: { label: 'session', details: [] },
        },
      ],
    };
    try {
      await act(async () =>
        f.root.render(
          <NativeApproval
            interaction={{ ...card, definitionId, request }}
            disabled={false}
            onAnswer={(_, answer) => {
              answers.push(answer);
            }}
          />,
        ),
      );
      if (!expected) {
        expect(f.host.querySelector('.approval-application-scope')).toBeNull();
        expect(
          f.host.querySelector<HTMLButtonElement>('.approval-actions .primary')?.disabled,
        ).toBe(true);
        expect(f.host.querySelectorAll('.approval-actions button')).toHaveLength(2);
        return;
      }
      const line = f.host.querySelector<HTMLElement>('.gui-consent h3')!;
      expect(line.textContent).toBe('允许 Kite 操作' + expected + '吗？');
      expect(line.querySelector('svg')).toBeNull();
      expect(f.host.querySelector('.approval-heading .approval-application')).toBeNull();
      expect(f.host.querySelector('.approval-application-scope')).toBeNull();
      expect(f.host.querySelector('.gui-consent-source')?.textContent).toBe(
        definitionId === 'browser.execute' ? 'Browser Use' : 'Computer Use',
      );
      expect(f.host.querySelector('.gui-consent p, .gui-consent-details')).toBeNull();
      expect(f.host.querySelectorAll('.approval-actions button')).toHaveLength(2);
      const primary = f.host.querySelector<HTMLButtonElement>('.approval-actions .primary')!;
      expect(primary.textContent).toBe('会话内允许');
      await act(async () => primary.click());
      await act(async () => f.host.querySelector<HTMLButtonElement>('.approval-deny')!.click());
      expect(answers).toEqual([
        { kind: 'approval', decision: 'approve', optionId: 'session-id' },
        { kind: 'approval', decision: 'deny' },
      ]);
    } finally {
      await f.close();
    }
  });
}

test('named GUI Shell displays the command and submits its session grant', async () => {
  const f = fixture();
  const answers: unknown[] = [];
  const definitionId = 'shell.command';
  const request: ApprovalJson = {
    definitionId,
    definitionVersion: '1',
    input: { command: 'open -a Electron', gui: 'Electron' },
    options: [
      { optionId: 'once', kind: 'once', presentation: { label: 'once', details: [] } },
      {
        optionId: 'gui-command',
        kind: 'scope',
        ruleId: 'builtin.gui.session',
        contractId: 'builtin.gui.session',
        scope: { tool: 'shell.command', gui: 'Electron', commandDigest: 'b'.repeat(64) },
        bindings: [{ kind: 'job', definitionId, definitionVersion: '1' }],
        presentation: { label: 'session', details: [] },
      },
    ],
  };
  try {
    await act(async () =>
      f.root.render(
        <NativeApproval
          interaction={{ ...card, definitionId, request }}
          disabled={false}
          onAnswer={(_, answer) => {
            answers.push(answer);
          }}
        />,
      ),
    );
    expect(f.host.querySelector('.gui-consent h3')?.textContent).toContain('Electron');
    expect(f.host.querySelector('.gui-consent-command')?.textContent).toBe('open -a Electron');
    const allow = f.host.querySelector<HTMLButtonElement>('.approval-actions .primary')!;
    expect(allow.textContent).toBe('会话内允许');
    await act(async () => allow.click());
    expect(answers).toEqual([{ kind: 'approval', decision: 'approve', optionId: 'gui-command' }]);
  } finally {
    await f.close();
  }
});

for (const definitionId of ['browser.open', 'browser.navigate']) {
  test(`${definitionId} submits each site decision for the verified origin`, async () => {
    const f = fixture();
    const answers: unknown[] = [];
    const bindings = ['browser.navigate', 'browser.open'].map((definitionId) => ({
      kind: 'tool',
      definitionId,
      definitionVersion: '1',
    }));
    const presentation = { label: 'hidden', details: [] };
    const scope = (optionId: string, origin: string) => ({
      optionId,
      kind: 'scope',
      ruleId: 'builtin.browser.session',
      contractId: 'builtin.browser.session',
      scope: { origin },
      bindings,
      presentation,
    });
    const render = async (site = scope('site-id', 'https://example.com'), disabled = false) => {
      const request: ApprovalJson = {
        definitionId,
        definitionVersion: '1',
        input: { url: 'https://EXAMPLE.com:443/private?secret=1' },
        options: [scope('all-id', '*'), { kind: 'once', optionId: 'once-id', presentation }, site],
      };
      await act(async () =>
        f.root.render(
          <NativeApproval
            interaction={{ ...card, definitionId, request }}
            disabled={disabled}
            onAnswer={(_, answer) => {
              answers.push(answer);
            }}
          />,
        ),
      );
    };
    const button = (selector: string) => f.host.querySelector<HTMLButtonElement>(selector)!;
    try {
      await render();
      expect(f.host.querySelector('.gui-consent-source')?.textContent).toBe('Browser');
      expect(f.host.querySelector('.gui-consent-source svg')).toBeTruthy();
      expect(f.host.querySelector('h3 bdi')?.textContent).toBe('https://example.com');
      expect(f.host.textContent).not.toMatch(/private|secret|hidden/);
      expect(f.host.textContent).not.toContain('网站授权仅在本会话内有效');
      expect(button('.approval-all-sites').textContent).toBe('允许所有网站');
      expect(button('.approval-split .primary').textContent).toBe('允许一次');
      for (const selector of ['.approval-all-sites', '.approval-deny', '.approval-split .primary'])
        await act(async () => button(selector).click());
      for (const index of [0, 1]) {
        await act(async () =>
          button('[aria-label="更多批准方式"]').dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
          ),
        );
        const items = f.dom.window.document.querySelectorAll<HTMLElement>('[role="menuitem"]');
        expect([...items].map((item) => item.textContent)).toEqual(['允许一次', '允许此网站']);
        await act(async () => items[index]!.click());
      }
      expect(answers).toEqual(
        ['all-id', null, 'once-id', 'once-id', 'site-id'].map((optionId) =>
          optionId
            ? { kind: 'approval', decision: 'approve', optionId }
            : { kind: 'approval', decision: 'deny' },
        ),
      );
      await render(undefined, true);
      expect(f.host.querySelector('.approval-actions button:enabled')).toBeNull();
      for (const invalid of [
        scope('site-id', 'https://other.test'),
        scope('site-id', '*'),
        { ...scope('site-id', 'https://example.com'), bindings: bindings.slice(1) },
      ]) {
        await render(invalid);
        expect(f.host.querySelector('.browser-site-consent')).toBeNull();
        expect(button('.approval-actions .primary').disabled).toBe(true);
      }
    } finally {
      await f.close();
    }
  });
}

test('Shell approval uses verified access for its target and loopback notice', async () => {
  const f = fixture();
  const request = {
    definitionId: 'shell.execute',
    definitionVersion: '1',
    input: { command: 'build', access: { write_paths: ['/spoof'] } },
    policy: {
      reason: 'approval_required',
      executionScope: { filesystem: 'full_access', network: 'internet' },
      shellAccess: {
        network: 'localhost',
        read_paths: [
          'C:\\data\\a.csv',
          '.kite-inputs/' + 'a'.repeat(64) + '/input-source file.csv',
        ],
        write_paths: ['/chosen/report.md'],
      },
    },
    options: [{ optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } }],
  };
  try {
    await act(async () =>
      f.root.render(
        <InteractionCard
          compactApproval
          interaction={{ ...card, request }}
          onAnswer={() => {}}
          renderApproval={(props) => <NativeApproval {...props} embedded />}
        />,
      ),
    );
    const note = f.host.querySelector('.approval-native-scope');
    expect(note?.textContent).toContain('仅连接本机服务');
    expect(note?.textContent).toContain('允许读取 C:\\data\\a.csv');
    expect(note?.textContent).toContain('input-source file.csv');
    expect(note?.textContent).toContain('允许编辑 /chosen/report.md');
    expect(note?.textContent).not.toContain('/spoof');
  } finally {
    await f.close();
  }
});

import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { Interaction } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { prepareDesktopDom } from '../native-page-dom.fixture';

const bootstrap = new JSDOM('<div></div>', { pretendToBeVisual: true });
const originalGlobals = {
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
const { ApprovalHeader } = await import('@kite-ai/ui/desktop');
const { NativeApproval } = await import('../../src/native-approval');
const { NativeApprovalGroup, nativeApprovalOwnerLabel } = await import(
  '../../src/native-approval-group'
);
Object.assign(globalThis, originalGlobals);
bootstrap.window.close();

const approval = (id: string, sessionId: string): Interaction => ({
  id,
  originStoreId: 'store',
  sessionId,
  runId: `${sessionId}-run`,
  executionId: `${id}-tool`,
  presentationSessionId: 'root',
  ancestry: sessionId === 'root' ? ['root'] : ['root', sessionId],
  attempt: 1,
  kind: 'approval',
  definitionId: 'files.write',
  definitionVersion: '2',
  inputDigest: id,
  policyRevision: 'policy',
  requiredRefs: [],
  request: {
    definitionId: 'files.write',
    definitionVersion: '2',
    options: [{ optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } }],
    input: { path: `${id}.txt` },
  },
  answer: null,
  revision: '1',
  acceptedDecisionRevision: null,
  state: 'pending',
});

test('one paged card preserves exact decisions, attachment proof, stable child appearance and unknown status', async () => {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  const restore = prepareDesktopDom(dom);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  const parent = approval('parent-approval', 'root'),
    child = approval('child-approval', 'child');
  const fullRequest = {
    ...(child.request as object),
    options: [
      { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
      {
        optionId: 'scope-example',
        kind: 'scope',
        presentation: {
          label: '本 Session 相同命令',
          details: ['仅限此会话的完整相同命令、环境与执行范围'],
        },
      },
    ],
    input: { path: 'child-full.txt', content: '准确完整内容 雪🙂' },
  };
  const content = new TextEncoder().encode(JSON.stringify(fullRequest));
  const reference = {
    id: 'body',
    mediaType: 'application/json',
    size: String(content.length),
    scope: { kind: 'execution' as const, id: child.executionId },
  };
  child.request = {
    ...(child.request as object),
    input: {},
    policy: { check: { kind: 'artifact', complete: true, reference } },
  };
  const question = { ...approval('question', 'root'), kind: 'question' as const };
  const mcp = { ...approval('mcp', 'root'), request: { kind: 'mcp_credential_binding' } };
  const plan = { ...approval('plan', 'root'), kind: 'plan_review' as const };
  const answers: { id: string; runId: string | null; answer: unknown }[] = [];
  let unknown = false;
  const render = (interactions = [parent, child, question, mcp, plan]) =>
    root.render(
      <NativeApprovalGroup
        interactions={interactions}
        storeId="store"
        rootSessionId="root"
        owners={[{ storeId: 'store', sessionId: 'child', runId: 'child-run', title: '文件协作者' }]}
        renderInteraction={(interaction, embedded, header) =>
          interaction.kind !== 'approval' || interaction.id === 'mcp' ? (
            <aside data-original-kind={interaction.id}>{interaction.kind}</aside>
          ) : (
            <InteractionCard
              compactApproval
              interaction={interaction}
              submission={
                unknown && interaction.id === parent.id
                  ? { phase: 'unknown', commandId: 'original-answer' }
                  : undefined
              }
              onReadAttachment={async () => ({
                reference: {
                  ...reference,
                  hash: createHash('sha256').update(content).digest('hex'),
                },
                content,
              })}
              onAnswer={(original, answer) => {
                answers.push({ id: original.id, runId: original.runId, answer });
              }}
              renderApproval={(props) => (
                <NativeApproval {...props} embedded={embedded} header={header} />
              )}
            />
          )
        }
      />,
    );
  const article = (id: string) =>
    host.querySelector<HTMLElement>(`article[aria-label="approval ${id}"]`)!;
  const button = (id: string, text: string) =>
    [...article(id).querySelectorAll<HTMLButtonElement>('button')].find(
      (entry) => entry.textContent === text,
    )!;
  try {
    await act(async () => render());
    const group = host.querySelector('section[aria-label="需要人工审批"]')!;
    expect(host.querySelectorAll('section[aria-label="需要人工审批"]')).toHaveLength(1);
    expect(
      [...host.querySelectorAll('strong')].filter((entry) => entry.textContent === '需要批准'),
    ).toHaveLength(1);
    expect(group.textContent).toContain('1/2');
    expect(group.textContent).not.toContain('主 Agent');
    expect(group.textContent).not.toContain('文件协作者');
    expect(group.querySelectorAll('article')).toHaveLength(1);
    expect(group.querySelector('[data-original-kind]')).toBeNull();
    expect(host.querySelectorAll('[data-original-kind]')).toHaveLength(3);
    await act(async () => button(parent.id, '拒绝').click());
    expect(answers).toEqual([
      { id: parent.id, runId: parent.runId, answer: { kind: 'approval', decision: 'deny' } },
    ]);
    unknown = true;
    await act(async () => render());
    expect(article(parent.id).textContent).toContain('尚未确认审批答复是否提交成功');
    expect(button(parent.id, '仅此次').disabled).toBe(true);
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="下一项审批"]')!.click(),
    );
    expect(group.textContent).toContain('2/2');
    expect(group.textContent).toContain('文件协作者');
    expect(group.querySelectorAll('article')).toHaveLength(1);
    expect(host.querySelector('details')).toBeNull();
    const deadline = Date.now() + 5000;
    while (!host.querySelector('[data-complete-attachment="verified"]')) {
      if (Date.now() >= deadline) throw Error('group_attachment_not_verified');
      await act(async () => await Bun.sleep(5));
    }
    expect(button(child.id, '仅此次').disabled).toBe(false);
    expect(article(child.id).textContent).toContain('child-full.txt');
    expect(host.querySelector('pre')).toBeNull();
    expect(article(child.id).querySelector('[aria-label="更多批准方式"]')).not.toBeNull();
    const icon = group.querySelector('.approval-child-icon')!.outerHTML;
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="上一项审批"]')!.click(),
    );
    expect(article(parent.id).textContent).toContain('尚未确认审批答复是否提交成功');
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="下一项审批"]')!.click(),
    );
    expect(group.querySelector('.approval-child-icon')!.outerHTML).toBe(icon);
    while (!host.querySelector('[data-complete-attachment="verified"]')) {
      if (Date.now() >= deadline) throw Error('group_attachment_not_verified_again');
      await act(async () => await Bun.sleep(5));
    }
    await act(async () => button(child.id, '仅此次').click());
    expect(answers[1]).toEqual({
      id: child.id,
      runId: child.runId,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    await act(async () => render([parent]));
    expect(host.querySelector('[aria-label="切换审批"]')).toBeNull();
    expect(host.querySelector(`article[aria-label="approval ${child.id}"]`)).toBeNull();
    expect(button(parent.id, '仅此次').disabled).toBe(true);
    // A new earlier approval must not replace the currently visible child.
    await act(async () => render([child]));
    await act(async () => render([parent, child]));
    expect(group.textContent).toContain('文件协作者');
    expect(group.textContent).toContain('2/2');
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    restore();
    Object.assign(globalThis, previous);
  }
});

test('only a matched reviewer handoff changes the pending approval heading', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    IS_REACT_ACT_ENVIRONMENT: Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT'),
  };
  const restore = prepareDesktopDom(dom);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const card = approval('reviewed', 'root');
  const original = card.request as Record<string, unknown>;
  const render = (request: Interaction['request']) =>
    root.render(
      <NativeApprovalGroup
        interactions={[{ ...card, request }]}
        storeId="store"
        rootSessionId="root"
        renderInteraction={(_, __, header) => <ApprovalHeader {...header} />}
      />,
    );
  try {
    for (const { request, heading } of [
      { request: original, heading: '需要批准' },
      {
        request: {
          ...original,
          policy: { mode: 'auto', reason: 'authorization_check_unavailable' },
        },
        heading: '需要批准',
      },
      {
        request: { ...original, policy: { reason: 'authorization_check_requires_user_approval' } },
        heading: '需要批准',
      },
      {
        request: { ...original, input: { approvalPresentation: 'reviewer_handoff' } },
        heading: '需要批准',
      },
      {
        request: { ...original, approvalPresentation: 'reviewer_handoff' },
        heading: '自动审核转人工',
      },
      {
        request: {
          ...original,
          policy: { reason: 'complete_approval_request' },
          approvalPresentation: 'reviewer_handoff',
        },
        heading: '自动审核转人工',
      },
    ] as { request: Interaction['request']; heading: string }[]) {
      await act(async () => render(request));
      expect(host.querySelector('header strong')?.textContent).toBe(heading);
      expect(host.querySelectorAll('header strong')).toHaveLength(1);
    }
  } finally {
    await act(async () => root.unmount());
    restore();
    dom.window.close();
    Object.assign(globalThis, previous);
  }
});

test('child labels require the original Store, Session and Run and never display an identity as a name', () => {
  const child = approval('child', 'child');
  const owner = { storeId: 'store', sessionId: 'child', runId: 'child-run', title: '准确名称' };
  expect(nativeApprovalOwnerLabel(child, 'store', 'root', [owner])).toBe('准确名称');
  for (const changed of [
    { storeId: 'other' },
    { sessionId: 'other' },
    { runId: 'old-run' },
    { title: 'child' },
    { title: 'e8be3f1b-0000-4000-8000-000000000001' },
  ])
    expect(nativeApprovalOwnerLabel(child, 'store', 'root', [{ ...owner, ...changed }])).toBe(
      '子 Agent',
    );
  expect(nativeApprovalOwnerLabel(child, 'other', 'root', [owner])).toBe('子 Agent');
  expect(nativeApprovalOwnerLabel(child, 'store', 'root', [owner, owner])).toBe('子 Agent');
});

test('a current approval takes the default position while an explicit older selection stays', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    IS_REACT_ACT_ENVIRONMENT: Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT'),
  };
  const restore = prepareDesktopDom(dom);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const older = approval('earlier', 'root');
  const current = { ...approval('current-job', 'root'), runId: null };
  const render = (interactions: Interaction[]) =>
    root.render(
      <NativeApprovalGroup
        interactions={interactions}
        storeId="store"
        rootSessionId="root"
        priority={{ current: (card) => card.runId === null, earlier: (card) => card === older }}
        renderInteraction={(card, _, header) => (
          <>
            <ApprovalHeader {...header} />
            <button type="button">{card.id}</button>
          </>
        )}
      />,
    );
  try {
    await act(async () => render([older]));
    expect(host.textContent).toContain('earlier');
    await act(async () => render([older, current]));
    expect(host.textContent).toContain('current-job');
    const another = { ...current, id: 'another-current' };
    await act(async () => render([older, another, current]));
    expect(host.textContent).toContain('current-job');
    await act(async () => render([older, current]));
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="上一项审批"]')!.click(),
    );
    expect(host.textContent).toContain('较早轮次');
    const selected = [...host.querySelectorAll('button')].find(
      (entry) => entry.textContent === 'earlier',
    );
    await act(async () => render([current, older]));
    expect(host.contains(selected!)).toBeTrue();
    await act(async () => render([current]));
    expect(host.textContent).toContain('current-job');

    await act(async () => render([older]));
    const earlierButton = [...host.querySelectorAll('button')].find(
      (entry) => entry.textContent === 'earlier',
    )!;
    await act(async () => earlierButton.focus());
    await act(async () => render([older, current]));
    expect(dom.window.document.activeElement).toBe(earlierButton);
    expect(host.textContent).not.toContain('current-job');
    const readers = Array.from({ length: 10 }, (_, i) => {
      const binding = { kind: 'tool', definitionId: 'files.read', definitionVersion: '5' };
      return {
        ...approval('reader-' + i, 'child-' + i),
        definitionId: binding.definitionId,
        definitionVersion: binding.definitionVersion,
        request: {
          ...binding,
          options: [
            {
              kind: 'once',
              optionId: 'once',
              presentation: { label: 'Only this time', details: [] },
            },
            {
              kind: 'scope',
              optionId: 'family-' + i,
              contractId: 'builtin.files.read-slot',
              ruleId: 'builtin.files.read',
              scope: { path: 'notes' },
              scopeDigest: 'a'.repeat(64),
              bindings: [binding],
              presentation: { label: 'Future reads', details: [] },
            },
          ],
        },
      } as unknown as Interaction;
    });
    await act(async () => render([readers[0]!]));
    const first = host.querySelector('button')!;
    await act(async () => first.focus());
    await act(async () => render([...readers].reverse()));
    expect(host.textContent).toContain('reader-0');
    expect(host.querySelector('[aria-label="下一项审批"]')).toBeNull();
    expect(dom.window.document.activeElement).toBe(first);
    await act(async () => render(readers.slice(1)));
    expect(host.textContent).toContain('reader-1');
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    restore();
    Object.assign(globalThis, previous);
  }
});

test('session approval submits only the selected original child while sibling and root approvals remain pending', async () => {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  const restore = prepareDesktopDom(dom);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  const interactions = [
    approval('parent-shell', 'root'),
    approval('child-a-shell', 'child-a'),
    approval('child-b-shell', 'child-b'),
  ].map((interaction) => ({
    ...interaction,
    definitionId: 'shell.execute',
    definitionVersion: '1',
    request: {
      definitionId: 'shell.execute',
      definitionVersion: '1',
      options: [
        { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
        {
          optionId: 'scope-example',
          kind: 'scope',
          presentation: {
            label: '本 Session 相同命令',
            details: ['仅限此会话的完整相同命令、环境与执行范围'],
          },
        },
      ],
      input: { command: 'printf "same command"' },
    },
  }));
  const answers: { original: Interaction; answer: unknown }[] = [];
  const article = () => host.querySelector<HTMLElement>('article')!;
  const page = async (direction: '上一项审批' | '下一项审批') => {
    await act(async () =>
      host.querySelector<HTMLButtonElement>(`[aria-label="${direction}"]`)!.click(),
    );
  };
  try {
    await act(async () =>
      root.render(
        <NativeApprovalGroup
          interactions={interactions}
          storeId="store"
          rootSessionId="root"
          owners={[]}
          renderInteraction={(interaction, embedded, header) => (
            <InteractionCard
              compactApproval
              interaction={interaction}
              onAnswer={(original, answer) => {
                answers.push({ original, answer });
              }}
              renderApproval={(props) => (
                <NativeApproval {...props} embedded={embedded} header={header} />
              )}
            />
          )}
        />,
      ),
    );
    expect(article().getAttribute('aria-label')).toBe('approval parent-shell');
    await page('下一项审批');
    expect(article().getAttribute('aria-label')).toBe('approval child-a-shell');
    const menu = article().querySelector<HTMLButtonElement>('[aria-label="更多批准方式"]')!;
    expect(menu.disabled).toBe(false);
    await act(async () =>
      menu.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      ),
    );
    const same = [...dom.window.document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.includes('本 Session 相同命令'),
    )!;
    expect(same.textContent).toContain('本 Session 相同命令');
    expect(same.textContent).toContain('仅限此会话的完整相同命令、环境与执行范围');
    await act(async () => same.click());
    expect(answers).toHaveLength(1);
    expect(answers[0]!.original).toBe(interactions[1]!);
    expect(answers[0]!.original).toMatchObject({
      id: 'child-a-shell',
      originStoreId: 'store',
      sessionId: 'child-a',
      runId: 'child-a-run',
      executionId: 'child-a-shell-tool',
      presentationSessionId: 'root',
    });
    expect(answers[0]!.answer).toEqual({
      kind: 'approval',
      decision: 'approve',
      optionId: 'scope-example',
    });
    await page('下一项审批');
    expect(article().getAttribute('aria-label')).toBe('approval child-b-shell');
    expect(
      article().querySelector<HTMLButtonElement>('[aria-label="更多批准方式"]')!.disabled,
    ).toBe(false);
    expect(interactions[2]!.state).toBe('pending');
    expect(interactions[2]!.answer).toBeNull();
    await page('上一项审批');
    await page('上一项审批');
    expect(article().getAttribute('aria-label')).toBe('approval parent-shell');
    expect(
      article().querySelector<HTMLButtonElement>('[aria-label="更多批准方式"]')!.disabled,
    ).toBe(false);
    expect(interactions[0]!.state).toBe('pending');
    expect(interactions[0]!.answer).toBeNull();
    expect(answers).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    restore();
    Object.assign(globalThis, previous);
  }
});

test('Shell checkout approval displays only the frozen destination and the one-time action', async () => {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  const restore = prepareDesktopDom(dom);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  try {
    const interaction = approval('checkout', 'root');
    const definitionId = 'shell.command';
    const command = 'git worktree add --detach ../new HEAD';
    const request = {
      definitionId,
      definitionVersion: '1',
      input: { command, shellWorktreeTarget: '/model-supplied' },
      policy: {
        reason: 'approval_required',
        executionScope: { filesystem: 'workspace_write', network: 'none' },
        shellWorktreeTarget: { action: 'create', path: '/owned/new' },
      },
      options: [{ optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } }],
    };
    await act(async () =>
      root.render(
        <NativeApproval
          interaction={{ ...interaction, definitionId, definitionVersion: '1', request }}
          disabled={false}
          onAnswer={() => {}}
          embedded
        />,
      ),
    );
    expect(host.querySelector('.approval-native-scope')?.textContent).toBe(
      '创建 Git 工作树 /owned/new',
    );
    expect(host.textContent).not.toContain('/model-supplied');
    expect(host.querySelector('.approval-command')?.textContent).toBe(command);
    const edit = {
      ...request,
      input: { command: 'python3 update.py', workdir: '/owned/new' },
      policy: { ...request.policy, shellWorktreeTarget: { action: 'write', path: '/owned/new' } },
    };
    await act(async () =>
      root.render(
        <NativeApproval
          interaction={{ ...interaction, definitionId, definitionVersion: '1', request: edit }}
          disabled={false}
          onAnswer={() => {}}
          embedded
        />,
      ),
    );
    expect(host.querySelector('.approval-native-scope')?.textContent).toBe('允许编辑 /owned/new');
    expect(host.querySelector('.approval-confirm')?.textContent).toContain('允许一次');
  } finally {
    await act(async () => root.unmount());
    restore();
    dom.window.close();
    Object.assign(globalThis, previous);
  }
});

import { expect, test } from 'bun:test';
import type { Interaction } from '@kite-ai/client';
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
const { NativeApprovalGroup } = await import('../../src/native-approval-group');
const { NativeApproval } = await import('../../src/native-approval');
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
  test(`GUI session consent for ${definitionId} ${app} directly submits only the named application scope`, async () => {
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
        ...(!app && definitionId === 'computer.execute'
          ? [{ optionId: 'once', kind: 'once', presentation: { label: 'once', details: [] } }]
          : []),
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
      expect(f.host.querySelector('[aria-label="更多批准方式"]')).toBeNull();
      const primary = f.host.querySelector<HTMLButtonElement>('.approval-actions .primary')!;
      const named = !!app || definitionId === 'browser.execute';
      expect(primary.textContent).toBe(named ? '允许操作此应用' : '允许一次');
      await act(async () => primary.click());
      await act(async () => f.host.querySelector<HTMLButtonElement>('.approval-deny')!.click());
      expect(answers).toEqual([
        { kind: 'approval', decision: 'approve', optionId: named ? 'session-id' : 'once' },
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
    expect(allow.textContent).toBe('允许操作此应用');
    expect(f.host.querySelector('[aria-label="更多批准方式"]')).toBeNull();
    await act(async () => allow.click());
    expect(answers).toEqual([{ kind: 'approval', decision: 'approve', optionId: 'gui-command' }]);
  } finally {
    await f.close();
  }
});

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
        read_paths: ['C:\\data\\a.csv', '/chosen/input-source file.csv'],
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
for (const definitionId of ['browser.open', 'browser.navigate']) {
  test(`${definitionId} submits each site decision for the verified origin`, async () => {
    const f = fixture();
    const answers: unknown[] = [];
    let stops = 0;
    const stopReceipt = Promise.withResolvers<'stopping'>();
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
    const render = async (
      site = scope('site-id', 'https://example.com'),
      disabled = false,
      legacy?: 'task' | 'all',
      cancellable = false,
    ) => {
      const request: ApprovalJson = {
        definitionId,
        definitionVersion: '1',
        input: { url: 'https://EXAMPLE.com:443/private?secret=1' },
        options: legacy
          ? [
              { kind: 'once', optionId: 'once-id', presentation },
              ...(legacy === 'all'
                ? [scope('all-id', '*'), site]
                : [
                    site,
                    {
                      ...scope('task-id', 'https://example.com'),
                      scope: {
                        origin: 'https://example.com',
                        task: { rootWorkCommandId: 'work', rootWorkSeq: '1' },
                      },
                    },
                  ]),
            ]
          : [site],
      };
      await act(async () =>
        f.root.render(
          <NativeApproval
            interaction={{ ...card, definitionId, request }}
            disabled={disabled}
            onCancelOperation={
              cancellable
                ? async () => {
                    stops++;
                    return stopReceipt.promise;
                  }
                : undefined
            }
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
      expect(button('.approval-all-sites')).toBeNull();
      expect(f.host.querySelectorAll('.approval-actions button')).toHaveLength(2);
      expect(f.host.querySelector('[aria-label="更多批准方式"]')).toBeNull();
      expect(button('.approval-actions .primary').textContent).toBe('允许访问此网站');
      for (const selector of ['.approval-deny', '.approval-actions .primary'])
        await act(async () => button(selector).click());
      expect(answers).toEqual([
        { kind: 'approval', decision: 'deny' },
        { kind: 'approval', decision: 'approve', optionId: 'site-id' },
      ]);
      await render(undefined, false, 'all');
      expect(button('.approval-actions .primary').textContent).toBe('允许访问此网站');
      await act(async () => button('.approval-actions .primary').click());
      expect(answers.at(-1)).toEqual({
        kind: 'approval',
        decision: 'approve',
        optionId: 'site-id',
      });
      await render(undefined, false, 'task');
      expect(button('.approval-actions .primary').textContent).toBe('允许访问此网站');
      expect(f.host.querySelectorAll('.approval-actions button')).toHaveLength(2);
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
      await render(undefined, false, undefined, true);
      const stop = [...f.host.querySelectorAll<HTMLButtonElement>('.approval-actions button')].find(
        (node) => node.textContent === '停止此操作',
      )!;
      expect(stop).toBeDefined();
      const priorAnswers = answers.length;
      await act(async () => {
        stop.click();
        stop.click();
      });
      expect(stops).toBe(1);
      expect(answers).toHaveLength(priorAnswers);
      expect(f.host.textContent).toContain('正在停止');
      expect(button('.approval-actions .primary').disabled).toBe(true);
      await act(async () => stopReceipt.resolve('stopping'));
      expect(answers).toHaveLength(priorAnswers);
    } finally {
      await f.close();
    }
  });
}

test('one active source stays selected when a child navigates another path and a new site follows', async () => {
  const f = fixture();
  const answers: unknown[] = [];
  const site = (id: string, origin: string, definitionId = 'browser.open'): Interaction => ({
    ...card,
    id,
    sessionId: id === 'root' ? 's' : 'child',
    definitionId,
    inputDigest: id,
    request: {
      definitionId,
      definitionVersion: '1',
      input: { url: origin + '/' + id },
      options: [
        {
          kind: 'scope',
          optionId: 'family-' + id,
          ruleId: 'builtin.browser.session',
          contractId: 'builtin.browser.session',
          scopeDigest: (origin === 'https://example.org' ? 'a' : 'b').repeat(64),
          scope: { origin },
          bindings: ['browser.open', 'browser.navigate'].map((definitionId) => ({
            kind: 'tool',
            definitionId,
            definitionVersion: '1',
          })),
          presentation: { label: 'access', details: [] },
        },
      ],
    },
  });
  const main = site('root', 'https://example.org');
  const child = site('child', 'https://example.org', 'browser.navigate');
  const other = site('second', 'https://example.org:8500');
  const render = (interactions: Interaction[]) =>
    act(async () =>
      f.root.render(
        <NativeApprovalGroup
          interactions={interactions}
          storeId="store"
          rootSessionId="s"
          owners={[]}
          renderInteraction={(interaction, embedded, header) => (
            <NativeApproval
              interaction={interaction}
              embedded={embedded}
              header={header}
              disabled={false}
              onAnswer={(item, answer) => {
                answers.push([item.id, answer]);
              }}
            />
          )}
        />,
      ),
    );
  const allow = () => f.host.querySelector<HTMLButtonElement>('.approval-actions .primary')!;
  try {
    await render([main]);
    const first = allow();
    await render([child, main]);
    expect(allow()).toBe(first);
    expect(f.host.textContent).not.toContain('1/2');
    await render([child, main, other]);
    expect(f.host.textContent).toContain('1/2');
    expect(allow()).toBe(first);
    await act(async () => first.click());
    expect(answers).toEqual([
      ['root', { kind: 'approval', decision: 'approve', optionId: 'family-root' }],
    ]);
    await render([other]);
    expect(f.host.querySelector('h3 bdi')?.textContent).toBe('https://example.org:8500');
    await act(async () => {
      allow().dispatchEvent(new f.dom.window.MouseEvent('click', { bubbles: true, detail: 2 }));
    });
    expect(answers).toHaveLength(1);
    await act(async () => allow().click());
    expect(answers[1]).toEqual([
      'second',
      { kind: 'approval', decision: 'approve', optionId: 'family-second' },
    ]);
  } finally {
    await f.close();
  }
});

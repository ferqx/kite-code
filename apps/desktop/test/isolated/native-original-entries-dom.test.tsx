import { expect, test } from 'bun:test';
import type { Message, ModelOutputSnapshot } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type {
  NativeBridge,
  NativeRequest,
  NativeResult,
  NativeShellSettingsFacts,
} from '../../src/native-bridge';
import { prepareDesktopDom } from '../native-page-dom.fixture';

const bootstrap = new JSDOM('<!doctype html><div></div>');
const initialGlobals = { window: globalThis.window, document: globalThis.document };
Object.assign(globalThis, { window: bootstrap.window, document: bootstrap.window.document });
const { createRoot } = await import('react-dom/client');
const { ErrorFeedbackContext, MessageContent } = await import('@kite-ai/ui/desktop');
const { NativeNetworkSettings } = await import('../../src/native-network-settings');
const { NativeEnvironmentSettings, NativeGeneralSettings } = await import(
  '../../src/native-general-settings'
);
const { NativeModelOutputMessage } = await import('../../src/native-model-output-message');
Object.assign(globalThis, initialGlobals);
bootstrap.window.close();

function fixture() {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const restoreDom = prepareDesktopDom(dom);
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT,
  };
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
      dom.window.close();
      restoreDom();
      Object.assign(globalThis, prior);
    },
  };
}
test('Environment keeps the Windows Shell choice through failed preparation and updates it on confirmed retry', async () => {
  const f = fixture(),
    requests: NativeRequest[] = [],
    errors: string[] = [];
  const reportError = (message: string) => errors.push(message);
  let settings: NativeShellSettingsFacts = {
    kind: 'settings.general.shell',
    storeId: 'store',
    preference: 'git-bash',
    automatic: 'git-bash',
    gitBashAvailable: true,
    powerShellAvailable: true,
    powerShellVersion: '7.6.9',
  };
  let saving = Promise.withResolvers<void>();
  let failInitialRead = true;
  const bridge = {
    async request(request: NativeRequest) {
      requests.push(request);
      if (request.method === 'settings.general.shell.read') {
        if (failInitialRead) {
          failInitialRead = false;
          throw Error('windows_shell_asset_changed');
        }
        return settings;
      }
      if (request.method === 'settings.general.shell.save') {
        await saving.promise;
        settings = { ...settings, preference: request.preference };
        return settings;
      }
      return null;
    },
  } as NativeBridge;
  const render = (windowsShell: boolean) =>
    act(async () =>
      f.root.render(
        <ErrorFeedbackContext.Provider value={reportError}>
          <NativeEnvironmentSettings
            bridge={bridge}
            generation={1}
            storeId="store"
            windowsShell={windowsShell}
          />
        </ErrorFeedbackContext.Provider>,
      ),
    );
  try {
    await render(false);
    expect(f.host.textContent).toContain('当前环境没有可调整的执行设置');
    expect(f.host.textContent).not.toContain('默认文件打开位置');
    expect(f.host.textContent).not.toContain('集成终端 Shell');
    expect(requests.some(({ method }) => method.startsWith('settings.general.shell.'))).toBe(false);
    expect(f.host.textContent).not.toContain('Windows 沙箱服务');
    await render(true);
    expect(f.host.textContent).not.toContain('Windows 沙箱服务');
    expect(f.host.textContent).not.toContain('启用沙箱');
    expect(requests.some(({ method }) => method.startsWith('settings.general.sandbox.'))).toBe(
      false,
    );
    expect(f.host.querySelector('.settings-row [role="alert"]')?.textContent).toBe(
      '暂时无法读取集成终端设置，请重新读取。',
    );
    expect(errors).toEqual([]);
    const retry = [...f.host.querySelectorAll('button')].find(
      (button) => button.textContent === '重新读取',
    )!;
    await act(async () => retry.click());
    const select = f.host.querySelector('[role="combobox"][aria-label="集成终端 Shell"]')!;
    expect(select.textContent).toBe('Git Shell');
    expect(f.host.textContent).toContain('仅对新会话生效');
    async function choosePowerShell() {
      await act(async () =>
        select.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
        ),
      );
      const options = [...f.dom.window.document.querySelectorAll<HTMLElement>('[role="option"]')];
      expect(options.map((option) => option.textContent)).toEqual([
        'Git Shell',
        'PowerShell 7.6.9',
      ]);
      expect(options[1]?.getAttribute('aria-disabled')).not.toBe('true');
      await act(async () =>
        options[1]!.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        ),
      );
      expect(select.textContent).toBe('Git Shell');
      expect(select.closest('.settings-row')?.getAttribute('aria-busy')).toBe('true');
      expect(f.host.querySelector('[role="status"]')).toBeNull();
    }
    const read: NativeRequest = { method: 'settings.general.shell.read', generation: 1 };
    const save: NativeRequest = {
      method: 'settings.general.shell.save',
      generation: 1,
      preference: 'powershell',
    };
    const shellRequests = () =>
      requests.filter(({ method }) => method.startsWith('settings.general.shell.'));
    await choosePowerShell();
    await act(async () => saving.reject(Error('windows_shell_asset_changed')));
    expect(select.textContent).toBe('Git Shell');
    expect(f.host.querySelector('[role="status"]')?.textContent).toBeUndefined();
    expect(f.host.querySelector('[role="alert"]')).toBeNull();
    expect(errors).toEqual(['未确认这次选择，请重试。']);
    expect(shellRequests()).toEqual([read, read, save, read]);

    saving = Promise.withResolvers<void>();
    await choosePowerShell();
    expect(f.host.querySelector('[role="alert"]')?.textContent).toBeUndefined();
    await act(async () => saving.resolve());
    expect(select.textContent).toBe('PowerShell 7.6.9');
    expect(f.host.querySelector('[role="status"]')?.textContent).toBeUndefined();
    expect(shellRequests()).toEqual([read, read, save, read, save]);

    await render(false);
    expect(f.host.textContent).toContain('当前环境没有可调整的执行设置');
    expect(f.host.textContent).not.toContain('默认文件打开位置');
    settings = { ...settings, powerShellVersion: '5.1.26100.10066' };
    await render(true);
    const afterUninstall = f.host.querySelector('[role="combobox"][aria-label="集成终端 Shell"]')!;
    expect(afterUninstall.textContent).toBe('PowerShell 5.1.26100.10066');
    expect(f.host.textContent).toContain('PowerShell 使用本机最高可用版本');
    const shellHint = f.host.querySelector('small')!.textContent;
    await act(async () =>
      afterUninstall.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      ),
    );
    const unavailable = [...f.dom.window.document.querySelectorAll('[role="option"]')].at(-1);
    expect(unavailable?.getAttribute('aria-disabled')).not.toBe('true');
    await act(async () => {
      unavailable?.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    await render(false);
    settings = { ...settings, powerShellAvailable: false };
    await render(true);
    expect(f.host.querySelector('small')?.textContent).toBe(shellHint);
    expect(f.host.querySelector('small + small')?.textContent).toContain('所选 Shell 当前不可用');
  } finally {
    await f.close();
  }
});

test('Environment shows a working-tree spinner only while saving the directory', async () => {
  const f = fixture();
  const picker = Promise.withResolvers<void>();
  const saving = Promise.withResolvers<void>();
  const facts = {
    kind: 'settings.general.worktree' as const,
    storeId: 'store',
    customDirectory: null,
    defaultDirectory: '/profile/worktrees',
  };
  const bridge = {
    async request(request: NativeRequest) {
      if (request.method === 'settings.general.worktree.read') return facts;
      if (request.method === 'settings.general.shell.read')
        return {
          kind: 'settings.general.shell',
          storeId: 'store',
          preference: 'git-bash',
          automatic: 'git-bash',
          gitBashAvailable: true,
          powerShellAvailable: false,
        };
      if (request.method === 'settings.general.worktree.pick') {
        await picker.promise;
        return { kind: 'settings.general.worktree.picked', directoryPath: '/profile/picked' };
      }
      if (request.method === 'settings.general.worktree.save') {
        await saving.promise;
        return { ...facts, customDirectory: request.directory };
      }
      return null;
    },
  } as NativeBridge;
  try {
    const render = (windowsShell: boolean) =>
      act(async () =>
        f.root.render(
          <NativeEnvironmentSettings
            bridge={bridge}
            generation={1}
            storeId="store"
            windowsShell={windowsShell}
            canConfigureWorktrees
          />,
        ),
      );
    await render(true);
    const row = f.host.querySelector('.settings-worktree-row')!;
    await render(false);
    expect(f.host.querySelector('[aria-label="集成终端 Shell"]')).toBeNull();
    await render(true);
    expect(f.host.querySelectorAll('[aria-label="集成终端 Shell"]')).toHaveLength(1);
    expect(f.host.querySelector('.settings-worktree-row')).toBe(row);
    const save = row.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const browse = [...row.querySelectorAll('button')].find(
      (button) => button.textContent === '浏览',
    )!;
    const loading = () => save.querySelector('[data-button-spinner][data-active]');
    await act(async () => browse.click());
    expect(loading()).toBeNull();
    await act(async () => picker.resolve());
    await act(async () => save.click());
    expect(save.getAttribute('aria-busy')).toBe('true');
    expect(loading()).not.toBeNull();
    await act(async () => saving.resolve());
    expect(loading()).toBeNull();
    expect(row.querySelector('input')?.value).toBe('/profile/picked');
  } finally {
    await f.close();
  }
});

test('General retains the file application across openings without flashing the fallback', async () => {
  const f = fixture();
  const port = {};
  const trigger = () =>
    f.host.querySelector<HTMLButtonElement>('.settings-file-application-trigger')!;
  const show = async (generation: number) => {
    const read = Promise.withResolvers<NativeResult>();
    const bridge = { watch: () => () => {}, request: () => read.promise };
    await act(async () =>
      f.root.render(
        <NativeGeneralSettings
          retentionKey={port}
          generation={generation}
          bridge={bridge}
          editor="auto"
          onEditorChange={() => {}}
        />,
      ),
    );
    return read;
  };
  const close = () => act(async () => f.root.render(null));
  try {
    const first = await show(1);
    expect(trigger().textContent).toBe('');
    expect(trigger().disabled).toBe(true);
    const catalog = {
      kind: 'settings.general.fileApplications' as const,
      preferred: 'vscode' as const,
      incomplete: false,
      applications: [
        { id: 'vscode' as const, label: 'VS Code', icon: 'data:image/png;base64,AA==' },
        { id: 'system-default' as const, label: '系统默认应用' },
      ],
    };
    await act(async () => first.resolve(catalog));
    await close();
    const second = await show(1);
    expect(trigger().textContent).toBe('VS Code');
    expect(trigger().querySelector('img')).not.toBeNull();
    expect(trigger().disabled).toBe(false);
    await act(async () => second.resolve({ ...catalog, preferred: 'system-default' }));
    expect(trigger().textContent).toBe('系统默认应用');
    await close();
    const third = await show(2);
    expect(trigger().textContent).toBe('');
    await act(async () => third.reject(Error('unavailable')));
    expect(trigger().textContent).toBe('系统默认应用');
    expect(trigger().disabled).toBe(false);
  } finally {
    await f.close();
  }
});

test('General shows detected applications with icons and selects a detected target by keyboard', async () => {
  const f = fixture();
  const requests: NativeRequest[] = [];
  const editors: string[] = [];
  const discovered = 'app:0123456789abcdef0123456789abcdef';
  const icon = 'data:image/png;base64,AA==';
  const systemIcon = '.native-system-default-app-icon';
  const bridge = {
    watch: () => () => {},
    async request(request: NativeRequest) {
      requests.push(request);
      if (request.method === 'settings.general.fileApplications.read')
        return {
          kind: 'settings.general.fileApplications' as const,
          applications: [
            { id: 'system-default' as const, label: '系统默认应用' },
            { id: 'vscode' as const, label: 'VS Code', icon },
            { id: discovered, label: '另一个编辑器', icon },
          ],
          preferred: 'vscode' as const,
          incomplete: false,
        };
      return null;
    },
  } satisfies NativeBridge;
  const render = (editor: 'auto' | 'system-default') =>
    act(async () =>
      f.root.render(
        <NativeGeneralSettings
          bridge={bridge}
          generation={1}
          editor={editor}
          onEditorChange={(value) => editors.push(value)}
        />,
      ),
    );
  try {
    await render('auto');
    expect(f.host.textContent).toContain('默认文件打开位置');
    expect(f.host.textContent).not.toContain('模型');
    const rows = f.host.querySelectorAll('.settings-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('界面语言');
    const editor = f.host.querySelector('[role="combobox"][aria-label="默认文件打开位置"]')!;
    expect(editor.textContent).toBe('VS Code');
    expect(editor.querySelector('img')?.getAttribute('src')).toBe(icon);
    await act(async () => {
      editor.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
    });
    await act(async () => {
      const options = [...f.dom.window.document.querySelectorAll<HTMLElement>('[role="option"]')];
      const fallback = options.find((option) => option.textContent === '系统默认应用');
      expect(fallback?.querySelector(systemIcon)?.getAttribute('aria-hidden')).toBe('true');
      const choice = options.find((option) => option.textContent === '另一个编辑器');
      expect(choice).toBeDefined();
      choice!.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    expect(editors).toEqual([discovered]);
    expect(requests.map(({ method }) => method)).toEqual([
      'settings.general.fileApplications.read',
      'settings.general.fileApplications.read',
    ]);
    await render('system-default');
    expect(editor.textContent).toBe('系统默认应用');
    expect(editor.querySelector(systemIcon)).not.toBeNull();
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  } finally {
    await f.close();
  }
});

test('original Markdown path callbacks apply only to the automatic verified body while unsafe schemes, images and paused bodies remain inert', async () => {
  const f = fixture(),
    opened: string[] = [];
  const content = [
    '[原文件](space%20%E9%9B%AA.txt) [外链](https://example.com) [定位](#part)',
    '[交付文件](file:///outside "文件说明") [远程文件](file://host/share/file.txt)',
    '![图片](https://invalid/image.png)',
  ].join(' ');
  const message: Message = {
    id: 'message',
    sessionId: 's',
    runId: 'run',
    seq: '1',
    role: 'assistant',
    status: 'complete',
    content: 'PREVIEW',
    outputBody: {
      kind: 'model_output',
      executionId: 'model',
      complete: true,
      contentBytes: String(new TextEncoder().encode(content).byteLength),
      reasoningBytes: '0',
      toolCallCount: 0,
    },
  };
  const snapshot: ModelOutputSnapshot = {
    storeId: 'store',
    sessionId: 's',
    rootSessionId: 's',
    runId: 'run',
    executionId: 'model',
    originCommandId: 'command',
    rootWorkCommandId: 'command',
    rootWorkSeq: '1',
    attempt: 1,
    status: 'succeeded',
    bodyHash: 'a'.repeat(64),
    bodyBytes: '1',
    contentBytes: message.outputBody!.contentBytes,
    reasoningBytes: '0',
    snapshotCursor: '1',
    output: { content, reasoning: '', toolCalls: [], complete: true },
  };
  let reads = 0;
  let completeRead!: (value: ModelOutputSnapshot) => void;
  const render = (readOnly = false, suspended = false) =>
    act(async () =>
      f.root.render(
        <NativeModelOutputMessage
          message={message}
          storeId="store"
          suspended={suspended}
          onRead={() => {
            reads++;
            return new Promise((resolve) => {
              completeRead = resolve;
            });
          }}
          renderText={(text) => (
            <MessageContent
              text={text}
              openFile={readOnly ? undefined : (path) => opened.push(path)}
            />
          )}
        />,
      ),
    );
  const click = (text: string) =>
    act(async () =>
      [...f.host.querySelectorAll('button')].find((button) => button.textContent === text)!.click(),
    );
  try {
    await render();
    expect(reads).toBe(1);
    expect(f.host.querySelector('.file-link')).toBeNull();
    expect(f.host.querySelector('.model-output-message > button')).toBeNull();
    await act(async () => completeRead(snapshot));
    expect(reads).toBe(1);
    expect([...f.host.querySelectorAll('.file-link')].map((node) => node.textContent)).toEqual([
      '原文件',
      '交付文件',
    ]);
    await click('原文件');
    expect(opened).toEqual(['space 雪.txt']);
    expect(f.host.querySelectorAll('img')).toHaveLength(0);
    expect(f.host.querySelector('a')!.getAttribute('href')).toBe('https://example.com');
    const fileLink = f.host.querySelector('.file-link')!;
    await render(true);
    expect(f.host.querySelector('.file-link')).toBe(fileLink);
    expect(fileLink.getAttribute('aria-disabled')).toBe('true');
    await click('原文件');
    expect(opened).toEqual(['space 雪.txt']);
    await render();
    expect(f.host.querySelector('.file-link')).toBe(fileLink);
    expect(fileLink.getAttribute('aria-disabled')).toBeNull();
    await click('原文件');
    expect(opened).toEqual(['space 雪.txt', 'space 雪.txt']);
    await click('交付文件');
    expect(opened).toEqual(['space 雪.txt', 'space 雪.txt', '/outside']);
    await render(true, true);
    expect(f.host.querySelector('.message-markdown')!.textContent).toBe('PREVIEW');
    expect(reads).toBe(1);
    expect(opened).toHaveLength(3);
  } finally {
    await f.close();
  }
});

test('network TLS preference reads and saves explicit toggles for the active store', async () => {
  const f = fixture();
  let enabled = false;
  const bridge = {
    async request(req: NativeRequest) {
      if (
        req.method !== 'settings.general.mcpTls.read' &&
        req.method !== 'settings.general.mcpTls.save'
      )
        return null;
      expect(req.expectedStoreId).toBe('store');
      if (req.method === 'settings.general.mcpTls.save') enabled = req.enabled;
      return { kind: 'settings.general.mcpTls', storeId: 'store', enabled };
    },
  } as NativeBridge;
  try {
    await act(async () =>
      f.root.render(<NativeEnvironmentSettings bridge={bridge} generation={1} storeId="store" />),
    );
    expect(f.host.querySelector('[aria-label="跳过 SSL 证书校验"]')).toBeNull();
    await act(async () =>
      f.root.render(<NativeNetworkSettings bridge={bridge} generation={1} storeId="store" />),
    );
    expect(f.host.querySelector('section[aria-label="网络与安全"]')).not.toBeNull();
    const button = f.host.querySelector<HTMLButtonElement>('[aria-label="跳过 SSL 证书校验"]')!;
    expect(button.getAttribute('aria-checked')).toBe('false');
    for (const next of [true, false]) {
      await act(async () => button.click());
      expect(enabled).toBe(next);
      expect(button.getAttribute('aria-checked')).toBe(String(next));
    }
  } finally {
    await f.close();
  }
});

test('Windows asks once at startup, discards stale replies and lets the user retry after refusal', async () => {
  const { useSandboxGuard } = await import('../../src/desktop/use-sandbox-guard');
  const f = fixture();
  const delayed = Promise.withResolvers<unknown>();
  let status = 'offer',
    calls = 0,
    reads = 0;
  const bridge = {
    async request(request: NativeRequest) {
      if (request.method === 'settings.general.sandbox.read') reads++;
      else if (request.method === 'settings.general.sandbox.enable') {
        calls++;
        if (calls === 1) return delayed.promise;
        status = calls === 2 ? 'hidden' : 'ready';
      }
      return { kind: 'settings.general.sandbox', status };
    },
  } as NativeBridge;
  const observed: string[] = [];
  let guard: ReturnType<typeof useSandboxGuard>;
  function Surface({ generation, windows }: { generation: number; windows: boolean }) {
    guard = useSandboxGuard(bridge, generation, windows, {
      async refreshPermission() {
        observed.push(status);
      },
      onFailure: () => observed.push('failed'),
    });
    return null;
  }
  const render = (generation: number, windows = true) =>
    act(async () => f.root.render(<Surface generation={generation} windows={windows} />));
  try {
    await render(1, false);
    expect(reads).toBe(0);
    await render(1);
    expect(calls).toBe(1);
    expect(guard?.busy).toBe(true);
    await act(async () => {
      guard?.enable();
      window.dispatchEvent(new f.dom.window.Event('focus'));
    });
    expect(calls).toBe(1);
    await render(2);
    expect(guard?.busy).toBe(false);
    await act(async () => delayed.resolve({ kind: 'settings.general.sandbox', status: 'ready' }));
    expect(guard?.busy).toBe(false);
    expect(observed).toEqual([]);
    await render(3);
    expect(calls).toBe(1);
    await act(async () => guard?.enable());
    expect(guard?.busy).toBe(false);
    expect(guard?.failed).toBe(false);
    await act(async () => guard?.enable());
    expect(guard).toBeUndefined();
    expect(calls).toBe(3);
    expect(observed).toEqual(['ready']);
    status = 'hidden';
    await act(async () => {
      window.dispatchEvent(new f.dom.window.Event('focus'));
    });
    expect(guard?.failed).toBe(false);
    status = 'ready';
    await act(async () => {
      window.dispatchEvent(new f.dom.window.Event('focus'));
    });
    expect(guard).toBeUndefined();
    expect(observed).toEqual(['ready', 'hidden', 'ready']);
    expect(calls).toBe(3);
  } finally {
    await f.close();
  }
});

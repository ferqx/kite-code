import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { NativeGoogleWorkspaceService as Service } from '../../src/google-workspace-bridge';
import type { NativeSettingsRequestPort } from '../../src/native-bridge';
import { prepareDesktopDom } from '../native-page-dom.fixture';

type Request = { method: string; generation: number; service?: string };
const initial = {
  kind: 'settings.googleWorkspace',
  configured: true,
  services: ['drive', 'calendar', 'docs', 'sheets', 'gmail'].map((service) => ({
    service,
    state: 'not_connected',
  })),
};
function connected(service: string) {
  return {
    ...initial,
    services: initial.services.map((row) =>
      row.service === service ? { ...row, state: 'connected', toolCount: 2 } : row,
    ),
  };
}
async function fixture(
  request: (input: Request) => Promise<unknown>,
  run: (
    host: HTMLElement,
    render: (generation?: number, service?: Service) => Promise<void>,
    button: (name: string) => HTMLButtonElement,
  ) => Promise<void>,
) {
  const dom = new JSDOM('<!doctype html><main id="root"></main>', { pretendToBeVisual: true });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  const restore = prepareDesktopDom(dom);
  const prior = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    prior.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const { NativeGoogleWorkspace } = await import('../../src/native-google-workspace');
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const bridge = { request } as unknown as NativeSettingsRequestPort;
  const names = {
    drive: 'Google Drive',
    docs: 'Google Docs',
    sheets: 'Google Sheets',
    calendar: 'Google Calendar',
    gmail: 'Gmail',
  };
  const render = async (generation = 1, service: Service = 'drive') => {
    await act(async () =>
      root.render(
        <NativeGoogleWorkspace
          key={service}
          bridge={bridge}
          generation={generation}
          capabilities={[{ service, name: names[service], description: '只读' }]}
          name={names[service]}
        />,
      ),
    );
  };
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find(
      (item) => (item.getAttribute('aria-label') ?? item.textContent) === name,
    )!;
  try {
    await run(host, render, button);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    restore();
  }
}
async function press(button: HTMLButtonElement) {
  await act(async () => button.click());
}

test('Google Workspace imports through Native and does not claim connected from configuration alone', async () => {
  const calls: Request[] = [];
  await fixture(
    async (input) => {
      calls.push(input);
      return {
        ...initial,
        configured: input.method !== 'settings.googleWorkspace.read',
        clientMode: 'personal',
        canImportClient: true,
      };
    },
    async (host, render, button) => {
      await render(3);
      expect(button('连接 Google Drive')).toBeUndefined();
      expect(button('检查状态')).toBeUndefined();
      await press(button('导入客户端配置'));
      expect(calls.at(-1)).toEqual({ method: 'settings.googleWorkspace.import', generation: 3 });
      expect(button('连接 Google Drive').disabled).toBeFalse();
      expect(host.textContent).not.toContain('已连接');
      expect(host.querySelector('input')).toBeNull();
    },
  );
});

test('switching to another service keeps its own controls and ignores a previous panel completion', async () => {
  const drive = Promise.withResolvers<unknown>();
  const calls: Request[] = [];
  await fixture(
    async (input) => {
      calls.push(input);
      if (input.method === 'settings.googleWorkspace.read') return initial;
      return input.service === 'drive' ? drive.promise : connected('docs');
    },
    async (host, render, button) => {
      await render(1, 'drive');
      await press(button('连接 Google Drive'));
      expect(button('连接 Google Drive').disabled).toBeTrue();
      await render(1, 'docs');
      expect(button('连接 Google Drive')).toBeUndefined();
      expect(button('导入客户端配置')).toBeUndefined();
      expect(button('连接 Google Docs').disabled).toBeFalse();
      await press(button('连接 Google Docs'));
      await act(async () => drive.resolve(connected('drive')));
      expect(button('断开 Google Docs')).toBeDefined();
      expect(host.textContent?.match(/已连接/g)).toHaveLength(1);
      expect(calls.filter(({ service }) => service).map(({ service }) => service)).toEqual([
        'drive',
        'docs',
      ]);
    },
  );
});

test('unknown operation result requires status check before retry; successful check restores controls', async () => {
  await fixture(
    async (input) => {
      if (input.method === 'settings.googleWorkspace.connect')
        throw Error('token secret must not leak');
      return initial;
    },
    async (host, render, button) => {
      await render();
      await press(button('连接 Google Drive'));
      expect(host.textContent).toContain('暂时无法确认操作结果');
      expect(host.textContent).not.toContain('token secret');
      expect(button('连接 Google Drive').disabled).toBeTrue();
      await press(button('检查状态'));
      expect(button('连接 Google Drive').disabled).toBeFalse();
    },
  );
});

test('late service completion cannot change another Native generation', async () => {
  const drive = Promise.withResolvers<unknown>();
  await fixture(
    async (input) =>
      input.method === 'settings.googleWorkspace.connect' ? drive.promise : initial,
    async (host, render, button) => {
      await render(1);
      await press(button('连接 Google Drive'));
      await render(2);
      await act(async () => drive.resolve(connected('drive')));
      expect(host.textContent).not.toContain('已连接');
      expect(button('连接 Google Drive').disabled).toBeFalse();
    },
  );
});

test('configured client is reused and disconnect targets only the displayed service', async () => {
  const calls: Request[] = [];
  await fixture(
    async (input) => {
      calls.push(input);
      return input.method === 'settings.googleWorkspace.disconnect' ? initial : connected('docs');
    },
    async (host, render, button) => {
      await render(1, 'docs');
      expect(button('导入客户端配置')).toBeUndefined();
      expect(button('断开 Google Docs')).toBeDefined();
      await press(button('断开 Google Docs'));
      expect(calls.at(-1)).toEqual({
        method: 'settings.googleWorkspace.disconnect',
        service: 'docs',
        generation: 1,
      });
      expect(host.textContent).not.toContain('已连接');
      expect(button('连接 Google Docs')).toBeDefined();
    },
  );
});

test('server failed state is not presented as connected and permits another connection attempt', async () => {
  await fixture(
    async (input) =>
      input.method === 'settings.googleWorkspace.read'
        ? initial
        : {
            ...initial,
            services: initial.services.map((row) =>
              row.service === 'sheets'
                ? { ...row, state: 'failed', message: '授权未完成，请重新连接。' }
                : row,
            ),
          },
    async (host, render, button) => {
      await render(1, 'sheets');
      await press(button('连接 Google Sheets'));
      expect(host.textContent).toContain('授权未完成，请重新连接。');
      expect(host.textContent).not.toContain('已连接');
      expect(button('连接 Google Sheets').disabled).toBeFalse();
    },
  );
});

test('Gmail connects only its own service and does not expose other Google controls', async () => {
  const calls: Request[] = [];
  await fixture(
    async (input) => {
      calls.push(input);
      return input.method === 'settings.googleWorkspace.read' ? initial : connected('gmail');
    },
    async (host, render, button) => {
      await render(1, 'gmail');
      await press(button('连接 Gmail'));
      expect(calls.at(-1)).toEqual({
        method: 'settings.googleWorkspace.connect',
        service: 'gmail',
        generation: 1,
      });
      expect(button('断开 Gmail')).toBeDefined();
      expect(button('连接 Google Drive')).toBeUndefined();
      expect(host.querySelectorAll('li')).toHaveLength(1);
    },
  );
});

test('a release with the Kite OAuth app never asks a user to import their own app', async () => {
  await fixture(
    async () => ({ ...initial, clientMode: 'kite' }),
    async (host, render, button) => {
      await render(1, 'gmail');
      expect(host.textContent).toContain('选择要连接的服务，然后用你的 Google 账号授权');
      expect(button('连接 Gmail').disabled).toBeFalse();
      expect(button('导入客户端配置')).toBeUndefined();
      expect(button('检查状态')).toBeUndefined();
    },
  );
});

test('a release without the Kite OAuth app does not fall back to personal import', async () => {
  await fixture(
    async () => ({ ...initial, clientMode: 'unavailable', configured: false, services: [] }),
    async (host, render, button) => {
      await render(1, 'gmail');
      expect(host.textContent).toContain('此版本尚未开放 Kite 的 Google 连接');
      expect(button('连接 Gmail')).toBeUndefined();
      expect(button('导入客户端配置')).toBeUndefined();
    },
  );
});

test('normal development launch does not expose import or fake connection controls', async () => {
  await fixture(
    async () => ({ ...initial, clientMode: 'personal', configured: false }),
    async (host, render, button) => {
      await render();
      expect(host.textContent).toContain('此版本尚未提供 Google 连接');
      expect(host.textContent).not.toContain('OAuth JSON');
      expect(button('连接 Google Drive')).toBeUndefined();
      expect(button('导入客户端配置')).toBeUndefined();
      expect(button('检查状态')).toBeUndefined();
    },
  );
});

test('initial read failure only offers status recovery; successful read returns to normal UI', async () => {
  let reads = 0;
  await fixture(
    async () => {
      if (++reads === 1) throw Error('fixture-unavailable');
      return { ...initial, clientMode: 'kite' };
    },
    async (host, render, button) => {
      await render();
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('暂时无法读取');
      const alert = host.querySelector('[role="alert"]')!;
      for (const [locale, label] of [
        ['en-US', 'Status unavailable. Retry.'],
        ['zh-CN', '暂时无法读取'],
      ] as const) {
        await act(() => {
          Object.defineProperty(window.navigator, 'language', {
            configurable: true,
            value: locale,
          });
          window.dispatchEvent(new window.Event('languagechange'));
        });
        expect(alert.textContent).toContain(label);
        expect(reads).toBe(1);
      }
      expect(button('连接 Google Drive')).toBeUndefined();
      await press(button('检查状态'));
      expect(button('检查状态')).toBeUndefined();
      expect(button('连接 Google Drive').disabled).toBeFalse();
    },
  );
});

test('an uncertain service receipt exposes status recovery without permitting a duplicate attempt', async () => {
  await fixture(
    async (input) =>
      input.method === 'settings.googleWorkspace.read'
        ? initial
        : {
            ...initial,
            services: [
              {
                service: 'drive',
                state: 'failed',
                message: 'google_workspace_outcome_unknown',
              },
            ],
          },
    async (host, render, button) => {
      await render();
      await press(button('连接 Google Drive'));
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('暂时无法确认');
      expect(button('连接 Google Drive').disabled).toBeTrue();
      await press(button('检查状态'));
      expect(button('连接 Google Drive').disabled).toBeFalse();
      expect(button('检查状态')).toBeUndefined();
    },
  );
});

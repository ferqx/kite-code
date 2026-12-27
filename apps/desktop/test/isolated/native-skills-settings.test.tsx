import { expect, test } from 'bun:test';
import type { UserSkillCataloguePage } from '@kite-ai/client';
import { translate } from '@kite-ai/i18n';
import { JSDOM } from 'jsdom';
import { act, type RefObject } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  NativeBridge,
  NativeRequest,
  NativeSkillsPage,
  NativeSkillsRequest,
} from '../../src/native-bridge';
import { prepareDesktopDom } from '../native-page-dom.fixture';
import { selectAction } from './native-plugins-settings-dom/fixture';

type GlobalView = {
  surface?: 'controls';
  onTry?(draft: string): void;
  storeId?: string;
  canRead?: boolean;
  generation?: number;
  onError?: (message: string) => void;
};
const entries: UserSkillCataloguePage['entries'] = Array.from({ length: 303 }, (_, index) => ({
  id: `skill-${String(index).padStart(3, '0')}`,
  name: `Skill ${index}`,
  description: `摘要 ${index} 保留全文\n尾部🙂`,
  source: { scope: 'user', origin: '.agents' },
  version: 'a'.repeat(64),
  enabled: true,
  state: 'available',
  reason: null,
  requiredCapabilities: [],
  missingCapabilities: [],
}));
function result(
  request: NativeSkillsRequest,
  rows = entries,
  options: Partial<UserSkillCataloguePage> = {},
): NativeSkillsPage {
  return {
    kind: 'settings.skills.page',
    readId: request.readId,
    scope: {
      generation: request.generation,
      storeId: 'store',
    },
    page: {
      version: 1,
      storeId: 'store',
      scope: 'user',
      revision: 'b'.repeat(64),
      availability: 'available',
      reason: null,
      entries: rows,
      nextAfterId: null,
      complete: true,
      ...options,
    },
  };
}
async function fixture(
  run: (
    host: HTMLElement,
    root: ReturnType<typeof createRoot>,
    render: (bridge: NativeBridge, view?: GlobalView) => Promise<void>,
    panelHost: HTMLElement,
    editorControl: RefObject<{ close: () => void } | null>,
  ) => Promise<void>,
) {
  const dom = new JSDOM(
    '<!doctype html><input id="search" type="search" aria-label="搜索技能"><main id="root"></main><div id="panel"></div>',
    {
      pretendToBeVisual: true,
    },
  );
  const restoreLayout = prepareDesktopDom(dom);
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {} });
  const prior = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    prior.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  // Radix snapshots document availability at import time; run this suite in its own process.
  const { NativeSkillsSettings } = await import('../../src/native-skills-settings');
  const host = dom.window.document.getElementById('root')!,
    panelHost = dom.window.document.getElementById('panel')!,
    root = createRoot(host);
  const prepared = new WeakSet<NativeBridge>();
  const listFocus = { current: dom.window.document.getElementById('search') };
  const editorControl: RefObject<{ close: () => void } | null> = { current: null };
  try {
    await run(
      host,
      root,
      async (bridge, view = {}) => {
        if (!prepared.has(bridge)) {
          const request = bridge.request.bind(bridge);
          bridge.request = async (input) =>
            input.method === 'settings.skills.projects'
              ? Promise.reject(new Error('project catalogue unavailable'))
              : request(input);
          prepared.add(bridge);
        }
        await act(async () =>
          root.render(
            <NativeSkillsSettings
              surface={view.surface ?? 'catalogue'}
              onTry={view.onTry}
              marketplaces={[]}
              listFocus={listFocus}
              bridge={bridge}
              generation={view.generation ?? 1}
              storeId={view.storeId ?? 'store'}
              canRead={view.canRead}
              panelHost={panelHost}
              editorControl={editorControl}
              onError={view.onError}
            />,
          ),
        );
      },
      panelHost,
      editorControl,
    );
  } finally {
    await act(async () => root.unmount());
    // Radix restores focus in a timer. Finish it before replacing the DOM globals.
    await new Promise((resolve) => setTimeout(resolve, 0));
    dom.window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    restoreLayout();
  }
}
const bridgeOf = (request: (request: NativeSkillsRequest) => Promise<NativeSkillsPage | null>) =>
  ({
    request: (value: NativeSkillsRequest) => {
      if (value.method === 'settings.skills.document.close') return Promise.resolve(null);
      if (value.method === 'settings.skills.document')
        return Promise.reject(Error('capability_unavailable'));
      return request(value);
    },
    watch: () => () => undefined,
  }) as NativeBridge;
const refresh = async (bridge: NativeBridge) => {
  const { notifyNativeSkillMutation } = await import('../../src/native-skill-mutations');
  await act(async () => notifyNativeSkillMutation(bridge, { generation: 1, storeId: 'store' }));
};

test('skill trial preserves the selected id and detail actions stay outside the reading area', async () => {
  await fixture(async (host, _root, render, panel) => {
    const drafts: string[] = [];
    await render(
      bridgeOf(async (request) =>
        request.method === 'settings.skills.open' ? result(request, entries.slice(0, 1)) : null,
      ),
      { onTry: (draft) => drafts.push(draft) },
    );
    await openDetail(host, 'Skill 0');
    const viewport = panel.querySelector('.skill-reading-viewport')!;
    expect(viewport.querySelector('.skill-document')).toBeTruthy();
    expect(viewport.contains(button(panel, '启用 Skill 0'))).toBe(false);
    expect(button(panel, '启用 Skill 0').getAttribute('aria-checked')).toBe('true');
    await act(async () => button(panel, '立即试用').click());
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toContain('（skill-000）');
  });
});

const openDetail = async (host: HTMLElement, name: string) =>
  act(async () =>
    host.querySelector<HTMLButtonElement>(`[aria-label="查看 ${name} 详情"]`)!.click(),
  );

const button = (host: HTMLElement, label: string) =>
  [...host.querySelectorAll('button')].find(
    (value) => value.textContent === label || value.getAttribute('aria-label') === label,
  )!;

test('only an installed Skill can be uninstalled, and the directory refreshes after closing its detail', async () =>
  fixture(async (host, _root, render, panel, editorControl) => {
    const { notifyNativeSkillMutation } = await import('../../src/native-skill-mutations');
    const errors: string[] = [];
    const document = host.ownerDocument;
    const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
    const managed: UserSkillCataloguePage['entries'][number] = {
      ...entries[0]!,
      id: 'user-skill.example',
      name: 'Example',
      source: { scope: 'user', origin: '.kite-code' },
    };
    const builtin = { ...entries[0]!, id: 'browser-use', name: 'browser-use', source: null };
    const configured = { ...entries[0]!, id: 'user-skill.custom', name: 'Custom' };
    const calls: Extract<NativeRequest, { method: 'settings.skills.uninstall' }>[] = [];
    let installed = true;
    let finishUninstall!: () => void;
    let refreshes = 0;
    const bridge: NativeBridge = {
      request: async (request) => {
        switch (request.method) {
          case 'settings.skills.open':
            refreshes++;
            return result(request, [builtin, configured, ...(installed ? [managed] : [])]);
          case 'settings.skills.uninstall':
            calls.push(request);
            if (calls.length === 1) {
              managed.version = 'c'.repeat(64);
              throw Error('skill_marketplace_version_changed');
            }
            await new Promise<void>((resolve) => {
              finishUninstall = resolve;
            });
            installed = false;
            return {
              kind: 'settings.skills.uninstall',
              result: { status: 'uninstalled', skillId: managed.id },
            };
          default:
            return null;
        }
      },
      watch: () => () => undefined,
    };
    await render(bridge, { onError: (message) => errors.push(message) });
    for (const name of ['browser-use', 'Custom']) {
      await openDetail(host, name);
      expect(button(panel, '删除')).toBeUndefined();
      expect(button(panel, '更多技能操作').disabled).toBe(true);
    }

    await openDetail(host, 'Example');
    await selectAction(button(panel, '更多技能操作'), '删除');
    expect(dialog()?.textContent).toContain('删除「Example」？');
    expect(dialog()?.textContent).toContain('该 Skill 及其配套文件将移到系统废纸篓。');
    expect(panel.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.activeElement).toBe(button(dialog()!, '取消'));
    await act(async () => button(dialog()!, '取消').click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(calls).toHaveLength(0);
    expect(document.activeElement === button(panel, '更多技能操作')).toBe(true);

    await selectAction(button(panel, '更多技能操作'), '删除');
    await act(async () => {
      dialog()!.dispatchEvent(
        new document.defaultView!.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(dialog()).toBeNull();
    expect(calls).toHaveLength(0);
    expect(document.activeElement === button(panel, '更多技能操作')).toBe(true);

    await selectAction(button(panel, '更多技能操作'), '删除');
    await act(async () => button(dialog()!, '确认删除').click());
    expect(calls[0]).toEqual({
      method: 'settings.skills.uninstall',
      generation: 1,
      selection: { skillId: managed.id, skillVersion: 'a'.repeat(64) },
    });
    expect(errors.at(-1)).toContain('请刷新目录');
    expect(panel.querySelector('[role="alert"]')).toBeNull();
    expect(dialog()).toBeNull();
    await act(async () => button(panel, '刷新目录').click());
    expect(refreshes).toBe(2);

    await selectAction(button(panel, '更多技能操作'), '删除');
    const confirm = button(dialog()!, '确认删除');
    await act(async () => {
      confirm.click();
      confirm.click();
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.selection.skillVersion).toBe('c'.repeat(64));
    expect(confirm.disabled).toBe(true);
    expect(confirm.getAttribute('aria-busy')).toBe('true');
    expect(confirm.querySelector('[data-button-spinner][data-active]')).not.toBeNull();
    expect(button(dialog()!, '取消').disabled).toBe(true);
    await act(async () => {
      document.dispatchEvent(
        new document.defaultView!.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(dialog()).not.toBeNull();
    expect(button(panel, '更多技能操作').disabled).toBe(true);
    expect(
      button(panel, '更多技能操作').querySelector('[data-button-spinner][data-active]'),
    ).not.toBeNull();
    await act(async () => editorControl.current!.close());
    await openDetail(host, 'browser-use');
    await act(async () => finishUninstall());
    expect(refreshes).toBe(3);
    expect(host.textContent).not.toContain('Example');
    expect(panel.querySelector('article')?.getAttribute('aria-label')).toBe('browser-use 详情');

    installed = true;
    await act(async () => notifyNativeSkillMutation(bridge, { generation: 1, storeId: 'store' }));
    await openDetail(host, 'Example');
    await selectAction(button(panel, '更多技能操作'), '删除');
    await act(async () => button(dialog()!, '确认删除').click());
    await act(async () => finishUninstall());
    expect(panel.querySelector('article')).toBeNull();
    expect(host.ownerDocument.activeElement).toBe(host.ownerDocument.getElementById('search'));
    expect(host.textContent).not.toContain('Example');
  }));

test('uninstall completion refreshes only the matching remounted Skills reader', async () => {
  for (const replacement of [
    'same',
    'generation',
    'store',
    'bridge',
    'unavailable',
    'unmounted',
    'failure',
  ] as const) {
    await fixture(async (host, root, render, panel) => {
      const errors: string[] = [];
      const onError = (message: string) => errors.push(message);
      const managed: UserSkillCataloguePage['entries'][number] = {
        ...entries[0]!,
        id: 'user-skill.example',
        name: 'Example',
        source: { scope: 'user' as const, origin: '.kite-code' },
      };
      let installed = true;
      let storeId = 'store';
      let reads = 0;
      let mutations = 0;
      let finish!: () => void;
      const bridge: NativeBridge = {
        request: async (request) => {
          if (request.method === 'settings.skills.open') {
            reads++;
            const reply = result(request, installed ? [managed] : []);
            reply.scope.storeId = storeId;
            reply.page.storeId = storeId;
            return reply;
          }
          if (request.method === 'settings.skills.uninstall') {
            mutations++;
            await new Promise<void>((resolve) => {
              finish = resolve;
            });
            if (replacement === 'failure') throw Error('skill_marketplace_unavailable');
            installed = false;
            return {
              kind: 'settings.skills.uninstall',
              result: { status: 'uninstalled', skillId: managed.id },
            };
          }
          return null;
        },
        watch: () => () => undefined,
      };
      await render(bridge, { onError });
      await openDetail(host, 'Example');
      await selectAction(button(panel, '更多技能操作'), '删除');
      const dialog = host.ownerDocument.querySelector<HTMLElement>('[role="alertdialog"]')!;
      await act(async () => button(dialog, '确认删除').click());
      expect(mutations).toBe(1);
      // Leaving the directory unmounts the reader without cancelling the Main mutation.
      await act(async () => root.render(null));
      storeId = replacement === 'store' ? 'other-store' : 'store';
      const nextBridge = replacement === 'bridge' ? { ...bridge } : bridge;
      if (replacement !== 'unmounted')
        await render(nextBridge, {
          onError,
          storeId,
          generation: replacement === 'generation' ? 2 : 1,
          canRead: replacement !== 'unavailable',
        });
      const before = reads;
      const focus = replacement === 'same' ? host.ownerDocument.getElementById('search') : null;
      await act(async () => focus?.focus());
      const previousErrors = errors.length;
      await act(async () => finish());
      expect(errors).toHaveLength(previousErrors);
      expect(mutations).toBe(1);
      expect(reads).toBe(before + (replacement === 'same' ? 1 : 0));
      if (replacement === 'same') {
        expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(0);
        expect(panel.textContent).toBe('');
        expect(host.ownerDocument.activeElement).toBe(focus);
      }
      if (replacement === 'unmounted') {
        await render(bridge, { onError });
        expect(reads).toBe(before + 1);
        expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(0);
      }
    });
  }
});

test('Skill mutation subscriptions are scoped, released and do not replay old completions', async () => {
  const { notifyNativeSkillMutation, watchNativeSkillMutations } = await import(
    '../../src/native-skill-mutations'
  );
  const bridge = bridgeOf(async () => null);
  const scope = { generation: 1, storeId: 'store' };
  let calls = 0;
  const stop = watchNativeSkillMutations(bridge, scope, () => {
    calls++;
  });
  notifyNativeSkillMutation(bridge, { ...scope, generation: 2 });
  notifyNativeSkillMutation(bridge, { ...scope, storeId: 'other' });
  notifyNativeSkillMutation({ ...bridge }, scope);
  expect(calls).toBe(0);
  notifyNativeSkillMutation(bridge, scope);
  expect(calls).toBe(1);
  stop();
  notifyNativeSkillMutation(bridge, scope);
  expect(calls).toBe(1);
  const stopNext = watchNativeSkillMutations(bridge, scope, () => {
    calls++;
  });
  expect(calls).toBe(1);
  stop(); // A repeated cleanup cannot remove a newer subscription.
  notifyNativeSkillMutation(bridge, scope);
  expect(calls).toBe(2);
  stopNext();
  notifyNativeSkillMutation(bridge, scope);
  expect(calls).toBe(2);
});

test('Skills with empty or missing descriptions use the same fallback in the list and details', async () =>
  fixture(async (host, _root, render, panel) => {
    const rows = [null, '', '  \n  ', '第一行\n第二行', '长描述'.repeat(80)].map(
      (description, index) => ({
        ...entries[index]!,
        description,
      }),
    );
    await render(bridgeOf(async (request) => result(request, rows)));
    for (const row of rows) {
      const expected = row.description?.trim() || '无描述';
      expect(button(host, `查看 ${row.name} 详情`).textContent).toContain(expected);
      await openDetail(host, row.name!);
      expect(panel.querySelector('header h2 + .plugin-entry-summary')?.textContent).toBe(expected);
      expect(panel.querySelector('.skill-reading .plugin-entry-summary')).toBeNull();
    }
  }));

test('Skill details prioritize versioned Markdown, identify the builtin, and retire an old document without executing its content', async () =>
  fixture(async (host, _root, render, panelHost, editorControl) => {
    const calls: NativeSkillsRequest[] = [];
    let release!: () => void;
    let first = true;
    const rows: UserSkillCataloguePage['entries'] = [
      {
        ...entries[0]!,
        id: 'browser-use',
        name: 'browser-use',
        source: null,
        state: 'unavailable' as const,
        reason: 'skill_capability_missing' as const,
        requiredCapabilities: ['browser.execute'],
        missingCapabilities: ['browser.execute'],
      },
      entries[0]!,
    ];
    const bridge = {
      request: async (request: NativeSkillsRequest) => {
        calls.push(request);
        if (
          request.method === 'settings.skills.close' ||
          request.method === 'settings.skills.document.close'
        )
          return null;
        if (request.method !== 'settings.skills.document') return result(request, rows);
        if (first) {
          first = false;
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return {
          kind: 'settings.skills.document',
          readId: request.readId,
          scope: { generation: 1, storeId: 'store' },
          document: {
            storeId: 'store',
            skillId: request.skillId,
            skillVersion: request.skillVersion,
            revision: request.revision,
            body: `---\nname: hidden frontmatter\n---\n# ${request.skillId}\n\n1. 保留正文🙂\n2. 使用说明\n\n<script>window.skillExecuted = true</script>\n`,
          },
        };
      },
    } as NativeBridge;
    await render(bridge);
    const icons = host.querySelectorAll('.kite-skill-icon > svg');
    expect(icons).toHaveLength(2);
    const builtinIcon = icons[0]!.innerHTML;
    expect(icons[1]!.innerHTML).toBe(builtinIcon);
    await openDetail(host, 'browser-use');
    expect(panelHost.querySelector('.plugin-entry-source > svg')?.innerHTML).toBe(builtinIcon);
    expect(panelHost.textContent).toContain('来源：内置技能');
    expect(panelHost.querySelector('.skill-document')?.getAttribute('aria-busy')).toBe('true');
    expect(panelHost.textContent).not.toContain('所需功能');
    expect(host.querySelector('.provider-badge')).toBeNull();
    expect(panelHost.querySelector('.provider-badge')).toBeNull();
    expect(panelHost.textContent).not.toContain('当前环境未提供');
    expect(panelHost.textContent).not.toContain('skill_capability_missing');
    expect(panelHost.textContent).not.toContain('browser.execute');
    await openDetail(host, 'Skill 0');
    expect(panelHost.querySelector('.plugin-entry-source > svg')?.innerHTML).toBe(builtinIcon);
    expect(panelHost.querySelector('.provider-badge')).toBeNull();
    expect(panelHost.querySelector('.skill-document h1')?.textContent).toBe('skill-000');
    expect(panelHost.querySelector('.skill-document ol')?.textContent).toContain('保留正文🙂');
    expect(panelHost.querySelector('.skill-document')?.textContent).not.toContain(
      'hidden frontmatter',
    );
    expect(panelHost.querySelector('script')).toBeNull();
    expect(Reflect.get(host.ownerDocument.defaultView!, 'skillExecuted')).toBeUndefined();
    await act(async () => release());
    expect(panelHost.querySelector('.skill-document h1')?.textContent).toBe('skill-000');
    await openDetail(host, 'browser-use');
    expect(panelHost.querySelector('.skill-document h1')?.textContent).toBe('browser-use');
    const document = panelHost.querySelector('.skill-document');
    rows[0] = { ...rows[0]!, state: 'available', reason: null, missingCapabilities: [] };
    await refresh(bridge);
    expect(host.querySelector('.provider-badge')).toBeNull();
    expect(panelHost.querySelector('.provider-badge')).toBeNull();
    expect(panelHost.textContent).not.toContain('所需功能');
    expect(panelHost.querySelector('.skill-document')).toBe(document);
    expect(panelHost.textContent).not.toContain('已提供');
    await act(async () => editorControl.current!.close());
    expect(panelHost.textContent).toBe('');
    expect(host.ownerDocument.activeElement?.getAttribute('aria-label')).toBe(
      '查看 browser-use 详情',
    );
    expect(calls.filter((call) => call.method === 'settings.skills.document')).toHaveLength(3);
    expect(calls.filter((call) => call.method === 'settings.skills.document.close')).toHaveLength(
      3,
    );
    expect(calls.every((call) => call.method.startsWith('settings.skills.'))).toBe(true);
  }));

test('Skills DOM publishes all fixed-revision pages with useful details and no internal identifiers', async () =>
  fixture(async (host, _root, render, panelHost, editorControl) => {
    const rows = structuredClone(entries);
    rows[299]!.source = undefined;
    rows[300]!.source = { scope: 'user', origin: '.kite-code' };
    rows[300]!.state = 'unavailable';
    rows[300]!.reason = 'skill_path_denied';
    rows[301] = {
      ...rows[301]!,
      enabled: false,
      state: 'disabled',
      name: null,
      description: null,
      version: null,
      source: null,
    };
    rows[302] = {
      ...rows[302]!,
      state: 'unavailable',
      reason: 'skill_capability_missing',
      requiredCapabilities: ['files.read', 'files.write'],
      missingCapabilities: ['files.write'],
      source: { scope: 'user', origin: 'profile' },
    };
    let cursor = 0;
    const calls: NativeSkillsRequest[] = [];
    const bridge = bridgeOf(async (request) => {
      calls.push(request);
      if (request.method === 'settings.skills.close') return null;
      const items = rows.slice(cursor, cursor + 37);
      cursor += items.length;
      return result(request, items, {
        complete: cursor === rows.length,
        nextAfterId: cursor === rows.length ? null : items.at(-1)!.id,
      });
    });
    await render(bridge);
    expect(host.textContent).not.toContain('已发现的 Skills');
    for (const hidden of ['已完整读取', '工作区：', '可信配置来源', '状态不授予执行权限'])
      expect(host.textContent).not.toContain(hidden);
    expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(303);
    expect(host.textContent).toContain('摘要 302 保留全文\n尾部🙂');
    expect(host.textContent).toContain('个人技能');
    for (const [name, source] of [
      ['Skill 0', '个人 · .agents'],
      ['Skill 299', '未记录'],
      ['Skill 300', '个人 · .kite-code'],
      ['skill-301', '未提供来源信息'],
      ['Skill 302', '个人 · Profile Skills'],
    ] as const) {
      await openDetail(host, name);
      expect(panelHost.textContent).toContain(`来源：${source}`);
    }
    await act(async () => editorControl.current!.close());
    expect(host.querySelectorAll('summary')).toHaveLength(0);
    expect(host.querySelectorAll('input, textarea, select')).toHaveLength(0);
    expect(host.querySelector('[aria-label="查看 skill-301 详情"]')?.textContent).toContain(
      '已禁用',
    );
    expect(
      [...host.querySelectorAll('button')].some((value) =>
        /新增|添加|上传|安装|启用/.test(value.textContent ?? ''),
      ),
    ).toBe(false);
    expect(panelHost.textContent).toBe('');
    expect(host.textContent).not.toContain('缺少能力：files.write');
    await openDetail(host, 'Skill 302');
    expect(panelHost.querySelector('article')?.getAttribute('aria-label')).toBe('Skill 302 详情');
    expect(panelHost.textContent).toContain('摘要 302 保留全文\n尾部🙂');
    expect(panelHost.textContent).not.toContain('所需功能');
    expect(panelHost.textContent).not.toContain('files.read');
    expect(panelHost.textContent).not.toContain('files.write');
    expect(panelHost.querySelector('.provider-badge')).toBeNull();
    expect(panelHost.textContent).not.toContain('当前环境未提供');
    expect(panelHost.textContent).not.toContain('已提供');
    expect(panelHost.textContent).not.toContain('skill_capability_missing');
    expect(panelHost.querySelector('details')).toBeNull();
    for (const hidden of [
      '技术详情',
      '配置 ID',
      'skill-302',
      '版本：',
      'a'.repeat(64),
      '只读目录信息',
    ])
      expect(panelHost.textContent).not.toContain(hidden);
    expect(panelHost.querySelectorAll('input, textarea, select')).toHaveLength(0);
    await openDetail(host, 'skill-301');
    expect(panelHost.textContent).toContain('无描述');
    expect(panelHost.textContent).not.toContain('版本：');
    expect(panelHost.textContent).toContain('未提供来源信息');
    expect(panelHost.querySelector('.provider-badge')?.textContent).toBe('已禁用');
    expect(host.querySelector('[aria-label="查看 Skill 300 详情"]')?.textContent).toContain(
      '需处理',
    );
    await openDetail(host, 'Skill 300');
    expect(panelHost.querySelector('.provider-badge')?.textContent).toBe('需处理');
    expect(panelHost.textContent).toContain('无法访问技能所在位置。');
    expect(calls.filter((call) => call.method === 'settings.skills.next')).toHaveLength(8);
    expect(calls.at(-1)?.method).toBe('settings.skills.close');
    expect(
      calls.every((call) =>
        ['settings.skills.open', 'settings.skills.next', 'settings.skills.close'].includes(
          call.method,
        ),
      ),
    ).toBe(true);
    const count = calls.length;
    await render(bridge, { storeId: 'store', generation: 1 });
    expect(calls).toHaveLength(count);
  }));

test('same scope refresh failure retains the complete directory and detail without a partial new prefix', async () =>
  fixture(async (host, _root, render, panelHost) => {
    let pass = 0;
    const bridge = bridgeOf(async (request) => {
      if (request.method === 'settings.skills.close') return null;
      if (request.method === 'settings.skills.open') {
        pass++;
        return pass === 1
          ? result(request, entries.slice(0, 1))
          : result(request, entries.slice(1, 2), { complete: false, nextAfterId: entries[1]!.id });
      }
      throw Error('skill_catalogue_changed');
    });
    await render(bridge);
    expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(1);
    await openDetail(host, 'Skill 0');
    await refresh(bridge);
    expect(host.textContent).toContain(
      translate('zh-CN', 'settings', 'loadFailedLastCompleteListRetained'),
    );
    expect(host.querySelector('li button')?.textContent).toContain('Skill 0');
    expect(panelHost.textContent).toContain('暂时无法更新技能，保留上次读取的内容。');
    expect(panelHost.querySelector('h2')?.textContent).toBe('Skill 0');
    expect(host.textContent).not.toContain('摘要 1 保留全文');
    expect(host.querySelector('[role="alert"]')?.textContent).not.toContain(
      'skill_catalogue_changed',
    );
  }));

test('refresh retries a failed document at the same revision and does not reread a complete unchanged body', async () =>
  fixture(async (host, _root, render, panelHost) => {
    let reads = 0;
    const bridge = {
      request: async (request: NativeSkillsRequest) => {
        if (request.method.endsWith('.close')) return null;
        if (request.method !== 'settings.skills.document')
          return result(request, entries.slice(0, 1));
        if (++reads === 1) throw Error('temporary_read_failure');
        return {
          kind: 'settings.skills.document',
          readId: request.readId,
          scope: { generation: 1, storeId: 'store' },
          document: {
            storeId: 'store',
            skillId: request.skillId,
            skillVersion: request.skillVersion,
            revision: request.revision,
            body: '# 完整正文\n\n保留阅读',
          },
        };
      },
    } as NativeBridge;
    await render(bridge);
    await openDetail(host, 'Skill 0');
    expect(panelHost.textContent).toContain('暂时无法读取技能正文');
    await act(async () => button(panelHost, '重试读取正文').click());
    expect(panelHost.querySelector('.skill-document h1')?.textContent).toBe('完整正文');
    expect(reads).toBe(2);
    const document = panelHost.querySelector<HTMLElement>('.skill-document')!;
    document.scrollTop = 120;
    await refresh(bridge);
    expect(panelHost.querySelector('.skill-document')).toBe(document);
    expect(document.scrollTop).toBe(120);
    expect(reads).toBe(2);
  }));

test('malformed user configuration retains the complete directory and selected detail until correction', async () =>
  fixture(async (host, _root, render, panelHost) => {
    let pass = 0;
    const bridge = bridgeOf(async (request) => {
      if (request.method === 'settings.skills.close') return null;
      return ++pass === 1
        ? result(request, entries.slice(0, 1))
        : pass === 2
          ? result(request, [], {
              availability: 'unavailable',
              reason: 'configuration_unavailable',
            })
          : result(request, []);
    });
    await render(bridge);
    await openDetail(host, 'Skill 0');
    await refresh(bridge);
    expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(1);
    expect(host.textContent).toContain(
      translate('zh-CN', 'settings', 'loadFailedLastCompleteListRetained'),
    );
    expect(host.querySelector('[role="alert"]')?.textContent).not.toContain(
      'configuration_unavailable',
    );
    expect(panelHost.querySelector('h2')?.textContent).toBe('Skill 0');
    expect(panelHost.textContent).toContain('暂时无法更新技能，保留上次读取的内容。');
    await refresh(bridge);
    expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(0);
    expect(host.textContent).toContain('暂无个人技能');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  }));

test('available empty, unavailable source and missing capability have distinct readonly states', async () =>
  fixture(async (host, _root, render) => {
    let unavailable = true,
      calls = 0;
    const bridge = bridgeOf(async (request) => {
      if (request.method === 'settings.skills.close') return null;
      calls++;
      return result(
        request,
        [],
        unavailable ? { availability: 'unavailable', reason: 'configuration_unavailable' } : {},
      );
    });
    await render(bridge);
    expect(host.textContent).toContain(
      translate('zh-CN', 'settings', 'cannotReadSkillsCheckSettingsAnd'),
    );
    expect(host.textContent).not.toContain('没有可发现');
    unavailable = false;
    await refresh(bridge);
    expect(host.textContent).toContain('暂无个人技能');
    expect(host.textContent).not.toContain('目录当前不可用');
    expect(host.textContent).not.toContain('项目技能读取失败');
    expect(host.textContent).not.toContain('重试');
    await render(bridge, { canRead: false });
    expect(host.textContent).toContain('当前服务未提供 Skills 目录');
    expect(calls).toBe(2);
  }));

test('switching global Store closes the stalled old reader, ignores its late page and clears old facts immediately', async () =>
  fixture(async (host, root, render) => {
    let resolve!: (value: NativeSkillsPage) => void;
    let old!: NativeSkillsRequest;
    const held = new Promise<NativeSkillsPage>((done) => {
      resolve = done;
    });
    const calls: NativeSkillsRequest[] = [];
    const bridge = bridgeOf(async (request) => {
      calls.push(request);
      if (request.method === 'settings.skills.close') return null;
      if (request.method === 'settings.skills.open' && !old) {
        old = request;
        return held;
      }
      const value = result(request, [
        { ...entries[0]!, name: 'Other store', description: 'Other body' },
      ]);
      value.scope.storeId = 'other-store';
      value.page.storeId = 'other-store';
      return value;
    });
    await render(bridge);
    expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(0);
    await render(bridge, { storeId: 'other-store' });
    expect(
      calls.some((call) => call.method === 'settings.skills.close' && call.readId === old.readId),
    ).toBe(true);
    expect(host.querySelector('li button')?.textContent).toContain('Other store');
    await act(async () => resolve(result(old, entries)));
    expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(1);
    expect(host.textContent).not.toContain('摘要 302');
    await act(async () => root.unmount());
    expect(calls.filter((call) => call.method === 'settings.skills.close')).toHaveLength(2);
  }));

test('generation replacement cancels a stalled page and an unmounted page never publishes its late reply', async () =>
  fixture(async (host, root, render) => {
    const held: { request: NativeSkillsRequest; resolve: (value: NativeSkillsPage) => void }[] = [];
    const closed: string[] = [];
    const bridge = bridgeOf(async (request) => {
      if (request.method === 'settings.skills.close') {
        closed.push(request.readId);
        return null;
      }
      return new Promise<NativeSkillsPage>((resolve) => held.push({ request, resolve }));
    });
    await render(bridge);
    await render(bridge, { generation: 2 });
    expect(closed).toEqual([held[0]!.request.readId]);
    await act(async () => held[0]!.resolve(result(held[0]!.request, entries)));
    expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(0);
    await act(async () => root.unmount());
    expect(closed).toEqual(held.map((value) => value.request.readId));
    await act(async () => held[1]!.resolve(result(held[1]!.request, entries)));
    expect(host.textContent).toBe('');
  }));

test('Skill details open in the content pane and restore the selected row focus on close', async () =>
  fixture(async (host, root, render, panelHost, editorControl) => {
    const calls: NativeSkillsRequest[] = [];
    const bridge = bridgeOf(async (request) => {
      calls.push(request);
      return request.method === 'settings.skills.close'
        ? null
        : result(request, entries.slice(0, 2));
    });
    await render(bridge);
    const first = host.querySelector<HTMLButtonElement>('[aria-label="查看 Skill 0 详情"]')!;
    const second = host.querySelector<HTMLButtonElement>('[aria-label="查看 Skill 1 详情"]')!;
    expect(editorControl.current).toBeNull();
    await openDetail(host, 'Skill 0');
    expect(host.querySelector('aside')).toBeNull();
    expect(panelHost.querySelector('[role="dialog"]')).toBeNull();
    expect(panelHost.querySelector('article')?.getAttribute('aria-label')).toBe('Skill 0 详情');
    expect(panelHost.querySelector('aside')).toBeNull();
    expect(button(panelHost, '关闭')).toBeUndefined();
    expect(host.ownerDocument.activeElement).toBe(panelHost.querySelector('h2'));
    const count = calls.length;
    await openDetail(host, 'Skill 1');
    expect(panelHost.querySelector('h2')?.textContent).toBe('Skill 1');
    expect(panelHost.textContent).not.toContain('摘要 0 保留全文');
    expect(panelHost.querySelectorAll('article')).toHaveLength(1);
    expect(panelHost.querySelector('article')?.getAttribute('aria-label')).toBe('Skill 1 详情');
    expect(host.ownerDocument.activeElement).toBe(panelHost.querySelector('h2'));
    await act(async () => editorControl.current!.close());
    expect(panelHost.textContent).toBe('');
    expect(editorControl.current).toBeNull();
    expect(host.ownerDocument.activeElement).toBe(second);
    await openDetail(host, 'Skill 0');
    await act(async () => editorControl.current!.close());
    expect(host.ownerDocument.activeElement).toBe(first);
    await openDetail(host, 'Skill 1');
    await act(async () => editorControl.current!.close());
    expect(panelHost.textContent).toBe('');
    expect(editorControl.current).toBeNull();
    expect(host.ownerDocument.activeElement).toBe(second);
    expect(calls).toHaveLength(count);
    await openDetail(host, 'Skill 0');
    await act(async () => root.unmount());
    expect(panelHost.textContent).toBe('');
    expect(editorControl.current).toBeNull();
  }));

test('refresh keeps selected details busy without loading text and removes missing entry metadata', async () =>
  fixture(async (host, _root, render, panelHost, editorControl) => {
    let pass = 0;
    let pending!: NativeSkillsRequest;
    let resolve!: (value: NativeSkillsPage) => void;
    const bridge = bridgeOf(async (request) => {
      if (request.method === 'settings.skills.close') return null;
      if (++pass === 1) return result(request, entries.slice(0, 1));
      pending = request;
      return new Promise<NativeSkillsPage>((done) => {
        resolve = done;
      });
    });
    await render(bridge);
    await openDetail(host, 'Skill 0');
    await refresh(bridge);
    expect(host.querySelector('[aria-label="Skills 目录"]')?.getAttribute('aria-busy')).toBe(
      'true',
    );
    expect(host.textContent).not.toContain('正在读取');
    expect(panelHost.textContent).not.toContain('正在刷新');
    expect(panelHost.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(panelHost.querySelector('h2')?.textContent).toBe('Skill 0');
    expect(button(host, '重试读取技能')).toBeUndefined();
    await act(async () => resolve(result(pending, [])));
    expect(host.textContent).toContain('暂无个人技能');
    expect(panelHost.textContent).not.toContain('摘要 0 保留全文');
    expect(panelHost.textContent).toContain('该技能已移除，请返回列表重新选择。');
    await act(async () => editorControl.current!.close());
    expect(host.ownerDocument.activeElement).toBe(host.ownerDocument.getElementById('search'));
  }));

test.each([
  'store',
  'generation',
  'capability',
] as const)('%s changes clear open Skill details and reject late refresh responses', async (change) =>
  fixture(async (host, _root, render, panelHost, editorControl) => {
    let pass = 0;
    const held: { request: NativeSkillsRequest; resolve: (value: NativeSkillsPage) => void }[] = [];
    const closed: string[] = [];
    const bridge = bridgeOf(async (request) => {
      if (request.method === 'settings.skills.close') {
        closed.push(request.readId);
        return null;
      }
      if (++pass === 1) return result(request, entries.slice(0, 1));
      return new Promise<NativeSkillsPage>((resolve) => held.push({ request, resolve }));
    });
    await render(bridge);
    await openDetail(host, 'Skill 0');
    await refresh(bridge);
    const old = held[0]!;
    expect(panelHost.querySelector('h2')?.textContent).toBe('Skill 0');
    await render(bridge, {
      storeId: change === 'store' ? 'other-store' : 'store',
      generation: change === 'generation' ? 2 : 1,
      canRead: change !== 'capability',
    });
    expect(closed).toContain(old.request.readId);
    expect(panelHost.textContent).toBe('');
    expect(editorControl.current).toBeNull();
    expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(0);
    await act(async () => old.resolve(result(old.request, entries)));
    expect(panelHost.textContent).toBe('');
    expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(0);
    if (change !== 'capability') {
      const next = held[1]!;
      const value = result(next.request, [{ ...entries[0]!, description: 'New scope details' }]);
      if (change === 'store') {
        value.scope.storeId = 'other-store';
        value.page.storeId = 'other-store';
      }
      await act(async () => next.resolve(value));
      expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(1);
      expect(panelHost.textContent).toBe('');
      expect(editorControl.current).toBeNull();
      await openDetail(host, 'Skill 0');
      expect(panelHost.textContent).toContain('New scope details');
      expect(panelHost.textContent).not.toContain('摘要 0 保留全文');
    }
  }));

test('global Skills loads without any selection and never shows a Session prerequisite', async () =>
  fixture(async (host, _root, render, panelHost) => {
    const calls: NativeSkillsRequest[] = [];
    const bridge = bridgeOf(async (request) => {
      calls.push(request);
      return request.method === 'settings.skills.close'
        ? null
        : result(request, entries.slice(0, 1));
    });
    await render(bridge);
    expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(1);
    expect(host.textContent).toContain('Skill 0');
    expect(host.textContent).not.toMatch(/选择会话|工作区/);
    expect(button(host, '查看 Skill 0 详情').disabled).toBe(false);
    expect(panelHost.textContent).toBe('');
    expect(calls.map((request) => request.method)).toEqual([
      'settings.skills.open',
      'settings.skills.close',
    ]);
    expect(calls[0]).toEqual({
      method: 'settings.skills.open',
      generation: 1,
      readId: expect.any(String),
    });
  }));

test('initial read failure is distinct from an empty catalogue and hides unsafe error text', async () =>
  fixture(async (host, _root, render, panelHost) => {
    let fail = true;
    const bridge = bridgeOf(async (request) => {
      if (request.method === 'settings.skills.close') return null;
      if (fail) throw Error('/private/unsafe/skill-source.md');
      return result(request, []);
    });
    await render(bridge);
    expect(host.querySelector('[role="alert"]')?.textContent).not.toContain(
      'skill_catalogue_unavailable',
    );
    expect(host.textContent).toContain(
      translate('zh-CN', 'settings', 'loadFailedNoCompleteListYet'),
    );
    expect(host.textContent).not.toContain('/private/unsafe');
    expect(host.textContent).not.toContain('没有可发现');
    expect(panelHost.textContent).toBe('');
    fail = false;
    await act(async () => button(host, '重试读取技能').click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain('暂无个人技能');
  }));

test('the workbook skill appears as an installed builtin', async () => {
  await fixture(async (host, _root, render) => {
    await render(
      bridgeOf(async (request) =>
        result(request, [
          {
            id: 'office.xlsx',
            name: 'xlsx',
            description: 'Excel workbooks',
            source: null,
            version: 'c'.repeat(64),
            enabled: true,
            state: 'available',
            reason: null,
            requiredCapabilities: [],
            missingCapabilities: [],
          },
        ]),
      ),
    );
    expect(host.textContent).toContain('xlsx');
    expect(host.textContent).toContain('内置技能');
    expect(host.textContent).not.toContain('未提供来源信息');
  });
});

test('Skills keeps catalogue failures inline and preserves the last complete list', async () =>
  fixture(async (host, _root, render, panel) => {
    const errors: string[] = [];
    const view = { onError: (message: string) => errors.push(message) };
    let failCatalogue = false;
    const bridge: NativeBridge = {
      request: async (request) => {
        if (request.method === 'settings.skills.open') {
          if (failCatalogue) throw Error('/private/unsafe-source');
          return result(request, entries.slice(0, 1));
        }
        if (request.method === 'settings.skills.document') throw Error('skill_text_limit');
        return null;
      },
      watch: () => () => undefined,
    };
    await render(bridge, view);
    expect(errors).toEqual([]);
    await openDetail(host, 'Skill 0');
    expect(errors.at(-1)).toContain('正文较大');
    expect(panel.textContent).not.toContain('正文较大');
    failCatalogue = true;
    await refresh(bridge);
    expect(errors.every((message) => message.includes('正文较大'))).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      translate('zh-CN', 'settings', 'loadFailedLastCompleteListRetained'),
    );
    expect(host.querySelectorAll('.kite-marketplace-card')).toHaveLength(1);
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(panel.querySelector('[role="alert"]')).toBeNull();
    expect(errors.join(' ')).not.toContain('/private/');
  }));

test.each([
  'catalogue',
  'document',
  'uninstall',
] as const)('Skills %s failure keeps its issuing reporter when only presentation scope changes', async (operation) =>
  fixture(async (host, _root, render, panel) => {
    const target = {
      catalogue: 'settings.skills.open',
      document: 'settings.skills.document',
      uninstall: 'settings.skills.uninstall',
    }[operation];
    const managed = {
      ...entries[0]!,
      id: 'user-skill.example',
      name: 'Example',
      source: { scope: 'user' as const, origin: '.kite-code' as const },
    };
    let pendingCalls = 0;
    let reject!: (cause: Error) => void;
    const bridge: NativeBridge = {
      request: async (request) => {
        if (request.method === target) {
          if (++pendingCalls === 1)
            return new Promise((_resolve, fail) => {
              reject = fail;
            });
          throw Error('request_failed');
        }
        if (request.method === 'settings.skills.open') return result(request, [managed]);
        if (request.method === 'settings.skills.document')
          return {
            kind: 'settings.skills.document',
            readId: request.readId,
            scope: { generation: 1, storeId: 'store' },
            document: {
              storeId: 'store',
              skillId: request.skillId,
              skillVersion: request.skillVersion,
              revision: request.revision,
              body: '# Skill',
            },
          };
        return null;
      },
      watch: () => () => undefined,
    };
    let oldActive = true;
    let oldCalls = 0;
    const delivered: string[] = [];
    const oldReporter = (message: string) => {
      oldCalls++;
      if (oldActive) delivered.push(message);
    };
    const newReporter = (message: string) => delivered.push(message);
    const uninstall = async () => {
      await selectAction(button(panel, '更多技能操作'), '删除');
      const dialog = host.ownerDocument.querySelector<HTMLElement>('[role="alertdialog"]')!;
      await act(async () => button(dialog, '确认删除').click());
    };
    await render(bridge, { onError: oldReporter });
    if (operation === 'document' || operation === 'uninstall') await openDetail(host, 'Example');
    if (operation === 'uninstall') await uninstall();
    expect(pendingCalls).toBe(1);
    oldActive = false;
    await render(bridge, { onError: newReporter });
    expect(pendingCalls).toBe(1);
    await act(async () => reject(Error('old_presentation_failure')));
    if (operation === 'catalogue') {
      expect(oldCalls).toBe(0);
      expect(delivered).toEqual([]);
      expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
      await refresh(bridge);
      expect(pendingCalls).toBe(2);
      expect(delivered).toEqual([]);
      expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
      return;
    }
    expect(oldCalls).toBe(1);
    expect(delivered).toEqual([]);
    if (operation === 'document') await refresh(bridge);
    else {
      // Let the confirmation dialog restore focus before reopening the menu.
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(host.ownerDocument.activeElement).toBe(button(panel, '更多技能操作'));
      await uninstall();
    }
    expect(pendingCalls).toBe(2);
    expect(delivered).toHaveLength(1);
    expect(oldCalls).toBe(1);
  }));

test('confirmed personal skill toggle reconciles quietly without replacing rows or detail', async () => {
  await fixture(async (host, _root, render, panel) => {
    let reads = 0;
    let resolveRead!: (value: NativeSkillsPage) => void;
    let pendingRead!: NativeSkillsRequest;
    const revisions: string[] = [];
    const bridge = {
      request: async (request: NativeRequest) => {
        if (request.method === 'settings.skills.setEnabled') {
          revisions.push(request.revision);
          return null;
        }
        if (request.method === 'settings.skills.open') {
          reads++;
          if (reads === 1) return result(request, entries.slice(0, 2));
          pendingRead = request;
          return new Promise<NativeSkillsPage>((resolve) => {
            resolveRead = resolve;
          });
        }
        if (request.method === 'settings.skills.document') throw Error('capability_unavailable');
        return null;
      },
      watch: () => () => undefined,
    } as NativeBridge;
    await render(bridge);
    await openDetail(host, 'Skill 0');
    const row = host.querySelector('[aria-label="查看 Skill 0 详情"]');
    const toggle = button(panel, '启用 Skill 0');
    const detail = panel.firstElementChild;
    await act(async () => toggle.click());
    expect(reads).toBe(2);
    expect(host.querySelector('section')?.getAttribute('aria-busy')).toBeNull();
    expect(host.querySelector('[aria-label="查看 Skill 0 详情"]')).toBe(row);
    expect(panel.firstElementChild).toBe(detail);
    expect(button(panel, '启用 Skill 0')).toBe(toggle);
    // Keep the old authoritative state until the versioned read completes.
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await act(async () =>
      resolveRead(
        result(pendingRead, [{ ...entries[0]!, enabled: false, state: 'disabled' }, entries[1]!], {
          revision: 'c'.repeat(64),
        }),
      ),
    );
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(host.querySelector('[aria-label="查看 Skill 0 详情"]')).toBe(row);
    await act(async () => toggle.click());
    expect(revisions).toEqual(['b'.repeat(64), 'c'.repeat(64)]);
    await act(async () =>
      resolveRead(
        result(pendingRead, entries.slice(0, 2), {
          revision: 'd'.repeat(64),
        }),
      ),
    );
  });
});

test('quiet enablement reconciliation failure retains rows and blocks stale revision writes', async () => {
  await fixture(async (host, _root, render, panel) => {
    let reads = 0;
    const errors: string[] = [];
    const bridge = bridgeOf(async (request) => {
      if (request.method !== 'settings.skills.open') return null;
      if (++reads === 1) return result(request, entries.slice(0, 1));
      throw Error('skill_catalogue_changed');
    });
    await render(bridge, { onError: (message) => errors.push(message) });
    await openDetail(host, 'Skill 0');
    const row = host.querySelector('[aria-label="查看 Skill 0 详情"]');
    const { notifyNativeSkillMutation } = await import('../../src/native-skill-mutations');
    await act(async () =>
      notifyNativeSkillMutation(
        bridge,
        {
          generation: 1,
          storeId: 'store',
        },
        'enablement',
      ),
    );
    expect(host.querySelector('[aria-label="查看 Skill 0 详情"]')).toBe(row);
    expect(button(panel, '启用 Skill 0').disabled).toBe(true);
    expect(errors.every((message) => message.includes('技能正文'))).toBe(true);
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(button(host, '重试读取技能')).toBeTruthy();
  });
});

test('integration settings retry and reconcile only the selected built-in skill', async () => {
  await fixture(async (host, _root, render) => {
    let offline = true;
    const disabled = new Set<string>();
    const bridge: NativeBridge = {
      watch: () => () => undefined,
      request: async (request) => {
        if (request.method === 'settings.skills.setEnabled') {
          if (request.enabled) disabled.delete(request.skillId);
          else disabled.add(request.skillId);
        }
        if (request.method !== 'settings.skills.open') return null;
        if (offline) throw Error('offline');
        return result(
          request,
          ['browser-use', 'computer-use'].map((id) => ({
            ...entries[0]!,
            id,
            name: id,
            source: null,
            enabled: !disabled.has(id),
            state: disabled.has(id) ? 'disabled' : 'available',
          })),
        );
      },
    };
    const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await render(bridge, { surface: 'controls' });
    expect(host.textContent).toContain('重试');
    offline = false;
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelectorAll('[role="switch"]')).toHaveLength(2);
    const browser = toggle();
    expect(browser.getAttribute('aria-label')).toBe('允许控制浏览器');
    expect(browser.getAttribute('aria-checked')).toBe('true');
    await act(async () => browser.click());
    expect(disabled.has('browser-use')).toBe(true);
    expect(toggle()).toBe(browser);
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    const computer = host.querySelector<HTMLButtonElement>('[aria-label="允许操控电脑"]')!;
    expect(computer.getAttribute('aria-checked')).toBe('true');
    await act(async () => computer.click());
    expect(disabled.has('computer-use')).toBe(true);
    expect(computer.getAttribute('aria-checked')).toBe('false');
    await act(async () => browser.click());
    expect([...disabled]).toEqual(['computer-use']);
  });
});

test('computer access denial stays off and returning from System Settings rechecks access', async () => {
  await fixture(async (host, _root, render, panel) => {
    let granted = false;
    let disabled = false;
    const errors: string[] = [];
    const bridge: NativeBridge = {
      watch: () => () => undefined,
      request: async (request) => {
        if (request.method === 'settings.skills.setEnabled')
          throw Error('computer_access_required');
        if (request.method !== 'settings.skills.open') return null;
        return result(request, [
          {
            ...entries[0]!,
            id: 'computer-use',
            name: 'computer-use',
            source: null,
            enabled: granted && !disabled,
            requiredCapabilities: ['macos.accessibility'],
            missingCapabilities: granted ? [] : ['macos.accessibility'],
            state: granted && !disabled ? 'available' : 'disabled',
          },
        ]);
      },
    };
    await render(bridge, { surface: 'controls', onError: (message) => errors.push(message) });
    const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    await act(async () => toggle().click());
    expect(errors[0]).toContain('辅助功能');
    expect(host.textContent).not.toContain('尚未确认辅助功能权限');
    expect(host.textContent).not.toContain('打开授权引导');
    expect(host.textContent).not.toContain('重新检查权限');
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    for (granted of [true, false]) {
      await act(async () => {
        window.dispatchEvent(new window.Event('focus'));
      });
      expect(toggle().getAttribute('aria-checked')).toBe(String(granted));
      expect(host.querySelector('[aria-label=电脑操控授权]')).toBeNull();
    }
    await render(bridge);
    const card = button(host, '查看 computer-use 详情');
    expect(card.textContent).toContain('需辅助功能权限');
    card.focus();
    for (granted of [true, false]) {
      await act(async () => {
        window.dispatchEvent(new window.Event('focus'));
      });
      expect(button(host, '查看 computer-use 详情')).toBe(card);
      expect(host.ownerDocument.activeElement).toBe(card);
      expect(card.textContent?.includes('需辅助功能权限')).toBe(!granted);
      expect(card.textContent).not.toContain('已禁用');
    }
    await openDetail(host, 'computer-use');
    expect(panel.querySelector('.skill-document')?.textContent).toContain('系统设置');
    expect(button(panel, '启用 computer-use').getAttribute('aria-checked')).toBe('false');
    granted = true;
    disabled = true;
    await act(async () => {
      window.dispatchEvent(new window.Event('focus'));
    });
    expect(card.textContent).toContain('已禁用');
    expect(card.textContent).not.toContain('需辅助功能权限');
    expect(panel.querySelector('.skill-document')?.textContent).not.toContain('系统设置');
    expect(button(panel, '启用 computer-use').getAttribute('aria-checked')).toBe('false');
  });
});

test('failed refresh of an empty skills list shows only the inline retry until recovery', async () =>
  fixture(async (host, _root, render) => {
    let fail = false;
    const bridge = bridgeOf(async (request) => {
      if (request.method === 'settings.skills.close') return null;
      if (fail) throw Error('skill_catalogue_changed');
      return result(request, []);
    });
    await render(bridge);
    expect(host.querySelector('.provider-empty')).toBeTruthy();
    fail = true;
    await refresh(bridge);
    expect(host.querySelector('.provider-empty')).toBeNull();
    expect(host.querySelectorAll('[role="alert"] button')).toHaveLength(1);
    fail = false;
    await act(async () => button(host, '重试读取技能').click());
    expect(host.querySelector('.provider-empty')).toBeTruthy();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  }));

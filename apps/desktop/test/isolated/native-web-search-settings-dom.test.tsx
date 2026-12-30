import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { SearchDraft, SearchView } from '../../src/web-search-settings-model';
import { prepareDesktopDom } from '../native-page-dom.fixture';

const bootstrap = new JSDOM('<div></div>');
const previous = {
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
const { NativeWebSearchSettings } = await import('../../src/native-web-search-settings');
Object.assign(globalThis, previous);
bootstrap.window.close();
const view: SearchView = {
  revision: 'rev1',
  canWrite: true,
  bindingChoices: [
    { id: `bind-${'1'.repeat(64)}`, name: '我的 DeepSeek' },
    { id: `bind-${'2'.repeat(64)}`, name: '团队 DeepSeek' },
  ],
  draft: { mode: 'auto', providers: [] },
  derivedDeepSeek: { status: 'configured', label: '我的 DeepSeek' },
  route: { available: true, label: '自动（待核实）' },
};
test('one provider selector uses only Service choices and reconciles pending, stale, failed, disabled and read-only settings without probing', async () => {
  const dom = new JSDOM('<!DOCTYPE html><div class="kite-client"><div id="root"></div></div>', {
    pretendToBeVisual: true,
  });
  const restore = prepareDesktopDom(dom);
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  let reads = 0,
    tests = 0;
  const writes: SearchDraft[] = [];
  let save = async (_draft: SearchDraft): Promise<SearchView> => {
    throw Error('unexpected save');
  };
  const present = async (key: string, read: () => Promise<SearchView>) => {
    const port = {
      read: () => {
        reads++;
        return read();
      },
      save: async (_revision: string, draft: SearchDraft) => {
        writes.push(draft);
        return save(draft);
      },
      test: () => {
        tests++;
        throw Error('never search');
      },
    };
    await act(async () => root.render(<NativeWebSearchSettings key={key} port={port} />));
  };
  const text = () => host.textContent || '';
  try {
    let late!: (x: SearchView) => void;
    await present(
      'pending',
      () =>
        new Promise((r) => {
          late = r;
        }),
    );
    const hint = () => host.querySelector('.web-search-preferences small')!;
    const description = '按会话模型自动选择，或为所有会话手动绑定一个提供商。';
    expect(hint().textContent).toBe(description);
    expect(host.querySelector('[role="combobox"]')?.getAttribute('aria-describedby')).toBe(
      hint().id,
    );
    expect(host.querySelector('.web-search-preferences')?.getAttribute('aria-busy')).toBe('true');
    await present('configured', async () => view);
    await act(async () =>
      late({ ...view, derivedDeepSeek: { status: 'configured', label: 'STALE' } }),
    );
    const picker = () => host.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    const press = async (element: HTMLElement, key: string) => {
      await act(async () => {
        element.dispatchEvent(
          new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
        );
      });
    };
    async function choose(label: string) {
      await press(picker(), 'ArrowDown');
      const items = [...dom.window.document.querySelectorAll<HTMLElement>('[role="option"]')];
      expect(items.map((option) => option.textContent)).toEqual([
        '自动',
        '我的 DeepSeek',
        '团队 DeepSeek',
      ]);
      await press(items.find((item) => item.textContent === label)!, 'Enter');
      await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    }
    expect(host.querySelectorAll('[role="combobox"]')).toHaveLength(1);
    expect(picker().getAttribute('aria-label')).toBe('搜索提供商');
    expect(picker().textContent).toBe('自动');
    expect(hint().textContent).toBe(description);
    expect(text()).not.toContain('STALE');
    expect(text()).not.toContain('备用搜索');
    expect(host.querySelector('input,fieldset')).toBeNull();
    expect(text()).not.toContain('管理提供商');
    expect(host.querySelector('.web-search-preferences.settings-row')).toBeTruthy();
    expect(writes).toHaveLength(0);

    const pending = Promise.withResolvers<SearchView>();
    save = () => pending.promise;
    const original = picker();
    await choose('团队 DeepSeek');
    const draft: SearchDraft = {
      mode: 'provider',
      providerId: view.bindingChoices![1]!.id,
      providers: [],
    };
    expect(writes).toEqual([draft]);
    expect(picker()).toBe(original);
    expect(hint().textContent).toBe(description);
    expect(picker().disabled).toBe(true);
    expect(picker().textContent).toContain('团队 DeepSeek');
    await act(async () => pending.resolve({ ...view, revision: 'rev2', draft }));
    expect(picker().disabled).toBe(false);
    expect(picker().textContent).toContain('团队 DeepSeek');
    expect(hint().textContent).toBe(description);
    save = async () => view;
    await choose('自动');
    expect(writes[1]).toEqual({ mode: 'auto', providers: [] });
    expect(picker().textContent).toBe('自动');

    save = async () => {
      throw Error('lost');
    };
    await choose('我的 DeepSeek');
    expect(writes).toHaveLength(3);
    expect(picker().textContent).toBe('自动');
    expect(host.querySelector('[role=alert]')?.textContent).toContain('未能保存');
    expect(hint().textContent).toBe(description);
    let latest = view;
    await present('unknown', async () => latest);
    latest = { ...view, draft };
    await choose('团队 DeepSeek');
    expect(picker().textContent).toContain('团队 DeepSeek');
    expect(host.querySelector('[role=alert]')).toBeNull();
    expect(writes).toHaveLength(4);
    await present('stale', async () => ({ ...view, draft, bindingChoices: [] }));
    expect(picker().textContent).toBe('绑定不可用');
    expect(hint().textContent).toBe(description);
    expect(text()).toContain('重新绑定');
    expect(picker().disabled).toBe(false);
    expect(text()).not.toContain('团队 DeepSeek');
    await present('empty', async () => ({ ...view, bindingChoices: [] }));
    expect(picker().disabled).toBe(false);
    expect(hint().textContent).toBe(description);
    expect(text()).not.toContain('暂无可手动绑定');
    await press(picker(), 'ArrowDown');
    const menu = dom.window.document.querySelector('[role="listbox"]')!;
    expect(menu.querySelector('[data-slot="select-viewport"]')?.textContent).toBe('自动');
    expect(picker().title).toBe('');
    const automatic = menu.querySelectorAll<HTMLElement>('[role="option"]');
    expect(automatic).toHaveLength(1);
    expect(automatic[0]!.textContent).toBe('自动');
    await press(automatic[0]!, 'Enter');
    expect(dom.window.document.querySelector('[role="listbox"]')).toBeNull();
    expect(picker().textContent).toBe('自动');
    expect(writes).toHaveLength(4);
    await present('disabled', async () => ({
      ...view,
      draft: { mode: 'disabled', providers: [] },
      canWrite: false,
    }));
    expect(picker().textContent).toBe('已关闭');
    expect(hint().textContent).toBe(description);
    expect(picker().disabled).toBe(true);
    await present('readonly', async () => ({
      ...view,
      bindingChoices: undefined,
    }));
    expect(picker().disabled).toBe(true);
    expect(text()).toContain('仅支持查看');
    expect(hint().textContent).toBe(description);
    expect(text()).not.toContain('NOT-PROOF');
    let fail = true;
    const readBefore = reads;
    await present('error', async () => {
      if (fail) throw Error('private');
      return view;
    });
    expect(host.querySelector('[role=alert]')?.textContent).toContain('无法读取');
    expect(hint().textContent).toBe(description);
    expect(text()).not.toContain('private');
    fail = false;
    await act(async () =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === '重新读取')?.click(),
    );
    expect(picker().textContent).toBe('自动');
    expect(reads).toBe(readBefore + 2);
    expect(writes).toHaveLength(4);
    expect(tests).toBe(0);
  } finally {
    await act(async () => root.unmount());
    restore();
    Object.assign(globalThis, previous);
    dom.window.close();
  }
});
test('pre-text evidence paints real searching, stops refreshing on settlement, and discards a late prior session', async () => {
  const { NativeWebSearchActivity } = await import('../../src/native-web-search-evidence');
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true }),
    restore = prepareDesktopDom(dom);
  const old = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  const data = {
    executionId: 'ex',
    revision: 1,
    status: 'running' as const,
    query: 'Kite',
    sources: [],
    citations: [],
    blocks: [],
  };
  let reads = 0,
    late!: (value: typeof data) => void;
  try {
    const first = {
      scope: 's-a/ex',
      executionId: 'ex',
      live: true,
      read: async () => {
        reads++;
        return data;
      },
    };
    await act(async () => root.render(<NativeWebSearchActivity reader={first} />));
    expect(host.textContent).toContain('正在搜索');
    expect(reads).toBe(1);
    const second = {
      ...first,
      live: false,
      read: async () => {
        reads++;
        return { ...data, status: 'completed' as const, revision: 2 };
      },
    };
    await act(async () => root.render(<NativeWebSearchActivity reader={second} />));
    expect(host.textContent).toContain('搜索完成');
    await new Promise((r) => setTimeout(r, 1300));
    expect(reads).toBe(2);
    await act(async () =>
      root.render(
        <NativeWebSearchActivity
          reader={{
            ...first,
            scope: 'a-wait',
            read: () =>
              new Promise((r) => {
                late = r;
              }),
          }}
        />,
      ),
    );
    await act(async () =>
      root.render(
        <NativeWebSearchActivity
          reader={{
            ...first,
            scope: 'b',
            executionId: 'other',
            live: false,
            read: async () => undefined,
          }}
        />,
      ),
    );
    await act(async () => late(data));
    expect(host.textContent).toBe('');
  } finally {
    await act(async () => root.unmount());
    restore();
    Object.assign(globalThis, old);
    dom.window.close();
  }
});

import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { NativeBridge, NativeRequest, NativeResult } from '../../src/native-bridge';
import type { PreviewMenu } from '../../src/native-preview-menu-bridge';

test('local preview keeps the Open menu on unsupported files; hide retires the view', async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  const keys = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLFormElement',
    'DocumentFragment',
    'NodeFilter',
    'HTMLInputElement',
    'getComputedStyle',
    'DOMRect',
    'MutationObserver',
    'ResizeObserver',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;
  const old = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const key of keys)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value:
        key === 'IS_REACT_ACT_ENVIRONMENT'
          ? true
          : key === 'ResizeObserver'
            ? class {
                observe() {}
                disconnect() {}
              }
            : Reflect.get(dom.window, key),
    });
  const { createRoot } = await import('react-dom/client');
  const { NativeLocalFilePreview } = await import('../../src/native-local-file-preview');
  const root = createRoot(document.getElementById('root')!);
  const requests: NativeRequest[] = [];
  const menus: PreviewMenu[] = [];
  const appId = 'app:0123456789abcdef0123456789abcdef';
  const associations = {
    kind: 'preview.applications',
    applications: [{ id: appId, label: 'PDF 应用' }],
  } as const;
  const pendingAssociations = Promise.withResolvers<NativeResult>();
  window.kitePreviewMenu = {
    async open(menu) {
      menus.push(menu);
      return appId;
    },
    close() {},
  };
  let failure: string | undefined;
  let hold = false;
  let checkFailed = false;
  let resolve: ((value: NativeResult) => void) | undefined;
  const bridge = {
    request: async (request: NativeRequest): Promise<NativeResult> => {
      requests.push(request);
      if (request.method === 'localPreview.check' && checkFailed)
        throw Error('local_preview_changed');
      if (request.method === 'localPreview.openApplications') {
        return request.handleId === 'handle'
          ? pendingAssociations.promise
          : { ...associations, applications: [...associations.applications] };
      }
      if (request.method === 'localPreview.open') {
        if (hold)
          return new Promise((done) => {
            resolve = done;
          });
        if (failure) throw Object.assign(Error(failure), { code: failure });
        return { kind: 'outputs.preview', status: 'ready' };
      }
      if (request.method === 'localPreview.interaction')
        return {
          kind: 'localPreview.interaction',
          interaction: {
            previewId: request.previewId,
            generation: request.generation,
            handleId: request.handleId,
            sourceHash: 'source',
            selection: null,
            zoom: 1.12,
          },
        };
      return null;
    },
  } as NativeBridge;
  const target = {
    kind: 'local-preview' as const,
    storeId: 'store',
    sessionId: 'session',
    handleId: 'handle',
    name: 'document.pdf',
    mediaType: 'application/pdf',
  };
  const show = async (withPdfEdit = false) =>
    act(async () =>
      root.render(
        <NativeLocalFilePreview
          bridge={bridge}
          generation={1}
          target={target}
          onRequestEdit={withPdfEdit ? async () => ({ status: 'accepted' }) : undefined}
        />,
      ),
    );
  try {
    await show();
    const toolbar = () => document.querySelector('.native-preview-toolbar');
    expect(toolbar()?.getAttribute('title')).toBe('本地文件，原路径引用。PDF 只读预览。');
    expect(toolbar()?.getAttribute('aria-description')).toBe('PDF 只读预览。');
    expect(document.querySelector('[aria-label="预览缩放"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="请求修改"]')).toBeNull();
    expect(document.querySelector('[aria-label="修改 Skill"]')).toBeNull();
    expect(document.querySelector('[aria-label="另存为"]')).toBeNull();
    expect(document.querySelector('[aria-label="打开文件"]')).not.toBeNull();
    expect(requests.filter((r) => r.method === 'localPreview.open')).toHaveLength(1);
    const openMenu = () =>
      act(async () =>
        document.querySelector<HTMLButtonElement>('[aria-label="打开文件"]')!.click(),
      );
    await openMenu();
    expect(document.querySelector('[aria-label="打开文件"]')?.getAttribute('aria-busy')).toBe(
      'true',
    );
    await act(async () => root.render(null));
    await act(async () =>
      pendingAssociations.resolve({
        ...associations,
        applications: [...associations.applications],
      }),
    );
    expect(menus).toEqual([]);
    expect(requests.filter((r) => r.method === 'outputs.preview.close')).toHaveLength(1);
    expect(requests.some((r) => r.method === 'localPreview.release')).toBe(false);
    await act(async () =>
      root.render(
        <NativeLocalFilePreview
          bridge={bridge}
          generation={1}
          target={{ ...target, handleId: 'uploaded', uploaded: true }}
        />,
      ),
    );
    expect(toolbar()?.getAttribute('title')).toBe('上传文件。PDF 只读预览。');
    expect(toolbar()?.getAttribute('aria-description')).toBe('PDF 只读预览。');
    await openMenu();
    expect(menus).toHaveLength(1);
    expect(menus[0]!.options.map(({ label }) => label)).toContain('PDF 应用');
    expect(menus[0]!.options.map(({ label }) => label)).not.toContain('VS Code');
    expect(requests.filter((request) => request.method === 'localPreview.action')).toEqual([
      { method: 'localPreview.action', generation: 1, handleId: 'uploaded', action: appId },
    ]);
    await act(async () => root.render(null));
    checkFailed = true;
    await show();
    const opens = requests.filter((r) => r.method === 'localPreview.open').length;
    await act(async () => {
      await new Promise((done) => setTimeout(done, 1100));
    });
    expect(document.body.textContent).toContain('请关闭后重新打开');
    expect(requests.filter((r) => r.method === 'localPreview.open')).toHaveLength(opens);
    await act(async () => root.render(null));
    checkFailed = false;
    failure = 'preview_format_unavailable';
    await show();
    expect(document.body.textContent).toContain('暂不支持预览二进制文件');
    expect(document.querySelector('[aria-label="打开文件"]')).not.toBeNull();
    await act(async () => root.render(null));
    failure = 'preview_text_encoding_unavailable';
    await show();
    expect(document.body.textContent).toContain('暂不支持此文本编码');
    expect(document.body.textContent).not.toContain('二进制');
    expect(document.querySelector('.native-file-preview-error button')).toBeNull();
    await act(async () => root.render(null));
    failure = 'native_image_display_dimensions_exceeded';
    await show();
    expect(document.querySelector('.native-file-preview-error p')?.textContent).toBe(
      '暂不支持预览该图片的像素尺寸',
    );
    const openOriginal = document.querySelector<HTMLButtonElement>(
      '.native-file-preview-error button',
    )!;
    expect(openOriginal.textContent).toBe('打开原文件');
    const actionRequests = () => requests.filter((r) => r.method === 'localPreview.action');
    expect(actionRequests()).toHaveLength(1);
    await act(async () => openOriginal.click());
    expect(actionRequests().at(-1)).toMatchObject({ action: 'default', handleId: 'handle' });
    await act(async () => root.render(null));
    failure = 'preview_format_unavailable';
    for (const uploaded of [false, true]) {
      await act(async () =>
        root.render(
          <NativeLocalFilePreview
            bridge={bridge}
            generation={1}
            target={{
              ...target,
              name: 'sample.raw',
              mediaType: 'application/octet-stream',
              ...(uploaded ? { uploaded: true as const } : {}),
            }}
          />,
        ),
      );
      const reveal = document.querySelector<HTMLButtonElement>('.native-file-preview-error button');
      if (uploaded) expect(reveal).toBeNull();
      else {
        expect(reveal?.textContent).toBe('打开所在文件夹');
        await act(async () => reveal!.click());
        expect(actionRequests().at(-1)).toMatchObject({ action: 'reveal', handleId: 'handle' });
      }
      await act(async () => root.render(null));
    }
    failure = 'pdf_font_invalid';
    await show();
    expect(document.querySelector('.native-file-preview-error p')?.textContent).toBe(
      'PDF 字体无法读取，请使用嵌入可用字体的版本',
    );
    expect(document.querySelector('.native-file-preview-error button')).toBeNull();
    await act(async () => root.render(null));
    failure = 'file_read_failed';
    await show(true);
    expect(document.querySelector('[aria-label="请求修改"]')).toBeNull();
    expect(document.body.textContent).not.toContain('继续修改整个文件');
    expect(document.querySelector('.native-file-preview-error p')?.textContent).toBe('预览失败');
    expect(document.querySelector('.native-file-preview-error button')?.textContent).toBe('重试');
    const retryButton = document.querySelector('.native-file-preview-error button');
    const callsBeforeSwitch = requests.length;
    for (const [locale, heading, retry] of [
      ['en-US', 'Preview failed', 'Retry'],
      ['zh-CN', '预览失败', '重试'],
    ] as const) {
      await act(() => {
        Object.defineProperty(dom.window.navigator, 'language', {
          configurable: true,
          value: locale,
        });
        dom.window.dispatchEvent(new dom.window.Event('languagechange'));
      });
      expect(document.querySelector('.native-file-preview-error p')?.textContent).toBe(heading);
      expect(document.querySelector('.native-file-preview-error button')).toBe(retryButton);
      expect(retryButton?.textContent).toBe(retry);
      expect(requests).toHaveLength(callsBeforeSwitch);
    }
    await act(async () => root.render(null));
    failure = undefined;
    hold = true;
    await show(true);
    expect(document.querySelector('[aria-label="请求修改"]')).toBeNull();
    expect(
      document.querySelectorAll(
        '[data-slot="spinner"][role="status"][aria-label="文件预览加载中"]',
      ),
    ).toHaveLength(1);
    expect(document.body.textContent).not.toContain('正在读取文件');
    await act(async () => root.render(null));
    await act(async () => resolve?.({ kind: 'outputs.preview', status: 'ready' }));
    expect(document.body.textContent).toBe('');
    hold = false;
    await act(async () =>
      root.render(
        <NativeLocalFilePreview
          bridge={bridge}
          generation={1}
          target={{
            ...target,
            handleId: 'local-xlsx',
            name: 'budget.xlsx',
            mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          }}
        />,
      ),
    );
    expect(document.querySelector('[aria-label="预览缩放"]')).not.toBeNull();
    expect(document.querySelector('.native-excel-readonly,textarea')).toBeNull();
    expect(document.querySelector('[aria-label="打开文件"]')).not.toBeNull();
    await act(async () => new Promise((done) => setTimeout(done, 300)));
    expect(document.querySelector('[aria-label="预览缩放"]')?.textContent).toBe('112%');
    expect(requests).toContainEqual(
      expect.objectContaining({
        method: 'localPreview.interaction',
        handleId: 'local-xlsx',
        consumeRequest: false,
      }),
    );
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of old)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
  }
});

test('local PDF Enter dispatches each frozen request once while only receipts retry', async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  const keys = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLFormElement',
    'DocumentFragment',
    'NodeFilter',
    'HTMLInputElement',
    'getComputedStyle',
    'DOMRect',
    'MutationObserver',
    'ResizeObserver',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;
  const old = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const key of keys)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value:
        key === 'IS_REACT_ACT_ENVIRONMENT'
          ? true
          : key === 'ResizeObserver'
            ? class {
                observe() {}
                disconnect() {}
              }
            : Reflect.get(dom.window, key),
    });
  const { createRoot } = await import('react-dom/client');
  const { NativeLocalFilePreview } = await import('../../src/native-local-file-preview');
  const root = createRoot(document.getElementById('root')!);
  let edits = 0;
  let receipts = 0;
  const bridge = {
    request: async (request: NativeRequest): Promise<NativeResult> => {
      if (request.method === 'localPreview.open')
        return { kind: 'outputs.preview', status: 'ready' };
      if (request.method === 'localPreview.interaction')
        return {
          kind: 'localPreview.interaction',
          interaction: {
            generation: 1,
            previewId: request.previewId,
            handleId: 'handle',
            selection: null,
            requestOpen: true,
            sourceHash: 'a'.repeat(64),
            inlineRequest: {
              requestId: 'request',
              prompt: '解释这段',
              context: {
                sourceHash: 'a'.repeat(64),
                selection: {
                  kind: 'pdf',
                  page: 1,
                  pageBasis: 'pdf-rendered',
                  scope: 'page',
                  rects: [],
                },
              },
            },
          },
        };
      if (request.method === 'localPreview.request.result') {
        receipts++;
        throw Error('receipt_lost');
      }
      return null;
    },
  } as NativeBridge;
  const target = {
    kind: 'local-preview' as const,
    storeId: 'store',
    sessionId: 'session',
    handleId: 'handle',
    name: 'document.pdf',
    mediaType: 'application/pdf',
  };
  try {
    await act(async () =>
      root.render(
        <NativeLocalFilePreview
          bridge={bridge}
          generation={1}
          target={target}
          onRequestEdit={async () => {
            edits++;
            return { status: 'unknown' };
          }}
        />,
      ),
    );
    await act(async () => {
      await new Promise((done) => setTimeout(done, 1150));
    });
    expect(edits).toBe(1);
    expect(receipts).toBe(3);
    expect(document.querySelector('[aria-label="请求修改"]')).toBeNull();
    expect(document.querySelector<HTMLButtonElement>('[aria-label="预览缩放"]')!.disabled).toBe(
      true,
    );
    expect(document.body.textContent).toContain('不会重复发送');
    await act(async () => root.render(null));
    await act(async () => {
      await new Promise((done) => setTimeout(done, 300));
    });
    expect(edits).toBe(1);
    expect(receipts).toBe(3);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of old)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
  }
});

test('local image toolbar uses verified capability and exact handle instead of the file name', async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const keys = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLFormElement',
    'DocumentFragment',
    'NodeFilter',
    'HTMLInputElement',
    'Element',
    'CustomEvent',
    'Node',
    'MutationObserver',
    'getComputedStyle',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;
  const old = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const key of keys)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : Reflect.get(dom.window, key),
    });
  const { createRoot } = await import('react-dom/client');
  const { NativeLocalFilePreview } = await import('../../src/native-local-file-preview');
  const root = createRoot(document.getElementById('root')!);
  const requests: NativeRequest[] = [];
  const opened = new Map<string, ReturnType<typeof Promise.withResolvers<NativeResult>>>();
  const oldZoom = Promise.withResolvers<NativeResult>();
  let oldPreviewId: string | undefined;
  const bridge = {
    async request(request: NativeRequest): Promise<NativeResult> {
      requests.push(request);
      if (request.method === 'localPreview.open') {
        const result = Promise.withResolvers<NativeResult>();
        opened.set(request.handleId, result);
        return result.promise;
      }
      if (request.method === 'outputs.preview.control' && request.control.kind === 'image-zoom') {
        if (request.previewId === oldPreviewId && request.control.value === '1')
          return oldZoom.promise;
        return {
          kind: 'outputs.preview.imageZoom',
          zoom: { fit: true, scale: 0.5, minimum: 0.01 },
        };
      }
      return null;
    },
  } as NativeBridge;
  const show = async (handleId: string, generation = 1) =>
    act(async () =>
      root.render(
        <NativeLocalFilePreview
          bridge={bridge}
          generation={generation}
          target={{
            kind: 'local-preview',
            storeId: 'store',
            sessionId: 'session',
            handleId,
            name: 'same.png',
            mediaType: 'image/png',
          }}
        />,
      ),
    );
  const imageZoom = () => document.querySelector<HTMLButtonElement>('[aria-label="图片缩放"]');
  const toolbar = () => document.querySelector('.native-preview-toolbar')!;
  try {
    await show('first');
    expect(imageZoom()).toBeNull();
    const first = requests.find((r) => r.method === 'localPreview.open');
    if (first?.method !== 'localPreview.open') throw Error('missing first preview');
    oldPreviewId = first.previewId;
    await act(async () =>
      opened.get('first')!.resolve({
        kind: 'outputs.preview',
        status: 'ready',
        mediaType: 'image/png',
        imageZoom: true,
      }),
    );
    expect(document.querySelectorAll('.native-preview-toolbar')).toHaveLength(1);
    expect(toolbar().contains(imageZoom())).toBe(true);
    expect(toolbar().querySelector('[aria-label="打开文件"]')).not.toBeNull();
    expect(imageZoom()?.textContent).toBe('适应');
    await act(async () =>
      imageZoom()!.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', {
          key: 'ArrowDown',
          bubbles: true,
        }),
      ),
    );
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((item) => item.textContent === '100% 原始大小')!
        .click(),
    );
    expect(requests).toContainEqual({
      method: 'outputs.preview.control',
      generation: 1,
      previewId: oldPreviewId,
      control: { kind: 'image-zoom', value: '1' },
    });
    await show('second', 2);
    expect(imageZoom()).toBeNull();
    expect(requests).toContainEqual(
      expect.objectContaining({
        method: 'outputs.preview.close',
        generation: 1,
        previewId: oldPreviewId,
      }),
    );
    await act(async () =>
      opened.get('second')!.resolve({
        kind: 'outputs.preview',
        status: 'ready',
        mediaType: 'image/tiff',
      }),
    );
    await act(async () =>
      oldZoom.resolve({
        kind: 'outputs.preview.imageZoom',
        zoom: { fit: false, scale: 1, minimum: 0.01 },
      }),
    );
    expect(toolbar().querySelector('[aria-label="打开文件"]')).not.toBeNull();
    expect(imageZoom()).toBeNull();
    expect(
      requests.filter((r) => r.method === 'outputs.preview.control' && r.generation === 2),
    ).toHaveLength(0);
    await show('third', 2);
    await act(async () =>
      opened.get('third')!.resolve({
        kind: 'outputs.preview',
        status: 'ready',
        mediaType: 'image/png',
        imageZoom: true,
      }),
    );
    expect(imageZoom()?.textContent).toBe('适应');
    const third = requests.find((r) => r.method === 'localPreview.open' && r.handleId === 'third');
    if (third?.method !== 'localPreview.open') throw Error('missing third preview');
    expect(third.previewId).not.toBe(oldPreviewId);
    expect(requests).toContainEqual({
      method: 'outputs.preview.control',
      generation: 2,
      previewId: third.previewId,
      control: { kind: 'image-zoom', value: 'state' },
    });
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of old)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
  }
});

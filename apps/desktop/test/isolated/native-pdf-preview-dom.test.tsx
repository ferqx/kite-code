import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { NativeBridge, NativeRequest, NativeResult } from '../../src/native-bridge';

test.each([
  ['two.pdf', 'application/pdf'],
  ['contract.txt', 'text/plain'],
  ['plan.docx', 'application/octet-stream'],
  ['report.xlsx', 'application/octet-stream'],
  ['brief.pptx', 'application/octet-stream'],
  ['notes.md', 'text/markdown'],
  ['brief.txt', 'text/plain'],
  ['map.png', 'image/png'],
  ['map.svg', 'image/svg+xml'],
  ['scan.tiff', 'image/tiff'],
  ['clip.mp4', 'video/mp4'],
  ['report.csv', 'text/csv'],
])('output %s keeps only its own actions during loading, failure and retry', async (name, mediaType) => {
  const detectedPdf = name === 'contract.txt';
  const isImage = ['image/png', 'image/svg+xml'].includes(mediaType);
  const paged = /\.(pdf|docx|xlsx|pptx)$/.test(name);
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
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
  const { NativeFilePreview } = await import('../../src/native-file-preview');
  const root = createRoot(document.getElementById('root')!);
  const target = {
    storeId: 'store',
    sessionId: 'session',
    fileId: 'pdf',
    locator: { kind: 'delivery' as const, key: 'delivery/pdf' },
  };
  let finishInfo: ((result: NativeResult) => void) | undefined;
  let finishPreview: ((result: NativeResult) => void) | undefined;
  let failPreview: ((error: Error) => void) | undefined;
  let opens = 0;
  const saves: string[] = [];
  const edits: unknown[][] = [];
  const requests: NativeRequest[] = [];
  let sends = 0;
  const info = {
    kind: 'outputs.info' as const,
    file: {
      ...target,
      name,
      mediaType,
      size: '10',
      publishedAt: '2026-11-11T00:00:00Z',
      ownerRunId: 'run',
    },
  };
  const bridge = {
    async request(request: NativeRequest): Promise<NativeResult> {
      requests.push(request);
      if (request.method === 'outputs.info')
        return new Promise((resolve) => {
          finishInfo = resolve;
        });
      if (request.method === 'outputs.preview.open') {
        opens++;
        return new Promise((resolve, reject) => {
          finishPreview = resolve;
          failPreview = reject;
        });
      }
      if (request.method === 'outputs.preview.control' && request.control.kind === 'image-zoom')
        return {
          kind: 'outputs.preview.imageZoom',
          zoom:
            request.control.value === '1'
              ? { fit: false, scale: 1, minimum: 0.01 }
              : { fit: true, scale: 0.75, minimum: 0.01 },
        };
      if (request.method === 'outputs.preview.interaction')
        return {
          kind: 'outputs.preview.interaction',
          interaction: {
            generation: 1,
            previewId: request.previewId,
            target,
            sourceHash: 'a'.repeat(64),
            selection: name.endsWith('.xlsx')
              ? {
                  kind: 'excel',
                  sheet: 'Sheet1',
                  range: 'A1',
                  cells: [{ path: '/Sheet1/A1', address: 'A1', value: '42', formula: '=6*7' }],
                }
              : name.endsWith('.pptx')
                ? { kind: 'powerpoint', slide: 1 }
                : name.endsWith('.pdf') || detectedPdf
                  ? { kind: 'pdf', page: 1, pageBasis: 'pdf-rendered', scope: 'page', rects: [] }
                  : {
                      kind: 'word',
                      text: 'a',
                      start: { path: '/p', offset: 0 },
                      end: { path: '/p', offset: 1 },
                    },
            ...(name.endsWith('.xlsx')
              ? { excelSelection: { selectionSerial: 1, activeAddress: 'A1' } }
              : {}),
          },
        };
      return null;
    },
  } as NativeBridge;
  const loader = () =>
    document.querySelectorAll('[data-slot="spinner"][role="status"][aria-label="文件预览加载中"]');
  const zoom = () => document.querySelector<HTMLButtonElement>('[aria-label="预览缩放"]')!;
  const imageZoom = () => document.querySelector<HTMLButtonElement>('[aria-label="图片缩放"]')!;
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find(
      (item) => (item.getAttribute('aria-label') ?? item.textContent) === name,
    );
  try {
    await act(async () =>
      root.render(
        <NativeFilePreview
          bridge={bridge}
          generation={1}
          target={target}
          onSave={(file) => saves.push(file.name)}
          onEdit={(...args) => edits.push(args)}
          onRequestEdit={async () => {
            sends++;
            return { status: 'accepted' };
          }}
        />,
      ),
    );
    expect(loader()).toHaveLength(1);
    expect(document.body.textContent).not.toContain('正在准备预览');
    await act(async () => finishInfo!(info));
    expect(loader()).toHaveLength(1);
    expect(opens).toBe(1);
    expect(document.body.textContent).not.toContain(name);
    expect(document.querySelector('fieldset')?.getAttribute('aria-label')).toBe(
      `${name} 预览工具栏`,
    );
    if (name.endsWith('.pdf')) {
      const toolbar = document.querySelector('.native-preview-toolbar');
      expect(toolbar?.getAttribute('title')).toMatch(/^来源：Run .+。PDF 只读预览。$/);
      expect(toolbar?.getAttribute('aria-description')).toBe('PDF 只读预览。');
    }
    expect(button('打开文件')).toBeDefined();
    if (paged) {
      expect(zoom().disabled).toBe(true);
      expect(button('请求修改')).toBeUndefined();
      expect(document.body.textContent).not.toContain('请先选择');
      expect(button('继续修改整个文件')).toBeUndefined();
    } else {
      expect(zoom()).toBeNull();
      expect(imageZoom()).toBeNull();
      expect(
        [...document.querySelectorAll('.native-preview-file-actions button')].map((item) =>
          item.getAttribute('aria-label'),
        ),
      ).toEqual(['继续修改', '打开文件', '另存为']);
    }
    await act(async () => failPreview!(Error('render_failed')));
    expect(loader()).toHaveLength(0);
    expect(document.querySelector('.native-file-preview-error p')?.textContent).toBe('预览失败');
    const retry = button('重试');
    const before = opens;
    for (const [locale, heading, label] of [
      ['ja-JP', 'プレビュー失敗', '再試行'],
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
      expect(button(label)).toBe(retry);
      expect(opens).toBe(before);
    }
    expect(button('打开文件')?.getAttribute('aria-disabled')).toBe('false');
    await act(async () => button('另存为')!.click());
    expect(saves).toEqual([name]);
    if (!paged) {
      await act(() => button('继续修改')!.click());
      expect(edits).toEqual([[info.file]]);
    } else if (name.endsWith('.pptx')) {
      expect(button('请求修改')).toBeUndefined();
      expect(button('继续修改整个文件')).toBeUndefined();
      expect(document.querySelectorAll('.native-file-preview-error button')).toHaveLength(1);
    } else {
      expect(button('请求修改')).toBeUndefined();
      expect(document.querySelectorAll('.native-file-preview-error button')).toHaveLength(2);
      const count = requests.length;
      await act(() => button('继续修改整个文件')!.click());
      expect(edits).toEqual([[info.file]]);
      expect(requests).toHaveLength(count);
    }
    await act(() =>
      [...document.querySelectorAll('button')]
        .find((button) => button.textContent === '重试')!
        .click(),
    );
    expect(loader()).toHaveLength(1);
    expect(opens).toBe(1);
    expect(button('继续修改整个文件')).toBeUndefined();
    if (paged) {
      await act(async () => finishInfo!(null));
      expect(document.body.textContent).toContain('无法读取文件信息');
      expect(button('继续修改整个文件')).toBeUndefined();
      expect(opens).toBe(1);
      await act(() => button('重试')!.click());
      await act(async () => finishInfo!(info));
      await act(async () => failPreview!(Error('output_source_unavailable')));
      expect(button('继续修改整个文件')).toBeUndefined();
      expect(document.body.textContent).toContain('无法读取文件信息');
      expect(button('打开文件')?.getAttribute('aria-disabled')).toBe('true');
      await act(() => button('重试')!.click());
    }
    await act(async () => finishInfo!(info));
    await act(async () =>
      finishPreview!({
        kind: 'outputs.preview',
        status: 'ready',
        ...(detectedPdf ? { mediaType: 'application/pdf' } : {}),
        ...(isImage ? { imageZoom: true } : {}),
      }),
    );
    expect(loader()).toHaveLength(0);
    expect(opens).toBe(paged ? 3 : 2);
    expect(document.querySelector('.native-file-preview-error')).toBeNull();
    if (paged || detectedPdf) {
      if (detectedPdf)
        expect(
          document.querySelector('.native-preview-toolbar')?.getAttribute('aria-description'),
        ).toBe('PDF 只读预览。');
      expect(zoom().disabled).toBe(false);
      expect(button('请求修改')).toBeUndefined();
      expect(button('继续修改整个文件')).toBeUndefined();
      expect(document.body.textContent).not.toContain('请先选择');
      expect(
        requests.filter(
          (r) => r.method === 'outputs.preview.control' && r.control.kind === 'request-edit',
        ),
      ).toHaveLength(0);
      if (name.endsWith('.xlsx')) {
        const field = document.querySelector<HTMLTextAreaElement>(
          '[aria-label="单元格公式（只读）"]',
        )!;
        expect(field.readOnly).toBe(true);
        expect(field.value).toBe('=6*7');
      }
    } else {
      expect(button('继续修改')).toBeDefined();
      if (isImage) {
        const select = imageZoom();
        expect(select.disabled).toBe(false);
        const toolbar = select.closest('.native-preview-toolbar');
        expect(toolbar?.contains(button('另存为')!)).toBe(true);
        expect(select.textContent).toBe('适应');
        await act(async () => {
          select.dispatchEvent(
            new dom.window.KeyboardEvent('keydown', {
              key: 'ArrowDown',
              bubbles: true,
            }),
          );
        });
        await act(async () => {
          [...document.querySelectorAll<HTMLElement>('[role="option"]')]
            .find((option) => option.textContent === '100% 原始大小')!
            .click();
        });
        expect(select.textContent).toBe('100% 原始大小');
        expect(select.title).toContain('100%');
        expect(
          requests.flatMap((r) =>
            r.method === 'outputs.preview.control' && r.control.kind === 'image-zoom'
              ? [r.control]
              : [],
          ),
        ).toEqual([
          { kind: 'image-zoom', value: 'state' },
          { kind: 'image-zoom', value: '1' },
        ]);
      }
    }
    expect(edits).toEqual(name.endsWith('.pptx') ? [] : [[info.file]]);
    expect(sends).toBe(0);
  } finally {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of old) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

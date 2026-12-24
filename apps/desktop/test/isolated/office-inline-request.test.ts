import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { desktopStyles } from '../../../../packages/ui/test/desktop-styles.fixture';
import { decodeNativeRequest } from '../../electron/native-ipc';
import {
  officeChromeCss,
  officeRequestHtml,
  officeRequestInstallScript,
  officeRequestReadScript,
  officeRequestSettleScript,
} from '../../electron/office-request-input';

function fixture(inline = false) {
  const dom = new JSDOM(officeRequestHtml, { runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window;
  const handlers = new Map<string, ((event: unknown) => void)[]>();
  const add = win.EventTarget.prototype.addEventListener;
  win.EventTarget.prototype.addEventListener = function (
    name: string,
    callback: unknown,
    options?: unknown,
  ) {
    handlers.set(name, [...(handlers.get(name) ?? []), callback as (event: unknown) => void]);
    return add.call(this, name, callback as EventListener, options as boolean);
  };
  win.eval(officeRequestInstallScript('请求修改 · 第 2 页', inline));
  const input = win.document.querySelector('textarea')!;
  return {
    win,
    input,
    fire: (name: string, extra: Record<string, unknown> = {}) =>
      handlers.get(name)?.forEach((fn) => {
        fn({ target: input, isTrusted: true, key: '', preventDefault() {}, ...extra });
      }),
    read: () => JSON.parse(JSON.stringify(win.eval(officeRequestReadScript))),
    settle: (serial: number, status: 'accepted' | 'failed' | 'unknown') =>
      win.eval(officeRequestSettleScript(serial, { status })),
    close: () => win.close(),
  };
}
test('PPT keeps four local question/answer pairs and rejects late results after stopping', () => {
  const f = fixture(true);
  try {
    const ask = (text: string) => {
      f.input.value = text;
      f.fire('input');
      f.fire('keydown', { key: 'Enter' });
    };
    const doc = f.win.document;
    Object.defineProperty(doc.body, 'scrollHeight', { get: () => 85 });
    const claim = (id: number) => f.win.eval('globalThis.kiteOfficeRequest.claim(' + id + ')');
    ask('改一下');
    expect(doc.querySelector<HTMLButtonElement>('[data-send]')!.disabled).toBe(false);
    expect(doc.querySelector('[data-send] [data-stop-icon]')).not.toBeNull();
    f.fire('keydown', { key: 'Escape' });
    expect(f.read()).toEqual({ height: 244, cancelled: false, stopped: 1 });
    expect(claim(1)).toBe(false);
    expect(f.input.value).toBe('改一下');
    expect(doc.querySelector('[data-answer=stopped]')).not.toBeNull();
    for (let id = 2; id < 7; id++) {
      ask('第' + id + '轮<img>');
      expect(f.read().height).toBe(244);
      f.settle(id - 1, 'accepted');
      expect(f.read().pending.serial).toBe(id);
      expect(claim(id)).toBe(true);
      expect(claim(id)).toBe(false);
      f.settle(id, 'accepted');
      expect(f.read().height).toBe(244);
      expect(f.input.value).toBe('');
      expect(f.read().cancelled).toBe(false);
    }
    expect(doc.querySelectorAll('[data-answer=accepted]')).toHaveLength(4);
    expect(doc.querySelector('[data-prompt]')?.textContent).toBe('第3轮<img>');
    expect(doc.querySelector('[role=log] img')).toBeNull();
    f.fire('keydown', { key: 'Escape' });
    expect(f.read().cancelled).toBe(true);
  } finally {
    f.close();
  }
});
test('Office Enter accepts an empty selection comment or a long one without truncation', () => {
  for (const value of ['', '   ', '评'.repeat(20000)]) {
    const f = fixture();
    expect(f.input.hasAttribute('maxlength')).toBe(false);
    f.input.value = value;
    f.fire('input');
    f.fire('keydown', { key: 'Enter' });
    expect(f.read().pending).toEqual({ serial: 1, prompt: value.trim() });
    f.close();
  }
});
test('Office punctuation advances a stuck IME caret without moving a selection or enabling submit', () => {
  const f = fixture();
  f.input.value = '前后';
  f.input.setSelectionRange(1, 1);
  f.fire('compositionstart');
  f.fire('beforeinput', { inputType: 'insertCompositionText' });
  f.input.value = '前，后';
  f.input.setSelectionRange(1, 1);
  f.fire('compositionend', { isTrusted: false, data: '，' });
  expect(f.input.selectionStart).toBe(2);
  f.fire('keydown', { key: 'Enter' });
  expect(f.read().pending).toBeUndefined();
  f.input.setSelectionRange(1, 2);
  f.fire('beforeinput', { inputType: 'insertCompositionText' });
  f.fire('compositionend', { data: '，' });
  expect([f.input.selectionStart, f.input.selectionEnd]).toEqual([1, 2]);
  f.close();
});
test('inline Office Enter captures one exact prompt; repeat, synthetic and IME Enter do not submit', () => {
  const f = fixture();
  f.input.value = '请精简这一段\n保留结论';
  f.fire('keydown', { key: 'Enter', target: f.win.document.querySelector('[data-cancel]') });
  expect(f.read().pending).toBeUndefined();
  for (const extra of [
    { shiftKey: true },
    { repeat: true },
    { isTrusted: false },
    { isComposing: true },
    { keyCode: 229 },
  ]) {
    f.fire('keydown', { key: 'Enter', ...extra });
    expect(f.read().pending).toBeUndefined();
  }
  f.fire('compositionstart');
  f.fire('keydown', { key: 'Enter' });
  expect(f.read().pending).toBeUndefined();
  f.fire('compositionend');
  f.fire('keydown', { key: 'Enter' });
  expect(f.read().pending).toEqual({ serial: 1, prompt: '请精简这一段\n保留结论' });
  f.fire('keydown', { key: 'Enter' });
  expect(f.read().pending.serial).toBe(1);
  expect(f.input.readOnly).toBe(true);
  f.close();
});
test('inline failed keeps text for explicit retry; unknown locks original request; accepted and Escape close', () => {
  const f = fixture();
  f.input.value = '更清楚';
  f.fire('keydown', { key: 'Enter' });
  f.settle(9, 'accepted');
  expect(f.read().cancelled).toBe(false);
  f.settle(1, 'failed');
  expect(f.input.value).toBe('更清楚');
  expect(f.input.readOnly).toBe(false);
  f.fire('keydown', { key: 'Enter' });
  expect(f.read().pending.serial).toBe(2);
  f.settle(2, 'unknown');
  f.fire('keydown', { key: 'Enter' });
  expect(f.read().pending.serial).toBe(2);
  expect(f.win.document.body.textContent).toContain('不会重复发送');
  f.settle(2, 'accepted');
  expect(f.read().cancelled).toBe(true);
  f.close();
  const cancelled = fixture();
  cancelled.input.value = '不要发送';
  cancelled.fire('keydown', { key: 'Escape' });
  expect(cancelled.read()).toEqual({ cancelled: true });
  cancelled.close();
});
test('inline outcome and open control decode only bounded data, not arbitrary commands', () => {
  const base = {
    method: 'outputs.preview.request.result',
    generation: 1,
    previewId: 'view',
    requestId: 'request',
    outcome: { status: 'failed', message: '稍后重试' },
  };
  expect(decodeNativeRequest(base)).toMatchObject(base);
  for (const outcome of [
    { status: 'eval' },
    { status: 'accepted', path: '/secret' },
    { status: 'unknown', message: 'x'.repeat(1025) },
  ])
    expect(() => decodeNativeRequest({ ...base, outcome })).toThrow();
  expect(
    decodeNativeRequest({
      method: 'outputs.preview.control',
      generation: 1,
      previewId: 'view',
      control: { kind: 'request-edit' },
    }),
  ).toBeDefined();
  expect(() =>
    decodeNativeRequest({
      method: 'outputs.preview.control',
      generation: 1,
      previewId: 'view',
      control: { kind: 'request-edit', script: 'run' },
    }),
  ).toThrow();
  expect(officeRequestHtml).toContain("script-src 'none'");
});

test('isolated Office IPC rejects hidden generic attachments and ordinary draft proofs', () => {
  const target = {
    storeId: 'store',
    sessionId: 'session',
    fileId: 'file',
    locator: { kind: 'delivery', key: 'delivery/exact' },
  };
  const request = {
    method: 'submit',
    generation: 1,
    sessionId: 'session',
    intent: {
      kind: 'run.start',
      commandId: 'command',
      expectedStoreId: 'store',
      content: 'bounded request',
    },
    fileIds: ['chip'],
    officeDocument: {
      content: 'Please shorten',
      outputFiles: [
        {
          id: 'chip',
          name: 'deck.pptx',
          target,
          context: { sourceHash: 'a'.repeat(64), selection: { kind: 'powerpoint', slide: 1 } },
        },
      ],
    },
  };
  for (const content of ['', '评'.repeat(20000), request.officeDocument.content])
    expect(
      decodeNativeRequest({ ...request, officeDocument: { ...request.officeDocument, content } }),
    ).toBeDefined();
  for (const intent of [
    { ...request.intent, files: [] },
    { ...request.intent, images: [] },
  ])
    expect(() => decodeNativeRequest({ ...request, intent })).toThrow();
  expect(() =>
    decodeNativeRequest({
      ...request,
      officeDocument: { ...request.officeDocument, browserAnnotations: [] },
    }),
  ).toThrow();
  expect(() => decodeNativeRequest({ ...request, draft: { id: 'anything' } })).toThrow();
});

// The sandbox cannot load app styles or fonts. Pin its small static palette to the
// shared desktop tokens in both color schemes.
test('isolated Office chrome follows the client palette and platform font without external assets', () => {
  const shared = desktopStyles();
  const dark = shared.slice(shared.indexOf('[data-theme="dark"] {'));
  const value = (css: string, name: string) =>
    css.match(new RegExp(`--${name}:\\s*([^;]+);`))![1]!.trim();
  for (const [office, client] of [
    ['background', 'background'],
    ['card', 'card'],
    ['composer', 'field-background'],
    ['foreground', 'foreground'],
    ['muted', 'muted-foreground'],
    ['border', 'border'],
    ['primary', 'primary'],
    ['primary-hover', 'primary-hover'],
    ['primary-foreground', 'primary-foreground'],
  ]) {
    expect(officeChromeCss).toContain(
      '--office-' +
        office +
        ': light-dark(' +
        value(shared, client!) +
        ', ' +
        value(dark, client!) +
        ')',
    );
  }
  expect(officeRequestHtml).toContain('background:var(--office-composer)');
  expect(officeRequestHtml).not.toMatch(
    /\.request\{[^}]*(?:box-shadow|border:)|\.request:focus-within/,
  );
  expect(value(officeChromeCss, 'font-ui')).toBe(value(shared, 'font-ui'));
  expect(value(officeChromeCss, 'office-font')).toBe('var(--font-ui)');
  expect(officeChromeCss).toContain('prefers-color-scheme: dark');
  expect(officeRequestHtml).not.toMatch(/<script|<link|url\(/i);
  expect(officeRequestHtml).toContain('border-radius:22px');
  expect(officeRequestHtml).toContain('border-radius:50%');
  for (const rule of [
    ':enabled:hover',
    ':enabled:active',
    ':focus-visible',
    ':disabled',
    'prefers-reduced-motion',
    'forced-colors: active',
  ])
    expect(officeRequestHtml).toContain(rule);
  expect(officeRequestHtml).not.toContain('#4b8df8');
});

test('request form keeps the idle surface concise and keyboard help discoverable', () => {
  const f = fixture();
  expect(f.win.document.querySelector('[role="status"]')?.textContent).toBe('');
  expect(f.win.document.body.textContent).not.toContain('Shift+Enter');
  expect(f.win.document.body.textContent).not.toContain('发送或关闭后可调整预览');
  expect(f.input.getAttribute('title')).toContain('Shift+Enter 换行');
  expect(f.input.getAttribute('aria-label')).toBe('修改要求');
  f.input.value = '修改';
  f.fire('keydown', { key: 'Enter' });
  expect(f.win.document.querySelector('[role="status"]')?.textContent).toBe('');
  expect(f.win.document.querySelector<HTMLButtonElement>('[data-draft]')?.disabled).toBe(true);
  f.settle(1, 'unknown');
  expect(f.win.document.querySelector('[role="status"]')?.textContent).toContain('不会重复发送');
  f.close();
});

// Replays the observed native ordering; this handler harness is not a substitute
// for the separate Windows IME/candidate and Service receipt verification.
test('trusted non-composing release recovers after an untrusted IME end without submitting the candidate', () => {
  const f = fixture();
  f.input.value = 'qing';
  f.fire('keydown', { key: 'Process', keyCode: 229, isComposing: false });
  f.fire('compositionstart');
  for (const key of ['q', 'i', 'n', 'g', 'ArrowDown', 'ArrowUp']) {
    f.fire('keydown', { key: 'Process', keyCode: 229, isComposing: true });
    f.fire('keyup', { key: 'Process', keyCode: 229, isComposing: true });
    f.fire('keyup', { key, isComposing: true });
    expect(f.read().pending).toBeUndefined();
  }
  f.fire('keydown', { key: 'Process', keyCode: 229, isComposing: true });
  f.fire('compositionend', { isTrusted: false });
  expect(f.read().pending).toBeUndefined();
  f.fire('keyup', { key: 'Process', keyCode: 229, isComposing: false });
  expect(f.read().pending).toBeUndefined();
  f.input.value = '请将选中段落改为 Windows 文档编辑验证完成，并保留其他内容。';
  let prevented = false;
  f.fire('keydown', {
    key: 'Enter',
    keyCode: 13,
    isComposing: false,
    preventDefault() {
      prevented = true;
    },
  });
  expect(prevented).toBe(true);
  expect(f.read().pending).toEqual({ serial: 1, prompt: f.input.value });
  f.fire('keyup', { key: 'Enter', keyCode: 13, isComposing: false });
  f.fire('keydown', { key: 'Enter', keyCode: 13, isComposing: false, repeat: true });
  expect(f.read().pending.serial).toBe(1);
  f.close();
});

test('synthetic, other-target and still-composing releases cannot clear the native composition guard', () => {
  const f = fixture();
  f.input.value = '候选文字';
  f.fire('compositionstart');
  f.fire('compositionend', { isTrusted: false });
  for (const extra of [
    { isTrusted: false, isComposing: false },
    { isComposing: true },
    { isComposing: undefined },
    { isComposing: false, target: f.win.document.querySelector('[data-cancel]') },
  ]) {
    f.fire('keyup', { key: 'Enter', keyCode: 13, ...extra });
    f.fire('keydown', { key: 'Enter', keyCode: 13, isComposing: false });
    expect(f.read().pending).toBeUndefined();
  }
  f.fire('keyup', { key: 'Enter', keyCode: 13, isComposing: false });
  expect(f.read().pending).toBeUndefined();
  f.fire('keydown', { key: 'Enter', keyCode: 13, isComposing: false, isTrusted: false });
  expect(f.read().pending).toBeUndefined();
  f.fire('keydown', { key: 'Enter', keyCode: 13, isComposing: false, shiftKey: true });
  expect(f.read().pending).toBeUndefined();
  // Another composition creates a fresh guard even after the previous release.
  f.fire('compositionstart');
  f.fire('keydown', { key: 'Enter', keyCode: 13, isComposing: false });
  expect(f.read().pending).toBeUndefined();
  f.fire('keyup', { key: 'Enter', keyCode: 13, isComposing: false });
  expect(f.read().pending).toBeUndefined();
  f.fire('keydown', { key: 'Enter', keyCode: 13, isComposing: false });
  expect(f.read().pending).toEqual({ serial: 1, prompt: '候选文字' });
  f.close();
});

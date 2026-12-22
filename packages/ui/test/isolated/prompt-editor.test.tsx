import { afterAll, afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { markdownMarkup } from '../markdown-dom.fixture';
import { setEditorText } from '../prompt-editor.fixture';

const dom = new JSDOM('<!doctype html><div id="root"></div>', {
  url: 'http://localhost',
  pretendToBeVisual: true,
});
dom.window.localStorage.setItem('kite.ui.language', 'zh-CN');
Object.assign(dom.window.Range.prototype, {
  getBoundingClientRect: () => new dom.window.DOMRect(),
  getClientRects: () => [],
});
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
const originals = new Map<string, PropertyDescriptor | undefined>();
class Clipboard extends dom.window.Event {
  clipboardData: { files: File[]; getData(type: string): string };
  constructor(text: string, files: File[] = []) {
    super('paste', { bubbles: true, cancelable: true });
    this.clipboardData = {
      files,
      getData: (type) => (type === 'text/plain' ? text : '<script>unsafe()</script>'),
    };
  }
}
for (const [key, value] of Object.entries({
  window: dom.window,
  Window: dom.window.Window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  Event: dom.window.Event,
  CustomEvent: dom.window.CustomEvent,
  addEventListener: dom.window.addEventListener.bind(dom.window),
  removeEventListener: dom.window.removeEventListener.bind(dom.window),
  dispatchEvent: dom.window.dispatchEvent.bind(dom.window),
  DocumentFragment: dom.window.DocumentFragment,
  DOMRect: dom.window.DOMRect,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  IntersectionObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  Element: dom.window.Element,
  SVGElement: dom.window.SVGElement,
  Node: dom.window.Node,
  NodeFilter: dom.window.NodeFilter,
  MutationObserver: dom.window.MutationObserver,
  ClipboardEvent: Clipboard,
  DragEvent: dom.window.MouseEvent,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
  cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
const { createRoot } = await import('react-dom/client');
const { PromptEditor } = await import('../../src/desktop/PromptEditor');
const { PromptMarkdown } = await import('../../src/desktop/PromptMarkdown');
const { MessageContent } = await import('../../src/desktop/MessageContent');
const { ConversationActivityContext } = await import('../../src/conversation-activity');
const { Composer } = await import('../../src/desktop/Composer');
const { ReadGate } = await import('../../src/desktop/ReadGate');
const { ErrorFeedbackContext } = await import('../../src/desktop/error-feedback');
const { Button } = await import('../../src/desktop/components/ui/button');
let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  root = undefined;
  document.getElementById('root')!.innerHTML = '';
});
afterAll(() => {
  dom.window.close();
  for (const [key, original] of originals) {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  }
});
async function render(node: React.ReactNode) {
  root ??= createRoot(document.getElementById('root')!);
  await act(async () => root!.render(node));
}

test('nested read gates retain business state and nodes while blocking buttons, editing and file drops', async () => {
  let clicks = 0,
    files = 0,
    sends = 0;
  const view = (blocked: boolean) => (
    <ReadGate blocked={blocked}>
      <ReadGate blocked={false}>
        <Button onClick={() => clicks++}>操作</Button>
        <Button disabled>业务不可用</Button>
        <PromptEditor
          value="原草稿"
          scopeKey="a"
          label="读取门禁草稿"
          disabled={false}
          onChange={() => {}}
          onSend={() => sends++}
          onFiles={() => files++}
        />
      </ReadGate>
    </ReadGate>
  );
  await render(view(true));
  const [button, unavailable] = document.querySelectorAll<HTMLButtonElement>('button');
  const editor = document.querySelector<HTMLTextAreaElement>('[role="textbox"]')!;
  expect(button!.disabled).toBe(true);
  expect(button!.dataset.disabled).toBeUndefined();
  expect(unavailable!.dataset.disabled).toBe('true');
  expect(editor.readOnly).toBe(true);
  expect(editor.dataset.disabled).toBeUndefined();
  const drop = new dom.window.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', {
    value: { files: [new dom.window.File(['a'], 'a.txt')] },
  });
  await act(async () => {
    button!.click();
    editor.dispatchEvent(drop);
    editor.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect([clicks, files, sends]).toEqual([0, 0, 0]);
  await render(view(false));
  expect(document.querySelector('[role="textbox"]') === editor).toBe(true);
  expect(document.querySelector('button') === button).toBe(true);
  expect(editor.readOnly).toBe(false);
  expect(editor.value).toBe('原草稿');
  expect(button!.disabled).toBe(false);
  expect(unavailable!.disabled).toBe(true);
  await act(async () => button!.click());
  expect(clicks).toBe(1);
});
async function chooseAttachment(label: string) {
  await act(async () => {
    document
      .querySelector<HTMLButtonElement>('[aria-label="添加附件"]')!
      .dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
  });
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.getAttribute('aria-label') === label,
  );
  expect(item).toBeDefined();
  await act(async () => item!.click());
}
async function selectFiles(files: readonly File[]) {
  await act(async () => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
}

test('prompt display retains nodes and selection on receipt changes and gates file links by current read access', async () => {
  const paths: string[] = [];
  const text = '**原提示词**\n\n[文件](src/a%20b.ts)';
  const view = (readActive: boolean) => (
    <ConversationActivityContext.Provider value={{ readActive, resume: 0 }}>
      <PromptMarkdown text={text} openFile={(path) => paths.push(path)} />
    </ConversationActivityContext.Provider>
  );
  await render(view(true));
  const paragraph = document.querySelector('.prompt-markdown p')!;
  const link = document.querySelector<HTMLButtonElement>('.file-link')!;
  const range = document.createRange();
  range.selectNodeContents(paragraph);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  const mutations: MutationRecord[] = [];
  const observer = new MutationObserver((records) => mutations.push(...records));
  observer.observe(document.querySelector('.prompt-markdown')!, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  try {
    await render(view(false));
    await act(async () => link.click());
    expect(paths).toEqual([]);
    await render(view(true));
    expect(document.querySelector('.prompt-markdown p')).toBe(paragraph);
    expect(window.getSelection()!.toString()).toBe('原提示词');
    expect(mutations).toHaveLength(0);
    await act(async () => link.click());
    expect(paths).toEqual(['src/a b.ts']);
    await render(<PromptMarkdown text="更新后的正文" />);
    expect(document.querySelector('.prompt-markdown')!.textContent).toBe('更新后的正文');
  } finally {
    observer.disconnect();
  }
});

test('long user prose expands without replacing Markdown and pauses its controls with the reader', async () => {
  const style = document.createElement('style');
  style.textContent = '.prompt-markdown-controls { max-height: 200px; }';
  document.head.append(style);
  const prototype = dom.window.HTMLElement.prototype;
  const originalBounds = prototype.getBoundingClientRect;
  let height = 400;
  prototype.getBoundingClientRect = function () {
    return this.matches('.typeset-chat')
      ? new dom.window.DOMRect(0, 0, 300, height)
      : originalBounds.call(this);
  };
  const view = (readActive: boolean, blocked = false) => (
    <ConversationActivityContext.Provider value={{ readActive, resume: 0 }}>
      <ReadGate blocked={blocked}>
        <PromptMarkdown text={'# 标题\n\n[文件](src/a.ts)'} />
      </ReadGate>
    </ConversationActivityContext.Provider>
  );
  try {
    await render(view(false));
    const markdown = document.querySelector('.prompt-markdown')!;
    const heading = markdown.querySelector('h1')!;
    const button = markdown.querySelector<HTMLButtonElement>('.prompt-markdown-toggle')!;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById(button.getAttribute('aria-controls')!)).not.toBeNull();
    await render(view(true));
    expect(markdown.querySelector('.prompt-markdown-toggle')).toBe(button);
    await act(async () => button.click());
    expect(markdown.getAttribute('data-expanded')).toBe('true');
    expect(markdown.querySelector('h1')).toBe(heading);
    await render(view(false));
    expect(button.disabled).toBe(true);
    await act(async () => button.click());
    expect(markdown.getAttribute('data-expanded')).toBe('true');
    await render(view(true, true));
    expect(button.disabled).toBe(true);
    await render(view(true));
    expect(button.disabled).toBe(false);
    expect(markdown.querySelector('h1')).toBe(heading);
    await act(async () => button.click());
    expect(button.getAttribute('aria-expanded')).toBe('false');
    height = 100;
    await act(async () => window.dispatchEvent(new dom.window.Event('resize')));
    expect(markdown.querySelector('.prompt-markdown-toggle')).toBeNull();
    expect(markdown.textContent).toBe('标题\n文件');
  } finally {
    prototype.getBoundingClientRect = originalBounds;
    style.remove();
  }
});

test('an explicitly enabled stop can outlive the editor lock but respects outer and action read gates', async () => {
  let stops = 0;
  const view = (allowStop: boolean, parentBlocked = false, stopBlocked = false) => (
    <ReadGate blocked={parentBlocked}>
      <Composer
        draft="原草稿"
        onChange={() => {}}
        active
        preferStop
        stopping={false}
        disabled={false}
        readOnly
        cancelInReadOnly={allowStop}
        readGate={{ cancel: stopBlocked }}
        onCancel={() => stops++}
      />
    </ReadGate>
  );
  await render(view(false));
  const stop = document.querySelector<HTMLButtonElement>('.composer .stop-action')!;
  const editor = document.querySelector<HTMLTextAreaElement>('[role="textbox"]')!;
  expect(stop.disabled).toBe(true);
  await render(view(true));
  expect(stop.disabled).toBe(false);
  expect(editor.readOnly).toBe(true);
  await act(async () => stop.click());
  expect(stops).toBe(1);
  await render(view(true, true));
  expect(stop.disabled).toBe(true);
  await render(view(true, false, true));
  expect(stop.disabled).toBe(true);
});

test('sending keeps the prompt editable and focused while every submission path remains blocked', async () => {
  let changes = '',
    sends = 0;
  const view = (sending: boolean, disabled = sending) => (
    <Composer
      scopeKey="a"
      draft="原提示词"
      active={false}
      stopping={false}
      sending={sending}
      disabled={disabled}
      onChange={(text) => {
        changes = text;
      }}
      onSend={() => sends++}
    />
  );
  await render(view(false));
  const input = document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')!;
  input.focus();
  await render(view(true));
  expect(document.querySelector('textarea.prompt-editor')).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(input.disabled).toBe(false);
  expect(input.readOnly).toBe(false);
  expect(input.dataset.disabled).toBeUndefined();
  expect(document.querySelector('.composer-action')?.getAttribute('aria-busy')).toBe('true');
  await act(async () => {
    setEditorText(input, '等待期间的新草稿');
    input.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    document
      .querySelector('form')!
      .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    document.querySelector<HTMLButtonElement>('.composer-action')!.click();
  });
  expect(changes).toBe('等待期间的新草稿');
  expect(sends).toBe(0);
  await render(view(false, true));
  expect(input.disabled).toBe(true);
});
test('the native prompt shows original text while user and Agent messages share Markdown', async () => {
  const value =
    '# 标题\n\n**说明：**正文\n\n| 列 | 值 |\n| :--- | ---: |\n| 表格 | 12 |\n\n$x^2$\n\n<script>unsafe()</script>\n\n![图片](https://invalid.example/a.png)';
  await render(
    <>
      <PromptEditor
        value={value}
        scopeKey="plain"
        label="草稿"
        disabled={false}
        onChange={() => {}}
        onSend={() => {}}
      />
      <PromptMarkdown text={value} />
      <section className="agent-comparison">
        <MessageContent text={value} />
      </section>
    </>,
  );
  const input = document.querySelector<HTMLTextAreaElement>('.prompt-editor')!;
  expect(input.tagName).toBe('TEXTAREA');
  expect(input.value).toBe(value);
  expect(input.querySelector('h1, table, img, script')).toBeNull();
  expect(document.querySelector('.milkdown, .ProseMirror, [contenteditable]')).toBeNull();
  const user = document.querySelector('.prompt-markdown .typeset-chat')!;
  expect(user.querySelector('h1')?.textContent).toBe('标题');
  expect(user.querySelector('strong')?.textContent).toBe('说明：');
  expect(user.querySelectorAll('table')).toHaveLength(1);
  expect(user.querySelectorAll('.katex')).toHaveLength(1);
  expect(user.querySelector('script, img[src^="http"]')).toBeNull();
  expect(markdownMarkup(document.querySelector('.agent-comparison .typeset-chat')!)).toBe(
    markdownMarkup(user),
  );
});

test('plain edits publish exact Markdown immediately and native IME confirmation never sends', async () => {
  const changes: string[] = [],
    files: File[][] = [];
  let sends = 0;
  const value = '**原文**',
    next = '# 标题\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n';
  await render(
    <PromptEditor
      value={value}
      scopeKey="a"
      label="草稿"
      disabled={false}
      onChange={(text) => changes.push(text)}
      onSend={() => sends++}
      onFiles={(batch) => files.push([...batch])}
    />,
  );
  const input = document.querySelector<HTMLTextAreaElement>('.prompt-editor')!;
  await act(async () => setEditorText(input, next));
  expect(changes).toEqual([next]);
  expect(input.value).toBe(next);
  await act(async () => {
    input.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', {
        key: 'Enter',
        keyCode: 229,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    input.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', {
        key: 'Enter',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(sends).toBe(0);
  await act(async () =>
    input.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    ),
  );
  expect(sends).toBe(1);
  expect(input.value).toBe(next);
  const file = new dom.window.File(['image'], 'pasted.png', {
    type: 'image/png',
  }) as unknown as File;
  const paste = new Clipboard('must not replace the draft', [file]);
  await act(async () => input.dispatchEvent(paste));
  expect(files).toEqual([[file]]);
  expect(paste.defaultPrevented).toBe(true);
  expect(input.value).toBe(next);
  expect(changes).toEqual([next]);
});

test('plain source echoes keep the control and selection; write gates reject synthetic late input', async () => {
  let value = '原文';
  const changes: string[] = [];
  const view = (blocked = false) => (
    <ReadGate blocked={blocked}>
      <PromptEditor
        value={value}
        scopeKey="echo"
        label="草稿"
        disabled={false}
        onChange={(next) => {
          value = next;
          changes.push(next);
        }}
        onSend={() => {}}
      />
    </ReadGate>
  );
  await render(view());
  const input = document.querySelector<HTMLTextAreaElement>('.prompt-editor')!;
  await act(async () => setEditorText(input, '**输入内容**'));
  input.setSelectionRange(2, 6);
  await render(view());
  expect(document.querySelector('.prompt-editor') === input).toBe(true);
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 6]);
  await render(view(true));
  expect(input.readOnly).toBe(true);
  expect(input.disabled).toBe(false);
  await act(async () => setEditorText(input, '不允许写入'));
  expect(input.value).toBe('**输入内容**');
  expect(changes).toEqual(['**输入内容**']);
  value = '外部新草稿';
  await render(view());
  expect(input.value).toBe(value);
  expect(input.readOnly).toBe(false);
});

test('plain scope changes preserve normal controls but retire an active old composition', async () => {
  const changes: string[] = [];
  const view = (scope: string, value: string) => (
    <PromptEditor
      value={value}
      scopeKey={scope}
      label="草稿"
      disabled={false}
      onChange={(next) => changes.push(next)}
      onSend={() => {}}
    />
  );
  await render(view('a', '甲草稿'));
  const first = document.querySelector<HTMLTextAreaElement>('.prompt-editor')!;
  await render(view('b', '乙草稿'));
  expect(document.querySelector('.prompt-editor') === first).toBe(true);
  expect(first.value).toBe('乙草稿');
  await act(async () =>
    first.dispatchEvent(
      new dom.window.CompositionEvent('compositionstart', { bubbles: true, data: 'ni' }),
    ),
  );
  await render(view('c', '丙草稿'));
  const next = document.querySelector<HTMLTextAreaElement>('.prompt-editor')!;
  expect(next === first).toBe(false);
  await act(async () => {
    setEditorText(first, '迟到候选');
    first.dispatchEvent(
      new dom.window.CompositionEvent('compositionend', { bubbles: true, data: '迟到候选' }),
    );
  });
  expect(next.value).toBe('丙草稿');
  expect(changes).toEqual([]);
});

test('file picker keeps references separate from text, discards late selections and permits attachment-only send', async () => {
  let resolve!: (files: { name: string; uri: string }[]) => void,
    output: readonly { name: string; uri: string }[] = [],
    sent = 0;
  const props = {
    draft: '原文',
    scopeKey: 'a',
    disabled: false,
    active: false,
    stopping: false,
    onSend: () => sent++,
    onChange: () => {
      throw Error('File selection must not edit the prompt');
    },
    onFilesSelected: (files: readonly { name: string; uri: string }[]) => (output = files),
    onFileReferences: () =>
      new Promise<{ name: string; uri: string }[]>((r) => {
        resolve = r;
      }),
  };
  await render(<Composer {...props} />);
  await chooseAttachment('添加文件');
  const pdf = new dom.window.File(['pdf'], '报告(1).pdf', {
    type: 'application/pdf',
  }) as unknown as File;
  await selectFiles([pdf]);
  await render(<Composer {...props} draft="新输入" />);
  await act(async () => resolve([{ name: '报告(1).pdf', uri: 'file:///C:/report(1).pdf' }]));
  expect(output).toEqual([{ name: '报告(1).pdf', uri: 'file:///C:/report(1).pdf' }]);
  expect(document.querySelector<HTMLTextAreaElement>('[role="textbox"]')?.value).toBe('新输入');
  await chooseAttachment('添加文件');
  await selectFiles([pdf]);
  output = [];
  await render(<Composer {...props} scopeKey="b" />);
  await act(async () => resolve([{ name: 'late', uri: 'file:///late' }]));
  expect(output).toEqual([]);
  await render(
    <Composer
      {...props}
      draft=""
      files={[{ id: 'file', name: '报告.pdf', uri: 'file:///report.pdf' }]}
      images={[{ id: 'image', name: 'pasted.png', url: 'blob:fixture' }]}
    />,
  );
  await act(async () =>
    document
      .querySelector('form')!
      .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(sent).toBe(1);
  expect(document.querySelector('[aria-label="待发送附件"]')?.textContent).toContain('报告.pdf');
  expect(document.querySelector<HTMLTextAreaElement>('[role="textbox"]')?.value).toBe('');
});

test('ordinary file preparation keeps cancellation and send blocking without progress copy or accepting a late result', async () => {
  const signals: AbortSignal[] = [];
  let resolve!: (files: { name: string; uri: string }[]) => void;
  let accepted: readonly { name: string; uri: string }[] = [];
  const props = {
    draft: '保留草稿',
    scopeKey: 'a',
    disabled: false,
    active: false,
    stopping: false,
    onChange: () => {},
    onSend: () => {},
    onFilesSelected: (files: readonly { name: string; uri: string }[]) => {
      accepted = files;
    },
    onFileReferences: (_files: readonly File[], signal?: AbortSignal) => {
      signals.push(signal!);
      return new Promise<{ name: string; uri: string }[]>((done) => {
        resolve = done;
      });
    },
  };
  const file = new dom.window.File(['text'], 'report.txt') as unknown as File;
  await render(<Composer {...props} />);
  await chooseAttachment('添加文件');
  await selectFiles([file]);
  const preparation = document.querySelector('[role="status"]')!;
  expect(preparation.getAttribute('aria-label')).toBe('正在添加附件');
  expect(preparation.textContent).toBe('取消添加');
  expect(preparation.querySelector('[data-slot="spinner"]')).not.toBeNull();
  expect(document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.disabled).toBe(true);
  const cancel = [...document.querySelectorAll('button')].find(
    (button) => button.textContent === '取消添加',
  )!;
  await act(async () => cancel.click());
  expect(signals[0]!.aborted).toBe(true);
  await act(async () => resolve([{ name: 'late', uri: 'file:///late' }]));
  expect(accepted).toEqual([]);
  expect(document.querySelector('[role="status"]')).toBeNull();
  expect(document.querySelector<HTMLTextAreaElement>('[role="textbox"]')?.value).toBe('保留草稿');
  await chooseAttachment('添加文件');
  await selectFiles([file]);
  expect(signals[1]!.aborted).toBe(false);
  await act(async () => resolve([{ name: 'report.txt', uri: 'file:///report.txt' }]));
  expect(accepted).toEqual([{ name: 'report.txt', uri: 'file:///report.txt' }]);
  expect(document.querySelector('[role="status"]')).toBeNull();
});

test('a prepared ordinary file arriving after the composer becomes unavailable is released without changing the draft', async () => {
  for (const unavailable of ['disabled', 'promptHidden'] as const) {
    let signal!: AbortSignal;
    let finish!: (files: readonly { name: string; uri: string }[]) => void;
    let accepted = 0;
    const props = {
      scopeKey: unavailable,
      draft: '保留未发送的正文',
      disabled: false,
      active: false,
      stopping: false,
      onChange: () => {
        throw Error('preparation must preserve draft');
      },
      onFileReferences: (_files: readonly File[], owner?: AbortSignal) => {
        signal = owner!;
        return new Promise<readonly { name: string; uri: string }[]>((resolve) => {
          finish = resolve;
        });
      },
      onFilesSelected: () => {
        accepted++;
      },
    };
    await render(<Composer {...props} />);
    await chooseAttachment('添加文件');
    await selectFiles([new dom.window.File(['saved'], 'late.txt') as unknown as File]);
    await render(<Composer {...props} {...{ [unavailable]: true }} />);
    await act(async () => finish([{ name: 'late.txt', uri: 'file:///late.txt' }]));
    expect(signal.aborted).toBe(true);
    expect(accepted).toBe(0);
    await render(<Composer {...props} />);
    expect(document.querySelector<HTMLTextAreaElement>('[role="textbox"]')?.value).toBe(
      props.draft,
    );
    expect(document.body.textContent).not.toContain('正在保存附件');
  }
});

test('one file selection automatically separates images from path references, cancels stale selections and never edits text', async () => {
  const images: File[][] = [];
  const references: File[][] = [];
  let paths: readonly { name: string; uri: string }[] = [];
  const props = {
    scopeKey: 'a',
    draft: '正文',
    disabled: false,
    active: false,
    stopping: false,
    onChange: () => {
      throw Error('Image selection must not edit text');
    },
    onImageFiles: (files: readonly File[]) => images.push([...files]),
    onFileReferences: (files: readonly File[]) => {
      references.push([...files]);
      return [{ name: files[0]!.name, uri: 'file:///report.pdf' }];
    },
    onFilesSelected: (files: readonly { name: string; uri: string }[]) => {
      paths = files;
    },
  };
  await render(<Composer {...props} />);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(input.accept).toBe('');
  expect(input.multiple).toBe(true);
  const file = new dom.window.File(['image'], 'selected.png', {
    type: 'image/png',
  }) as unknown as File;
  const pdf = new dom.window.File(['pdf'], 'report.pdf', {
    type: 'application/pdf',
  }) as unknown as File;
  await chooseAttachment('添加文件');
  expect(document.querySelector('[aria-label="添加图片"]')).toBeNull();
  await selectFiles([file, pdf]);
  expect(images).toEqual([[file]]);
  expect(references).toEqual([[pdf]]);
  expect(paths).toEqual([{ name: 'report.pdf', uri: 'file:///report.pdf' }]);
  await chooseAttachment('添加文件');
  await act(async () => input.dispatchEvent(new dom.window.Event('cancel', { bubbles: true })));
  await selectFiles([file]);
  expect(images).toHaveLength(1);
  await chooseAttachment('添加文件');
  await render(<Composer {...props} scopeKey="b" />);
  await selectFiles([file]);
  expect(images).toHaveLength(1);
  expect(document.querySelector<HTMLTextAreaElement>('[role="textbox"]')?.value).toBe('正文');
});
test('file picker explains an unloaded host, preserves the draft and keeps ordinary failure details private', async () => {
  let code = 'file_picker_restart_required',
    changes = 0,
    sends = 0;
  const props = {
    draft: '尚未发送的原文',
    disabled: false,
    active: false,
    stopping: false,
    onChange: () => {
      changes++;
    },
    onSend: () => {
      sends++;
    },
    onFileReferences: async () => {
      throw Object.assign(Error('private host details C:/private'), { code });
    },
  };
  await render(<Composer {...props} />);
  await chooseAttachment('添加文件');
  const file = new dom.window.File(['text'], 'file.txt') as unknown as File;
  await selectFiles([file]);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    '文件选择功能尚未加载，请完全退出并重新打开应用。',
  );
  expect(document.querySelector<HTMLTextAreaElement>('[role="textbox"]')?.value).toBe(props.draft);
  code = 'temporary_picker_failure';
  await chooseAttachment('添加文件');
  await selectFiles([file]);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('无法添加文件，请重试。');
  expect(document.body.textContent).not.toContain('private host details');
  expect(changes).toBe(0);
  expect(sends).toBe(0);
});

function expectAttachmentFeedback(errors: string[], message: string) {
  expect(errors).toHaveLength(1);
  expect(errors.shift()).toContain(message);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.querySelector('.composer-input-error')).toBeNull();
}

test('the unified entry limits image counts before dispatch, including mixed selections, repeated paste and drop; removing a picture restores capacity', async () => {
  let batches = 0,
    references = 0;
  const image = new dom.window.File(['png'], 'image.png', { type: 'image/png' }) as unknown as File;
  const pdf = new dom.window.File(['pdf'], 'report.pdf', {
    type: 'application/pdf',
  }) as unknown as File;
  const props = {
    scopeKey: 'count',
    draft: '原文',
    disabled: false,
    active: false,
    stopping: false,
    onChange: () => {
      throw Error('attachments must not change text');
    },
    onImageFiles: () => {
      batches++;
    },
    onFileReferences: () => {
      references++;
      return [{ name: 'report.pdf', uri: 'file:///report.pdf' }];
    },
  };
  await render(<Composer {...props} />);
  await chooseAttachment('添加文件');
  await selectFiles([...Array<File>(11).fill(image), pdf]);
  expect(batches).toBe(0);
  expect(references).toBe(0);
  expect(document.querySelector('.composer-input-error')?.textContent).toContain('10 张');
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await chooseAttachment('添加文件');
  await selectFiles(Array<File>(10).fill(image));
  expect(batches).toBe(1);
  const images = Array.from({ length: 10 }, (_, index) => ({
    id: String(index),
    name: 'image.png',
    url: 'blob:fixture',
  }));
  await render(<Composer {...props} images={images} />);
  const editor = document.querySelector<HTMLTextAreaElement>('[role="textbox"]')!;
  await act(async () => editor.dispatchEvent(new Clipboard('', [image])));
  const drop = new dom.window.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', { value: { files: [image], types: ['Files'] } });
  await act(async () => editor.dispatchEvent(drop));
  expect(batches).toBe(1);
  expect(document.querySelector('.composer-input-error')?.textContent).toContain('10 张');
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await render(<Composer {...props} images={images.slice(1)} />);
  await act(async () => editor.dispatchEvent(new Clipboard('', [image])));
  expect(batches).toBe(2);
  expect(editor.value).toBe('原文');
});

test('attachment failures and size limits use host feedback without blocking the draft', async () => {
  const inherited: string[] = [],
    explicit: string[] = [];
  let code = 'file_picker_restart_required';
  const props = {
    scopeKey: 'a',
    disabled: false,
    draft: '原草稿',
    active: false,
    stopping: false,
    onChange: () => {},
    onError: (message: string) => {
      explicit.push(message);
    },
    onFileReferences: async () => {
      throw Object.assign(Error('private details'), { code });
    },
  };
  const sink = (message: string) => {
    inherited.push(message);
  };
  await render(
    <ErrorFeedbackContext value={sink}>
      <Composer {...props} />
    </ErrorFeedbackContext>,
  );
  const file = new dom.window.File(['text'], 'file.txt') as unknown as File;
  for (let attempt = 0; attempt < 2; attempt++) {
    await chooseAttachment('添加文件');
    await selectFiles([file]);
  }
  expect(explicit).toEqual(Array(2).fill('文件选择功能尚未加载，请完全退出并重新打开应用。'));
  expect(inherited).toEqual([]);
  expect(document.querySelector('[role="alert"]')).toBeNull();
  code = 'input_file_too_large';
  await chooseAttachment('添加文件');
  await selectFiles([file]);
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(explicit).toHaveLength(3);
  expect(explicit[2]).toBe('文件超过 256 MiB，请缩小后重试。');
  expect(inherited).toEqual([]);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.querySelector<HTMLTextAreaElement>('[role="textbox"]')?.value).toBe('原草稿');
});

test('image preparation errors preserve failed drafts and send gating, but retired selection results cannot report to another scope', async () => {
  const errors: string[] = [];
  let resolve!: (value: { error: string }) => void;
  const props = {
    scopeKey: 'a',
    disabled: false,
    draft: '原草稿',
    active: false,
    stopping: false,
    onChange: () => {},
    onError: (message: string) => {
      errors.push(message);
    },
    onImageFiles: () =>
      new Promise<{ error: string }>((done) => {
        resolve = done;
      }),
  };
  const image = new dom.window.File(['png'], 'image.png', { type: 'image/png' }) as unknown as File;
  await render(<Composer {...props} />);
  await chooseAttachment('添加文件');
  await selectFiles([image]);
  await render(<Composer {...props} scopeKey="b" />);
  await act(async () => resolve({ error: '图片准备失败，请移除后重新添加。' }));
  expect(errors).toEqual([]);
  await render(<Composer {...props} />);
  await chooseAttachment('添加文件');
  await selectFiles([image]);
  const images = [
    {
      id: 'failed',
      name: 'image.png',
      url: '',
      error: '图片准备失败，请移除后重新添加。',
      errorKind: 'system' as const,
    },
  ];
  await render(<Composer {...props} images={images} />);
  await act(async () => resolve({ error: images[0]!.error }));
  expect(errors).toEqual([images[0]!.error]);
  expect(document.querySelector('[aria-label="待发送附件"]')?.textContent).toBe('image.png');
  expect(document.querySelector<HTMLButtonElement>('[aria-label="发送消息"]')?.disabled).toBe(true);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

test.each([
  'promptHidden',
  'disabled',
  'readOnly',
] as const)('late attachment rejection cannot publish after the same composer becomes %s', async (blocked) => {
  const errors: string[] = [];
  let reject!: (reason: Error) => void;
  const props = {
    scopeKey: 'a',
    draft: '保留草稿',
    disabled: false,
    active: false,
    stopping: false,
    onChange: () => {},
    onError: (message: string) => {
      errors.push(message);
    },
    onFileReferences: () =>
      new Promise<readonly { name: string; uri: string }[]>((_resolve, fail) => {
        reject = fail;
      }),
  };
  await render(<Composer {...props} />);
  await chooseAttachment('添加文件');
  await selectFiles([new dom.window.File(['text'], 'file.txt') as unknown as File]);
  await render(<Composer {...props} {...{ [blocked]: true }} />);
  await act(async () => reject(Error('late private file error')));
  expect(errors).toEqual([]);
  expect(document.querySelector('[role="alert"]')).toBeNull();
  await render(<Composer {...props} />);
  expect(document.querySelector<HTMLTextAreaElement>('[role="textbox"]')?.value).toBe('保留草稿');
});

test('mixed selection preflights every file before preparation and repeats host checks before adoption', async () => {
  const errors: string[] = [];
  let references = 0,
    adopted = 0,
    images = 0,
    checks = 0;
  let rejectLater = false;
  const props = {
    scopeKey: 'preflight',
    draft: '保留草稿',
    disabled: false,
    active: false,
    stopping: false,
    onChange: () => {},
    onError: (message: string) => errors.push(message),
    onImageFiles: () => {
      images++;
    },
    onFilesSelected: () => {
      adopted++;
    },
    onFileReferences: async () => {
      references++;
      rejectLater = true;
      return [{ name: 'a.txt', uri: 'file:///a.txt' }];
    },
    onValidateAttachments: () => {
      checks++;
      if (rejectLater)
        throw Object.assign(Error('budget'), {
          validationMessage: '待发送图片总量超过 64 MiB，请移除部分图片后重试。',
        });
    },
  };
  const image = new dom.window.File(['png'], 'a.png', { type: 'image/png' }) as unknown as File;
  const file = new dom.window.File(['txt'], 'a.txt') as unknown as File;
  const large = new dom.window.File(['txt'], 'large.txt') as unknown as File;
  Object.defineProperty(large, 'size', { value: 256 * 1024 * 1024 + 1 });
  await render(<Composer {...props} />);
  await chooseAttachment('添加文件');
  await selectFiles([image, file, large]);
  expect(references).toBe(0);
  expect(adopted).toBe(0);
  expect(images).toBe(0);
  expectAttachmentFeedback(errors, '256 MiB');
  const hugeImage = new dom.window.File(['png'], 'large.png', {
    type: 'image/png',
  }) as unknown as File;
  Object.defineProperty(hugeImage, 'size', { value: 16 * 1024 * 1024 + 1 });
  const editor = document.querySelector<HTMLTextAreaElement>('[role="textbox"]')!;
  await act(async () => editor.dispatchEvent(new Clipboard('', [file, hugeImage])));
  expectAttachmentFeedback(errors, '16 MiB');
  expect(references).toBe(0);
  const drop = new dom.window.Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', {
    value: { files: [image, large], types: ['Files'] },
  });
  await act(async () => editor.dispatchEvent(drop));
  expectAttachmentFeedback(errors, '256 MiB');
  expect(references).toBe(0);
  await chooseAttachment('添加文件');
  await selectFiles([image, file]);
  expect(checks).toBe(2);
  expect(references).toBe(1);
  expect(adopted).toBe(0);
  expect(images).toBe(0);
  expectAttachmentFeedback(errors, '64 MiB');
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(editor.value).toBe('保留草稿');
  await render(
    <Composer
      {...props}
      files={Array.from({ length: 128 }, (_, i) => ({
        id: String(i),
        name: `${i}.txt`,
        uri: `file:///${i}.txt`,
      }))}
    />,
  );
  await chooseAttachment('添加文件');
  await selectFiles([image, file]);
  expectAttachmentFeedback(errors, '128');
  expect(references).toBe(1);
  expect(adopted).toBe(0);
  expect(images).toBe(0);
  expect(document.querySelectorAll('.composer-attachment-remove')).toHaveLength(0);
});

test('inline attachment feedback without a host is retired on scope change or hiding without carrying its error or moving focus', async () => {
  const props = {
    scopeKey: 'a',
    draft: '原草稿',
    disabled: false,
    active: false,
    stopping: false,
    onChange: () => {},
    onImageFiles: () => {
      throw Error('must not adopt');
    },
  };
  const image = new dom.window.File(['png'], 'large.png', { type: 'image/png' }) as unknown as File;
  Object.defineProperty(image, 'size', { value: 16 * 1024 * 1024 + 1 });
  await render(<Composer {...props} />);
  await chooseAttachment('添加文件');
  // Let the menu restore keyboard focus before simulating the native picker returning.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  await selectFiles([image]);
  expect(document.querySelector('.composer-input-error')).not.toBeNull();
  const priorFocus = document.activeElement;
  await render(<Composer {...props} scopeKey="b" draft="另一个草稿" />);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(document.querySelector('.composer-input-error')).toBeNull();
  const editor = document.querySelector<HTMLTextAreaElement>('[role="textbox"]')!;
  expect(editor.value).toBe('另一个草稿');
  expect(document.activeElement).toBe(priorFocus);
  await chooseAttachment('添加文件');
  await selectFiles([image]);
  expect(document.querySelector('.composer-input-error')).not.toBeNull();
  await render(<Composer {...props} scopeKey="b" promptHidden />);
  expect(document.querySelector('.composer-input-error')).toBeNull();
  await render(<Composer {...props} scopeKey="b" />);
  expect(document.querySelector('.composer-input-error')).toBeNull();
});

test('shortcut menu follows the caret, selects without sending, and ignores email and paths', async () => {
  let sent = 0;
  let opened = 0;
  let value = '';
  const view = (scope = 'a') => (
    <PromptEditor
      value={value}
      scopeKey={scope}
      label="草稿"
      disabled={false}
      onChange={(next) => {
        value = next;
      }}
      onSend={() => {
        sent++;
      }}
      shortcuts={[
        { id: 'readme', trigger: '@', label: 'README.md', insert: '「README.md」 ' },
        {
          id: 'attach',
          trigger: '@',
          label: '添加附件',
          action: () => {
            opened++;
          },
        },
        {
          id: 'new',
          trigger: '/',
          label: '/new  新对话',
          action: () => {
            opened++;
          },
        },
      ]}
    />
  );
  await render(view());
  const edit = async (next: string, caret = next.length) => {
    const e = document.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      e.focus();
      e.value = next;
      e.setSelectionRange(caret, caret);
      e.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  const key = async (key: string) => {
    await act(async () =>
      document
        .querySelector('textarea')!
        .dispatchEvent(
          new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
        ),
    );
  };
  const menu = () => document.querySelector('[role="listbox"]');
  await edit('mail@example.com');
  expect(menu()).toBeNull();
  await edit('查看 /tmp/example.md');
  expect(menu()).toBeNull();
  await edit('读一下 @read 后面的说明', 9);
  expect(menu()?.textContent).toContain('README.md');
  await key('Enter');
  expect(value).toBe('读一下 「README.md」 后面的说明');
  expect(sent).toBe(0);
  await edit('@');
  await key('ArrowDown');
  await key('Enter');
  expect(opened).toBe(1);
  expect(value).toBe('');
  await edit('/');
  expect(menu()?.textContent).toContain('/new');
  expect(document.querySelector('.prompt-editor-ink')).toBeNull();
  await key('Escape');
  expect(menu()).toBeNull();
  expect(value).toBe('/');
  await edit('/ew');
  expect(menu()).toBeNull();
  await edit('/n');
  await key('Enter');
  expect(opened).toBe(2);
  expect(sent).toBe(0);
  await edit('@');
  await render(view('b'));
  expect(menu()).toBeNull();
});

test('reference selections use scoped file attachments and removable draft chips without sending', async () => {
  let draft = '';
  let sends = 0;
  let files: { id: string; name: string; uri: string }[] = [];
  const entries = [
    {
      kind: 'file',
      id: 'docs/guide.md',
      name: 'guide.md',
      detail: 'docs/guide.md',
      uri: 'file:///docs/guide.md',
    },
    { kind: 'skill', id: 'writer', name: '文档编写', detail: '起草文档' },
    { kind: 'plugin', id: 'docs-provider', name: '文档插件', detail: '官方文档' },
  ] as const;
  const view = (scopeKey = 'references') => (
    <Composer
      scopeKey={scopeKey}
      draft={draft}
      files={files}
      disabled={false}
      active={false}
      stopping={false}
      promptReferences={async () => ({ entries })}
      onChange={(next) => {
        draft = next;
        root!.render(view(scopeKey));
      }}
      onSend={() => sends++}
      onFilesSelected={(next) => {
        files.push(...next.map((file, i) => ({ ...file, id: file.id ?? String(i) })));
      }}
      onRemoveFile={(id) => {
        files = files.filter((file) => file.id !== id);
      }}
    />
  );
  await render(view());
  const editor = document.querySelector<HTMLTextAreaElement>('[role="textbox"]')!;
  async function type(value: string) {
    await act(async () => {
      setEditorText(editor, value);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 115));
    });
  }
  const option = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((item) =>
      item.textContent?.includes(text),
    )!;
  await type('更新文档 @');
  expect(document.querySelector('[role="listbox"]')?.textContent).toContain('插件');
  await act(async () => option('文档编写').click());
  expect(editor.value).toBe('更新文档 @文档编写 ');
  expect(document.querySelector('[data-prompt-mention=skill]')?.textContent).toBe('@文档编写');
  expect(draft).toContain('技能 "文档编写"（writer）');
  await type('更新文档 @文档编写 再用 @文档插件');
  await act(async () => option('文档插件').click());
  expect(document.querySelector('.prompt-context-labels')).toBeNull();
  expect(editor.value).toBe('更新文档 @文档编写 再用 @文档插件 ');
  expect(document.querySelector('[data-prompt-mention=plugin]')?.textContent).toBe('@文档插件');
  await type('更新文档 @文档编写 再用 @文档插件 查看 @docs/guide');
  await act(async () => option('guide.md').click());
  expect(files).toEqual([
    {
      id: expect.stringMatching(/^mention-/u),
      name: 'docs/guide.md',
      uri: 'file:///docs/guide.md',
    },
  ]);
  expect(editor.value).toContain('@docs/guide.md');
  expect(document.querySelector('.prompt-inline-file')?.textContent).toBe('@docs/guide.md');
  expect(document.querySelector('.composer-attachments')).toBeNull();
  await type('更新文档 @文档编写@文档插件@docs/guide.md ');
  expect(
    [...document.querySelectorAll('.prompt-editor-ink span')].map((span) => span.textContent),
  ).toEqual(['@文档编写', '@文档插件', '@docs/guide.md']);
  expect(files).toHaveLength(1);
  expect(draft).toContain('（writer）');
  expect(draft).toContain('（docs-provider）');
  await type('更新文档 再用 @文档插件 查看 @docs/guide.md ');
  expect(draft).not.toContain('writer');
  expect(draft).toContain('docs-provider');
  const fileEnd = editor.value.trimEnd().length;
  await act(async () => {
    editor.setSelectionRange(fileEnd, fileEnd);
    editor.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }),
    );
  });
  expect(editor.value).toBe('更新文档 再用 @文档插件 查看  ');
  expect(files).toEqual([]);
  expect(document.querySelector('[data-prompt-mention=plugin]')?.textContent).toBe('@文档插件');
  const pluginStart = editor.value.indexOf('@文档插件');
  await act(async () => {
    editor.setSelectionRange(pluginStart, pluginStart);
    editor.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
  });
  expect(editor.value).toBe('更新文档 再用  查看  ');
  expect(draft).toBe(editor.value);
  expect(sends).toBe(0);
});

test('prompt reference revisions retire options during refresh and never reuse a partial or failed result', async () => {
  let draft = '';
  let revision = 'one';
  let sends = 0;
  type Result = {
    entries: { kind: 'skill'; id: string; name: string }[];
    cacheable?: boolean;
  };
  const loads: { resolve(result: Result): void; reject(): void }[] = [];
  const read = () =>
    new Promise<Result>((resolve, reject) =>
      loads.push({ resolve, reject: () => reject(Error('read failed')) }),
    );
  const view = () => (
    <Composer
      scopeKey="references"
      draft={draft}
      disabled={false}
      active={false}
      stopping={false}
      promptReferenceRevision={revision}
      promptReferences={read}
      onChange={(next) => {
        draft = next;
        root!.render(view());
      }}
      onSend={() => sends++}
    />
  );
  await render(view());
  const editor = document.querySelector<HTMLTextAreaElement>('[role="textbox"]')!;
  const edit = (value: string) => act(async () => setEditorText(editor, value));
  const key = (key: string) =>
    act(async () =>
      editor.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      ),
    );
  const menu = () => document.querySelector('[role="listbox"]');
  const options = () => [...document.querySelectorAll('[role="option"]')];
  const waitRead = async (count: number) => {
    for (let i = 0; i < 50 && loads.length < count; i++)
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(loads).toHaveLength(count);
  };
  const complete = (index: number, name: string, cacheable = true) =>
    act(async () =>
      loads[index]!.resolve({ entries: [{ kind: 'skill', id: name, name }], cacheable }),
    );

  await edit('@');
  await waitRead(1);
  await complete(0, 'original');
  expect(options()[0]?.textContent).toContain('original');
  await key('Escape');
  await edit('');
  await edit('@');
  expect(options()[0]?.textContent).toContain('original');
  expect(loads).toHaveLength(1);

  revision = 'two';
  await render(view());
  expect(menu()?.getAttribute('aria-busy')).toBe('true');
  expect(options()).toHaveLength(0);
  await key('Enter');
  expect(draft).toBe('@');
  expect(sends).toBe(0);
  await waitRead(2);

  revision = 'three';
  await render(view());
  await complete(1, 'obsolete');
  expect(options()).toHaveLength(0);
  await waitRead(3);
  await complete(2, 'partial', false);
  expect(options()).toHaveLength(1);
  expect(options()[0]?.textContent).toContain('partial');
  await key('Escape');
  await edit('');
  await edit('@');
  expect(options()).toHaveLength(0);
  await waitRead(4);
  await act(async () => loads[3]!.reject());
  expect(menu()?.getAttribute('aria-busy')).toBeNull();
  expect(options()).toHaveLength(0);
  expect(menu()?.textContent).toContain('暂无匹配项');
});

test('submitted user messages render reference names as labels, without internal IDs', async () => {
  const text =
    '更新文档。\n\n本条消息引用：\n- 技能 "文档编写"（skill-key）\n- 插件 "文档插件"（plugin-key）';
  await render(<PromptMarkdown text={text} />);
  expect(document.querySelector('.prompt-markdown-viewport')?.textContent).toContain('更新文档。');
  expect(
    [...document.querySelectorAll('.prompt-message-references li')].map((li) => li.textContent),
  ).toEqual(['文档编写', '文档插件']);
  expect(document.getElementById('root')?.textContent).not.toMatch(/skill-key|plugin-key/);
  await render(<PromptMarkdown text={`${text}\n\n网页注释（历史快照上下文）\n快照内容`} />);
  const rendered = document.getElementById('root')?.textContent;
  expect(rendered).toContain('快照内容');
  expect(rendered).not.toMatch(/skill-key|plugin-key/);
});

test('long messages share one size observer and do not force layout on mount', async () => {
  const view = dom.window;
  const style = document.createElement('style');
  style.textContent = '.prompt-markdown-controls { max-height: 200px; }';
  document.head.append(style);
  const previous = Object.getOwnPropertyDescriptor(view, 'ResizeObserver');
  const prototype = view.HTMLElement.prototype;
  const bounds = prototype.getBoundingClientRect;
  const observed = new Set<Element>();
  let deliver: ResizeObserverCallback | undefined;
  let observers = 0;
  let textMeasures = 0;
  Object.defineProperty(view, 'ResizeObserver', {
    configurable: true,
    value: class {
      constructor(callback: ResizeObserverCallback) {
        deliver = callback;
        observers++;
      }
      observe(element: Element) {
        observed.add(element);
      }
      unobserve(element: Element) {
        observed.delete(element);
      }
    },
  });
  prototype.getBoundingClientRect = function () {
    if (this.matches('.typeset-chat')) textMeasures++;
    return bounds.call(this);
  };
  try {
    await render(
      <>
        <PromptMarkdown text={'第一条长消息。'.repeat(120)} />
        <PromptMarkdown text={'第二条长消息。'.repeat(120)} />
      </>,
    );
    expect(observers).toBe(1);
    expect(observed.size).toBe(2);
    expect(textMeasures).toBe(0);
    await act(async () => {
      const size = [{ inlineSize: 300, blockSize: 350 }];
      const entries: ResizeObserverEntry[] = [...observed].map((target) => ({
        target,
        borderBoxSize: size,
        contentBoxSize: size,
        devicePixelContentBoxSize: size,
        contentRect: new view.DOMRect(0, 0, 300, 350),
      }));
      deliver!(entries, {} as ResizeObserver);
    });
    expect(document.querySelectorAll('.prompt-markdown-toggle')).toHaveLength(2);
    expect(textMeasures).toBe(0);
  } finally {
    prototype.getBoundingClientRect = bounds;
    if (previous) Object.defineProperty(view, 'ResizeObserver', previous);
    else Reflect.deleteProperty(view, 'ResizeObserver');
    style.remove();
  }
});

test('new plugin and skill references stay at their original positions in sent Markdown', async () => {
  const text =
    '先用 @文档插件 再用 **@文档编写**。邮件 user@文档插件 不算引用。' +
    '\n\n本条消息引用：\n- 技能 "文档编写"（skill-key）\n- 插件 "文档插件"（plugin-key）';
  await render(<PromptMarkdown text={text} />);
  const mentions = [...document.querySelectorAll('.typeset-chat [data-prompt-mention]')];
  expect(
    mentions.map((chip) => [chip.getAttribute('data-prompt-mention'), chip.textContent]),
  ).toEqual([
    ['plugin', '@文档插件'],
    ['skill', '@文档编写'],
  ]);
  expect(mentions[1]?.closest('strong')).not.toBeNull();
  expect(document.querySelector('.prompt-message-references')).toBeNull();
  expect(document.getElementById('root')?.textContent).not.toMatch(/skill-key|plugin-key/);
});

test('sent references stay inline next to another reference or an attached file name', async () => {
  const body = '@brief-fix.json@pdf @pdf@brief-fix.json @pdf@文档插件';
  const text =
    body + '\n\n本条消息引用：\n- 技能 "pdf"（skill-key）\n- 插件 "文档插件"（plugin-key）';
  await render(<PromptMarkdown text={text} files={[{ name: 'brief-fix.json' }]} />);
  const mentions = [...document.querySelectorAll('.typeset-chat [data-prompt-mention]')];
  expect(mentions.map((span) => span.textContent)).toEqual(['@pdf', '@pdf', '@pdf', '@文档插件']);
  expect(document.querySelector('.prompt-message-references')).toBeNull();
  expect(document.querySelector('.typeset-chat')?.textContent?.trim()).toBe(body);

  const emailText = 'user@example.com <pdf@brief-fix.json>';
  await render(<PromptMarkdown text={emailText} />);
  const ordinaryEmail = document.querySelector('.typeset-chat p')?.innerHTML;
  expect(ordinaryEmail).toContain('user@example.com');
  await render(
    <PromptMarkdown
      text={`@pdf@brief-fix.json\n\n${emailText}${text.slice(body.length)}`}
      files={[{ name: 'brief-fix.json' }]}
    />,
  );
  expect(document.querySelector('.typeset-chat p:last-child')?.innerHTML).toBe(ordinaryEmail);
});

test('unlinked references, email and paths stay plain when the editor has no slash commands', async () => {
  const query = () => {};
  await render(
    <PromptEditor
      value=""
      scopeKey="blue"
      label="草稿"
      disabled={false}
      onChange={() => {}}
      onSend={() => {}}
      onReferenceQuery={query}
    />,
  );
  const editor = document.querySelector<HTMLTextAreaElement>('textarea')!;
  const ink = () => document.querySelector('.prompt-editor-ink');
  for (const value of ['@', '请查看 @guide', '/', 'user@example.com', '/usr/bin', '文件 /']) {
    await act(async () => {
      setEditorText(editor, value);
    });
    expect(ink()).toBeNull();
    expect(editor.value).toBe(value);
  }
  await act(async () => {
    setEditorText(editor, '查看 @');
  });
  expect(document.querySelector('[role="listbox"]')).not.toBeNull();
  expect(ink()).toBeNull();
  await act(async () => {
    editor.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(ink()).toBeNull();
  expect(editor.value).toBe('查看 @');
});

test('inline ranges keep paths distinct and do not dress an unrelated partial token', async () => {
  const { inlineFileRanges, inlineFileText } = await import(
    '../../src/desktop/prompt-file-mentions'
  );
  const labels = ['docs/参考.txt', 'archive/参考.txt', 'docs/空 格.txt'].map(inlineFileText);
  const text = `检查 🪁 ${labels[0]}，然后比较 ${labels[1]} 和 ${labels[2]}`;
  expect(inlineFileRanges(text, labels).map(({ start, end }) => text.slice(start, end))).toEqual(
    labels,
  );
  expect(inlineFileRanges('📄 @docs/参考.txt.bak', labels)).toEqual([]);
  const joined = ['@docs/参考.txt', '@pdf', '@pdf-tools'];
  const chain = joined.join('');
  expect(inlineFileRanges(chain, joined).map(({ start, end }) => chain.slice(start, end))).toEqual(
    joined,
  );
  expect(inlineFileRanges('@pdf@unknown', joined)).toEqual([]);
  expect(inlineFileRanges('user@pdf', joined)).toEqual([]);
  expect(inlineFileRanges('@pdf-tools.bak@pdf', joined)).toEqual([]);
});

test('manual files and image thumbnails share one draft attachment card and remove the intended item', async () => {
  const removed: string[] = [];
  const messages: string[] = [];
  await render(
    <ErrorFeedbackContext value={(message) => messages.push(message)}>
      <Composer
        draft=""
        scopeKey="one-attachment-list"
        disabled={false}
        active={false}
        stopping={false}
        onChange={() => {}}
        promptReferences={async () => ({ entries: [] })}
        files={[{ id: 'document', name: '报告.txt', uri: 'file:///报告.txt' }]}
        images={[{ id: 'photo', name: '风筝.png', url: 'blob:sample' }]}
        onRemoveFile={(id) => removed.push(id)}
        onRemoveImage={(id) => removed.push(id)}
      />
    </ErrorFeedbackContext>,
  );
  const list = document.querySelector('[aria-label="待发送附件"]')!;
  const cards = [...list.querySelectorAll(':scope > [data-slot="attachment"]')];
  expect(cards).toHaveLength(2);
  expect(document.querySelector('.prompt-context-labels')).toBeNull();
  expect(
    cards.map((card) => card.querySelector('[data-slot="attachment-title"]')?.textContent),
  ).toEqual(['报告.txt', '风筝.png']);
  expect(cards[0]?.querySelector('[data-slot="attachment-media"] button')).toBeNull();
  expect(
    cards[1]?.querySelector('[data-slot="attachment-media"] button')?.getAttribute('aria-label'),
  ).toBe('预览图片 风筝.png');
  for (const card of cards) {
    const remove = card.querySelector<HTMLButtonElement>('.composer-attachment-remove')!;
    await act(async () => remove.click());
  }
  expect(removed).toEqual(['document', 'photo']);
  expect(messages).toEqual([]);
});

test('composer shares one UTF-8 text budget across prompt and all saved reference comments', async () => {
  let sends = 0;
  const show = (draft: string, comments: string[], oversized = false) =>
    render(
      <Composer
        draft={draft}
        messageForEstimate={(text) => (oversized ? '文'.repeat(100001) : text)}
        referenceComments={comments}
        contextHasInput={!!comments.length}
        active={false}
        stopping={false}
        disabled={false}
        onChange={() => {}}
        onSend={() => sends++}
      />,
    );
  const send = () =>
    document.querySelector<HTMLButtonElement>('form.composer button[type=submit]')!;
  const long = 'a'.repeat(1048576 - 7);
  await show('文', [long, '🙂']);
  expect(send().disabled).toBe(false);
  await show('文!', [long, '🙂']);
  const dismiss = async (label: string) => {
    await act(async () => send().click());
    for (let i = 0; i < 100 && !document.querySelector('[role=alertdialog]'); i++)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    const dialog = document.querySelector('[role=alertdialog]')!;
    expect(dialog.textContent).toContain(label);
    await act(async () => dialog.querySelector('button')!.click());
  };
  await dismiss('1 MiB');
  expect(sends).toBe(0);
  await show('文!', [long, '']);
  expect(send().disabled).toBe(false);
  expect(document.querySelector('.composer-input-error')).toBeNull();
  await show('', [long, '🙂🙂']);
  await dismiss('1 MiB');
  await show('保留正文', ['保留评论'], true);
  await dismiss('100,000');
  expect(sends).toBe(0);
  await show('', [long]);
  await act(async () => send().click());
  expect(sends).toBe(1);
});

test('100k estimate includes the full projection and counts literal special tokens as text', async () => {
  const { exceedsMessageTokens } = await import('../../src/desktop/message-limit');
  expect(await exceedsMessageTokens('文'.repeat(100000))).toBe(false);
  expect(await exceedsMessageTokens('文'.repeat(100001))).toBe(true);
  expect(await exceedsMessageTokens(`<|endoftext|>${' '.repeat(110000)}`)).toBe(false);
  expect(await exceedsMessageTokens('a'.repeat(540000))).toBe(false);
});

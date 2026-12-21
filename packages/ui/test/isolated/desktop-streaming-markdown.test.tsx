import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { Activity, act } from 'react';
import { createRoot } from 'react-dom/client';
import { ConversationActivityContext } from '../../src/conversation-activity';
import { MessageContent, WebLinkContext } from '../../src/desktop/MessageContent';
import { streamingMarkdownBlocks } from '../../src/desktop/streaming-markdown-blocks';
import { StreamingTextReveal } from '../../src/desktop/streaming-text-reveal';

type Fiber = {
  type?: { name?: string };
  memoizedProps: { children?: unknown; node?: unknown };
  child?: Fiber;
  sibling?: Fiber;
};

async function fixture({ assistant = false } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  let reduced = false;
  const motionListeners = new Set<() => void>();
  dom.window.matchMedia = (() => ({
    get matches() {
      return reduced;
    },
    addEventListener: (_: string, listener: () => void) => motionListeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => motionListeners.delete(listener),
  })) as unknown as typeof window.matchMedia;
  const reveals: { text: string; node: Text; offset: number }[] = [];
  const pending: (typeof reveals)[number][] = [];
  let seen = new WeakMap<Text, Set<number>>();
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  class TextHighlight extends Set<AbstractRange> {
    override add(range: AbstractRange) {
      const node = range.startContainer as Text;
      expect(range.endContainer).toBe(node);
      let offsets = seen.get(node);
      if (!offsets) {
        offsets = new Set();
        seen.set(node, offsets);
      }
      if (!pending.length)
        queueMicrotask(() => {
          pending.sort((a, b) =>
            a.node === b.node
              ? a.offset - b.offset
              : a.node.compareDocumentPosition(b.node) & 4
                ? -1
                : 1,
          );
          reveals.push(...pending.splice(0));
        });
      for (const part of graphemes.segment(node.data.slice(range.startOffset, range.endOffset))) {
        const offset = range.startOffset + part.index;
        if (offsets.has(offset)) continue;
        offsets.add(offset);
        pending.push({ node, text: part.segment, offset });
      }
      return super.add(range);
    }
  }
  const highlights = new Map<string, TextHighlight>();
  const deleteHighlight = highlights.delete.bind(highlights);
  highlights.delete = (name) => {
    const result = deleteHighlight(name);
    if (!highlights.size) seen = new WeakMap();
    return result;
  };
  Object.defineProperty(dom.window, 'Highlight', { value: TextHighlight, configurable: true });
  Object.defineProperty(dom.window, 'CSS', { value: { highlights }, configurable: true });
  let now = 0;
  let nextFrame = 0;
  const frames = new Map<number, FrameRequestCallback>();
  Object.defineProperty(dom.window.performance, 'now', { value: () => now });
  dom.window.requestAnimationFrame = (callback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  };
  dom.window.cancelAnimationFrame = (frame) => {
    frames.delete(frame);
  };
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const render = (
    text: string,
    streaming: boolean | 'static' = true,
    active = true,
    openFile?: (path: string) => void,
    hidden = false,
    openWebLink?: (url: string) => void,
  ) =>
    act(async () => {
      const content = (
        <MessageContent
          text={text}
          streaming={streaming === 'static' ? undefined : streaming}
          openFile={openFile}
        />
      );
      root.render(
        <ConversationActivityContext value={{ readActive: active, resume: 0 }}>
          <Activity mode={hidden ? 'hidden' : 'visible'}>
            <WebLinkContext.Provider value={openWebLink}>
              {assistant ? <article className="message assistant">{content}</article> : content}
            </WebLinkContext.Provider>
          </Activity>
        </ConversationActivityContext>,
      );
    });
  const textProps = () => {
    const result = new Map<string, object>();
    const walk = (fiber?: Fiber) => {
      if (!fiber) return;
      if (fiber.type?.name === 'MarkdownDocument') result.set('$document', fiber.memoizedProps);
      if (fiber.type?.name === 'MarkdownText' && typeof fiber.memoizedProps.children === 'string')
        result.set(fiber.memoizedProps.children, fiber.memoizedProps);
      walk(fiber.child);
      walk(fiber.sibling);
    };
    // Test-only Fiber inspection proves a React bailout, beyond merely reusing the same DOM.
    walk((root as unknown as { _internalRoot: { current: Fiber } })._internalRoot.current);
    return result;
  };
  return {
    dom,
    host,
    render,
    reveals,
    highlights,
    frames,
    tick(ms: number, timestampLag = 0) {
      now += ms;
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback(now - timestampLag);
    },
    textProps,
    reduce(value: boolean) {
      reduced = value;
      for (const listener of [...motionListeners]) listener();
    },
    listeners: motionListeners,
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

test('stream appends bail out at unchanged elements, preserve selection and only reveal new text', async () => {
  const f = await fixture();
  try {
    const prefix =
      '# 固定标题\n\n固定 **粗体** [文件](src/a.ts)\n\n- 第一项\n- 第二项\n\n```ts\nconst stable = 1;\n```\n\n';
    let source = `${prefix}当前正文`;
    let opened = '';
    await f.render(source, true, true, (path) => {
      opened = `first:${path}`;
    });
    expect(f.reveals).toHaveLength(0);
    const props = f.textProps();
    expect(props.has('固定标题')).toBe(true);
    const heading = f.host.querySelector('h1')!;
    const listItem = f.host.querySelector('li')!;
    const code = f.host.querySelector('pre code')!;
    const tail = f.host.querySelector('.typeset-chat > p:last-child')!;
    const originalText = tail.firstChild;
    const selection = f.dom.window.getSelection()!;
    const range = f.dom.window.document.createRange();
    range.selectNodeContents(heading);
    selection.addRange(range);
    source += '，新增文字🙂';
    await f.render(source, true, true, (path) => {
      opened = `current:${path}`;
    });
    expect(f.reveals.map((animation) => animation.text)).toEqual([...'，新增文字🙂']);
    expect(f.highlights.size).toBe(6);
    expect(f.frames.size).toBe(1);
    expect(tail.firstChild).toBe(originalText);
    expect(f.host.querySelector('h1')).toBe(heading);
    expect(f.host.querySelector('li')).toBe(listItem);
    expect(f.host.querySelector('pre code')).toBe(code);
    expect(selection.toString()).toBe('固定标题');
    for (const value of ['固定标题', '粗体', '第一项', '第二项'])
      expect(f.textProps().get(value)).toBe(props.get(value));
    await act(async () => (f.host.querySelector('.file-link') as HTMLElement).click());
    expect(opened).toBe('current:src/a.ts');
    const documentProps = f.textProps().get('$document');
    await f.render(source, true, false);
    await f.render(source, true, true);
    expect(f.textProps().get('$document')).toBe(documentProps);
    const span = tail.querySelector('span');
    const beforeParagraph = f.reveals.length;
    source += '\n\n下一段 **强调**';
    await f.render(source);
    expect(tail.querySelector('span')).toBe(span);
    expect(
      f.reveals
        .slice(beforeParagraph)
        .map((animation) => animation.text)
        .join(''),
    ).toBe('下一段 强调');
    expect(f.frames.size).toBe(1);
    // An open list grows in place; its completed items do not render again.
    source += '\n\n- 完成项\n- 活动';
    await f.render(source);
    const itemProps = f.textProps().get('完成项');
    source += '项\n- 新项目';
    await f.render(source);
    expect(f.textProps().get('完成项')).toBe(itemProps);
    // Completion can carry one last suffix, without replaying previous text.
    source += '，最后一批';
    await f.render(source, false);
    expect(
      f.reveals
        .slice(-5)
        .map((animation) => animation.text)
        .join(''),
    ).toBe('，最后一批');
    const count = f.reveals.length;
    await f.render(source, false);
    expect(f.reveals).toHaveLength(count);
    f.tick(120);
    expect(f.listeners.size).toBe(0);
  } finally {
    await f.close();
  }
});

test('ordinary asynchronous history calibration still reveals the next live append', async () => {
  const f = await fixture();
  try {
    await f.render('已经显示的正文');
    await f.render('已经显示的正文', true, false);
    await f.render('已经显示的正文，跨进程读取后新增', true, true);
    expect(f.reveals.map((animation) => animation.text)).toEqual([...'，跨进程读取后新增']);
  } finally {
    await f.close();
  }
});

test('paint reveal keeps a single continuous text node and preserves a selection in the live prefix', async () => {
  const f = await fixture();
  try {
    const prefix = '已经读过的段落\n\nAVATAR office 中文旧正文';
    await f.render(prefix);
    expect(f.host.querySelector('.streaming-markdown-text')).toBeNull();
    const span = f.host.querySelector('p:last-child > span')!,
      node = span.firstChild!;
    const selection = f.dom.window.getSelection()!,
      range = f.dom.window.document.createRange();
    range.setStart(node, 7);
    range.setEnd(node, 13);
    selection.addRange(range);
    await f.render(`${prefix}，再追加一段正文。`);
    expect(span.childNodes).toHaveLength(1);
    expect(span.firstChild).toBe(node);
    expect(selection.toString()).toBe('office');
    expect(f.highlights.size).toBeGreaterThan(0);
    expect([...f.host.querySelectorAll('.streaming-markdown-text')]).toEqual([span]);
    expect(f.highlights.size).toBe(6);
    const styles = f.dom.window.document.head.querySelectorAll('style');
    expect(styles).toHaveLength(1);
    expect(styles[0]!.textContent!.split('\n')).toHaveLength(6);
    f.tick(120);
    expect(f.highlights.size).toBe(0);
    expect(f.frames.size).toBe(0);
    expect(f.host.querySelector('.streaming-markdown-text')).toBeNull();
    expect(f.dom.window.document.head.querySelector('style')).toBe(styles[0]!);
  } finally {
    await f.close();
  }
});

test('unsupported paint APIs retain complete plain text without per-character wrappers or animation', async () => {
  const f = await fixture();
  try {
    Object.defineProperty(f.dom.window, 'Highlight', { value: undefined });
    await f.render('原文');
    await f.render('原文，完整新文字');
    expect(f.host.textContent).toBe('原文，完整新文字');
    expect(f.host.querySelector('p > span')?.childNodes).toHaveLength(1);
    expect(f.frames.size).toBe(0);
    expect(f.highlights.size).toBe(0);
  } finally {
    await f.close();
  }
});
test('a large append caps the tail and preserves whole graphemes across inline markup', async () => {
  const f = await fixture();
  try {
    await f.render('历史正文');
    const appended = '雪👩🏽‍💻e\u0301'.repeat(100);
    await f.render(`历史正文${appended} **结束**`);
    const eligible = [
      ...Array.from({ length: 100 }, () => ['雪', '👩🏽‍💻', 'e\u0301']).flat(),
      ' ',
      '结',
      '束',
    ];
    expect(f.reveals.map((animation) => animation.text)).toEqual(eligible.slice(-48));
    expect(f.highlights.size).toBe(6);
    expect(
      [...f.highlights.values()]
        .flatMap((highlight) => [...highlight])
        .every((range) => range instanceof f.dom.window.StaticRange),
    ).toBe(true);
    expect(f.host.textContent).toBe(`历史正文${appended} 结束`);
  } finally {
    await f.close();
  }
});

test('missing static paint ranges retain complete text without creating live paint ranges', async () => {
  const f = await fixture();
  try {
    Object.defineProperty(f.dom.window, 'StaticRange', { value: undefined });
    await f.render('原文');
    await f.render('原文，完整新文字🙂');
    expect(f.host.textContent).toBe('原文，完整新文字🙂');
    expect(f.host.querySelector('p > span')?.childNodes).toHaveLength(1);
    expect(f.frames.size).toBe(0);
    expect(f.highlights.size).toBe(0);
  } finally {
    await f.close();
  }
});

test('an immediately readable code span ends the earlier fade before the next text suffix', async () => {
  const f = await fixture();
  try {
    await f.render('已读');
    await f.render('已读，旧尾');
    const count = f.reveals.length;
    await f.render('已读，旧尾，中间 `代码` 最后');
    expect(
      f.reveals
        .slice(count)
        .map((part) => part.text)
        .join(''),
    ).toBe(' 最后');
    expect(
      [...f.highlights.values()]
        .flatMap((highlight) => [...highlight])
        .every((range) => (range.startContainer as Text).data === ' 最后'),
    ).toBe(true);
    await f.render('已读，旧尾，中间 `代码` 最后 `第二段代码`');
    expect(f.highlights.size).toBe(0);
    expect(f.host.querySelectorAll('code')).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('queued appends share the existing tail until correction, hiding, reduced motion or disposal', async () => {
  const f = await fixture();
  const span = f.host.appendChild(f.dom.window.document.createElement('span'));
  const node = span.appendChild(f.dom.window.document.createTextNode('old'));
  const reveal = new StreamingTextReveal();
  const append = (text: string) => {
    const from = node.length;
    node.appendData(text);
    reveal.append(node, from);
  };
  try {
    append('ab');
    append('cd');
    expect(span.textContent).toBe('oldabcd');
    expect(f.highlights.size).toBe(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(f.reveals.map((item) => item.text)).toEqual(['a', 'b', 'c', 'd']);
    expect(f.frames.size).toBe(1);
    const levels = (text: Text) => {
      const result = Array<number>(text.length).fill(6);
      for (const [key, highlight] of f.highlights) {
        const level = Number(key.at(-1));
        for (const range of highlight)
          if (range.startContainer === text) result.fill(level, range.startOffset, range.endOffset);
      }
      return result;
    };
    f.tick(36);
    const previous = levels(node);
    const inline = f.host.appendChild(f.dom.window.document.createElement('strong'));
    const suffix = inline.appendChild(f.dom.window.document.createTextNode('ef'));
    reveal.append(suffix, 0);
    await Promise.resolve();
    const combined = [...levels(node), ...levels(suffix)];
    expect(
      combined.slice(0, previous.length).every((level, index) => level >= previous[index]!),
    ).toBe(true);
    expect(combined.every((level, index) => index === 0 || level <= combined[index - 1]!)).toBe(
      true,
    );
    expect(f.frames.size).toBe(1);
    f.tick(84);
    expect(levels(node)).toEqual([6, 6, 6, 6, 6, 6, 6]);
    expect(f.highlights.size).toBe(6);

    append('e');
    node.data = 'corrected';
    reveal.invalidate(node);
    await Promise.resolve();
    f.tick(120);
    expect(f.highlights.size).toBe(0);
    append('x');
    span.hidden = true;
    await Promise.resolve();
    expect(f.highlights.size).toBe(0);
    span.hidden = false;
    append('y');
    f.reduce(true);
    await Promise.resolve();
    expect(f.highlights.size).toBe(0);
    f.reduce(false);
    append('z');
    reveal.clear();
    await Promise.resolve();
    expect(span.textContent).toBe('correctedxyz');
    expect(f.frames.size).toBe(0);
    expect(f.highlights.size).toBe(0);
    expect(f.listeners.size).toBe(0);
  } finally {
    reveal.clear();
    await f.close();
  }
});

test('independent replies share six registered highlights and retire only their own ranges', async () => {
  const f = await fixture();
  const nodes = ['甲', '乙'].map((text) =>
    f.host
      .appendChild(f.dom.window.document.createElement('span'))
      .appendChild(f.dom.window.document.createTextNode(text)),
  );
  const owners = nodes.map(() => new StreamingTextReveal());
  try {
    for (const [index, owner] of owners.entries()) owner.append(nodes[index]!, 0);
    await Promise.resolve();
    expect(f.highlights.size).toBe(6);
    expect(f.host.querySelectorAll('.streaming-markdown-text')).toHaveLength(2);
    const pools = [...f.highlights.values()];
    owners[0]!.clear();
    expect([...f.highlights.values()]).toEqual(pools);
    expect(
      pools.flatMap((highlight) => [...highlight].map((range) => range.startContainer)),
    ).toEqual([nodes[1]!]);
    expect([...f.host.querySelectorAll('.streaming-markdown-text')]).toEqual([
      nodes[1]!.parentElement!,
    ]);
    owners[1]!.clear();
    expect(f.highlights.size).toBe(0);
    expect(f.host.querySelector('.streaming-markdown-text')).toBeNull();
    owners[0]!.append(nodes[0]!, 0);
    await Promise.resolve();
    expect([...f.highlights.values()]).toEqual(pools);
    expect(f.frames.size).toBe(1);
  } finally {
    for (const owner of owners) owner.clear();
    await f.close();
  }
});

test('a complete large live prefix is static on entry and a later tick reveals only its new graphemes', async () => {
  const f = await fixture();
  try {
    const initial =
      `${'Child streaming paragraph 中文🙂 '.repeat(120)}\n\n`.repeat(28) + 'INITIAL_TAIL';
    await f.render(initial);
    expect(f.reveals).toEqual([]);
    expect(f.highlights.size).toBe(0);
    const prefix = f.host.querySelector('p > span')!.firstChild!;
    const selection = f.dom.window.getSelection()!;
    const selected = f.dom.window.document.createRange();
    selected.setStart(prefix, 0);
    selected.setEnd(prefix, 5);
    selection.addRange(selected);
    const tick = 'TICK_1 雪🙂';
    await f.render(`${initial}\n\n${tick}`);
    expect(f.host.querySelector('p > span')!.firstChild).toBe(prefix);
    expect(selection.toString()).toBe('Child');
    expect(f.reveals.map((item) => item.text)).toEqual(
      Array.from(
        new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(tick),
        (part) => part.segment,
      ),
    );
  } finally {
    await f.close();
  }
});

test('history, cache resume, corrections and reduced motion never replay old text', async () => {
  const f = await fixture();
  try {
    let source = '历史正文';
    await f.render(source, false);
    source += '补齐全文';
    await f.render(source, false);
    await f.render(source, true);
    source += '实时新增';
    await f.render(source, true);
    expect(f.reveals.map((animation) => animation.text)).toEqual([...'实时新增']);
    const originalCount = f.reveals.length;
    f.reduce(true);
    expect(f.highlights.size).toBe(0);
    expect(f.frames.size).toBe(0);
    expect(f.listeners.size).toBe(0);
    source += '减少动态效果';
    await f.render(source);
    f.reduce(false);
    source += '暂停时的内容';
    await f.render(source, true, false);
    await f.render(source, true, true);
    expect(f.reveals).toHaveLength(originalCount);
    source += '恢复后新增';
    await f.render(source);
    expect(
      f.reveals
        .slice(originalCount)
        .map((animation) => animation.text)
        .join(''),
    ).toBe('恢复后新增');
    const resumedCount = f.reveals.length;
    source += '显式读取的完整正文';
    await f.render(source, 'static');
    expect(f.reveals).toHaveLength(resumedCount);
    await f.render(source);
    await f.render(source, true, false, undefined, true);
    source += '后台积累';
    await f.render(source, true, false, undefined, true);
    await f.render(source, true, true);
    expect(f.reveals).toHaveLength(resumedCount);
    await f.render('纠正后的正文');
    expect(f.reveals).toHaveLength(resumedCount);
    expect(f.host.textContent).toBe('纠正后的正文');
    expect(f.highlights.size).toBe(0);
  } finally {
    await f.close();
  }
});

test('late references and inline syntax correct existing semantics without fading old words', async () => {
  const f = await fixture();
  try {
    let source = '[旧链接][target]\n\n旧的 **强调';
    await f.render(source);
    source += '** 新增';
    await f.render(source);
    expect(f.host.querySelector('strong')?.textContent).toBe('强调');
    expect(f.reveals.map((animation) => animation.text)).toEqual([...' 新增']);
    const count = f.reveals.length;
    source += '\n\n[target]: https://example.com';
    await f.render(source);
    expect(f.host.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(f.reveals).toHaveLength(count);
    source += '\n\n正文[^a]\n\n[^a]: 脚注';
    await f.render(source);
    const link = f.host.querySelector('[data-footnote-ref]')!;
    expect(link).not.toBeNull();
    expect(f.host.querySelector(link.getAttribute('href')!)?.textContent).toContain('脚注');
    expect(f.host.querySelector('kite-markdown-element, kite-markdown-text')).toBeNull();
  } finally {
    await f.close();
  }
});

test('streamed Chinese punctuation emphasis closes without literal markers or changing earlier paragraphs', async () => {
  const f = await fixture();
  try {
    await f.render('保留的前文。\n\n**下周如何调整：');
    const first = f.host.querySelector('p')!;
    expect(f.host.querySelector('strong')).toBeNull();
    await f.render('保留的前文。\n\n**下周如何调整：**如果没有新反馈，就重复本周安排。');
    expect(f.host.querySelector('p')).toBe(first);
    expect(f.host.querySelector('strong')?.textContent).toBe('下周如何调整：');
    expect(f.host.textContent).toBe('保留的前文。\n下周如何调整：如果没有新反馈，就重复本周安排。');
    await f.render('保留的前文。\n\n**下周如何调整：**如果没有新反馈，就重复本周安排。', false);
    expect(f.host.querySelector('p')).toBe(first);
    expect(f.host.querySelectorAll('strong')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('growing Unicode text preserves completed segments across the long-node boundary', async () => {
  const f = await fixture();
  try {
    const text = '中'.repeat(2040) + 'e\u0301👩🏽‍💻𠮷漢字'.repeat(220);
    await f.render(text.slice(0, 3500));
    const paragraph = f.host.querySelector('p')!;
    const first = paragraph.firstChild;
    const props = f.textProps();
    await f.render(text);
    expect(paragraph.textContent).toBe(text);
    expect(paragraph.firstChild).toBe(first);
    expect(f.textProps().get(first?.textContent ?? '')).toBe(props.get(first?.textContent ?? ''));
    expect(f.reveals.every((animation) => !/^[\uDC00-\uDFFF]/u.test(animation.text))).toBe(true);
    await f.render('e');
    await f.render('e\u0301');
    expect(f.host.querySelector('p')?.childNodes).toHaveLength(1);
    await f.render('e\u0301👩');
    const beforeEmojiCompletion = f.reveals.length;
    await f.render('e\u0301👩🏽‍💻');
    expect(f.reveals).toHaveLength(beforeEmojiCompletion);
    expect(f.host.querySelector('p')?.childNodes).toHaveLength(1);
    expect(f.host.textContent).toBe('e\u0301👩🏽‍💻');
  } finally {
    await f.close();
  }
});

test('long entity and escaped text preserves source offsets for later live suffixes', async () => {
  const f = await fixture();
  try {
    for (const [encoded, decoded] of [
      ['&amp;', '&'],
      ['\\*', '*'],
    ]) {
      const body = 'x'.repeat(2050);
      const source = encoded + body;
      await f.render(source, false);
      expect(f.host.textContent).toBe(decoded + body);
      await f.render(source, true);
      const count = f.reveals.length;
      await f.render(`${source}NEW`);
      expect(f.host.textContent).toBe(`${decoded}${body}NEW`);
      expect(f.reveals.slice(count).map((animation) => animation.text)).toEqual(['N', 'E', 'W']);
    }
  } finally {
    await f.close();
  }
});

test('native web links dispatch separately, prevent external windows and respect read suspension', async () => {
  const f = await fixture();
  try {
    const opened: string[] = [],
      files: string[] = [];
    const text = '[网页](https://example.com/path) [代码](src/a.ts) [危险](javascript:alert(1))';
    const web = (url: string) => opened.push(url);
    const file = (path: string) => files.push(path);
    await f.render(text, 'static', true, file, false, web);
    const link = f.host.querySelector('a')!;
    const click = new f.dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => {
      link.dispatchEvent(click);
    });
    expect(click.defaultPrevented).toBe(true);
    expect(opened).toEqual(['https://example.com/path']);
    expect(files).toEqual([]);
    await act(async () => (f.host.querySelector('.file-link') as HTMLElement).click());
    expect(files).toEqual(['src/a.ts']);
    expect(f.host.querySelector('[href^="javascript:"]')).toBeNull();
    await f.render(text, 'static', false, file, false, web);
    const suspended = new f.dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => {
      f.host.querySelector('a')!.dispatchEvent(suspended);
    });
    expect(suspended.defaultPrevented).toBe(true);
    expect(opened).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a long settled reply keeps its measured blocks, links and text mounted during resize', async () => {
  const f = await fixture({ assistant: true });
  try {
    const view = f.dom.window;
    Object.assign(view.CSS, { supports: () => true });
    Object.defineProperty(view.HTMLElement.prototype, 'offsetWidth', { get: () => 420 });
    view.HTMLElement.prototype.getBoundingClientRect = () => new view.DOMRect(0, 0, 420, 40);
    const text = Array.from({ length: 28 }, (_, i) => `已核实段落 ${i}`)
      .concat('[查看](https://example.test/)')
      .join('\n\n');
    await f.render(text, 'static');
    const paragraphs = [...f.host.querySelectorAll('p')];
    const opening = paragraphs[0]!;
    opening.style.paddingBlockStart = '5px';
    expect(opening.style.contentVisibility).toBe('');
    await act(() => f.tick(16));
    expect(opening.style.containIntrinsicBlockSize).toBe('auto 35px');
    expect(opening.style.overflowClipMargin).toBe('var(--conversation-clip-margin, 6px)');
    expect(paragraphs.every((node) => node.style.contentVisibility === 'auto')).toBe(true);
    const link = f.host.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://example.test/');
    expect(f.host.textContent).toContain('已核实段落 27');
    expect(f.host.querySelector('p')).toBe(opening);
    await f.render(`${text}\n\n续写`, true);
    expect(opening.style.contentVisibility).toBe('');
    expect(opening.style.overflowClipMargin).toBe('');
    expect(f.host.textContent).toContain('续写');
  } finally {
    await f.close();
  }
});

test('a growing code fence stays literal until closed and earlier prose retains its node', async () => {
  const f = await fixture();
  try {
    const prefix = 'Stable paragraph\n\n';
    const fence = '```';
    await f.render(`${prefix}${fence}js\nconst a = 1;`);
    const paragraph = f.host.querySelector('p')!;
    const code = f.host.querySelector('pre code')!;
    expect(code.textContent).toContain('const a');
    expect(code.children.length).toBe(0);
    await f.render(`${prefix}${fence}js\nconst a = 1;\nconst b = 2;\n${fence}`);
    expect(f.host.querySelector('pre code') === code).toBe(true);
    expect(code.children.length).toBeGreaterThan(0);
    expect(f.host.querySelector('p') === paragraph).toBe(true);
  } finally {
    await f.close();
  }
});

test('a single new grapheme traverses the full opacity range before retiring', async () => {
  const f = await fixture();
  try {
    await f.render('已有段落');
    await f.render('已有段落字');
    const level = () => [...f.highlights.entries()].find(([, ranges]) => ranges.size)?.[0];
    for (let i = 0; i < 6; i++) {
      if (i) f.tick(20, 8);
      if (i === 1) await f.render('已有段落字\n');
      expect(level()).toBe(`kite-reveal-${i}`);
    }
    f.tick(20);
    expect(f.highlights.size).toBe(0);
    expect(f.reveals.map(({ text }) => text)).toEqual(['字']);
  } finally {
    await f.close();
  }
});

test('long plain streams retain sealed groups past paragraph 128 and invalidate contextual tails', () => {
  const plain = 'long paragraph '.repeat(30) + '\n\n';
  const text = plain.repeat(600) + 'tail';
  const blocks = streamingMarkdownBlocks(text);
  expect(blocks.length).toBeGreaterThan(64);
  expect(blocks.at(-1)!.text.length).toBeLessThan(5000);
  const next = streamingMarkdownBlocks(text + '👩🏽‍💻', blocks);
  expect(next.at(-2)).toBe(blocks.at(-2));
  expect(next.map((b) => b.text).join('\n\n')).toBe(text + '👩🏽‍💻');
  const prefix = '## Title\n\n```js\ntrue\n```\n\n';
  const long = '正文'.repeat(33000) + '\n\nlast';
  const mixed = streamingMarkdownBlocks(prefix + long);
  expect(mixed[0]?.structuredPrefix).toBe(true);
  expect(mixed.at(-1)?.text).toBe('last');
  expect(streamingMarkdownBlocks(prefix + long + '\n\n## Title', mixed)).toHaveLength(1);
  expect(streamingMarkdownBlocks('```js\n\n' + long)).toHaveLength(1);
});

test('an append after a mixed 64 KiB opening preserves selection and document-wide heading ids', async () => {
  const f = await fixture();
  try {
    const source = '## Heading\n\n' + '正文 '.repeat(24000) + '\n\nTail';
    await f.render(source);
    const paragraph = f.host.querySelector('p')!;
    const range = paragraph.ownerDocument.createRange();
    range.selectNodeContents(paragraph);
    const selected = range.toString();
    expect(selected.length).toBeGreaterThan(65536);
    await f.render(source + ' 👩🏽‍💻');
    expect(f.host.querySelector('p')).toBe(paragraph);
    expect(range.toString()).toBe(selected);
    await f.render(source + ' 👩🏽‍💻\n\n## Heading\n\n[link](#heading)');
    const headings = f.host.querySelectorAll('h2');
    expect(headings.length).toBe(2);
    expect(headings[0]!.id).not.toBe(headings[1]!.id);
    expect(f.host.querySelector('a')!.getAttribute('href')).toBe('#' + headings[0]!.id);
  } finally {
    await f.close();
  }
});

test('nested headings in a mixed stream share document slugs through completion and reopen', async () => {
  const f = await fixture();
  const first = '## Intro\n\n[Jump](#intro-1)\n\n' + '正文 '.repeat(23000) + '\n\nTail';
  try {
    await f.render(first);
    const quote = `${first}\n\n> ## Intro`;
    const list = `${quote}\n\n1. ## Intro`;
    for (const [source, mode, count] of [
      [quote, true, 2],
      [list, true, 3],
      [list, false, 3],
      [list, 'static', 3],
    ] as const) {
      if (mode === 'static') await f.render('another reply');
      await f.render(source, mode);
      const ids = [...f.host.querySelectorAll('h2')].map((node) => node.id);
      expect(ids).toHaveLength(count);
      expect(new Set(ids).size).toBe(count);
      expect(f.host.querySelector('a')!.getAttribute('href')).toBe(`#${ids[1]}`);
    }
  } finally {
    await f.close();
  }
});

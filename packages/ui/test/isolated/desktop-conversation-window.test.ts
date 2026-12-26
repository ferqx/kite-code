import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import {
  captureConversationScrollAnchor,
  restoreConversationScrollAnchor,
} from '../../src/desktop/conversation-window';

test('anchor restoration follows the visible entry itself and ignores simultaneous tail growth', () => {
  const dom = new JSDOM('<main id="viewport"></main>');
  try {
    const viewport = dom.window.document.getElementById('viewport')!;
    viewport.scrollTop = 500;
    viewport.getBoundingClientRect = () => new dom.window.DOMRect(0, 100, 400, 300);
    Object.defineProperty(viewport, 'scrollHeight', {
      get() {
        throw Error('tail_height_is_not_a_reading_anchor');
      },
    });
    let prependHeight = 0;
    const entry = (key: string, top: number, height: number) => {
      const element = dom.window.document.createElement('article');
      element.setAttribute('data-conversation-entry-key', key);
      element.getBoundingClientRect = () =>
        new dom.window.DOMRect(0, 100 + top + prependHeight - viewport.scrollTop, 400, height);
      viewport.append(element);
      return element;
    };
    entry('above', 100, 100);
    const firstVisible = entry('visible', 440, 140);
    entry('later', 650, 100);
    const anchor = captureConversationScrollAnchor(viewport)!;
    expect(anchor).toEqual({ entryKey: 'visible', offset: -60 });
    let scans = 0;
    const queryEntries = viewport.querySelectorAll.bind(viewport);
    viewport.querySelectorAll = (selector: string) => {
      scans++;
      return queryEntries(selector);
    };
    prependHeight = 80;
    expect(restoreConversationScrollAnchor(viewport, anchor)).toBe('visible');
    expect(viewport.scrollTop).toBe(580);
    expect(firstVisible.getBoundingClientRect().top).toBe(40);
    expect(scans).toBe(0);
    // Replacing a DOM node during metadata regrouping still uses its exact entry key.
    const replacement = entry('visible', 440, 140);
    firstVisible.replaceWith(replacement);
    prependHeight = 120;
    expect(restoreConversationScrollAnchor(viewport, anchor)).toBe('visible');
    expect(viewport.scrollTop).toBe(620);
    expect(replacement.getBoundingClientRect().top).toBe(40);
    expect(scans).toBe(1);

    // A shorter viewport may clamp the original offset, so its visible anchor
    // must be captured again from the actual scroll position.
    let top = viewport.scrollTop;
    Object.defineProperty(viewport, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = Math.min(value, 630);
      },
    });
    prependHeight = 155;
    expect(restoreConversationScrollAnchor(viewport, anchor)).toBe('clamped');
    expect(viewport.scrollTop).toBe(630);
  } finally {
    dom.window.close();
  }
});

test('a long review remains anchored when the live card becomes its receipt', () => {
  const dom = new JSDOM(
    '<main><header data-conversation-entry-key="process"></header><section data-conversation-entry-key="turn"><div data-conversation-focus="review"></div></section></main>',
  );
  try {
    const { document, DOMRect } = dom.window;
    const viewport = document.querySelector('main')!;
    const review = document.querySelector('div')!;
    viewport.scrollTop = 143;
    viewport.getBoundingClientRect = () => new DOMRect(0, 48, 740, 584);
    document.querySelector('header')!.getBoundingClientRect = () => new DOMRect(0, 18, 740, 129);
    review.parentElement!.getBoundingClientRect = () => new DOMRect(0, 158, 740, 1345);
    review.getBoundingClientRect = () => new DOMRect(0, 158, 740, 1345);
    const anchor = captureConversationScrollAnchor(viewport)!;
    const receipt = review.cloneNode() as HTMLElement;
    const entry = review.parentElement!.cloneNode() as HTMLElement;
    entry.append(receipt);
    review.parentElement!.replaceWith(entry);
    receipt.getBoundingClientRect = entry.getBoundingClientRect = () =>
      new DOMRect(0, 265 - viewport.scrollTop, 740, 1345);
    expect(restoreConversationScrollAnchor(viewport, anchor)).toBe('visible');
    expect(receipt.getBoundingClientRect().top).toBe(158);
  } finally {
    dom.window.close();
  }
});

test('a reader in the process above a reply stays there as reasoning and later text arrive', () => {
  const dom = new JSDOM(
    '<main><div data-conversation-entry-key="turn"><article class="message assistant" data-message-id="reply"></article></div></main>',
  );
  try {
    const { document, DOMRect } = dom.window;
    const viewport = document.querySelector('main')!;
    const reply = document.querySelector('article')!;
    let reasoningHeight = 280;
    let prepended = 0;
    viewport.scrollTop = 120;
    viewport.getBoundingClientRect = () => new DOMRect(0, 0, 400, 600);
    const top = () => 112 + prepended - viewport.scrollTop;
    reply.parentElement!.getBoundingClientRect = () => new DOMRect(0, top(), 400, 1500);
    reply.getBoundingClientRect = () => new DOMRect(0, top() + reasoningHeight, 400, 900);
    const anchor = captureConversationScrollAnchor(viewport)!;
    expect(anchor).toEqual({ entryKey: 'turn', offset: -8 });
    reasoningHeight += 31;
    expect(restoreConversationScrollAnchor(viewport, anchor)).toBe('visible');
    expect(viewport.scrollTop).toBe(120);
    prepended = 80;
    expect(restoreConversationScrollAnchor(viewport, anchor)).toBe('visible');
    expect(viewport.scrollTop).toBe(200);
    expect(captureConversationScrollAnchor(viewport, true)?.message?.id).toBe('reply');
  } finally {
    dom.window.close();
  }
});

test('a visible message keeps its own position when saved metadata regroups its entry', () => {
  const dom = new JSDOM('<main id="viewport"></main>');
  try {
    const { document, DOMRect } = dom.window;
    const viewport = document.getElementById('viewport')!;
    viewport.scrollTop = 500;
    viewport.getBoundingClientRect = () => new DOMRect(0, 100, 400, 300);
    const group = (key: string, top: number, messageTop: number) => {
      const entry = document.createElement('div');
      entry.dataset.conversationEntryKey = key;
      entry.getBoundingClientRect = () => new DOMRect(0, top - viewport.scrollTop, 400, 180);
      const message = document.createElement('article');
      message.className = 'message';
      message.dataset.messageId = 'saved-reply';
      message.getBoundingClientRect = () =>
        new DOMRect(0, messageTop - viewport.scrollTop, 400, 110);
      entry.append(message);
      return entry;
    };
    viewport.append(group('standalone', 550, 580));
    const anchor = captureConversationScrollAnchor(viewport)!;
    expect(anchor.message).toEqual({ id: 'saved-reply', offset: -20 });
    viewport.replaceChildren(group('saved-turn', 580, 650));
    expect(restoreConversationScrollAnchor(viewport, anchor)).toBe('visible');
    expect(viewport.scrollTop).toBe(570);
  } finally {
    dom.window.close();
  }
});

test('a preview anchor holds the same message when the completed viewport would clamp its position', () => {
  const dom = new JSDOM(
    '<main><div data-conversation-entry-key="turn"><article class="message" data-message-id="reply"></article></div><div id="space"></div></main>',
  );
  try {
    const { document, DOMRect } = dom.window;
    const viewport = document.querySelector('main')!;
    const reply = document.querySelector('article')!;
    const space = document.getElementById('space')!;
    let top = 0;
    let contentHeight = 700;
    let replyPosition = 158;
    Object.defineProperty(space, 'offsetHeight', {
      get: () => Number.parseInt(space.style.blockSize, 10) || 0,
    });
    Object.defineProperties(viewport, {
      clientHeight: { value: 700 },
      scrollHeight: { get: () => Math.max(700, contentHeight + space.offsetHeight) },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, viewport.scrollHeight - viewport.clientHeight));
        },
      },
    });
    viewport.getBoundingClientRect = () => new DOMRect(0, 0, 400, 700);
    space.getBoundingClientRect = () =>
      new DOMRect(0, contentHeight - top, 400, space.offsetHeight);
    reply.parentElement!.getBoundingClientRect = () => new DOMRect(0, -top, 400, contentHeight);
    reply.getBoundingClientRect = () => new DOMRect(0, replyPosition - top, 400, 50);
    const anchor = { ...captureConversationScrollAnchor(viewport)!, keepTailSpace: true as const };
    contentHeight = 829;
    replyPosition = 560;
    expect(restoreConversationScrollAnchor(viewport, anchor, space)).toBe('visible');
    expect(reply.getBoundingClientRect().top).toBe(158);
    expect(space.offsetHeight).toBe(273);
    contentHeight = 1300;
    expect(restoreConversationScrollAnchor(viewport, anchor, space)).toBe('visible');
    expect(reply.getBoundingClientRect().top).toBe(158);
    expect(space.offsetHeight).toBe(0);
    viewport.scrollTop = 0;
    contentHeight = 400;
    replyPosition = 220;
    expect(restoreConversationScrollAnchor(viewport, anchor, space)).toBe('visible');
    expect(reply.getBoundingClientRect().top).toBe(158);
    expect(space.offsetHeight).toBe(362);
  } finally {
    dom.window.close();
  }
});

test('missing, hidden or invalid anchors cannot write a fabricated scroll position', () => {
  const dom = new JSDOM('<main id="viewport"></main>');
  try {
    const viewport = dom.window.document.getElementById('viewport')!;
    viewport.scrollTop = 200;
    viewport.getBoundingClientRect = () => new dom.window.DOMRect(0, 100, 400, 300);
    expect(captureConversationScrollAnchor(viewport)).toBeUndefined();
    expect(restoreConversationScrollAnchor(viewport, { entryKey: 'missing', offset: 0 })).toBe(
      false,
    );
    expect(
      restoreConversationScrollAnchor(viewport, { entryKey: 'missing', offset: Number.NaN }),
    ).toBe(false);
    expect(viewport.scrollTop).toBe(200);
    viewport.getBoundingClientRect = () => new dom.window.DOMRect(0, 100, 400, 0);
    expect(captureConversationScrollAnchor(viewport)).toBeUndefined();
    viewport.remove();
    expect(restoreConversationScrollAnchor(viewport, { entryKey: 'missing', offset: 0 })).toBe(
      false,
    );
    expect(viewport.scrollTop).toBe(200);
  } finally {
    dom.window.close();
  }
});

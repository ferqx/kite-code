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

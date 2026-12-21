import { expect, test } from 'bun:test';
import type { HistoryState } from '../src/native-history';
import { NativeHistoryDisplay } from '../src/native-history-display';

test('only verified inline changes share a frame and terminal publication cancels it', () => {
  const frames = new Map<number, FrameRequestCallback>();
  const { requestAnimationFrame, cancelAnimationFrame } = globalThis;
  try {
    Object.assign(globalThis, {
      requestAnimationFrame: (f: FrameRequestCallback) => {
        frames.set(1, f);
        return 1;
      },
      cancelAnimationFrame: (id: number) => frames.delete(id),
    });
    const display = new NativeHistoryDisplay();
    const state = (content: string): HistoryState => ({
      phase: 'complete',
      observation: 'baseline',
      messages: [
        {
          sessionId: 's',
          runId: 'r',
          id: 'a',
          role: 'assistant',
          firstOutput: 'content',
          seq: '1',
          content,
          status: 'incomplete',
        },
      ],
    });
    const first = state('a');
    expect(display.accept(first)).toBe(true);
    const reply = display.reader(first.messages[0]!)!;
    let seen = '';
    const stop = reply.subscribe(() => {
      seen = reply.snapshot().content;
    });
    expect(display.accept(state('ab'), true)).toBe(false);
    expect(display.accept(state('abc'), true)).toBe(false);
    expect(frames.size).toBe(1);
    expect(seen).toBe('ab');
    frames.get(1)!(0);
    frames.clear();
    expect(seen).toBe('abc');
    display.accept(state('abcd'), true);
    const final = state('done');
    final.messages[0]!.status = 'complete';
    expect(display.accept(final, true)).toBe(true);
    expect(frames.size).toBe(0);
    expect(display.reader(first.messages[0]!)).toBeUndefined();
    stop();
    expect(display.accept(first)).toBe(true);
    expect(display.accept({ ...state('bad'), phase: 'unavailable' }, true)).toBe(true);
    expect(display.accept(state('new selection'))).toBe(true);
  } finally {
    Object.assign(globalThis, { requestAnimationFrame, cancelAnimationFrame });
  }
});

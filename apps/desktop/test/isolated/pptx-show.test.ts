import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { audienceChannel, createShow } from '../../electron/pptx-show';

test('show skips hidden slides, rejects failed starts and cancels pending starts', async () => {
  const dom = new JSDOM('<dialog open></dialog>');
  const { window } = dom;
  const dialog = window.document.querySelector('dialog')!;
  const globals = {
    window,
    document: window.document,
    DOMParser: window.DOMParser,
    KITE_PPTX_CONTROLS: { group: '<div></div>', action: '<button></button>' },
  };
  const original = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  let index = 3,
    failed = false;
  const frames: unknown[] = [];
  const pending = Promise.withResolvers<void>();
  let pause = false;
  // Hold pixel conversion until after cancellation. No real canvas or host window is needed.
  Object.assign(window.HTMLCanvasElement.prototype, { getContext: () => ({ fillRect() {} }) });
  const slide = window.document.createElement('div');
  const img = window.document.createElement('img');
  img.decode = () => pending.promise;
  slide.append(img);
  Object.assign(globalThis, { HTMLImageElement: window.HTMLImageElement });
  const show = createShow({
    dialog,
    width: 640,
    height: 360,
    slide: () => slide,
    send: (frame) => frames.push(frame),
    pages: () => ['private', 'a', 'hidden', 'b', 'lastHidden'],
    hidden: new Set(['private', 'hidden', 'lastHidden']),
    index: () => index,
    destination: () => index,
    prepare: async () => {},
    layout() {},
    fail() {
      throw Error('unexpected failure');
    },
    move: async (target) => {
      if (pause) await pending.promise;
      if (failed) return false;
      index = target;
      return true;
    },
  });
  try {
    failed = true;
    await show.start(true);
    expect(show.active).toBe(false);
    expect(index).toBe(3);
    failed = false;
    await show.start(true);
    expect(index).toBe(1);
    expect(dialog.textContent).toContain('1 / 2');
    show.key('ArrowRight');
    expect(index).toBe(3);
    show.key('ArrowLeft');
    expect(index).toBe(1);
    show.key('End');
    expect(index).toBe(3);
    show.key('ArrowRight');
    expect(show.active).toBe(false);
    pause = true;
    const starting = show.start(true);
    show.stop();
    pending.resolve();
    await starting;
    expect(show.active).toBe(false);
    expect(frames).toEqual([null]);
    const send = audienceChannel();
    const scope = globalThis as typeof globalThis & {
      kiteWaitForAudience(): Promise<{ sequence: number }>;
      kiteAudienceCurrent(n: number): boolean;
    };
    send({ image: 'first' });
    const frame = await scope.kiteWaitForAudience();
    send(null);
    expect(scope.kiteAudienceCurrent(frame.sequence)).toBe(false);
  } finally {
    show.stop();
    window.close();
    for (const key of [
      ...Object.keys(globals),
      'HTMLImageElement',
      'kiteWaitForAudience',
      'kiteAudienceCurrent',
    ]) {
      if (original[key]) Object.defineProperty(globalThis, key, original[key]!);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

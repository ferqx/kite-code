import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { imageDisplayDocument } from '../electron/image-display-document';
import { imageDisplayViewportScript } from '../electron/image-display-viewport';

function viewport(animateGif = false, animationDecode?: Promise<void>) {
  const item = {
    width: 500,
    height: 250,
    sourceWidth: 4000,
    sourceHeight: 2000,
    animated: animateGif,
  };
  const dom = new JSDOM(imageDisplayDocument(item, true, { animateGif }), {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  const d = w.document;
  const requested: HTMLImageElement[] = [];
  let hidden = false;
  Object.defineProperty(d, 'hidden', { get: () => hidden });
  w.scrollTo = () => {};
  w.Image = new Proxy(w.Image, {
    construct() {
      const image = d.createElement('img');
      image.decode = async () => {
        if (image.getAttribute('src') === 'animation.webp') await animationDecode;
      };
      requested.push(image);
      return image;
    },
  });
  w.eval(imageDisplayViewportScript(item, true));
  w.kiteImageZoom('1');
  return {
    w,
    d,
    requested,
    current: () => d.querySelector('[data-image-region="current"]'),
    close: () => dom.window.close(),
    visibility(value: boolean) {
      hidden = !value;
      d.dispatchEvent(new w.Event('visibilitychange'));
    },
    resize(width: number) {
      Object.defineProperty(w, 'innerWidth', { configurable: true, value: width });
      w.dispatchEvent(new w.Event('resize'));
    },
    async load(image: HTMLImageElement) {
      image.dispatchEvent(new w.Event('load'));
      await Bun.sleep(10);
    },
  };
}

test('foreground restores the same committed high-resolution region without a blank or new request', async () => {
  const f = viewport();
  try {
    await Bun.sleep(160);
    const first = f.requested[0]!;
    await f.load(first);
    expect(f.current() === first).toBe(true);
    const src = first.getAttribute('src');
    for (let i = 0; i < 2; i++) {
      f.visibility(false);
      expect(f.current() === first).toBe(true);
      expect(first.getAttribute('src')).toBe(src);
      f.visibility(true);
      await Bun.sleep(160);
      expect(f.current() === first).toBe(true);
      expect(f.requested.length).toBe(1);
    }
    // A committed node no longer owns a pending load callback.
    await f.load(first);
    expect(f.current() === first).toBe(true);
    f.w.dispatchEvent(new f.w.Event('pagehide'));
    expect(f.current()).toBeNull();
    expect(first.getAttribute('src')).toBeNull();
  } finally {
    f.close();
  }
});

test('hide retires pending tiles, real new geometry requests once and old tile remains until commit', async () => {
  const f = viewport();
  try {
    await Bun.sleep(160);
    const first = f.requested[0]!;
    await f.load(first);
    expect(f.current() === first).toBe(true);
    f.resize(700);
    await Bun.sleep(160);
    const pending = f.requested[1]!;
    const stale = pending.onload;
    const changed = pending.getAttribute('src')?.replace(/^region\/\d+\//, 'region/');
    expect(f.current() === first).toBe(true);
    f.visibility(false);
    expect(pending.getAttribute('src')).toBeNull();
    expect(f.current() === first).toBe(true);
    stale?.call(pending, new f.w.Event('load'));
    await Bun.sleep(10);
    expect(f.current() === first).toBe(true);
    expect(f.requested.length).toBe(2);
    f.visibility(true);
    await Bun.sleep(160);
    expect(f.requested.length).toBe(3);
    const last = f.requested[2]!;
    expect(last.getAttribute('src')?.replace(/^region\/\d+\//, 'region/')).toBe(changed);
    expect(f.current() === first).toBe(true);
    await f.load(last);
    expect(f.current() === last).toBe(true);
    expect(first.getAttribute('src')).toBeNull();
    expect(f.d.querySelectorAll('.image-region').length).toBe(1);
    // Actual zoom-out switches back to the overview and releases the region.
    for (let i = 0; i < 12; i++) f.w.kiteImageZoom('out');
    await Bun.sleep(160);
    expect(f.current() === null).toBe(true);
    expect(last.getAttribute('src')).toBeNull();
    f.w.dispatchEvent(new f.w.Event('pagehide'));
  } finally {
    f.close();
  }
});

test('hidden view cancels asynchronous animation playback without losing or reloading the still tile', async () => {
  const pending = Promise.withResolvers<void>();
  const f = viewport(true, pending.promise);
  try {
    await Bun.sleep(160);
    const first = f.requested[0]!;
    await f.load(first);
    expect(f.current() === first).toBe(true);
    const toggle = f.d.querySelector<HTMLButtonElement>('#image-animation-toggle')!;
    toggle.click();
    const animation = f.requested[1]!;
    expect(animation.getAttribute('src')).toBe('animation.webp');
    expect(toggle.getAttribute('aria-busy')).toBe('true');
    f.visibility(false);
    expect(animation.getAttribute('src')).toBeNull();
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(f.current() === first).toBe(true);
    pending.resolve();
    await Bun.sleep(10);
    expect(f.d.querySelector('.image-animation') === null).toBe(true);
    f.visibility(true);
    await Bun.sleep(160);
    expect(f.requested.length).toBe(2);
    expect(f.current() === first).toBe(true);
    // Resuming animation is deliberate, never automatic after visibility changes.
    toggle.click();
    await Bun.sleep(10);
    const playing = f.requested[2]!;
    expect(f.d.querySelector('.image-animation') === playing).toBe(true);
    f.visibility(false);
    expect(playing.getAttribute('src')).toBeNull();
    expect(f.d.querySelector('.image-animation') === null).toBe(true);
    f.visibility(true);
    await Bun.sleep(160);
    expect(f.requested.length).toBe(4);
    const last = f.requested[3]!;
    await f.load(last);
    expect(f.current() === last).toBe(true);
    f.w.dispatchEvent(new f.w.Event('pagehide'));
    expect(f.current() === null).toBe(true);
  } finally {
    pending.resolve();
    f.close();
  }
});

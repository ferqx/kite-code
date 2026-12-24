import { actionControl, control, element, zh } from './pptx-controls';

type Frame = { image: string; sequence: number } | null;
export function audienceChannel() {
  let waiting: ((frame: Frame) => void) | undefined;
  let latest: Frame | undefined;
  let sequence = 0;
  Object.assign(globalThis, {
    kiteAudienceCurrent: (id: number) => id === sequence,
    kiteWaitForAudience: () =>
      new Promise<Frame>((resolve) => {
        if (latest !== undefined) {
          resolve(latest);
          latest = undefined;
        } else waiting = resolve;
      }),
  });
  return (value: { image: string } | null) => {
    sequence++;
    const frame = value && { ...value, sequence };
    if (waiting) {
      waiting(frame);
      waiting = undefined;
    } else latest = frame;
  };
}

async function pixels(source: HTMLElement, width: number, height: number, blank: string) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1920 / width, 1080 / height);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = blank || 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!blank) {
    const slide = source.cloneNode(true) as HTMLElement;
    slide.style.cssText +=
      ';zoom:1;position:relative;left:0;top:0;visibility:visible;overflow:hidden;color-scheme:light';
    const pictures = Array.from(source.querySelectorAll('img,canvas'));
    const copies = Array.from(slide.querySelectorAll('img,canvas'));
    for (const [i, node] of pictures.entries()) {
      if (node instanceof HTMLImageElement && node.src.startsWith('data:')) continue;
      if (!(node instanceof HTMLImageElement || node instanceof HTMLCanvasElement)) continue;
      if (node instanceof HTMLImageElement && !node.naturalWidth) await node.decode();
      const buffer = document.createElement('canvas');
      buffer.width = node instanceof HTMLImageElement ? node.naturalWidth : node.width;
      buffer.height = node instanceof HTMLImageElement ? node.naturalHeight : node.height;
      if (!buffer.width || !buffer.height || buffer.width * buffer.height > 16777216)
        throw Error('slide_image');
      buffer.getContext('2d')!.drawImage(node, 0, 0);
      const copy = copies[i]!;
      const image = new Image();
      image.style.cssText = (copy as HTMLElement).style.cssText;
      image.src = buffer.toDataURL();
      copy.replaceWith(image);
    }
    const xml = new XMLSerializer().serializeToString(slide);
    if (xml.length > 48_000_000) throw Error('slide_size');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas.width}" height="${canvas.height}" viewBox="0 0 ${width} ${height}"><foreignObject width="100%" height="100%">${xml}</foreignObject></svg>`;
    const image = new Image();
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await image.decode();
    ctx.drawImage(image, 0, 0);
  }
  return canvas.toDataURL();
}

export function createShow(o: {
  dialog: HTMLDialogElement;
  width: number;
  height: number;
  send: ReturnType<typeof audienceChannel>;
  hidden: ReadonlySet<string>;
  prepare: () => Promise<void>;
  slide: () => HTMLElement | undefined;
  pages: () => string[];
  index: () => number;
  destination: () => number;
  move: (index: number) => Promise<boolean>;
  layout: () => void;
  fail: () => void;
}) {
  const cn = zh();
  const bar = control<HTMLDivElement>(o.dialog, 'group');
  bar.classList.add('deck-present-controls');
  bar.hidden = true;
  const timer = element(bar, 'span');
  const back = actionControl(bar, 'previous', cn ? '上一页' : 'Previous');
  const counter = element(bar, 'span');
  const forward = actionControl(bar, 'next', cn ? '下一页' : 'Next');
  const exit = actionControl(bar, 'end-show', cn ? '结束演示' : 'End show');
  let active = false,
    version = 0,
    started = 0,
    clock = 0,
    blank = '',
    digits = '';
  let starting = false;
  const visible = () => o.pages().flatMap((path, i) => (o.hidden.has(path) ? [] : [i]));
  function stop() {
    starting = false;
    if (!active) return;
    active = false;
    version++;
    window.clearInterval(clock);
    o.dialog.classList.remove('deck-show');
    bar.hidden = true;
    o.send(null);
    o.layout();
    if (o.dialog.open) o.dialog.focus({ preventScroll: true });
  }
  function failed() {
    stop();
    o.fail();
  }
  function tick() {
    const seconds = Math.floor((Date.now() - started) / 1000);
    timer.textContent =
      String(Math.floor(seconds / 60)).padStart(2, '0') +
      ':' +
      String(seconds % 60).padStart(2, '0');
  }
  async function update() {
    if (!active) return;
    const token = ++version,
      pages = visible(),
      idx = pages.indexOf(o.index()),
      source = o.slide();
    counter.textContent = idx + 1 + ' / ' + pages.length;
    back.disabled = idx === 0;
    try {
      if (!source || idx < 0) throw Error('slide_missing');
      const image = await pixels(source, o.width, o.height, blank);
      if (token === version) o.send({ image });
    } catch {
      if (token === version) failed();
    }
  }
  async function start(first: boolean) {
    if (active || starting) return;
    const target = visible().find((i) => first || i >= o.index());
    if (target === undefined) return o.fail();
    starting = true;
    try {
      if (target !== o.index()) {
        if (!(await o.move(target))) return;
      } else await o.prepare();
      if (
        !starting ||
        !o.dialog.open ||
        o.index() !== target ||
        o.destination() !== target ||
        !o.slide()
      )
        return;
    } finally {
      starting = false;
    }
    o.dialog.focus({ preventScroll: true });
    active = true;
    blank = digits = '';
    started = Date.now();
    tick();
    o.dialog.classList.add('deck-show');
    bar.hidden = false;
    clock = window.setInterval(tick, 1000);
    o.layout();
    void update();
  }
  function key(value: string) {
    if (!active) return;
    if (value === 'Escape') {
      stop();
      return;
    }
    if (/^[bw]$/i.test(value)) {
      const color = value.toLowerCase() === 'b' ? 'black' : 'white';
      blank = blank === color ? '' : color;
      void update();
      return;
    }
    if (/^\d$/.test(value)) {
      digits = (digits + value).slice(-4);
      return;
    }
    if (blank) {
      blank = '';
      void update();
      return;
    }
    const pages = visible();
    let to = pages.indexOf(o.destination());
    if (value === 'Enter' && digits) to = Number(digits) - 1;
    else if (value === 'Home') to = 0;
    else if (value === 'End') to = pages.length - 1;
    else if (['ArrowLeft', 'ArrowUp', 'Backspace', 'PageUp'].includes(value)) to--;
    else if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(value)) {
      if (++to === pages.length) {
        stop();
        return;
      }
    } else return;
    digits = '';
    const target = pages[to];
    if (target !== undefined && target !== o.destination()) void o.move(target);
  }
  back.onclick = (e) => {
    if (e.isTrusted) key('ArrowLeft');
  };
  forward.onclick = (e) => {
    if (e.isTrusted) key('ArrowRight');
  };
  exit.onclick = (e) => {
    if (e.isTrusted) stop();
  };
  return {
    start,
    stop,
    failed,
    key,
    update,
    get starting() {
      return starting;
    },
    get active() {
      return active;
    },
  };
}

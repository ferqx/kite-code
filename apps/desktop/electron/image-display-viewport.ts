import {
  isNativeImageDisplayRegion,
  type NativeImageDisplayRegion,
} from '../src/native-image-display-bridge';
import { nativeText } from './native-copy';

/** Top of the readable image viewport, including while the document is scrolled. */
export const imageDisplayToolbarHeight = 48;

/** A closed coordinate resource family within one admitted preview, never a source locator. */
export function imageDisplayRegionRequest(path: string, source: { width: number; height: number }) {
  const match =
    /^\/region\/([1-9]\d{0,9})\/(\d{1,10})\/(\d{1,10})\/([1-9]\d{0,9})\/([1-9]\d{0,9})\.webp$/.exec(
      path,
    );
  if (!match) return undefined;
  const [serial, left, top, width, height] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (
    !isNativeImageDisplayRegion({ left, top, width, height }) ||
    left + width > source.width ||
    top + height > source.height
  )
    return undefined;
  return { serial, region: { left, top, width, height } satisfies NativeImageDisplayRegion };
}

/** Fixed script for the isolated preview. The overview stays while current/candidate ROI images are bounded. */
export function imageDisplayViewportScript(
  {
    sourceWidth,
    sourceHeight,
    width,
    height,
  }: {
    sourceWidth: number;
    sourceHeight: number;
    width: number;
    height: number;
  },
  hosted = false,
  allowRegions = true,
) {
  return `(() => {
    const source = ${JSON.stringify({ sourceWidth, sourceHeight, width, height })};
    const toolbar = document.getElementById('image-toolbar');
    const toolbarHeight = () => ${hosted ? 'toolbar.offsetHeight' : imageDisplayToolbarHeight};
    const stage = document.getElementById('image-stage');
    const overview = document.getElementById('image-overview');
    const status = document.getElementById('image-region-status');
    const retry = document.getElementById('image-region-retry');
    const label = document.getElementById('image-zoom-label');
    const zoom = document.getElementById('image-zoom');
    const motionToggle = document.getElementById('image-animation-toggle');
    const motionError = document.getElementById('image-animation-error');
    const currentOption = zoom?.querySelector('[value="current"]');
    const zoomOut = zoom?.querySelector('[value="out"]');
    const zoomIn = zoom?.querySelector('[value="in"]');
    const fitScale = () => Math.min(1, Math.max(1, innerWidth) / source.sourceWidth);
    const minimumScale = () => Math.min(0.01, fitScale());
    let scale = 1, fit = true, timer, serial = 0, candidate, current, last = '', retired = false;
    let motion, pendingMotion;
    const position = (image) => {
      if (!image || !image.region) return;
      const r = image.region;
      Object.assign(image.style, { left: r.left * scale + 'px', top: r.top * scale + 'px', width: r.width * scale + 'px', height: r.height * scale + 'px' });
    };
    const discard = (image) => { if (image) { image.onload = image.onerror = null; image.removeAttribute('src'); image.remove(); } };
    const stopMotion = () => {
      if (!motion && !pendingMotion) return;
      discard(motion);
      discard(pendingMotion);
      motion = pendingMotion = undefined;
      overview.style.visibility = '';
      motionToggle.textContent = ${JSON.stringify(nativeText('playAnimation'))};
      motionToggle.removeAttribute('aria-busy');
      motionToggle.setAttribute('aria-pressed', 'false');
      schedule();
    };
    if (motionToggle) {
      motionToggle.addEventListener('kite-stop-motion', stopMotion);
      motionToggle.onclick = async () => {
        if (motion || pendingMotion) { stopMotion(); return; }
        if (document.hidden || retired) return;
        motionError.hidden = true;
        const next = new Image();
        next.alt = ${JSON.stringify(nativeText('animatedGif'))};
        next.className = 'image-animation';
        pendingMotion = next;
        motionToggle.textContent = ${JSON.stringify(nativeText('cancelPlayback'))};
        motionToggle.setAttribute('aria-busy', 'true');
        next.src = 'animation.webp';
        try {
          await next.decode();
          if (pendingMotion !== next) return;
          if (document.hidden || retired) { stopMotion(); return; }
          pendingMotion = undefined;
          motion = next;
          overview.style.visibility = 'hidden';
          serial++; last = ''; discard(candidate); discard(current); candidate = current = undefined;
          status.hidden = true;
          stage.append(next);
          motionToggle.textContent = ${JSON.stringify(nativeText('stopAnimation'))};
          motionToggle.removeAttribute('aria-busy');
          motionToggle.setAttribute('aria-pressed', 'true');
        } catch {
          if (pendingMotion !== next) return;
          stopMotion();
          motionError.hidden = false;
        }
      };
    }
    const request = (force = false) => {
      if (!${allowRegions} || retired || document.hidden || motion) return;
      const base = Math.min(source.width / source.sourceWidth, source.height / source.sourceHeight);
      if (base >= 0.999 || scale * (window.devicePixelRatio || 1) <= base * 1.05) {
        last = ''; serial++; discard(candidate); candidate = undefined; discard(current); current = undefined; status.hidden = true; return;
      }
      const rect = stage.getBoundingClientRect();
      const left = Math.max(0, Math.floor(-rect.left / scale));
      const top = Math.max(0, Math.floor((toolbarHeight() - rect.top) / scale));
      const right = Math.min(source.sourceWidth, Math.ceil((innerWidth - rect.left) / scale));
      const bottom = Math.min(source.sourceHeight, Math.ceil((innerHeight - rect.top) / scale));
      if (right <= left || bottom <= top) return;
      const region = { left, top, width: right - left, height: bottom - top };
      const key = JSON.stringify(region);
      if (!force && key === last) return;
      last = key; const id = ++serial; discard(candidate);
      const next = new Image(); candidate = next; next.region = region;
      next.className = 'image-region'; next.alt = ''; next.setAttribute('aria-hidden', 'true');
      const fail = () => {
        if (id !== serial || retired) return;
        discard(next); candidate = undefined; status.hidden = false;
      };
      next.onload = async () => {
        try { await next.decode(); } catch { fail(); return; }
        if (retired || id !== serial || document.hidden) { discard(next); return; }
        next.onload = next.onerror = null;
        discard(current); current = next; candidate = undefined; position(next); stage.append(next);
        next.setAttribute('data-image-region', 'current'); status.hidden = true;
      };
      next.onerror = fail;
      next.src = 'region/' + id + '/' + left + '/' + top + '/' + region.width + '/' + region.height + '.webp';
    };
    const schedule = () => { clearTimeout(timer); timer = setTimeout(() => request(), 120); };
    const layout = (next, fitting) => {
      const old = scale, centerX = (scrollX + innerWidth / 2 - stage.offsetLeft) / old, centerY = (scrollY + innerHeight / 2 - toolbarHeight()) / old;
      fit = fitting; const minimum = minimumScale();
      scale = Math.max(minimum, Math.min(8, next));
      Object.assign(stage.style, { width: source.sourceWidth * scale + 'px', height: source.sourceHeight * scale + 'px' });
      position(current); position(candidate);
      const percent = (scale < 0.01 ? (scale * 100).toFixed(1) : Math.round(scale * 100)) + '%';
      if (zoom) {
      label.textContent = fit ? ${JSON.stringify(nativeText('fit'))} : percent;
      zoom.title = fit ? ${JSON.stringify(nativeText('fitWidth') + ' (')} + percent + ')' : ${JSON.stringify(nativeText('imageZoom') + ': ')} + percent;
      const preset = Array.from(zoom.options).find(option => Number(option.value) === scale);
      currentOption.hidden = fit || !!preset;
      if (!currentOption.hidden) currentOption.textContent = percent;
      zoom.value = fit ? 'fit' : preset ? preset.value : 'current';
      zoomOut.disabled = scale <= minimum;
      zoomIn.disabled = scale >= 8;
      }
      scrollTo(Math.max(0, stage.offsetLeft + centerX * scale - innerWidth / 2), Math.max(0, centerY * scale - innerHeight / 2 + toolbarHeight()));
      schedule();
    };
    const apply = (value) => {
      if (value === 'fit') layout(fitScale(), true);
      else if (value === 'out') layout(scale / 1.25, false);
      else if (value === 'in') layout(scale * 1.25, false);
      else if (['0.5','0.75','1','1.25','1.5','2'].includes(value)) layout(Number(value), false);
      return { fit, scale, minimum: minimumScale() };
    };
    if (zoom) zoom.onchange = () => apply(zoom.value);
    ${hosted ? 'globalThis.kiteImageZoom = apply;' : ''}
    retry.onclick = () => request(true);
    addEventListener('scroll', schedule, { passive: true });
    addEventListener('resize', () => {
      if (fit) layout(fitScale(), true);
      else { if (zoomOut) zoomOut.disabled = scale <= minimumScale(); schedule(); }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopMotion(); clearTimeout(timer); serial++;
        // A hidden view still owns its committed image. Cancel only unfinished work;
        // compare the next visible geometry to the tile that actually committed.
        discard(candidate); candidate = undefined;
        last = current ? JSON.stringify(current.region) : '';
      } else schedule();
    });
    addEventListener('pagehide', () => { retired = true; stopMotion(); clearTimeout(timer); serial++; discard(candidate); discard(current); });
    layout(fitScale(), true); scrollTo(0, 0);
  })();`;
}

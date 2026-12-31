import { OfficeButton, OfficePdfPage } from '@kite-ai/ui/desktop/office-controls';
import spinnerCss from '@kite-ai/ui/desktop/spinner.css' with { type: 'text' };
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PdfSelection } from '../src/output-files-bridge';
import { installPageRail } from './document-page-rail';
import { isolatedOfficeDocumentCss } from './isolated-preview-chrome';
import { nativeText } from './native-copy';
import { nativeLocale } from './native-language-host';
import type { OfficeInteraction } from './office-preview-interaction';
export type PdfTextLayer = {
  status: 'available' | 'empty' | 'unavailable';
  width: number;
  height: number;
  items: {
    text: string;
    transform: number[];
    width: number;
    height: number;
    ascent: number | null;
    descent: number | null;
    vertical: boolean;
    dir: string;
    fontFamily: string;
    hasEOL: boolean;
  }[];
};
export function pdfPreviewHtml(pages: number, deferred = false) {
  if (!Number.isSafeInteger(pages) || pages < 1) throw Error('preview_pdf_page_budget');
  const loader = `<style>
    ${spinnerCss}
    .pdf-preview-loading{position:fixed;top:calc(50% - 10px);left:calc(50% + 46px);--loading-ring-size:20px;--loading-ring-track:var(--office-border);--loading-ring-highlight:var(--office-muted)}
    @media(max-width:599px){.pdf-preview-loading{left:calc(50% + 10px)}}
    </style><span class="pdf-preview-loading" data-slot="spinner" role="status" aria-label="${nativeText('loadingPage')}" hidden></span>`;
  return `<!doctype html><html lang="${nativeLocale()}" class="kite-office-preview-document"><meta charset="utf-8"><style>
    ${isolatedOfficeDocumentCss}
    body{margin:0;background:var(--office-background);color:var(--office-foreground);font:13px var(--office-font)}
    nav{overflow-x:hidden;overflow-y:auto;box-sizing:border-box;padding:8px 4px;background:var(--office-background)}
    nav button{font:13px var(--office-font);cursor:pointer;position:relative;display:block;box-sizing:border-box;width:100%;max-width:96px;padding:4px;height:136px;margin:0 0 8px;border:1px solid transparent;border-radius:6px;background:var(--office-card);color:inherit}
    nav button:hover{background:var(--office-hover)}
    nav button[aria-current=true]{border-color:var(--office-muted);background:var(--office-selected)}
    nav img{display:block;width:100%;height:110px;object-fit:contain}
    main{padding:16px;overflow:auto}.page{position:relative;width:fit-content;margin:auto}main img{display:block;max-width:none;background:white}.text{position:absolute;inset:0;overflow:hidden;line-height:1}.text span{position:absolute;white-space:pre;transform-origin:0 0;color:transparent;cursor:text}.text ::selection{background:#4094ff66}.region{position:absolute;pointer-events:none;border:1px solid #4285f4;background:#4285f422;box-sizing:border-box}
    .request{position:fixed;z-index:5}
    p{padding:12px}
    </style><nav data-count="${pages}" aria-label="${nativeText('pdfPreviewPages')}">${Array.from({ length: deferred ? 0 : Math.min(pages, 64) }, (_, i) => renderToStaticMarkup(createElement(OfficePdfPage, { page: i + 1, label: nativeText('previewPage', { n: i + 1 }) }))).join('')}</nav><template id="thumbnail">${renderToStaticMarkup(createElement(OfficePdfPage, { page: 1, label: nativeText('previewPage', { n: 1 }) }))}</template><main><p role="status"></p>${loader}<div class="page"><img alt="${nativeText('page', { n: 1 })}"><div class="text" title="${nativeText('selectTextOrArea')}" aria-label="${nativeText('pdfTextAndAreaSelection')}"></div><div class="region" hidden></div></div></main>${renderToStaticMarkup(createElement(OfficeButton, { className: 'request kite-office-request-trigger', variant: 'ghost', size: 'xs', hidden: true }, nativeText('requestChanges')))}`;
}
const pdfLabels = () => ({
  page: nativeText('page'),
  thumbnail: nativeText('previewPage'),
  read: nativeText('pageUnavailableReopenThePreview'),
  layer: nativeText('textLayerUnavailableDragToSelectAnArea'),
});
function installPdf(labels: ReturnType<typeof pdfLabels>, railInstaller: typeof installPageRail) {
  const rail = document.querySelector('nav')!;
  railInstaller(rail);
  const image = document.querySelector('main img') as HTMLImageElement;
  const text = document.querySelector('.text') as HTMLElement;
  const region = document.querySelector('.region') as HTMLElement;
  const trigger = document.querySelector('.request') as HTMLButtonElement;
  const status = document.querySelector<HTMLParagraphElement>('main p')!;
  const loader = document.querySelector('.pdf-preview-loading')!;
  let pageRequest = false;
  let imageFailed = false;
  let page = 1,
    zoom: number | 'fit' = 'fit',
    ready = false;
  let layer: PdfTextLayer | undefined,
    selected: PdfSelection | null = null;
  let frozen: PdfSelection | undefined,
    serial = 0,
    request = 0,
    invalidated = 0;
  let anchor: OfficeInteraction['requestAnchor'];
  let start: { x: number; y: number } | undefined;
  const refreshStatus = () => {
    loader.toggleAttribute('hidden', ready || imageFailed);
    status.textContent = imageFailed
      ? labels.read
      : ready && layer?.status === 'unavailable'
        ? labels.layer
        : '';
    status.hidden = !status.textContent;
  };
  const pageSelection = (): PdfSelection => ({
    kind: 'pdf',
    page,
    pageBasis: 'pdf-rendered',
    scope: 'page',
    rects: [],
  });
  const clamp = (n: number) => Math.max(0, Math.min(1, n));
  const point = (x: number, y: number) => {
    const r = image.getBoundingClientRect();
    return { x: clamp((x - r.x) / r.width), y: clamp((y - r.y) / r.height) };
  };
  const hide = () => {
    trigger.hidden = true;
    region.hidden = true;
    selected = null;
    getSelection()?.removeAllRanges();
  };
  const invalidate = () => {
    if (request) invalidated = request;
    request = 0;
    frozen = undefined;
    hide();
  };
  const place = () => {
    if (!selected || !ready) return;
    const r = image.getBoundingClientRect();
    const box = selected.rects.at(-1);
    const x = box ? r.x + (box.x + box.width) * r.width : r.x + 12;
    const y = box ? r.y + (box.y + box.height) * r.height : r.y + 12;
    anchor = {
      x: Math.max(0, Math.min(innerWidth - 20, x)),
      y: Math.max(0, Math.min(innerHeight - 20, y)),
      width: 0,
      height: 0,
    };
    trigger.hidden = request !== 0;
    if (trigger.hidden) return;
    trigger.style.left = `${Math.max(4, Math.min(document.documentElement.clientWidth - trigger.offsetWidth - 4, x))}px`;
    trigger.style.top = `${Math.max(4, Math.min(document.documentElement.clientHeight - trigger.offsetHeight - 4, y))}px`;
  };
  const draw = () => {
    text.replaceChildren();
    if (layer?.status !== 'available') return;
    const scale = image.getBoundingClientRect().width / layer.width;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d')!;
    layer.items.forEach((item, i) => {
      const t = item.transform as [number, number, number, number, number, number];
      let angle = Math.atan2(t[1], t[0]);
      if (item.vertical) angle += Math.PI / 2;
      const height = Math.hypot(t[2], t[3]);
      context.font = `${height}px ${item.fontFamily}`;
      const metrics = context.measureText('');
      const fontTotal = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
      const ratio =
        Number.isFinite(fontTotal) && fontTotal > 0
          ? metrics.fontBoundingBoxAscent / fontTotal
          : (item.ascent ?? 0.8);
      const ascent = height * ratio;
      const span = document.createElement('span');
      span.dataset.item = String(i);
      span.textContent = item.text;
      span.dir = item.dir === 'rtl' ? 'rtl' : 'ltr';
      span.style.left = `${(t[4] + ascent * Math.sin(angle)) * scale}px`;
      span.style.top = `${(t[5] - ascent * Math.cos(angle)) * scale}px`;
      span.style.fontSize = `${height * scale}px`;
      span.style.fontFamily = item.fontFamily;
      context.font = `${height}px ${item.fontFamily}`;
      const measured = context.measureText(item.text).width;
      const width = item.vertical ? item.height : item.width;
      span.style.transform = `rotate(${angle}rad) scaleX(${measured > 0 ? width / measured : 1})`;
      text.append(span);
    });
  };
  const size = () => {
    image.style.width =
      zoom === 'fit'
        ? `${Math.max(1, innerWidth - (innerWidth < 600 ? 40 : 112) - 32)}px`
        : `${image.naturalWidth * zoom}px`;
    draw();
  };
  const count = Number(rail.dataset.count);
  const template = document.querySelector<HTMLTemplateElement>('#thumbnail')!;
  const fillRail = () => {
    const compact = rail.matches('.kite-rail-compact:not(:hover):not(:focus-within)');
    const step = compact ? 16 : 144;
    const start = Math.max(0, Math.min(count - 64, Math.floor(rail.scrollTop / step) - 12));
    const end = Math.min(count, start + 64);
    rail.style.paddingTop = 8 + start * step + 'px';
    rail.style.paddingBottom = 8 + (count - end) * step + 'px';
    if (rail.firstElementChild?.getAttribute('data-page') === String(start + 1)) return;
    const fragment = document.createDocumentFragment();
    for (let n = start + 1; n <= end; n++) {
      const button = template.content.firstElementChild!.cloneNode(true) as HTMLButtonElement;
      button.dataset.page = String(n);
      button.setAttribute('aria-label', labels.thumbnail.replace('{n}', String(n)));
      button.setAttribute('aria-current', String(page === n));
      button.querySelector('span')!.textContent = String(n);
      button.querySelector('img')!.src = 'page-' + n + '.png';
      fragment.append(button);
    }
    rail.replaceChildren(fragment);
  };
  fillRail();
  if (count > 64) {
    for (const event of ['scroll', 'mouseenter', 'mouseleave', 'focusin', 'focusout'])
      rail.addEventListener(event, fillRail);
    window.addEventListener('resize', fillRail);
  }
  const show = (next: number, requestPage = false) => {
    if (request) return;
    pageRequest = requestPage;
    invalidate();
    page = next;
    layer = undefined;
    ready = false;
    text.replaceChildren();
    imageFailed = false;
    refreshStatus();
    image.style.visibility = 'hidden';
    rail.querySelectorAll('button').forEach((b) => {
      b.setAttribute('aria-current', String(Number(b.dataset.page) === page));
    });
    image.src = `page-${page}.png`;
    image.alt = labels.page.replace('{n}', String(page));
  };
  image.onload = () => {
    ready = true;
    imageFailed = false;
    refreshStatus();
    image.style.visibility = 'visible';
    size();
    if (pageRequest) {
      pageRequest = false;
      selected = pageSelection();
      place();
    }
  };
  image.onerror = () => {
    invalidate();
    ready = false;
    imageFailed = true;
    refreshStatus();
    image.style.visibility = 'hidden';
  };
  rail.addEventListener('click', (e) => {
    const b = (e.target as Element).closest('button');
    if (b?.parentElement === rail) show(Number(b.dataset.page));
  });
  rail.addEventListener('contextmenu', (e) => {
    if (!e.isTrusted || request) return;
    const b = (e.target as Element).closest('button');
    if (b?.parentElement !== rail) return;
    e.preventDefault();
    show(Number(b.dataset.page), true);
  });
  document.querySelector('.page')!.addEventListener('contextmenu', (e) => {
    if (!e.isTrusted || request || !ready) return;
    e.preventDefault();
    selected ??= pageSelection();
    place();
  });
  text.addEventListener('pointerdown', (e) => {
    if (!e.isTrusted || request || !ready) return;
    // Opening the in-page action must not start a new selection over the current one.
    if (e.button === 2 || e.ctrlKey) return;
    hide();
    if (layer?.status !== 'available' || e.altKey) {
      e.preventDefault();
      start = point(e.clientX, e.clientY);
      text.setPointerCapture(e.pointerId);
    }
  });
  const captureSelection = (e: PointerEvent | KeyboardEvent) => {
    if (!e.isTrusted || request || !ready) return;
    if ('button' in e && (e.button === 2 || e.ctrlKey)) return;
    if (start && 'clientX' in e) {
      const end = point(e.clientX, e.clientY);
      const r = {
        x: Math.min(start.x, end.x),
        y: Math.min(start.y, end.y),
        width: Math.abs(end.x - start.x),
        height: Math.abs(end.y - start.y),
      };
      start = undefined;
      if (r.width > 0.002 && r.height > 0.002) {
        selected = { ...pageSelection(), scope: 'region', rects: [r] };
        Object.assign(region.style, {
          left: `${r.x * 100}%`,
          top: `${r.y * 100}%`,
          width: `${r.width * 100}%`,
          height: `${r.height * 100}%`,
        });
        region.hidden = false;
        place();
      }
      return;
    }
    const s = getSelection();
    if (!s?.rangeCount || s.isCollapsed || !layer) return;
    const range = s.getRangeAt(0);
    const a = range.startContainer.parentElement,
      b = range.endContainer.parentElement;
    if (a?.parentElement !== text || b?.parentElement !== text) return;
    const first = Number(a.dataset.item),
      last = Number(b.dataset.item);
    if (first > last) return;
    const content = layer.items
      .slice(first, last + 1)
      .map((item, i) =>
        item.text.slice(
          i === 0 ? range.startOffset : 0,
          i === last - first ? range.endOffset : undefined,
        ),
      )
      .join('');
    if (!content.trim()) return;
    const rects = [...range.getClientRects()]
      .map((r) => {
        const low = point(r.x, r.y),
          high = point(r.right, r.bottom);
        return { x: low.x, y: low.y, width: high.x - low.x, height: high.y - low.y };
      })
      .filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length) return;
    selected = {
      ...pageSelection(),
      scope: 'text',
      rects,
      text: content,
      start: { item: first, offset: range.startOffset },
      end: { item: last, offset: range.endOffset },
    };
    place();
  };
  text.addEventListener('pointerup', captureSelection);
  document.addEventListener('keyup', (e) => {
    if (e.shiftKey) captureSelection(e);
  });
  const begin = () => {
    if (request || !ready) return;
    selected ??= pageSelection();
    place();
    frozen = structuredClone(selected);
    request = ++serial;
    trigger.hidden = true;
  };
  trigger.addEventListener('click', (e) => {
    if (e.isTrusted) begin();
  });
  window.addEventListener('resize', () => {
    if (!request) hide();
    size();
    // Open requests keep their page-relative selection. Only its screen anchor moves.
    if (request) place();
  });
  const controller = {
    page: () => page,
    layerState: () => ({ page, installed: layer !== undefined }),
    zoomScale: () =>
      ready && !request ? Number.parseFloat(image.style.width) / image.naturalWidth : undefined,
    setLayer(n: number, value: PdfTextLayer) {
      if (n !== page || layer) return;
      layer = value;
      draw();
      refreshStatus();
    },
    read() {
      return {
        selection: selected ?? (ready ? pageSelection() : null),
        zoom,
        ...(request
          ? { floatingRequest: request, floatingSelection: frozen, requestAnchor: anchor }
          : {}),
        ...(invalidated ? { requestInvalidated: invalidated } : {}),
      };
    },
    releaseScope(n: number) {
      if (request === n) {
        request = 0;
        frozen = undefined;
        hide();
      }
    },
    control(command: { kind: string; value?: number | 'fit' }) {
      if (
        command.kind === 'reference-page' &&
        !request &&
        typeof command.value === 'number' &&
        command.value !== page &&
        Number.isSafeInteger(command.value) &&
        command.value >= 1 &&
        command.value <= count
      )
        show(command.value);
      if (command.kind === 'request-edit') begin();
      if (command.kind === 'zoom' && !request) {
        hide();
        zoom = command.value!;
        size();
      }
    },
  };
  Object.assign(globalThis, { kitePdfPreview: controller, kiteOfficeInteraction: controller });
  show(1);
}
export const pdfPreviewInstallScript = () =>
  `(${installPdf.toString()})(${JSON.stringify(pdfLabels())},${installPageRail.toString()})`;

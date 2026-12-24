import {
  buildPresentation,
  materializeSlideNodes,
  renderSlide,
  type SlideData,
  type SlideHandle,
} from '@aiden0z/pptx-renderer/browser';
import type { InlineChanges } from '@kite-ai/trajectory';
import type { ReferenceMode } from './inline-document';
import { canvasCss } from './pptx-canvas-style';
import { slideComments } from './pptx-comment-input';
import { actionControl, control, element, zh } from './pptx-controls';
import type { DataBlock } from './pptx-data';
import { dataInput, dataName } from './pptx-data-input';
import { preparePresentation } from './pptx-document';
import { type Box, EditHistory, emu, openDeck, type Shape, type SlideState } from './pptx-edit';
import type { Preset } from './pptx-format';
import { createFormatPanel } from './pptx-format-panel';
import { describeItems, patchItems } from './pptx-inline-ai';
import { inlineText } from './pptx-inline-text';
import { blankSlide, pictureRels, presentationOrder, slideRels } from './pptx-parts';
import { decodePicture, pictureCache } from './pptx-picture';
import { type SlideSaveMode, slideSaveChannel, slideSaveControl } from './pptx-save-control';
import { audienceChannel, createShow } from './pptx-show';
import {
  bounds,
  insertionBox,
  intersectingShapes,
  pasteShapes,
  resizeRotated,
  rotateAt,
  rotatedBounds,
  snap,
  transform,
} from './pptx-transform';

type Parts = Parameters<typeof buildPresentation>[0];
type Presentation = ReturnType<typeof buildPresentation>;
type Anchor = (surface: HTMLElement, slide: SlideData, errors: Set<string>) => void;
const objectId = (path: string) => /#cNvPr\[id=(\d+)\]$/.exec(path)?.[1];
export async function installShapeEditor(
  root: HTMLElement,
  bytes: ArrayBuffer,
  parts: Parts,
  original: Presentation,
  anchor: Anchor,
) {
  const send = audienceChannel();
  const style = element(document.head, 'style');
  style.textContent = canvasCss;
  const dialog = control<HTMLDialogElement>(document.body, 'dialog');
  dialog.className = 'kite-office-chrome kite-deck';
  dialog.setAttribute('aria-label', zh() ? '编辑演示文稿' : 'Edit presentation');
  const requestCopy = slideSaveChannel();
  const scope = globalThis as typeof globalThis & {
    kiteOfficeInteraction?: { control: (command: { kind: 'request-edit' }) => void };
    kiteOfficeInputBlocked?: boolean;
    kiteDeck?: ReturnType<typeof createCanvas>;
  };
  let deck: Awaited<ReturnType<typeof openDeck>>;
  try {
    deck = await openDeck(bytes);
  } catch {
    return;
  }
  const resume = actionControl(document.body, 'edit-deck', zh() ? '编辑' : 'Edit');
  resume.classList.add('kite-office-chrome', 'deck-resume');
  // A request from the read-only preview reopens the same slide in the canvas.
  let session: ReturnType<typeof createCanvas> | undefined;
  for (const type of ['keydown', 'pointerup', 'contextmenu', 'wheel']) {
    window.addEventListener(
      type,
      (event) => {
        if (!dialog.open || scope.kiteOfficeInputBlocked) return;
        if (dialog.querySelector('dialog[open]')) {
          if (type === 'keydown') event.stopImmediatePropagation();
          return;
        }
        if (type === 'pointerup' && event.isTrusted) session?.end(event as PointerEvent);
        if (type === 'keydown' && event.isTrusted) session?.key(event as KeyboardEvent);
        if (type === 'wheel' && (event as WheelEvent).ctrlKey) {
          event.preventDefault();
          event.stopImmediatePropagation();
          session?.wheel(event as WheelEvent);
        }
        if (type === 'keydown' || type === 'contextmenu') event.stopImmediatePropagation();
      },
      { capture: true, passive: false },
    );
  }
  // Capture inside the dialog before preview document handlers see pointer releases.
  document.addEventListener(
    'pointerup',
    (event) => {
      if (dialog.open && event.target instanceof Node && dialog.contains(event.target))
        event.stopImmediatePropagation();
    },
    true,
  );
  async function start(targetPage?: number) {
    if (dialog.open || document.body.classList.contains('kite-present')) return;
    resume.hidden = true;
    dialog.replaceChildren();
    dialog.style.zoom = String(1 / (Number(document.documentElement.style.zoom) || 1));
    dialog.showModal();
    session = createCanvas(dialog, deck, parts, original, anchor, requestCopy, send, () =>
      scope.kiteOfficeInteraction?.control({ kind: 'request-edit' }),
    );
    scope.kiteDeck = session;
    const page = Array.from(root.querySelectorAll(':scope > .slide-container')).findIndex(
      (el) => el.getBoundingClientRect().bottom > 0,
    );
    await session.page(targetPage ?? Math.max(0, page));
  }
  Object.assign(scope, {
    async kitePrepareInline(slide: number, path?: string) {
      if (!session) {
        await start(slide - 1);
        const id = path?.match(/#cNvPr\[id=(\d+)\]$/)?.[1];
        if (path && (!id || !scope.kiteDeck?.selectInline(id))) return false;
      }
      return session?.current === slide;
    },
  });
  resume.onclick = (e) => {
    if (e.isTrusted) void start();
  };
  dialog.oncancel = (event) => event.preventDefault();
  dialog.onclose = () => {
    if (dialog.open) return;
    session?.dispose();
    session = undefined;
    delete scope.kiteDeck;
    resume.hidden = false;
    dialog.replaceChildren();
  };
  window.addEventListener('pagehide', () => session?.dispose(), { once: true });
  await start();
}

function createCanvas(
  dialog: HTMLDialogElement,
  deck: Awaited<ReturnType<typeof openDeck>>,
  parts: Parts,
  original: Presentation,
  anchor: Anchor,
  requestCopy: (bytes: ArrayBuffer, mode: SlideSaveMode) => Promise<string>,
  send: ReturnType<typeof audienceChannel>,
  requestEdit: () => void,
) {
  const cn = zh(),
    originals = original.slides.map((slide) => slide.slidePath),
    history = new EditHistory(originals);
  const slideBox = {
    x: 0,
    y: 0,
    w: Math.round(original.width * emu),
    h: Math.round(original.height * emu),
  };
  const profile = preparePresentation(history, slideBox, deck.loaded, original, parts.slides);
  const tools = element(dialog, 'div', 'deck-tools');
  const issue = element(dialog, 'div');
  issue.setAttribute('role', 'alert');
  const workspace = element(dialog, 'div', 'deck-workspace');
  const scroll = element(workspace, 'div', 'deck-scroll');
  const pageBox = element(scroll, 'div', 'deck-page');
  const picture = element(pageBox, 'div', 'deck-picture');
  const overlay = element(pageBox, 'div');
  const marqueeBox = element(workspace, 'div', 'deck-marquee');
  marqueeBox.hidden = true;
  let copyName = '';
  let saveOriginal = document.getElementById('office-preview')?.dataset.saveOriginal === 'true';
  let index = 0,
    part = '',
    base: SlideState = new Map(),
    selection = new Set<string>();

  let zoom = 0,
    scale = 1,
    busy = false,
    disposed = false,
    revision = 0;
  let handle: SlideHandle | undefined, editor: ReturnType<typeof inlineText>;
  let destination: number | undefined;
  const viewActions = new Set(['format-panel', 'hide-panel']);
  let drag:
    | {
        pointer: number;
        single?: string;
        marquee?: { original: Set<string>; keep: Set<string>; background?: string };
        startX: number;
        startY: number;
        items: Shape[];
        handle: string;
        next: Shape[];
        moved: boolean;
      }
    | undefined;
  const shapes = () =>
    Array.from(selection, (id) => history.state.get(part)?.get(id) ?? base.get(id)!);
  const movable = () => shapes().filter((s) => s.box);
  const objects = new Map<string, HTMLElement>();
  const error = () => {
    issue.textContent = cn
      ? '无法更新幻灯片，请撤销或重试。'
      : 'Cannot update slide. Undo or retry.';
  };
  const button = (
    name: string,
    label: string,
    action: () => unknown,
    parent: HTMLElement = tools,
  ) => {
    const b = actionControl(parent, name, label);
    b.onclick = (e) => {
      if (
        e.isTrusted &&
        !drag &&
        (!busy || (destination !== undefined && (parent === thumbList || viewActions.has(name))))
      ) {
        const keepText =
          [
            'format-panel',
            'properties',
            'hide-panel',
            'quick-font',
            'quick-color',
            'bold',
            'italic',
            'underline',
            'strike',
          ].includes(name) || name.startsWith('font-');
        if (!keepText || !editor?.style()) commitText();
        void action();
      }
    };
    return b;
  };
  const undo = button('undo', cn ? '撤销' : 'Undo', () => step(false));
  const redo = button('redo', cn ? '重做' : 'Redo', () => step(true));
  const comments = slideComments(dialog, pageBox, async (pins) => {
    history.apply(part, base, [], undefined, undefined, pins);
    refresh();
    return true;
  });
  let inlineTarget: string | undefined;
  const targetKey = () => JSON.stringify([part, ...selection]);
  const saveControl = slideSaveControl(tools, button, persist);
  const copyLabel = saveControl.label;
  const all = () =>
    Array.from(new Map([...base, ...(history.state.get(part) ?? [])]).values())
      .filter((item) => !history.state.get(part)?.removed?.has(item.id))
      .sort((a, b) => a.layer! - b.layer!);
  const nextLayer = () => (all().at(-1)?.layer ?? -1) + 1;
  const rail = element(dialog, 'aside', 'deck-rail');
  rail.setAttribute('aria-label', cn ? '幻灯片目录' : 'Slides');
  const thumbList = element(rail, 'div', 'deck-thumbs');
  thumbList.addEventListener(
    'wheel',
    (event) => {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.deltaX ||
        !event.deltaY ||
        thumbList.scrollWidth <= thumbList.clientWidth
      )
        return;
      event.preventDefault();
      thumbList.scrollLeft +=
        event.deltaY *
        (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? thumbList.clientWidth : 1);
    },
    { passive: false },
  );
  const pageTools = control<HTMLDivElement>(rail, 'group');
  pageTools.classList.add('deck-page-tools');
  const panel = element(workspace, 'aside', 'deck-panel');
  panel.hidden = true;
  const context = control<HTMLDivElement>(workspace, 'group');
  context.classList.add('deck-context');
  const quickRequest = button(
    'inline-selection',
    cn ? '请求修改' : 'Request edit',
    requestEdit,
    context,
  );
  const quickLabel = element(quickRequest, 'span', 'deck-request-label');
  const floatText = button('edit-text', cn ? '编辑文字' : 'Edit text', editText, context);
  floatText.title = cn ? '编辑文字' : 'Edit text';
  const more = button(
    'properties',
    cn ? '格式' : 'Format',
    () => {
      panel.hidden = !panel.hidden;
      refresh();
    },
    context,
  );
  more.title = cn ? '格式' : 'Format';
  const panelHead = element(panel, 'div', 'deck-row deck-panel-handle');
  let panelDrag:
    | {
        pointer: number;
        x: number;
        y: number;
        right: number;
        top: number;
        previousRight: string;
        previousTop: string;
      }
    | undefined;
  panelHead.onpointerdown = (e) => {
    if (
      !e.isTrusted ||
      !e.isPrimary ||
      e.button !== 0 ||
      drag ||
      dragPage ||
      panelDrag ||
      (e.target as Element).closest('button')
    )
      return;
    e.preventDefault();
    panelHead.setPointerCapture(e.pointerId);
    const style = getComputedStyle(panel);
    panelDrag = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      right: parseFloat(style.right),
      top: parseFloat(style.top),
      previousRight: panel.style.getPropertyValue('--drag-right'),
      previousTop: panel.style.getPropertyValue('--drag-top'),
    };
    panelHead.dataset.dragging = '';
  };
  function movePanel(e: PointerEvent) {
    if (!panelDrag || panelDrag.pointer !== e.pointerId) return;
    panel.style.setProperty('--drag-right', panelDrag.right + panelDrag.x - e.clientX + 'px');
    panel.style.setProperty('--drag-top', panelDrag.top + e.clientY - panelDrag.y + 'px');
    positionTools();
  }
  function finishPanelDrag(e?: PointerEvent) {
    if (!panelDrag || (e && e.pointerId !== panelDrag.pointer)) return;
    const { pointer, x, y, previousRight, previousTop } = panelDrag;
    if (e?.type === 'pointerup' && (e.clientX !== x || e.clientY !== y)) {
      movePanel(e);
      const area = workspace.getBoundingClientRect();
      const rect = panel.getBoundingClientRect();
      const left = rect.left - area.left;
      const right = area.right - rect.right;
      if (Math.min(left, right) <= 24) {
        // Let the CSS clamp follow the chosen edge when the workspace resizes.
        panel.style.setProperty('--drag-right', left < right ? '100%' : '0px');
      }
    } else {
      panel.style.setProperty('--drag-right', previousRight);
      panel.style.setProperty('--drag-top', previousTop);
    }
    panelDrag = undefined;
    positionTools();
    delete panelHead.dataset.dragging;
    if (panelHead.hasPointerCapture(pointer)) panelHead.releasePointerCapture(pointer);
  }
  panelHead.onpointermove = movePanel;
  panelHead.onpointercancel = panelHead.onlostpointercapture = finishPanelDrag;
  panelHead.ondblclick = (e) => {
    if (!e.isTrusted || e.button !== 0 || (e.target as Element).closest('button')) return;
    panel.style.removeProperty('--drag-right');
    panel.style.removeProperty('--drag-top');
    positionTools();
  };
  const heading = element(panelHead, 'strong');
  button(
    'hide-panel',
    cn ? '关闭面板' : 'Close panel',
    () => {
      panel.hidden = true;
      refresh();
    },
    panelHead,
  );
  const rotateButton = button(
    'rotate',
    cn ? '顺时针旋转 90°' : 'Rotate 90°',
    () => {
      const item = movable()[0];
      if (item) apply([{ ...item, angle: ((item.angle ?? 0) + 90) % 360 }]);
    },
    context,
  );
  context.append(more);
  rotateButton.title = cn ? '顺时针旋转 90°' : 'Rotate 90°';
  const panelBody = element(panel, 'div', 'deck-panel-body');
  const layoutSection = element(panelBody, 'section', 'deck-format-block');
  element(layoutSection, 'strong').textContent = cn ? '布局' : 'Layout';
  const alignRow = element(layoutSection, 'div', 'deck-pair');
  const axes = [0, 1].map(() => {
    const g = control<HTMLDivElement>(alignRow, 'group');
    g.classList.add('deck-format-row');
    return g;
  });
  for (const [i, label] of (cn
    ? ['左', '中', '右', '上', '中', '下']
    : ['L', 'C', 'R', 'T', 'M', 'B']
  ).entries()) {
    const b = button(
      'align-' + i,
      label,
      () => {
        const items = movable();
        const target =
          items.length > 1 ? bounds(items.map((s) => ({ ...s, box: rotatedBounds(s) }))) : slideBox;
        const f = (i % 3) / 2;
        apply(
          items.map((item) => {
            const box = rotatedBounds(item);
            return transform(
              [item],
              '',
              i < 3 ? target.x - box.x + (target.w - box.w) * f : 0,
              i >= 3 ? target.y - box.y + (target.h - box.h) * f : 0,
            )[0]!;
          }),
        );
      },
      axes[i < 3 ? 0 : 1],
    );
    b.title = (
      cn
        ? ['左对齐', '水平居中', '右对齐', '顶端对齐', '垂直居中', '底端对齐']
        : ['Left', 'Center', 'Right', 'Top', 'Middle', 'Bottom']
    )[i]!;
    b.setAttribute('aria-label', b.title);
  }
  const formatPanel = createFormatPanel({
    refresh,
    panel,
    panelBody,
    tools,
    context,
    createData: (kind) => dataInput(dialog, kind, insertData),
    before: copyLabel,
    selected: shapes,
    apply,
    button,
    insert: insertObject,
    commit: commitText,
    textStyle: () => editor?.style(),
    formatText: (patch) => editor?.format(patch) ?? false,
    pageColor: () => history.state.get(part)?.background ?? base.background,
    paintPage: (value) => apply([], value),
  });
  context.append(more);
  dialog.addEventListener(
    'pointerdown',
    (e) => {
      if (
        e.target instanceof Node &&
        (panel.contains(e.target) || context.contains(e.target) || tools.contains(e.target))
      )
        editor?.remember();
    },
    true,
  );
  function updatePanel() {
    const items = shapes(),
      item = items[0];
    layoutSection.hidden = !movable().length;
    const title = !item
      ? cn
        ? '幻灯片'
        : 'Slide'
      : items.length > 1
        ? cn
          ? '多选'
          : 'Selection'
        : item.data
          ? item.data.kind === 'table'
            ? cn
              ? '表格'
              : 'Table'
            : cn
              ? '图表'
              : 'Chart'
          : item.picture || item.image
            ? cn
              ? '图片'
              : 'Picture'
            : cn
              ? '形状'
              : 'Shape';
    if (heading.textContent !== title) {
      heading.textContent = title;
      panelBody.scrollTop = 0;
    }
    more.setAttribute('aria-pressed', String(!panel.hidden));
  }
  let railKey = '';
  const previews = new Map<string, { edits: SlideState; node: HTMLElement }>();
  const painted = new WeakMap<HTMLElement, HTMLElement>();
  let clipboard: { items: Shape[]; source: string; steps: Map<string, number> } | undefined;
  const empty: Shape[] = [];
  const {
    pictureUrl,
    collect,
    dispose: disposePictures,
  } = pictureCache(history, deck.pictures, () => clipboard?.items ?? empty);
  const surfaces = document.querySelectorAll<HTMLElement>(
    '#office-preview > .slide-container > .slide',
  );
  const originalSurfaces = new Map(originals.map((path, i) => [path, surfaces[i]]));
  function syncThumbnail(target: HTMLElement) {
    const path = target.dataset.part!;
    const preview = previews.get(path);
    const source =
      preview && preview.edits === history.state.get(path)
        ? preview.node
        : originalSurfaces.get(path);
    if (!source) {
      if (!history.state.has(path) && painted.delete(target)) target.replaceChildren();
      return;
    }
    if (painted.get(target) === source) return;
    paintThumbnail(target, source);
    painted.set(target, source);
  }
  const visibleThumbs = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        if (!target.isConnected) continue;
        if (!entry.isIntersecting) {
          painted.delete(target);
          target.replaceChildren();
          continue;
        }
        syncThumbnail(target);
      }
    },
    { root: thumbList, rootMargin: '0px 110px' },
  );
  let activeThumb = -1;
  function followPage() {
    const current = thumbList.children[index] as HTMLElement | undefined;
    if (!current || rail.hidden) return;
    const frame = thumbList.getBoundingClientRect(),
      rect = current.getBoundingClientRect();
    if (rect.left < frame.left - 1) thumbList.scrollLeft += rect.left - frame.left;
    else if (rect.right > frame.right + 1) thumbList.scrollLeft += rect.right - frame.right;
  }
  const railObserver = new ResizeObserver(() => {
    followPage();
    for (const el of thumbList.querySelectorAll<HTMLElement>('.deck-thumbnail > *')) {
      fitThumbnail(el.parentElement!, el);
    }
  });
  railObserver.observe(thumbList);
  const thumbButtons = new Map<string, HTMLButtonElement>();
  function populateRail() {
    const key = history.pages.join();
    if (railKey === key) {
      if (index !== activeThumb) {
        thumbList.children[activeThumb]?.setAttribute('aria-current', 'false');
        thumbList.children[index]?.setAttribute('aria-current', 'true');
        activeThumb = index;
        followPage();
      }
      return;
    }
    railKey = key;
    activeThumb = index;
    const pages = new Set(history.pages);
    for (const [path, button] of thumbButtons) {
      if (pages.has(path)) continue;
      visibleThumbs.unobserve(button.querySelector('.deck-thumbnail')!);
      button.remove();
      thumbButtons.delete(path);
    }
    history.pages.forEach((path, at) => {
      const b = thumbButtons.get(path) ?? createThumbnail(path, at);
      const current = thumbList.children[at];
      if (current !== b) thumbList.insertBefore(b, current ?? null);
      if (b.dataset.page !== String(at)) {
        b.dataset.page = String(at);
        b.dataset.action = 'page-' + at;
        const label = b.querySelector('.button-label');
        if (label) label.textContent = String(at + 1);
        else b.setAttribute('aria-label', String(at + 1));
      }
      b.setAttribute('aria-current', String(index === at));
    });
    followPage();
  }
  function createThumbnail(path: string, at: number) {
    const b: HTMLButtonElement = button(
      'page-' + at,
      String(at + 1),
      () => page(Number(b.dataset.page)),
      thumbList,
    );
    thumbButtons.set(path, b);
    const thumbnail = element(b, 'span', 'deck-thumbnail');
    thumbnail.style.aspectRatio = original.width + '/' + original.height;
    thumbnail.style.maxHeight = (110 * original.height) / original.width + 'px';
    thumbnail.dataset.part = path;
    visibleThumbs.observe(thumbnail);
    b.dataset.page = String(at);
    b.onpointerdown = (e) => {
      if (!e.isTrusted || busy || drag || e.button !== 0 || !e.isPrimary) return;
      b.setPointerCapture(e.pointerId);
      dragPage = { from: Number(b.dataset.page), pointer: e.pointerId };
    };
    b.onpointermove = (e) => {
      if (dragPage?.pointer !== e.pointerId) return;
      const destination = pageUnderPointer(e);
      clearDrop();
      if (destination && destination !== b)
        destination.dataset.drop =
          Number(destination.dataset.page) < dragPage.from ? 'before' : 'after';
    };
    b.onlostpointercapture = () => {
      clearDrop();
      dragPage = undefined;
    };
    return b;
  }
  function fitThumbnail(target: HTMLElement, clone: HTMLElement) {
    // Use fractional layout dimensions. Bleed half a pixel under the rounded
    // clip so rasterized slide backgrounds never expose the white backing.
    const rect = target.getBoundingClientRect();
    const scale = Math.max((rect.width + 1) / original.width, (rect.height + 1) / original.height);
    clone.style.transform = 'scale(' + scale + ')';
  }
  function paintThumbnail(target: HTMLElement, source: HTMLElement) {
    if (source.getElementsByTagName('*').length > 2500) return;
    const clone = source.cloneNode(true) as HTMLElement;
    clone.inert = true;
    clone.style.pointerEvents = 'none';
    for (const el of clone.querySelectorAll('[data-object],[data-path],[data-kite-selected]')) {
      el.removeAttribute('data-object');
      el.removeAttribute('data-path');
      el.removeAttribute('data-kite-selected');
    }
    clone.style.cssText +=
      ';position:absolute;left:-0.5px;top:-0.5px;margin:0;visibility:visible;zoom:1;transform-origin:0 0';
    fitThumbnail(target, clone);
    target.replaceChildren(clone);
  }
  let dragPage: { from: number; pointer: number } | undefined;
  function clearDrop() {
    thumbList.querySelector('[data-drop]')?.removeAttribute('data-drop');
  }
  function pageUnderPointer(e: PointerEvent) {
    return document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>('.deck-thumbs [data-page]');
  }
  async function changePage(action: 'add' | 'remove' | 'move', to: number, from = index) {
    if (busy || drag) return;
    const pages = history.pages.slice();
    if (action === 'add') {
      if (pages.length >= 1000) return;
      busy = true;
      refresh();
      try {
        pages.splice(to, 0, await deck.blank(part));
      } catch {
        error();
        return;
      } finally {
        busy = false;
        refresh();
      }
    } else if (action === 'remove') {
      if (pages.length === 1) return;
      pages.splice(from, 1);
      to = Math.min(from, pages.length - 1);
    } else {
      if (to < 0 || to >= pages.length || to === from) return;
      pages.splice(to, 0, pages.splice(from, 1)[0]!);
    }
    try {
      presentationOrder(parts.presentation, parts.presentationRels, pages);
    } catch {
      issue.textContent = cn
        ? '此文件的页面结构暂不支持更改。'
        : 'Slide structure cannot be changed in this file.';
      return;
    }
    history.reorder(pages, part, pages[to]!);
    await page(to);
  }
  const addPage = button('add-slide', '+', () => changePage('add', index + 1), pageTools);
  const up = button('up-slide', '←', () => changePage('move', index - 1), pageTools);
  const down = button('down-slide', '→', () => changePage('move', index + 1), pageTools);
  const remove = button('remove-slide', '−', () => changePage('remove', index), pageTools);
  [addPage, up, down, remove].forEach((b, i) => {
    b.title = (
      cn
        ? ['新建幻灯片', '向前移动', '向后移动', '删除幻灯片']
        : ['New slide', 'Move earlier', 'Move later', 'Delete slide']
    )[i]!;
    b.setAttribute('aria-label', b.title);
  });
  const file = control<HTMLInputElement>(dialog, 'field');
  file.type = 'file';
  file.hidden = true;
  file.accept = 'image/png,image/jpeg';
  const insert = button('image', cn ? '图片' : 'Image', () => file.click());
  tools.insertBefore(insert, copyLabel);
  const overflow = actionControl(tools, 'properties', cn ? '幻灯片工具' : 'Slide tools');
  overflow.classList.add('deck-overflow');
  overflow.dataset.action = 'slide-tools';
  const actions = control<HTMLDivElement>(tools, 'group');
  actions.classList.add('deck-action-group');
  actions.id = 'deck-actions';
  actions.setAttribute('aria-label', overflow.title);
  overflow.setAttribute('aria-controls', actions.id);
  const expandTools = (open: boolean) => overflow.setAttribute('aria-expanded', String(open));
  expandTools(false);
  overflow.onclick = (e) => {
    if (e.isTrusted) expandTools(overflow.getAttribute('aria-expanded') !== 'true');
  };
  actions.append(...tools.querySelectorAll(':scope > button:not(.deck-overflow)'));
  copyLabel.before(overflow, actions);
  const closeTools = () => expandTools(false);
  actions.addEventListener('click', (event) => {
    if (!(event.target instanceof Element && event.target.closest('[data-action=save-options]')))
      closeTools();
  });
  window.addEventListener('blur', closeTools);
  const compactTools = matchMedia('(max-width:605px)');
  compactTools.addEventListener('change', closeTools);
  const narrowSave = matchMedia('(max-width:375px)');
  const placeSave = () => {
    if (narrowSave.matches) actions.prepend(saveControl.group);
    else copyLabel.append(saveControl.group);
  };
  placeSave();
  narrowSave.addEventListener('change', placeSave);
  const dismissTools = (e: PointerEvent) => {
    if (e.target instanceof Node && !tools.contains(e.target)) expandTools(false);
  };
  dialog.addEventListener('pointerdown', dismissTools);
  file.onchange = async (e) => {
    const input = file.files?.[0];
    file.value = '';
    if (!e.isTrusted || busy || !input) return;
    busy = true;
    refresh();
    try {
      const { bytes: png, width, height } = await decodePicture(input);
      if (disposed) return;
      const ratio = Math.min((slideBox.w * 0.65) / width, (slideBox.h * 0.65) / height, emu);
      const w = Math.max(emu, Math.round(width * ratio)),
        h = Math.max(emu, Math.round(height * ratio));
      const image = 'kite' + crypto.randomUUID().replaceAll('-', '');
      const id = deck.nextId(part, history.state.get(part) ?? new Map());
      busy = false;
      collect(png.length);
      deck.pictures.set(image, png);
      selection = new Set([id]);
      apply([
        {
          id,
          image,
          text: [],
          angle: 0,
          layer: nextLayer(),
          name: cn ? '图片 ' + id : 'Picture ' + id,
          box: insertionBox(slideBox, w, h, all()),
        },
      ]);
    } catch {
      issue.textContent = cn
        ? '无法插入图片，请选择较小的 PNG 或 JPEG。'
        : 'Cannot insert image. Choose a smaller PNG or JPEG.';
    } finally {
      busy = false;
      refresh();
    }
  };

  const show = createShow({
    dialog,
    width: original.width,
    height: original.height,
    send,
    slide: () => handle?.element,
    pages: () => history.pages,
    hidden: new Set(original.slides.filter((s) => s.hidden).map((s) => s.slidePath)),
    async prepare() {
      if (!pendingDraw) return;
      busy = true;
      refresh();
      try {
        await pendingDraw;
      } finally {
        busy = false;
        if (!disposed) refresh();
      }
    },
    index: () => index,
    destination: () => destination ?? index,
    move: page,
    layout,
    fail() {
      issue.textContent = cn
        ? '无法显示演示窗口，请重试。'
        : 'Cannot display slideshow. Please retry.';
    },
  });
  function layout() {
    scroll.toggleAttribute('data-fit', !zoom || show.active);
    const style = getComputedStyle(scroll);
    const ratio = Math.min(
      (scroll.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)) /
        original.width,
      (scroll.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) /
        original.height,
    );
    scale = show.active
      ? Math.min(scroll.clientWidth / original.width, scroll.clientHeight / original.height)
      : zoom || Math.max(0.01, ratio);
    pageBox.style.width = original.width * scale + 'px';
    pageBox.style.height = original.height * scale + 'px';
    if (handle) handle.element.style.zoom = String(scale);
    outline();
  }
  const observer = new ResizeObserver(layout);
  observer.observe(scroll, { box: 'border-box' });
  layout();
  function resize(value: number) {
    const viewport = scroll.getBoundingClientRect();
    const before = pageBox.getBoundingClientRect();
    const x = (viewport.left + scroll.clientWidth / 2 - before.left) / before.width;
    const y = (viewport.top + scroll.clientHeight / 2 - before.top) / before.height;
    zoom = value ? Math.max(0.05, Math.min(4, value)) : 0;
    layout();
    if (zoom && before.width && before.height) {
      const after = pageBox.getBoundingClientRect();
      scroll.scrollBy(
        after.left + x * after.width - viewport.left - scroll.clientWidth / 2,
        after.top + y * after.height - viewport.top - scroll.clientHeight / 2,
      );
      outline();
    }
  }
  let reportedDirty = false;
  function reportChanges() {
    const dirty = history.dirty || !!editor?.dirty;
    if (reportedDirty !== dirty) {
      reportedDirty = dirty;
      window.parent.postMessage(dirty ? 'kite:slides-dirty' : 'kite:slides-clean', '*');
    }
  }
  function refresh() {
    reportChanges();
    collect();
    for (const id of selection)
      if (
        history.state.get(part)?.removed?.has(id) ||
        (!base.has(id) && !history.state.get(part)?.has(id))
      )
        selection.delete(id);
    const locked = busy && destination === undefined;
    tools.inert = rail.inert = locked;
    context.inert = scroll.inert = pageTools.inert = busy;
    for (const section of panel.querySelectorAll('section')) section.inert = busy;
    panel.inert = locked;
    up.disabled = index === 0;
    down.disabled = index === history.pages.length - 1;
    remove.disabled = history.pages.length <= 1;
    addPage.disabled = history.pages.length >= 1000;
    if (!rail.hidden && (destination === undefined || history.pages[index] === part))
      populateRail();
    updatePanel();
    undo.disabled = !history.canUndo && !editor;
    redo.disabled = !history.canRedo;
    saveControl.update(history.dirty, saveOriginal, copyName);
    comments.update(history.state.get(part)?.pins ?? base.pins ?? []);
    updateInlineLabel();
    formatPanel.update();
    outline();
  }
  function updateInlineLabel() {
    const label =
      inlineTarget === targetKey()
        ? cn
          ? '继续修改'
          : 'Continue editing'
        : cn
          ? '请求修改'
          : 'Request edit';
    quickLabel.textContent = label;
    quickRequest.title = label;
    quickRequest.setAttribute('aria-label', label);
  }
  function place(el: HTMLElement, b: Box) {
    Object.assign(el.style, {
      left: (b.x / emu) * scale + 'px',
      top: (b.y / emu) * scale + 'px',
      width: (b.w / emu) * scale + 'px',
      height: (b.h / emu) * scale + 'px',
    });
  }
  // Position in the workspace, outside the scrollable slide. Slide content (including
  // full-page background shapes) must not affect where selection controls appear.
  function positionTools() {
    const frame = overlay.querySelector<HTMLElement>('.deck-outline');
    if (!frame || drag || show.active || disposed) return;
    const bounds = frame.getBoundingClientRect();
    const viewport = scroll.getBoundingClientRect();
    const left = viewport.left + 6,
      right = viewport.left + scroll.clientWidth - 6;
    const top = viewport.top + 6,
      bottom = viewport.top + scroll.clientHeight - 6;
    if (bounds.right < left || bounds.left > right || bounds.bottom < top || bounds.top > bottom) {
      context.hidden = true;
      return;
    }
    context.hidden = false;
    const { width, height } = context.getBoundingClientRect();
    const grips = Array.from(frame.querySelectorAll('.deck-grip'), (grip) =>
      grip.getBoundingClientRect(),
    );
    const centered = (Math.max(bounds.left, left) + Math.min(bounds.right, right) - width) / 2;
    const x = Math.max(left, Math.min(centered, right - width));
    const gap = 8;
    const above = Math.min(bounds.top, ...grips.map((g) => g.top)) - gap - height;
    const below = Math.max(bounds.bottom, ...grips.map((g) => g.bottom)) + gap;
    const ys = [above, below].filter((y) => y >= top && y + height <= bottom);
    if (!ys.length) ys.push(Math.max(top, Math.min(above, bottom - height)));
    const obstacle = panel.hidden ? undefined : panel.getBoundingClientRect();
    let px = x,
      py = ys[0]!;
    if (obstacle) {
      const clear = ys.find(
        (y) =>
          y + height + 6 <= obstacle.top ||
          y >= obstacle.bottom + 6 ||
          x + width + 6 <= obstacle.left ||
          x >= obstacle.right + 6,
      );
      if (clear !== undefined) py = clear;
      else {
        const side = [obstacle.left - width - 6, obstacle.right + 6]
          .filter((v) => v >= left && v + width <= right)
          .sort((a, b) => Math.abs(a - x) - Math.abs(b - x))[0];
        if (side !== undefined) px = side;
        else if (editor && obstacle.bottom + 6 + height <= bottom) py = obstacle.bottom + 6;
        else if (editor && obstacle.top - 6 - height >= top) py = obstacle.top - 6 - height;
        else {
          context.hidden = true;
          return;
        }
      }
    }
    const area = workspace.getBoundingClientRect();
    context.style.left = px - area.left + 'px';
    context.style.top = py - area.top + 'px';
  }
  scroll.addEventListener('scroll', positionTools);
  const panelObserver = new ResizeObserver(positionTools);
  panelObserver.observe(panel);
  function outline(items = movable()) {
    overlay.replaceChildren();
    context.hidden = true;
    if (!items.length) return;
    const frame = element(overlay, 'div', 'deck-outline');
    const rect =
      items.length === 1
        ? items[0]!.box!
        : bounds(items.map((s) => ({ ...s, box: rotatedBounds(s) })));
    place(frame, rect);
    if (items.length === 1) {
      frame.style.transform = 'rotate(' + (items[0]!.angle ?? 0) + 'deg)';
      const turn = element(frame, 'div', 'deck-grip deck-turn');
      turn.dataset.grip = 'rotate';
      turn.title = cn ? '旋转，双击恢复初始角度' : 'Rotate, double-click to reset angle';
    }
    if (!drag) {
      context.hidden = false;
      floatText.hidden = items.length !== 1 || (!items[0]!.text.length && !items[0]!.data);
      floatText.title = items[0]?.data
        ? cn
          ? '编辑数据'
          : 'Edit data'
        : cn
          ? '编辑文字'
          : 'Edit text';
      floatText.setAttribute('aria-label', floatText.title);
      rotateButton.hidden = items.length !== 1;
    }
    if (items.length > 1)
      for (const s of items) place(element(overlay, 'div', 'deck-outline'), rotatedBounds(s));
    for (const side of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
      const grip = element(frame, 'div', 'deck-grip');
      grip.dataset.grip = side;
      grip.style.left = side.includes('w') ? '0' : side.includes('e') ? '100%' : '50%';
      grip.style.top = side.includes('n') ? '0' : side.includes('s') ? '100%' : '50%';
      grip.style.cursor = side + '-resize';
    }
    if (!drag) positionTools();
  }

  let pendingDraw: Promise<boolean> | undefined;
  function draw() {
    pendingDraw = renderPage();
    return pendingDraw;
  }
  async function renderPage(target?: { at: number; path: string; source: SlideState }) {
    const path = target?.path ?? part;
    const version = ++revision;
    picture.setAttribute('aria-busy', 'true');
    let candidate: SlideHandle | undefined;
    try {
      const edits = history.state.get(path);
      const slides = new Map(parts.slides);
      if (edits) slides.set(path, deck.xml(path, edits));
      const slideLinks = new Map(parts.slideRels),
        media = new Map(parts.media);
      for (const [name, link] of deck.added)
        if (history.pages.includes(name)) {
          if (!slides.has(name)) slides.set(name, blankSlide);
          slideLinks.set(slideRels(name), link);
        }
      if (edits && Array.from(edits.values()).some((s) => s.image || s.template?.links.length)) {
        const name = slideRels(path);
        slideLinks.set(name, pictureRels(slideLinks.get(name), edits));
        for (const s of edits.values())
          if (s.image) media.set('ppt/media/' + s.image + '.png', deck.pictures.get(s.image)!);
      }
      const order =
        history.pages.join() === originals.join()
          ? {}
          : presentationOrder(parts.presentation, parts.presentationRels, history.pages);
      const presentation = buildPresentation(
        { ...parts, ...order, slides, slideRels: slideLinks, media },
        { lazySlides: true },
      );
      const slide = presentation.slides[target?.at ?? index]!;
      materializeSlideNodes(presentation, slide);
      const errors = new Set<string>();
      candidate = renderSlide(presentation, slide, {
        externalMedia: 'block',
        onNodeError: (id) => errors.add(id),
      });
      const node = candidate.element;
      node.style.visibility = 'hidden';
      node.style.position = 'absolute';
      node.style.zoom = String(scale);
      picture.append(node);
      await candidate.ready;
      if (disposed || version !== revision || (target && destination !== target.at)) return false;
      for (const link of node.querySelectorAll('a[href]')) link.removeAttribute('href');
      anchor(node, slide, errors);
      if (target) {
        base = target.source;
        part = target.path;
        index = target.at;
        profile.index(part, base);
        selection.clear();
      }
      objects.clear();
      for (const el of node.querySelectorAll<HTMLElement>('[data-path]')) {
        const id = objectId(el.dataset.path!);
        el.removeAttribute('data-path');
        if (id && (base.has(id) || edits?.has(id))) {
          objects.set(id, el);
          el.dataset.object = id;
        }
      }
      handle?.element.remove();
      handle?.dispose();
      handle = candidate;
      candidate = undefined;
      node.style.visibility = '';
      node.style.zoom = String(scale);
      if (!edits) previews.delete(part);
      else if (
        previews.get(part)?.edits !== edits &&
        node.getElementsByTagName('*').length <= 2500
      ) {
        const copy = node.cloneNode(true) as HTMLElement;
        for (const el of copy.querySelectorAll<HTMLElement>('[data-object]')) {
          const id = edits.get(el.dataset.object!)?.image;
          const img = el.querySelector('img');
          if (id && img) img.src = pictureUrl(id);
        }
        previews.set(part, { edits, node: copy });
        if (previews.size > 24) previews.delete(previews.keys().next().value!);
      }
      for (const id of selection) if (!objects.has(id)) selection.delete(id);
      refresh();
      // The previous button may still be current while a new page is rendering.
      const thumb = thumbList.children[index]?.querySelector<HTMLElement>('.deck-thumbnail');
      if (!rail.hidden && thumb?.dataset.part === part) syncThumbnail(thumb);
      return true;
    } catch {
      if (target && handle && history.pages[index] === part) {
        if (destination === target.at) error();
        return false;
      }
      if (version === revision) {
        handle?.element.remove();
        handle?.dispose();
        handle = undefined;
        objects.clear();
        selection.clear();
        refresh();
        error();
      }
      return false;
    } finally {
      candidate?.element.remove();
      candidate?.dispose();
      if (version === revision && destination === undefined)
        picture.setAttribute('aria-busy', 'false');
    }
  }
  async function page(to: number) {
    if (to < 0 || to >= history.pages.length || disposed || drag) return false;
    if (busy) {
      if (destination !== undefined) {
        destination = to;
      }
      return false;
    }
    if (editor) commitText();
    busy = true;
    destination = to;
    picture.setAttribute('aria-busy', 'true');
    refresh();
    issue.textContent = '';
    try {
      // Finish the outgoing edit before switching the canvas and its thumbnail.
      await pendingDraw;
      while (!disposed) {
        const at: number = destination;
        const path = history.pages[at]!;
        let source: SlideState;
        try {
          source = await deck.load(path);
        } catch (cause) {
          if (destination !== at) continue;
          throw cause;
        }
        if (disposed) return false;
        if (destination !== at) continue;
        const rendered = await renderPage({ at, path, source });
        if (destination !== at) continue;
        if (!rendered) return false;
        if (show.active) void show.update();
        return true;
      }
      return false;
    } catch {
      error();
      return false;
    } finally {
      destination = undefined;
      picture.setAttribute('aria-busy', 'false');
      busy = false;
      if (!disposed) refresh();
    }
  }
  async function insertData(data: DataBlock) {
    const id = deck.nextId(part, history.state.get(part) ?? new Map());
    const w = Math.round(slideBox.w * 0.68),
      h = Math.round(slideBox.h * (data.kind === 'table' ? 0.4 : 0.68));
    const item: Shape = {
      id,
      data,
      name: dataName(data.kind),
      box: insertionBox(slideBox, w, h, all()),
      text: [],
      angle: 0,
      layer: nextLayer(),
    };
    selection = new Set([id]);
    apply([item]);
  }
  async function insertObject(insert: Preset) {
    if (!part || busy) return;
    const isText = insert === 'text';
    const id = deck.nextId(part, history.state.get(part) ?? new Map());
    const w = Math.round(slideBox.w * (isText ? 0.52 : 0.28)),
      h = Math.round(slideBox.h * (isText ? 0.18 : 0.3));
    const layer = nextLayer();
    const item: Shape = {
      id,
      insert,
      layer,
      angle: 0,
      name: (isText ? 'TextBox ' : 'Shape ') + id,
      text: [isText ? (cn ? '文本框' : 'Text box') : ''],
      box: insertionBox(slideBox, w, h, all()),
      format: {
        font: 'Arial',
        size: isText ? 22 : 16,
        align: isText ? 'l' : 'ctr',
        anchor: 'ctr',
        color: isText ? '243746' : 'FFFFFF',
        fill: isText ? 'none' : '3976C6',
        border: 'none',
        ...(insert === 'roundRect' ? { radius: 15 } : {}),
      },
    };
    selection = new Set([id]);
    history.apply(part, base, [item]);
    issue.textContent = '';
    busy = true;
    refresh();
    try {
      await draw();
    } finally {
      busy = false;
      refresh();
    }
    if (isText && !disposed && objects.has(id)) editText(undefined, true);
  }
  async function apply(items: Shape[], background?: string, remove?: ReadonlySet<string>) {
    if (remove) selection = new Set();
    if (history.apply(part, base, items, background, remove)) {
      issue.textContent = '';
      void draw();
    }
    refresh();
  }
  function step(forward: boolean) {
    const target = history.step(forward);
    if (!target) return;
    if (target !== part || history.pages[index] !== target)
      void page(history.pages.indexOf(target));
    else {
      issue.textContent = '';
      void draw();
      refresh();
    }
  }
  async function editText(point?: MouseEvent, selectPlaceholder = false) {
    const item = shapes()[0];
    if (item?.data && selection.size === 1) {
      dataInput(dialog, item.data.kind, (data) => apply([{ ...item, data }]), item.data);
      return;
    }
    if (!item?.text.length || editor || selection.size !== 1) return;
    const obj = objects.get(item.id);
    if (!obj) return;
    editor = inlineText(
      obj,
      item,
      () => {
        formatPanel.update();
        positionTools();
      },
      () => {
        issue.textContent = cn
          ? '文字格式片段过多，请减少分段后重试。'
          : 'Too many formatted runs. Reduce the number of segments.';
      },
      reportChanges,
      point,
      selectPlaceholder,
    );
    if (!editor) {
      issue.textContent = cn
        ? '此文字排版暂不支持原位编辑。'
        : 'This text layout cannot be edited in place.';
      return;
    }
    refresh();
  }
  function commitText(cancel = false) {
    if (!editor) return;
    const item = shapes()[0]!;
    const values = editor.finish(cancel);
    editor = undefined;
    if (cancel) refresh();
    else apply([{ ...item, ...values }]);
  }
  async function persist(mode: SlideSaveMode = 'save') {
    saveControl.close();
    closeTools();
    const exporting = mode === 'export';
    if ((!exporting && !history.dirty) || busy) return;
    if (mode === 'save' && saveControl.primary.disabled) {
      issue.textContent = saveControl.primary.title;
      return;
    }
    busy = true;
    refresh();
    issue.textContent = '';
    try {
      const status = await requestCopy(
        await deck.save(history.state, originals, history.pages),
        mode,
      );
      if (status.startsWith('saved:')) {
        if (mode === 'save-as') saveOriginal = false;
        copyName = status.slice(6);
        dialog.setAttribute('aria-label', copyName);
        history.markSaved();
      } else if (status === 'saved') {
        if (!exporting) history.markSaved();
      } else if (status === 'source-changed' || status === 'source-unavailable') {
        saveOriginal = false;
        copyName = '';
        issue.textContent =
          status === 'source-changed'
            ? cn
              ? '原文件已变化，未覆盖。请另存为副本。'
              : 'Original changed. Save your edits as a copy.'
            : cn
              ? '无法写入原文件，请另存为副本。'
              : 'Cannot write to the original. Save a copy.';
      } else if (status === 'changed')
        issue.textContent = cn
          ? '副本已变化，未覆盖。请从保存菜单另存为新文件。'
          : 'Copy changed externally. Choose Save as from the save menu.';
      else if (status === 'exists')
        issue.textContent = cn
          ? '文件已存在，请换一个文件名。'
          : 'File exists. Choose another name.';
      else if (status !== 'cancel') throw Error('save_failed');
    } catch (cause) {
      issue.textContent =
        cause instanceof Error && cause.message === 'pptx_referenced_slide'
          ? cn
            ? '其他页面仍引用已删除的幻灯片，请撤销删除后重试。'
            : 'A deleted slide is still referenced. Undo the deletion and retry.'
          : cn
            ? '保存失败，请检查内容和位置后重试。'
            : 'Save failed. Check the content and destination and retry.';
    } finally {
      busy = false;
      refresh();
    }
  }
  function point(event: PointerEvent) {
    const rect = pageBox.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.x) * original.width * emu) / rect.width,
      y: ((event.clientY - rect.y) * original.height * emu) / rect.height,
    };
  }
  let rotationClick: string | undefined;
  const selectable = () => all().filter((s) => s.box && objects.has(s.id));
  function coversPage(item: Shape) {
    const box = item.box;
    return (
      !!box &&
      !item.angle &&
      !item.text.some(Boolean) &&
      !item.data &&
      box.x <= emu &&
      box.y <= emu &&
      box.x + box.w >= slideBox.w - emu &&
      box.y + box.h >= slideBox.h - emu
    );
  }
  scroll.onpointerdown = (e) => {
    rotationClick = undefined;
    if (show.active) return;
    if (
      !e.isTrusted ||
      busy ||
      drag ||
      e.button !== 0 ||
      !e.isPrimary ||
      context.contains(e.target as Node)
    )
      return;
    const target = e.target as HTMLElement;
    if (target === scroll) {
      const viewport = scroll.getBoundingClientRect();
      if (
        e.clientX - viewport.x >= scroll.clientWidth ||
        e.clientY - viewport.y >= scroll.clientHeight
      )
        return;
    }
    if (target.closest('.deck-pins')) return;
    if (editor?.obj.contains(target)) {
      if (!target.closest('[data-deck-run]')) {
        e.preventDefault();
        editor.locate(e.clientX, e.clientY);
      }
      return;
    }
    const grip = target.dataset.grip;
    let id = target.closest<HTMLElement>('[data-object]')?.dataset.object;
    if (e.altKey && !grip && id) {
      const hits = [
        ...new Set(
          document
            .elementsFromPoint(e.clientX, e.clientY)
            .map((el) => el.closest<HTMLElement>('.deck-picture [data-object]')?.dataset.object)
            .filter(Boolean),
        ),
      ];
      const current = hits.findIndex((key) => key && selection.has(key));
      if (hits.length) id = hits[(current + 1) % hits.length];
    }
    commitText();
    e.preventDefault();
    dialog.focus({ preventScroll: true });
    if (!grip) {
      const item = id ? (history.state.get(part)?.get(id) ?? base.get(id)) : undefined;
      if (id && !item) return;
      const background = item && !selection.has(item.id) && !e.altKey && coversPage(item);
      if (!id || background) {
        const start = point(e);
        const keep =
          e.ctrlKey || e.metaKey || e.shiftKey
            ? new Set(movable().map((s) => s.id))
            : new Set<string>();
        drag = {
          pointer: e.pointerId,
          startX: start.x,
          startY: start.y,
          items: selectable().filter((s) => !coversPage(s)),
          handle: '',
          next: [],
          moved: false,
          marquee: { original: selection, keep, background: id },
        };
        pageBox.setPointerCapture(e.pointerId);
        return;
      }
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        if (selection.has(id)) {
          selection.delete(id);
          refresh();
          return;
        }
        if (
          !(history.state.get(part)?.get(id) ?? base.get(id))?.box ||
          movable().length !== selection.size
        )
          selection.clear();
        selection.add(id);
      } else if (!selection.has(id)) selection = new Set([id]);
    }
    if (!grip) refresh();
    const items = movable();
    if (!items.length) return;
    const start = point(e);
    drag = {
      pointer: e.pointerId,
      single: !grip && !e.shiftKey && !e.ctrlKey && !e.metaKey ? id : undefined,
      startX: start.x,
      startY: start.y,
      items,
      handle: grip ?? '',
      next: items,
      moved: false,
    };
    pageBox.setPointerCapture(e.pointerId);
  };
  function move(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.pointer) return;
    const loc = point(e);
    const dx = loc.x - drag.startX,
      dy = loc.y - drag.startY;
    if (!drag.moved && (Math.hypot(dx, dy) * scale) / emu < (drag.marquee ? 0.5 : 2)) return;
    drag.moved = true;
    if (drag.marquee) {
      const rect = {
        x: Math.min(drag.startX, loc.x),
        y: Math.min(drag.startY, loc.y),
        w: Math.abs(dx),
        h: Math.abs(dy),
      };
      const hits = intersectingShapes(drag.items, rect, (emu * 0.5) / scale);
      const next = new Set([...drag.marquee.keep, ...hits.map((s) => s.id)]);
      if (
        marqueeBox.hidden ||
        next.size !== selection.size ||
        hits.some((s) => !selection.has(s.id))
      ) {
        selection = next;
        context.hidden = true;
        overlay.replaceChildren();
        for (const item of movable())
          place(element(overlay, 'div', 'deck-outline'), rotatedBounds(item));
      }
      // Keep the drag rectangle out of the scrollable slide, including at zoom > 100%.
      const area = workspace.getBoundingClientRect(),
        page = pageBox.getBoundingClientRect();
      marqueeBox.hidden = false;
      place(marqueeBox, {
        ...rect,
        x: rect.x + ((page.x - area.x) * emu) / scale,
        y: rect.y + ((page.y - area.y) * emu) / scale,
      });
      return;
    }
    let guides: { x?: number; y?: number } = {};
    const first = drag.items[0]!;
    if (drag.handle === 'rotate')
      drag.next = [
        rotateAt(
          first,
          { x: drag.startX, y: drag.startY },
          loc,
          e.shiftKey,
          drag.next[0]?.angle,
          e.altKey,
        ),
      ];
    else if (drag.handle && drag.items.length === 1 && first.angle)
      drag.next = [resizeRotated(first, drag.handle, dx, dy, e.shiftKey)];
    else {
      drag.next = transform(drag.items, drag.handle, dx, dy, e.shiftKey);
      if (!drag.handle && !e.altKey) {
        const targets = [
          slideBox,
          ...all()
            .filter((s) => s.box && !selection.has(s.id))
            .map(rotatedBounds),
        ];
        const result = snap(drag.next, targets, (4 * emu) / scale);
        drag.next = result.items;
        guides = result.guides;
      }
    }
    drag.next.forEach((item, i) => {
      const old = drag!.items[i]!.box!,
        b = item.box!;
      const el = objects.get(item.id);
      if (!el) return;
      el.style.translate = `${(b.x - old.x) / emu}px ${(b.y - old.y) / emu}px`;
      el.style.transformOrigin = item.angle || old === b ? '50% 50%' : '0 0';
      el.style.rotate = (item.angle ?? 0) - (drag!.items[i]!.angle ?? 0) + 'deg';
      el.style.scale = `${b.w / old.w} ${b.h / old.h}`;
    });
    outline(drag.next);
    for (const axis of ['x', 'y'] as const)
      if (guides[axis] !== undefined) {
        const line = element(overlay, 'div', 'deck-guide guide-' + axis);
        line.style[axis === 'x' ? 'left' : 'top'] = (guides[axis]! / emu) * scale + 'px';
      }
  }
  pageBox.onpointermove = move;
  function end(e?: PointerEvent, cancel = false) {
    if (e && panelDrag?.pointer === e.pointerId) {
      finishPanelDrag(e);
      return;
    }
    if (e && dragPage?.pointer === e.pointerId) {
      const { from } = dragPage;
      dragPage = undefined;
      clearDrop();
      const dest = pageUnderPointer(e);
      if (!cancel && dest && Number(dest.dataset.page) !== from && !busy) {
        commitText();
        void changePage('move', Number(dest.dataset.page), from);
      }
      return;
    }
    if (!drag || (e && e.pointerId !== drag.pointer)) return;
    // Chromium may coalesce the last movement before pointer release.
    if (e && !cancel) move(e);
    const completed = drag;
    drag = undefined;
    if (!cancel && !completed.moved && completed.handle === 'rotate')
      rotationClick = completed.items[0]?.id;
    if (pageBox.hasPointerCapture(completed.pointer))
      pageBox.releasePointerCapture(completed.pointer);
    if (completed.marquee) {
      marqueeBox.hidden = true;
      const { original, keep, background } = completed.marquee;
      if (cancel) selection = original;
      else if (!completed.moved) {
        selection = keep;
        if (background) selection.add(background);
      }
      refresh();
      return;
    }
    if (!cancel && !completed.moved && completed.single) {
      selection = new Set([completed.single]);
      refresh();
    }
    if (completed.moved) {
      if (cancel) {
        void draw();
        refresh();
      } else apply(completed.next);
    }
  }
  pageBox.onpointercancel = (e) => end(e, true);
  pageBox.onlostpointercapture = (e) => end(e, true);
  pageBox.ondblclick = (e) => {
    if ((e.target as Element).closest('.deck-pins')) return;
    if (show.active) return;
    if (!e.isTrusted || busy || editor || context.contains(e.target as Node)) return;
    // Pointer capture retargets the double-click to the page, not the grip.
    if (rotationClick && selection.size === 1 && selection.has(rotationClick)) {
      e.preventDefault();
      const item = shapes()[0]!;
      const angle = base.get(rotationClick)?.angle ?? 0;
      rotationClick = undefined;
      if ((item.angle ?? 0) !== angle) void apply([{ ...item, angle }]);
      return;
    }
    if (selection.size === 1) {
      e.preventDefault();
      editText(e);
    }
  };
  async function present(value: boolean, first = false) {
    if (!value) {
      show.stop();
      return;
    }
    if (show.active || busy || drag || dialog.querySelector('dialog[open]')) return;
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    commitText();
    formatPanel.closeMenu();
    await show.start(first);
  }
  scroll.addEventListener('click', (e) => {
    if (e.isTrusted && show.active) show.key('ArrowRight');
  });
  function duplicate(code: string) {
    try {
      if (code !== 'KeyV' && !selection.size) return;
      const copied =
        code === 'KeyV'
          ? clipboard
          : {
              items: deck.copyShapes(part, shapes(), parts.slideRels.get(slideRels(part))),
              source: part,
              steps: new Map<string, number>(),
            };
      if (!copied) return;
      if (code === 'KeyC') {
        clipboard = copied;
        collect();
        issue.textContent = '';
        return;
      }
      const step = copied.steps.get(part) ?? (copied.source === part ? 1 : 0);
      const ids = deck.nextIds(part, history.state.get(part) ?? new Map(), copied.items.length);
      const items = pasteShapes(copied.items, slideBox, ids, nextLayer(), step * 12 * emu);
      const trial = new EditHistory();
      trial.state = history.state;
      trial.apply(part, base, items);
      deck.xml(part, trial.state.get(part)!);
      copied.steps.set(part, step + 1);
      selection = new Set(ids);
      void apply(items);
    } catch {
      if (code === 'KeyC') clipboard = undefined;
      issue.textContent = cn
        ? '无法复制所选对象，请缩小选区后重试。'
        : 'Cannot copy these objects. Try a smaller selection.';
    }
  }
  function key(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (saveControl.key(e)) return;
    if (
      e.target instanceof Element &&
      e.target.closest('.deck-pins') &&
      (e.key === 'Enter' || e.key === ' ')
    )
      return;
    if (panelDrag) {
      if (e.key === 'Escape') {
        e.preventDefault();
        finishPanelDrag();
      }
      return;
    }
    if (show.active) {
      e.preventDefault();
      if (!busy || destination !== undefined || e.key === 'Escape') show.key(e.key);
      return;
    }
    if (show.starting && e.key === 'Escape') {
      e.preventDefault();
      show.stop();
      return;
    }
    if (destination !== undefined && (e.key === 'PageDown' || e.key === 'PageUp')) {
      e.preventDefault();
      void page(destination + (e.key === 'PageDown' ? 1 : -1));
      return;
    }
    if (busy) {
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') e.preventDefault();
      return;
    }
    if (e.key === 'F5' || (e.ctrlKey && e.altKey && e.key === 'Enter')) {
      e.preventDefault();
      if (!e.repeat && (e.key === 'F5' || !e.shiftKey))
        void present(true, e.key === 'F5' && !e.shiftKey);
      return;
    }
    if (e.key === 'Escape' && formatPanel.closeMenu()) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && overflow.getAttribute('aria-expanded') === 'true') {
      e.preventDefault();
      expandTools(false);
      overflow.focus();
      return;
    }
    if (drag) {
      if (e.key === 'Escape') end(undefined, true);
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.code === 'KeyS') {
      e.preventDefault();
      if (e.repeat) return;
      if (e.target instanceof HTMLInputElement) e.target.blur();
      commitText();
      void persist();
      return;
    }
    if (editor) {
      if (e.target instanceof HTMLInputElement && panel.contains(e.target)) {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.target.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          commitText(true);
        }
        return;
      }
      if (ctrl && e.code === 'KeyB' && editor.style()) {
        e.preventDefault();
        editor.format({ bold: !editor.style()?.bold });
        return;
      }
      if (editor.key(e)) return;
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault();
        commitText(e.key === 'Escape');
      }
      return;
    }
    if (e.target instanceof HTMLInputElement) {
      if (e.key === 'Enter') e.target.blur();
      return;
    }
    if (ctrl && !e.altKey && !e.shiftKey && !dragPage) {
      if (['KeyC', 'KeyV', 'KeyD'].includes(e.code)) {
        e.preventDefault();
        if (!e.repeat) duplicate(e.code);
        return;
      }
      if (e.code === 'KeyA') {
        e.preventDefault();
        selection = new Set(selectable().map((item) => item.id));
        refresh();
        return;
      }
      const style =
        e.code === 'KeyB'
          ? 'bold'
          : e.code === 'KeyI'
            ? 'italic'
            : e.code === 'KeyU'
              ? 'underline'
              : undefined;
      if (style && selection.size) {
        e.preventDefault();
        if (!e.repeat) formatPanel.toggleTextStyle(style);
        return;
      }
    }
    if (ctrl && e.shiftKey && e.code === 'KeyX') {
      e.preventDefault();
      if (!e.repeat) requestEdit();
      return;
    }
    if (
      (e.key === 'Delete' || e.key === 'Backspace') &&
      !ctrl &&
      !e.altKey &&
      !e.shiftKey &&
      selection.size &&
      !dragPage
    ) {
      e.preventDefault();
      if (e.repeat) return;
      if (deck.referenced(part, selection)) {
        issue.textContent = cn
          ? '其他内容仍引用所选对象，暂时无法删除。'
          : 'Other slide content still references this selection.';
        return;
      }
      const removed = selection;
      apply([], undefined, removed);
      return;
    }
    if (ctrl && (e.code === 'KeyZ' || e.code === 'KeyY')) {
      e.preventDefault();
      step(e.shiftKey || e.code === 'KeyY');
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (selection.size) {
        selection.clear();
        refresh();
      } else if (!copyName && !history.dirty) dialog.close();
      return;
    }
    if (e.key === 'F2' || (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement))) {
      e.preventDefault();
      editText();
      return;
    }
    if (e.key === 'PageDown' || e.key === 'PageUp') {
      e.preventDefault();
      void page(index + (e.key === 'PageDown' ? 1 : -1));
      return;
    }
    if (e.key.startsWith('Arrow') && movable().length) {
      e.preventDefault();
      const amount = emu * (e.shiftKey ? 10 : 1);
      apply(
        transform(
          movable(),
          '',
          e.key === 'ArrowLeft' ? -amount : e.key === 'ArrowRight' ? amount : 0,
          e.key === 'ArrowUp' ? -amount : e.key === 'ArrowDown' ? amount : 0,
        ),
      );
    }
  }
  return {
    page,
    key,
    present,
    selectInline(id: string) {
      if (!base.has(id)) return false;
      selection = new Set([id]);
      refresh();
      return true;
    },
    get selectionCount() {
      return selection.size;
    },
    endInline() {
      if (inlineTarget === undefined) return;
      inlineTarget = undefined;
      if (!disposed) updateInlineLabel();
    },
    inlineSnapshot(mode?: ReferenceMode) {
      if (disposed || busy || drag || editor || show.active || dialog.querySelector('dialog[open]'))
        return;
      const selected = selection.size ? shapes() : all();
      const context = describeItems(selected);
      // A hot-updated frame may still have the previous Main reader. Its strict
      // selection schema has no document or chart options.
      if (!mode) {
        for (const item of context.items) delete item.options;
        return { token: JSON.stringify([revision, targetKey()]), context };
      }
      return {
        token: JSON.stringify([revision, targetKey()]),
        context: profile.context(
          context,
          mode,
          index,
          selection.size ? all() : selected,
          history.state.get(part)?.background ?? base.background,
        ),
      };
    },
    applyInline(token: string, changes: InlineChanges) {
      if (
        disposed ||
        busy ||
        drag ||
        editor ||
        show.active ||
        token !== JSON.stringify([revision, targetKey()])
      )
        return false;
      const items = patchItems(selection.size ? shapes() : all(), slideBox, changes);
      const trial = new EditHistory();
      trial.state = history.state;
      if (!trial.apply(part, base, items)) return false;
      const edits = trial.state.get(part);
      if (edits) deck.xml(part, edits);
      if (!history.apply(part, base, items)) return false;
      inlineTarget = targetKey();
      issue.textContent = '';
      void draw();
      refresh();
      return true;
    },
    audienceKey: show.key,
    showFailed: show.failed,
    get canRefresh() {
      return (
        !disposed &&
        !busy &&
        !drag &&
        !panelDrag &&
        !editor &&
        !show.active &&
        !history.dirty &&
        !copyName &&
        !selection.size
      );
    },
    get presenting() {
      return show.active;
    },
    get originalPage() {
      return originals.indexOf(part) + 1;
    },
    get selectedId() {
      return selection.size === 1 ? Array.from(selection)[0] : undefined;
    },
    get anchor() {
      return (overlay.querySelector('.deck-outline') ?? pageBox).getBoundingClientRect();
    },
    get current() {
      return index + 1;
    },
    get count() {
      return history.pages.length;
    },
    get zoom() {
      return zoom >= 0.5 && zoom <= 2 ? zoom : ('fit' as const);
    },
    resize(value: number | 'fit') {
      if ((!busy || destination !== undefined) && !show.active) resize(value === 'fit' ? 0 : value);
    },
    async saveAs() {
      if (busy || drag || dialog.querySelector('dialog[open]'))
        throw Error('preview_control_invalid');
      if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
      commitText();
      await persist('export');
      return true;
    },
    wheel(e: WheelEvent) {
      if (panelDrag) return;
      if (!show.active && (!busy || destination !== undefined) && !drag && !editor)
        resize(scale * Math.exp(-e.deltaY / 500));
    },
    end,
    dispose() {
      saveControl.dispose();
      profile.dispose();
      dialog.removeEventListener('pointerdown', dismissTools);
      window.removeEventListener('blur', closeTools);
      compactTools.removeEventListener('change', closeTools);
      narrowSave.removeEventListener('change', placeSave);
      show.stop();
      disposed = true;
      editor?.finish(true);
      formatPanel.dispose();
      observer.disconnect();
      panelObserver.disconnect();
      visibleThumbs.disconnect();
      railObserver.disconnect();
      disposePictures();
      handle?.dispose();
    },
  };
}

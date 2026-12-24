import { previewZipDirectory } from '@kite-ai/trajectory';
import JSZip from 'jszip';
import { assertOfficeArchive } from './office-preview-source';
import { captureTemplate, insertTemplate, type ShapeTemplate } from './pptx-clipboard';
import { commentReader, saveComments } from './pptx-comments';
import { type DataBlock, readData, writeData } from './pptx-data';
import {
  applyFormat,
  type Format,
  formatRun,
  insertShape,
  type Preset,
  pageColor,
  readFormat,
  setPageColor,
} from './pptx-format';
import { addPicture, blankSlide, newRelations, saveStructure, slideRels } from './pptx-parts';
import type { SlidePin } from './pptx-pins';

const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const reject = (): never => {
  throw Error('pptx_edit_unsupported');
};

function child(parent: Element, ns: string, name: string) {
  const matches = Array.from(parent.children).filter(
    (el) => el.namespaceURI === ns && el.localName === name,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function formatTarget(node: Element, data?: DataBlock) {
  if (!data || data.kind === 'table') return node;
  // Kite charts draw the background rectangle before the data marks.
  return node.getElementsByTagNameNS(p, 'sp')[0] ?? node;
}
function parse(bytes: Uint8Array) {
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/<!DOCTYPE|<\?xml[^>]*encoding\s*=\s*["'](?!utf-8["'])/i.test(xml)) reject();
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) reject();
  return doc;
}

export type Box = { x: number; y: number; w: number; h: number };
export type TextStyle = Pick<
  Format,
  'font' | 'size' | 'bold' | 'italic' | 'strike' | 'underline' | 'color' | 'opacity'
>;
export type RichRun = { source: number; style: TextStyle };
export type Shape = {
  hidden?: boolean;
  template?: ShapeTemplate;
  id: string;
  text: string[];
  rich?: RichRun[];
  box?: Box;
  angle?: number;
  layer?: number;
  image?: string;
  name?: string;
  insert?: Preset;
  geometry?: string;
  sourceFormat?: Format;
  format?: Format;
  complexEffects?: boolean;
  picture?: boolean;
  data?: DataBlock;
};
export type SlideState = Map<string, Shape> & {
  pins?: readonly SlidePin[];
  background?: string;
  removed?: ReadonlySet<string>;
};
export type DeckState = Map<string, SlideState>;
export const emu = 9525;
export function validBox(box: Box) {
  return (
    box.w >= emu &&
    box.h >= emu &&
    Object.values(box).every((n) => Number.isSafeInteger(n) && Math.abs(n) <= 1e9)
  );
}
export function sameShape(a: Shape, b: Shape) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function editable(doc: Document) {
  const ids = new Set<string>();
  const duplicates = new Set<string>();
  for (const el of doc.getElementsByTagNameNS(p, 'cNvPr')) {
    const id = el.getAttribute('id') ?? '';
    if (ids.has(id)) duplicates.add(id);
    ids.add(id);
  }
  const items = new Map<
    string,
    { shape: Shape; node: Element; runs: Element[]; offset?: Element; extent?: Element }
  >();
  for (const el of doc.getElementsByTagNameNS(p, 'cNvPr')) {
    const id = el.getAttribute('id') ?? '';
    const node = el.parentElement?.parentElement;
    if (
      !/^\d+$/.test(id) ||
      duplicates.has(id) ||
      !node ||
      node.namespaceURI !== p ||
      !['sp', 'pic', 'grpSp', 'graphicFrame'].includes(node.localName) ||
      node.parentElement?.localName !== 'spTree' ||
      node.parentElement.parentElement?.localName !== 'cSld'
    )
      continue;
    const data = readData(node);
    if (!data && (node.localName === 'grpSp' || node.localName === 'graphicFrame')) continue;
    const body = child(node, p, 'txBody');
    const runs = Array.from(body?.getElementsByTagNameNS(a, 't') ?? []);
    if (
      runs.length > 100 ||
      runs.some(
        (t) =>
          t.parentElement?.localName !== 'r' ||
          t.children.length ||
          /[\r\n]/.test(t.textContent ?? ''),
      )
    )
      continue;
    const props = child(node, p, data ? 'grpSpPr' : 'spPr');
    const transform =
      data?.kind === 'table' ? child(node, p, 'xfrm') : props && child(props, a, 'xfrm');
    const offset = transform && child(transform, a, 'off');
    const extent = transform && child(transform, a, 'ext');
    const shape: Shape = {
      id,
      hidden: ['true', '1'].includes(el.getAttribute('hidden') ?? ''),
      data,
      sourceFormat: readFormat(formatTarget(node, data)),
      picture: node.localName === 'pic',
      geometry: props
        ? (child(props, a, 'prstGeom')?.getAttribute('prst') ?? undefined)
        : undefined,
      complexEffects: !!(props && child(props, a, 'effectDag')),
      layer: items.size,
      name: el.getAttribute('name') ?? '',
      angle: Number(transform?.getAttribute('rot') ?? 0) / 60000,
      text: runs.map((t) => t.textContent ?? ''),
    };
    if (offset && extent && Number.isFinite(shape.angle)) {
      const box = {
        x: Number(offset.getAttribute('x') ?? NaN),
        y: Number(offset.getAttribute('y') ?? NaN),
        w: Number(extent.getAttribute('cx')),
        h: Number(extent.getAttribute('cy')),
      };
      if (validBox(box)) shape.box = box;
    }
    if (shape.box || runs.length) items.set(id, { shape, node, runs, offset, extent });
  }
  return items;
}

// Background indexing uses the existing uncompressed slide, without opening
// relationships, speaker notes, comments, media or the editor's working copy.
export function referenceSlide(xml: string) {
  if (!xml || xml.length > 256 * 1024 || /<!DOCTYPE/i.test(xml)) return;
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror') || doc.documentElement.getAttribute('show') === '0') return;
  const shapes: SlideState = new Map();
  shapes.background = pageColor(doc);
  for (const [id, { shape }] of editable(doc)) shapes.set(id, shape);
  return shapes;
}

// Always derive a page from the immutable source, including after save/undo/branch.
export async function openDeck(bytes: ArrayBuffer) {
  if (bytes.byteLength > 32 * 1024 * 1024) reject();
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  if (Object.keys(zip.files).length !== previewZipDirectory(new Uint8Array(bytes))?.count) reject();
  if (
    Object.values(zip.files).some(
      (file) =>
        (!file.dir && file.unsafeOriginalName !== file.name) ||
        /(^|\/)(_xmlsignatures|vbaProject\.bin)(\/|$)/i.test(file.name),
    )
  )
    reject();
  const types = await zip.file('[Content_Types].xml')?.async('string');
  if (!types || /digital-signature|macroEnabled|vbaProject/i.test(types)) reject();

  const added = new Map<string, string>();
  const pictures = new Map<string, Uint8Array>();
  let serial = 0;
  async function blank(after: string) {
    let part: string;
    do {
      part = 'ppt/slides/slide' + ++serial + '.xml';
    } while (zip.file(part) || added.has(part));
    added.set(
      part,
      newRelations(added.get(after) ?? (await zip.file(slideRels(after))?.async('string'))),
    );
    return part;
  }
  const sources = new Map<string, Uint8Array>();
  const originals: DeckState = new Map();
  const loadComments = commentReader(zip);
  function referenced(part: string, ids: ReadonlySet<string>) {
    const doc = parse(sources.get(part)!);
    return Array.from(doc.querySelectorAll('[spid]')).some((el) =>
      ids.has(el.getAttribute('spid')!),
    );
  }
  async function load(part: string) {
    const existing = originals.get(part);
    if (existing) return existing;
    if (!/^ppt\/slides\/slide\d+\.xml$/.test(part)) return reject();
    const source = added.has(part)
      ? new TextEncoder().encode(blankSlide)
      : await zip.file(part)?.async('uint8array');
    if (!source || source.length > 8 * 1024 * 1024) return reject();
    const shapes: SlideState = new Map();
    const doc = parse(source);
    shapes.background = pageColor(doc);
    shapes.pins = await loadComments(part, doc);
    for (const [id, item] of editable(doc)) shapes.set(id, item.shape);
    sources.set(part, source);
    originals.set(part, shapes);
    return shapes;
  }
  function xml(part: string, changes: SlideState) {
    const doc = parse(sources.get(part)!);
    if (changes.background) setPageColor(doc, changes.background);
    const used = new Set([
      ...changes.keys(),
      ...Array.from(doc.getElementsByTagNameNS(p, 'cNvPr'), (el) => el.getAttribute('id')),
    ]);
    let last = 2147483647;
    const allocate = () => {
      while (used.has(String(last))) last--;
      return last--;
    };
    for (const s of changes.values()) {
      if (s.template)
        insertTemplate(
          doc,
          parse(new TextEncoder().encode(s.template.xml)).documentElement,
          s.id,
          allocate,
        );
    }
    const existing = Array.from(changes.values()).some((s) => s.data) ? editable(doc) : undefined;
    for (const s of changes.values()) {
      if (s.data) {
        const old = existing?.get(s.id);
        if (
          !old ||
          JSON.stringify(old.shape.data) !== JSON.stringify(s.data) ||
          (s.data.kind === 'table' &&
            (s.box?.w !== old.shape.box?.w || s.box?.h !== old.shape.box?.h))
        )
          writeData(doc, s, allocate, old?.node);
      } else if (s.image) addPicture(doc, s);
      else if (s.insert) insertShape(doc, s);
    }
    const nodes = editable(doc);
    if (changes.removed?.size) {
      for (const id of changes.removed) {
        const item = nodes.get(id);
        if (!item) return reject();
        item.node.remove();
        nodes.delete(id);
      }
      // Detach the affected connector ends, keeping their existing geometry.
      for (const name of ['stCxn', 'endCxn']) {
        for (const end of Array.from(doc.getElementsByTagNameNS(a, name))) {
          if (changes.removed.has(end.getAttribute('id') ?? '')) end.remove();
        }
      }
    }
    const order = Array.from(nodes.entries()).map(([id, item]) => ({
      node: item.node,
      layer: changes.get(id)?.layer ?? item.shape.layer!,
    }));
    if (order.some((item, i) => i > 0 && item.layer < order[i - 1]!.layer)) {
      const slots = order.map(({ node }) => {
        if (node.parentElement?.localName !== 'spTree') throw Error('pptx_layer');
        const slot = doc.createComment('slot');
        node.replaceWith(slot);
        return slot;
      });
      order
        .sort((x, y) => x.layer - y.layer)
        .forEach(({ node }, i) => {
          slots[i]!.replaceWith(node!);
        });
    }
    for (const [id, next] of changes) {
      const item = nodes.get(id);
      if (
        !item ||
        next.id !== id ||
        next.text.length > 100 ||
        (next.rich
          ? next.rich.length !== next.text.length
          : next.text.length !== item.runs.length) ||
        !!next.box !== !!item.shape.box
      )
        return reject();
      const b = next.box;
      if (next.format) applyFormat(formatTarget(item.node, next.data), next.format);
      // Clone the original styled run before patching any fragment. This keeps
      // inherited run properties, hyperlinks and paragraph boundaries intact.
      let source = -1,
        tail: Element | undefined,
        template: Element | undefined;
      for (const [i, value] of next.text.entries()) {
        const segment = next.rich?.[i];
        const at = segment?.source ?? i;
        const text = item.runs[at];
        if (!text || at < source || at > source + 1) return reject();
        if (at !== source) {
          source = at;
          tail = text.parentElement!;
          template =
            next.rich?.[i + 1]?.source === at ? (tail.cloneNode(true) as Element) : undefined;
        } else {
          const copy = template!.cloneNode(true) as Element;
          tail!.after(copy);
          tail = copy;
        }
        if (value !== item.shape.text[at] || template) {
          if (value.length > 32767 || /[\p{Cc}\p{Cs}\uFFFE\uFFFF]/u.test(value)) return reject();
          child(tail!, a, 't')!.textContent = value;
        }
        if (segment && Object.keys(segment.style).length) formatRun(tail!, segment.style);
      }
      if (source !== item.runs.length - 1) return reject();
      if (b) {
        if (!validBox(b)) reject();
        if (next.angle !== item.shape.angle) {
          if (!Number.isFinite(next.angle)) reject();
          item.offset!.parentElement!.setAttribute('rot', String(Math.round(next.angle! * 60000)));
        }
        item.offset!.setAttribute('x', String(b.x));
        item.offset!.setAttribute('y', String(b.y));
        item.extent!.setAttribute('cx', String(b.w));
        item.extent!.setAttribute('cy', String(b.h));
      }
    }
    const result = new XMLSerializer().serializeToString(doc);
    const encoded = new TextEncoder().encode(result);
    if (encoded.length > 8 * 1024 * 1024) reject();
    parse(encoded);
    return result;
  }
  const legacySlides = new Map<string, SlidePin[]>();
  async function save(changes: DeckState, original: string[], order: string[]) {
    // Older Kite decks stored pins only in the slide extension. Migrate even
    // unvisited slides when exporting a copy, without rendering their shapes.
    const legacy = new Map<string, SlidePin[]>();
    for (const part of order) {
      if (changes.has(part) || added.has(part)) continue;
      let pins = legacySlides.get(part);
      if (!pins) {
        const loaded = originals.get(part)?.pins;
        if (loaded) pins = [...loaded];
        else {
          const source = await zip.file(part)?.async('string');
          pins = source?.includes('urn:kite:slide-comments:1')
            ? await loadComments(part, parse(new TextEncoder().encode(source)))
            : [];
        }
        legacySlides.set(part, pins);
      }
      if (pins.some((pin) => !pin.source)) legacy.set(part, pins);
    }
    if (!changes.size && !legacy.size && original.join() === order.join()) return bytes;
    const copy = await JSZip.loadAsync(bytes);
    await saveStructure(copy, original, order, added, pictures, changes);
    for (const [part, pins] of legacy) await saveComments(copy, part, pins, pins);
    for (const [part, items] of changes) {
      if (!order.includes(part)) continue;
      copy.file(part, xml(part, items), { createFolders: false });
      const originalPins = originals.get(part)?.pins ?? [];
      if (items.pins || originalPins.some((pin) => !pin.source))
        await saveComments(copy, part, items.pins ?? originalPins, originalPins);
    }
    const result = await copy.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
    if (result.byteLength > 32 * 1024 * 1024) reject();
    await assertOfficeArchive(result);
    return result;
  }
  function copyShapes(part: string, items: Shape[], links?: string) {
    const nodes = editable(parse(sources.get(part)!));
    const relations = links ? parse(new TextEncoder().encode(links)) : undefined;
    return structuredClone(items)
      .sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0))
      .map((item) => {
        const source = nodes.get(item.id);
        if (source) item.template = captureTemplate(source.node, relations);
        return item;
      });
  }
  function nextIds(part: string, items: SlideState, count: number) {
    const used = new Set(
      Array.from(parse(sources.get(part)!).getElementsByTagNameNS(p, 'cNvPr'), (el) =>
        el.getAttribute('id'),
      ),
    );
    let id = 2;
    return Array.from({ length: count }, () => {
      while (used.has(String(id)) || items.has(String(id))) id++;
      return String(id++);
    });
  }
  const nextId = (part: string, items: SlideState) => nextIds(part, items, 1)[0]!;
  return {
    loaded: (part: string) => originals.get(part),
    load,
    xml,
    save,
    added,
    pictures,
    blank,
    nextId,
    nextIds,
    copyShapes,
    referenced,
  };
}

export class EditHistory {
  state: DeckState = new Map();
  pages: string[];
  private savedPages: string[];
  constructor(pages: string[] = []) {
    this.pages = this.savedPages = pages;
  }
  private saved = this.state;
  private past: { part: string; state: DeckState; pages: string[]; other?: string }[] = [];
  private future: typeof this.past = [];
  // Retain only reachable image data. An insertion invalidates redo and may
  // shorten the oldest undo history to keep the existing 24 MiB budget.
  retainPictures(pictures: Map<string, Uint8Array>, clipboard: Shape[], incoming = 0): void {
    let size = incoming;
    const keep = new Set<string>();
    const visited = new Set<SlideState>();
    const mark = (item: Shape) => {
      if (!item.image || keep.has(item.image)) return;
      keep.add(item.image);
      size += pictures.get(item.image)?.length ?? 0;
    };
    const visit = ({ state, pages }: { state: DeckState; pages: string[] }) => {
      for (const [path, items] of state) {
        if (visited.has(items) || !pages.includes(path)) continue;
        visited.add(items);
        for (const item of items.values()) mark(item);
      }
    };
    clipboard.forEach(mark);
    visit(this);
    const limit = 24 * 1024 * 1024;
    if (incoming && size > limit) throw Error('budget');
    if (!incoming) this.future.forEach(visit);
    for (let i = this.past.length - 1; i >= 0; i--) {
      visit(this.past[i]!);
      if (incoming && size > limit) {
        this.past.splice(0, i + 1);
        this.retainPictures(pictures, clipboard, incoming);
        return;
      }
    }
    for (const id of pictures.keys()) if (!keep.has(id)) pictures.delete(id);
  }
  get dirty() {
    return (
      this.pages.join() !== this.savedPages.join() ||
      (this.state !== this.saved && (this.state.size > 0 || this.saved.size > 0))
    );
  }
  get canUndo() {
    return !!this.past.length;
  }
  get canRedo() {
    return !!this.future.length;
  }
  markSaved() {
    this.saved = this.state;
    this.savedPages = this.pages;
  }
  apply(
    part: string,
    original: SlideState,
    items: Shape[],
    background?: string,
    remove?: ReadonlySet<string>,
    pins?: readonly SlidePin[],
  ) {
    const previous = this.state.get(part);
    const changes: SlideState = new Map(previous);
    changes.background =
      background === undefined
        ? previous?.background
        : background === original.background
          ? undefined
          : background;
    changes.pins =
      pins === undefined
        ? previous?.pins
        : JSON.stringify(pins) === JSON.stringify(original.pins ?? [])
          ? undefined
          : pins;
    let changed = changes.background !== previous?.background || changes.pins !== previous?.pins;
    changes.removed = previous?.removed;
    if (remove?.size) {
      const removed = new Set(previous?.removed);
      for (const id of remove) {
        if (changes.delete(id)) changed = true;
        if (original.has(id) && !removed.has(id)) {
          removed.add(id);
          changed = true;
        }
      }
      changes.removed = removed;
    }
    for (const next of items) {
      const base = original.get(next.id)!;
      if ((base || changes.has(next.id)) && sameShape(changes.get(next.id) ?? base, next)) continue;
      changed = true;
      if (base && sameShape(next, base)) changes.delete(next.id);
      else changes.set(next.id, next);
    }
    if (!changed) return false;
    this.past.push({ part, state: this.state, pages: this.pages });
    if (this.past.length > 150) this.past.shift();
    this.future = [];
    this.state = new Map(this.state);
    if (changes.size || changes.background || changes.removed?.size || changes.pins)
      this.state.set(part, changes);
    else this.state.delete(part);
    return true;
  }
  reorder(pages: string[], before: string, after: string) {
    if (!pages.length || pages.join() === this.pages.join()) return;
    this.past.push({ part: before, other: after, state: this.state, pages: this.pages });
    if (this.past.length > 150) this.past.shift();
    this.future = [];
    this.pages = pages;
  }
  step(redo: boolean) {
    const entry = (redo ? this.future : this.past).pop();
    if (!entry) return;
    (redo ? this.past : this.future).push({
      part: entry.other ?? entry.part,
      other: entry.part,
      state: this.state,
      pages: this.pages,
    });
    this.state = entry.state;
    this.pages = entry.pages;
    return entry.part;
  }
}

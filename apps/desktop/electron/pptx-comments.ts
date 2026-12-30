import type JSZip from 'jszip';
import { slideRels } from './pptx-parts';
import type { SlidePin } from './pptx-pins';

const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const modern = 'http://schemas.microsoft.com/office/powerpoint/2018/8/main';
const ms = 'http://schemas.microsoft.com/office/2018/10/relationships';
const pc = 'http://schemas.microsoft.com/office/powerpoint/2013/main/command';
const p14 = 'http://schemas.microsoft.com/office/powerpoint/2010/main';
const presentation = 'ppt/presentation.xml',
  links = 'ppt/_rels/presentation.xml.rels',
  types = '[Content_Types].xml';
const schemas = [
  {
    ns: modern,
    comments: ms + '/comments',
    authors: ms + '/authors',
    authorFile: 'authors.xml',
    authorRoot: 'authorLst',
    author: 'author',
    mime: 'application/vnd.ms-powerpoint.',
    scale: 1,
  },
  {
    ns: p,
    comments: r + '/comments',
    authors: r + '/commentAuthors',
    authorFile: 'commentAuthors.xml',
    authorRoot: 'cmAuthorLst',
    author: 'cmAuthor',
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.',
    scale: 914400 / 576,
  },
];
function parse(xml: string) {
  if (/<!DOCTYPE/i.test(xml)) throw Error('pptx_comments');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw Error('pptx_comments');
  return doc;
}
async function read(zip: JSZip, path: string) {
  const file = zip.file(path);
  if (!file) throw Error('pptx_comments');
  return parse(await file.async('string'));
}
function write(zip: JSZip, path: string, doc: Document) {
  zip.file(path, new XMLSerializer().serializeToString(doc), { createFolders: false });
}
const children = (node: Element, ns: string, name: string) =>
  Array.from(node.children).filter((el) => el.namespaceURI === ns && el.localName === name);
function append(
  parent: Element,
  ns: string,
  name: string,
  attrs: Record<string, string | number> = {},
) {
  const node = parent.ownerDocument.createElementNS(ns, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  parent.append(node);
  return node;
}
function link(doc: Document, type: string) {
  return children(doc.documentElement, rel, 'Relationship').find(
    (el) => el.getAttribute('Type') === type && el.getAttribute('TargetMode') !== 'External',
  );
}
function target(node: Element, slide: boolean) {
  const value = node.getAttribute('Target') ?? '';
  const path = value.startsWith('/') ? value.slice(1) : (slide ? 'ppt/slides/' : 'ppt/') + value;
  const normalized = path.replace(/^ppt\/slides\/\.\.\//, 'ppt/').replace('/./', '/');
  if (
    !(slide ? /^ppt\/comments\/[\w.-]+\.xml$/i : /^ppt\/[\w.-]*authors[\w.-]*\.xml$/i).test(
      normalized,
    )
  )
    throw Error('pptx_comments');
  return normalized;
}
function dimensions(doc: Document) {
  const size = doc.getElementsByTagNameNS(p, 'sldSz')[0];
  return {
    w: Number(size?.getAttribute('cx')) || 9144000,
    h: Number(size?.getAttribute('cy')) || 6858000,
  };
}
function bodyText(node: Element) {
  const body = children(node, modern, 'txBody')[0];
  if (!body) return children(node, p, 'text')[0]?.textContent ?? '';
  return children(body, a, 'p')
    .map((line) =>
      Array.from(line.children)
        .map((run) =>
          run.localName === 'br'
            ? '\n'
            : (run.getElementsByTagNameNS(a, 't')[0]?.textContent ?? ''),
        )
        .join(''),
    )
    .join('\n');
}
export function checkSlideComments(slide: Document) {
  if (slide.getElementsByTagNameNS('urn:kite:slide-comments:1', '*').length)
    throw Error('pptx_comments');
}
const clamp = (n: number) => Math.min(1, Math.max(0, n));
export function commentReader(zip: JSZip) {
  let info: Promise<Document[]> | undefined;
  const authors = new Map<string, Map<string, string>>();
  return async (part: string, slide: Document) => {
    checkSlideComments(slide);
    const pins: SlidePin[] = [];
    const filename = slideRels(part);
    if (!zip.file(filename)) return pins;
    const relations = await read(zip, filename);
    for (const schema of schemas) {
      const ref = link(relations, schema.comments);
      if (!ref) continue;
      info ??= Promise.all([read(zip, presentation), read(zip, links)]);
      const [pres, rels] = await info;
      const { w, h } = dimensions(pres!);
      const { ns, scale } = schema;
      let names = authors.get(ns);
      if (!names) {
        names = new Map();
        const authorLink = link(rels!, schema.authors);
        if (authorLink) {
          const doc = await read(zip, target(authorLink, false));
          for (const author of children(doc.documentElement, ns, schema.author))
            names.set(author.getAttribute('id')!, author.getAttribute('name') ?? '');
        }
        authors.set(ns, names);
      }
      const by = (el: Element) => names.get(el.getAttribute('authorId') ?? '');
      const doc = await read(zip, target(ref, true));
      const list = children(doc.documentElement, ns, 'cm');
      for (const [index, cm] of list.entries()) {
        if (pins.length >= 500) break;
        const pos = children(cm, ns, 'pos')[0];
        const x = Number(pos?.getAttribute('x')),
          y = Number(pos?.getAttribute('y'));
        const replies = Array.from(cm.getElementsByTagNameNS(modern, 'reply'), (el) => ({
          author: by(el),
          text: bodyText(el),
        }));
        pins.push({
          source: schema.comments + '#' + index,
          author: by(cm),
          text: bodyText(cm),
          replies,
          x: pos && Number.isFinite(x) ? clamp((x * scale) / w) : 0.95,
          y: pos && Number.isFinite(y) ? clamp((y * scale) / h) : 0.05 + (index % 15) * 0.06,
        });
      }
    }
    return pins;
  };
}

function extension(parent: Element, uri: string) {
  const list = children(parent, p, 'extLst')[0] ?? append(parent, p, 'p:extLst');
  return append(list, p, 'p:ext', { uri });
}
function guid() {
  return '{' + crypto.randomUUID().toUpperCase() + '}';
}
function register(
  rels: Document,
  content: Document,
  type: string,
  path: string,
  mime: string,
  slide: boolean,
) {
  const id = 'kite' + crypto.randomUUID().replaceAll('-', '');
  append(rels.documentElement, rel, 'Relationship', {
    Id: id,
    Type: type,
    Target: (slide ? '../' : '') + path.slice(4),
  });
  append(content.documentElement, content.documentElement.namespaceURI!, 'Override', {
    PartName: '/' + path,
    ContentType: mime + '+xml',
  });
  return id;
}
function writeText(cm: Element, text: string) {
  if (cm.namespaceURI === p) {
    (children(cm, p, 'text')[0] ?? append(cm, p, 'p:text')).textContent = text;
    return;
  }
  const body = children(cm, modern, 'txBody')[0] ?? append(cm, modern, 'p188:txBody');
  if (!body.firstElementChild) {
    append(body, a, 'a:bodyPr');
    append(body, a, 'a:lstStyle');
  }
  for (const line of children(body, a, 'p')) line.remove();
  for (const line of text.split('\n')) {
    const run = append(append(body, a, 'a:p'), a, 'a:r');
    append(run, a, 'a:t').textContent = line;
  }
}

export async function saveComments(
  zip: JSZip,
  part: string,
  pins: readonly SlidePin[],
  original: readonly SlidePin[],
) {
  const slide = await read(zip, part);
  checkSlideComments(slide);
  const pres = await read(zip, presentation),
    rels = await read(zip, links),
    content = await read(zip, types);
  const path = slideRels(part);
  const relations = zip.file(path)
    ? await read(zip, path)
    : parse('<Relationships xmlns="' + rel + '"/>');
  const { w, h } = dimensions(pres);
  const additions = pins.filter((pin) => !pin.source);
  const preferred =
    schemas.find((s) => link(relations, s.comments)) ??
    schemas.find((s) => link(rels, s.authors)) ??
    schemas[0]!;
  const retained = new Map(pins.map((pin) => [pin.source, pin]));
  const known = new Map(original.map((pin) => [pin.source, pin]));
  for (const schema of schemas) {
    const { ns, scale } = schema,
      classic = ns === p;
    const ref = link(relations, schema.comments);
    const adding = schema === preferred && additions.length > 0;
    if (!ref && !adding) continue;
    const file = ref
      ? target(ref, true)
      : 'ppt/comments/' + (classic ? 'comment' : 'modernComment_') + crypto.randomUUID() + '.xml';
    const doc = ref ? await read(zip, file) : parse('<cmLst xmlns="' + ns + '"/>');
    if (doc.documentElement.namespaceURI !== ns || doc.documentElement.localName !== 'cmLst')
      throw Error('pptx_comments');
    let changed = false;
    for (const [index, cm] of children(doc.documentElement, ns, 'cm').entries()) {
      const key = schema.comments + '#' + index;
      const old = known.get(key),
        next = retained.get(key);
      if (!old || old.text === next?.text) continue;
      changed = true;
      if (next) writeText(cm, next.text);
      else cm.remove();
    }
    if (!adding) {
      if (changed) write(zip, file, doc);
      continue;
    }
    const authorLink = link(rels, schema.authors);
    const authorPath = authorLink ? target(authorLink, false) : 'ppt/' + schema.authorFile;
    if (!authorLink && zip.file(authorPath)) throw Error('pptx_comments');
    const authors = authorLink
      ? await read(zip, authorPath)
      : parse('<' + schema.authorRoot + ' xmlns="' + ns + '"/>');
    if (!authorLink)
      register(
        rels,
        content,
        schema.authors,
        authorPath,
        schema.mime + (classic ? 'commentAuthors' : 'authors'),
        false,
      );
    const people = children(authors.documentElement, ns, schema.author);
    let author = people.find(
      (el) =>
        el.getAttribute('name') === 'Kite' &&
        el.getAttribute('initials') === 'KT' &&
        (classic || el.getAttribute('userId') === 'Kite'),
    );
    if (!author) {
      const ids = new Set(people.map((el) => el.getAttribute('id')));
      let id = 0;
      while (ids.has(String(id))) id++;
      author = append(authors.documentElement, ns, schema.author, {
        name: 'Kite',
        initials: 'KT',
        ...(classic
          ? { id, lastIdx: 0, clrIdx: id % 8 }
          : { id: guid(), userId: 'Kite', providerId: 'None' }),
      });
    }
    if (!ref) {
      const id = register(
        relations,
        content,
        schema.comments,
        file,
        schema.mime + 'comments',
        true,
      );
      if (!classic) {
        const ext = extension(slide.documentElement, '{6950BFC3-D8DA-4A85-94F7-54DA5524770B}');
        append(ext, modern, 'p188:commentRel').setAttributeNS(r, 'r:id', id);
      }
    }
    const common = slide.getElementsByTagNameNS(p, 'cSld')[0]!;
    let creation = common.getElementsByTagNameNS(p14, 'creationId')[0]?.getAttribute('val');
    if (!classic && !creation) {
      creation = String(crypto.getRandomValues(new Uint32Array(1))[0]);
      append(extension(common, '{BB962C8B-B14F-4D97-AF65-F5344CB8AC3E}'), p14, 'p14:creationId', {
        val: creation,
      });
    }
    const slideLink = children(rels.documentElement, rel, 'Relationship').find(
      (el) =>
        el.getAttribute('Type') === r + '/slide' &&
        [part.slice(4), '/' + part, './' + part.slice(4)].includes(el.getAttribute('Target')!),
    );
    const slideId = Array.from(pres.getElementsByTagNameNS(p, 'sldId'))
      .find((el) => el.getAttributeNS(r, 'id') === slideLink?.getAttribute('Id'))
      ?.getAttribute('id');
    if (!classic && !slideId) throw Error('pptx_comments');
    for (const pin of additions) {
      const now = new Date().toISOString();
      const idx = Number(author.getAttribute('lastIdx')) + 1;
      if (classic) author.setAttribute('lastIdx', String(idx));
      const cm = append(doc.documentElement, ns, 'cm', {
        authorId: author.getAttribute('id')!,
        ...(classic ? { idx, dt: now } : { id: guid(), created: now }),
      });
      if (!classic) {
        const marks = append(cm, pc, 'pc:sldMkLst');
        append(marks, pc, 'pc:docMk');
        append(marks, pc, 'pc:sldMk', { cId: creation!, sldId: slideId! });
      }
      append(cm, ns, 'pos', {
        x: Math.round((pin.x * w) / scale),
        y: Math.round((pin.y * h) / scale),
      });
      writeText(cm, pin.text);
    }
    write(zip, file, doc);
    write(zip, authorPath, authors);
    if (!authorLink) write(zip, links, rels);
    if (!ref) write(zip, path, relations);
    if (!authorLink || !ref) write(zip, types, content);
  }
  write(zip, part, slide);
}

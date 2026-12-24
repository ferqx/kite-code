import type JSZip from 'jszip';
import type { Shape, SlideState } from './pptx-edit';

const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const pres = 'ppt/presentation.xml',
  rels = 'ppt/_rels/presentation.xml.rels';
const blankRels = `<Relationships xmlns="${rel}"/>`;
export const blankSlide = `<p:sld xmlns:p="${p}" xmlns:r="${r}" xmlns:a="${a}" showMasterSp="0"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
export const slideRels = (part: string) =>
  part.replace('ppt/slides/', 'ppt/slides/_rels/') + '.rels';
const serialize = (doc: Document) => new XMLSerializer().serializeToString(doc);
function read(source: string) {
  if (/<!DOCTYPE/i.test(source)) throw Error('pptx_xml');
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (doc.querySelector('parsererror')) throw Error('pptx_xml');
  return doc;
}
function relationship(doc: Document, type: string, target: string, id: string) {
  const el = doc.createElementNS(rel, 'Relationship');
  el.setAttribute('Id', id);
  el.setAttribute('Type', r + '/' + type);
  el.setAttribute('Target', target);
  doc.documentElement.append(el);
}
function override(doc: Document, part: string, type: string) {
  const el = doc.createElementNS(doc.documentElement.namespaceURI, 'Override');
  el.setAttribute('PartName', '/' + part);
  el.setAttribute('ContentType', type);
  doc.documentElement.append(el);
}
function slideTarget(target: string) {
  return target.startsWith('/') ? target.slice(1) : 'ppt/' + target.replace(/^\.\//, '');
}
export function presentationOrder(source: string, links: string, order: string[]) {
  const doc = read(source),
    relationships = read(links);
  const list = doc.getElementsByTagNameNS(p, 'sldIdLst')[0];
  if (
    !list ||
    !order.length ||
    order.length > 1000 ||
    new Set(order).size !== order.length ||
    doc.getElementsByTagNameNS('*', 'sectionLst').length ||
    doc.getElementsByTagNameNS(p, 'custShowLst').length
  )
    throw Error('pptx_structure');
  const targets = new Map(
    Array.from(relationships.documentElement.children, (el) => [el.getAttribute('Id'), el]),
  );
  const nodes = new Map<string, Element>();
  let max = 255;
  for (const node of Array.from(list.children)) {
    const link = targets.get(node.getAttributeNS(r, 'id'));
    if (!link || link.getAttribute('Type') !== r + '/slide') throw Error('pptx_structure');
    const part = slideTarget(link.getAttribute('Target') ?? '');
    if (!/^ppt\/slides\/slide\d+\.xml$/.test(part) || nodes.has(part))
      throw Error('pptx_structure');
    nodes.set(part, node);
    max = Math.max(max, Number(node.getAttribute('id')));
    if (!order.includes(part)) link.remove();
  }
  list.replaceChildren();
  for (const part of order) {
    let node = nodes.get(part);
    if (!node) {
      if (!Number.isSafeInteger(++max) || max >= 2147483648) throw Error('pptx_structure');
      const id = 'kiteSlide' + max;
      if (targets.has(id)) throw Error('pptx_structure');
      node = doc.createElementNS(p, 'p:sldId');
      node.setAttribute('id', String(max));
      node.setAttributeNS(r, 'r:id', id);
      relationship(relationships, 'slide', part.slice(4), id);
    }
    list.append(node);
  }
  return { presentation: serialize(doc), presentationRels: serialize(relationships) };
}
export function newRelations(previous?: string) {
  const doc = read(blankRels);
  if (previous) {
    const layout = Array.from(read(previous).documentElement.children).find(
      (el) => el.getAttribute('Type') === r + '/slideLayout',
    );
    if (layout) doc.documentElement.append(doc.importNode(layout, true));
  }
  return serialize(doc);
}

export function addPicture(doc: Document, s: Shape) {
  const tree = doc.getElementsByTagNameNS(p, 'spTree')[0]!;
  if (!/^\d+$/.test(s.id) || !s.image || !/^kite[0-9a-f]+$/.test(s.image))
    throw Error('pptx_picture');
  const xml = `<p:pic xmlns:p="${p}" xmlns:a="${a}" xmlns:r="${r}"><p:nvPicPr><p:cNvPr id="${s.id}" name="Picture ${s.id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${s.image}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9525" cy="9525"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
  tree.insertBefore(
    doc.importNode(read(xml).documentElement, true),
    Array.from(tree.children).find((el) => el.localName === 'extLst') ?? null,
  );
}
export function pictureRels(source: string | undefined, changes: SlideState) {
  const doc = read(source ?? blankRels);
  const ids = new Set(Array.from(doc.documentElement.children, (el) => el.getAttribute('Id')));
  for (const s of changes.values()) {
    if (s.image && !ids.has(s.image)) {
      relationship(doc, 'image', '../media/' + s.image + '.png', s.image);
      ids.add(s.image);
    }
    for (const xml of s.template?.links ?? []) {
      const link = read(xml).documentElement;
      const id = link.getAttribute('Id');
      if (!ids.has(id)) doc.documentElement.append(doc.importNode(link, true));
      ids.add(id);
    }
  }
  return serialize(doc);
}
export async function saveStructure(
  copy: JSZip,
  original: string[],
  order: string[],
  added: Map<string, string>,
  pictures: Map<string, Uint8Array>,
  changes: Map<string, SlideState>,
) {
  const content = '[Content_Types].xml';
  const types = read(await copy.file(content)!.async('string'));
  let touched = false;
  const write = (name: string, value: string | Uint8Array) =>
    copy.file(name, value, { createFolders: false });
  if (order.join() !== original.join()) {
    const updated = presentationOrder(
      await copy.file(pres)!.async('string'),
      await copy.file(rels)!.async('string'),
      order,
    );
    write(pres, updated.presentation);
    write(rels, updated.presentationRels);
    const removed = new Set(original.filter((part) => !order.includes(part)));
    const deleted = new Set(removed);
    if (removed.size) {
      for (const part of removed) {
        const source = await copy.file(slideRels(part))?.async('string');
        if (!source) continue;
        for (const link of read(source).documentElement.children) {
          if (link.getAttribute('TargetMode') === 'External') continue;
          const target = link.getAttribute('Target') ?? '';
          if (
            [
              r + '/comments',
              'http://schemas.microsoft.com/office/2018/10/relationships/comments',
            ].includes(link.getAttribute('Type') ?? '') &&
            /^(?:\.\.\/|\/ppt\/)comments\/[\w.-]+\.xml$/i.test(target)
          )
            deleted.add(target.replace(/^(?:\.\.\/|\/ppt\/)/, 'ppt/'));
          if (
            link.getAttribute('Type') === r + '/notesSlide' &&
            /^\.\.\/notesSlides\/notesSlide\d+\.xml$/.test(target)
          )
            deleted.add('ppt/' + target.slice(3));
        }
      }
      for (const part of deleted) {
        copy.remove(part);
        copy.remove(part.replace(/\/([^/]+)$/, '/_rels/$1.rels'));
      }
      for (const file of copy.file(/\.rels$/)) {
        const folder = file.name.split('_rels/')[0]!;
        for (const link of read(await file.async('string')).documentElement.children) {
          if (link.getAttribute('TargetMode') === 'External') continue;
          const target = link.getAttribute('Target') ?? '';
          if (deleted.has(new URL(target, 'https://package.invalid/' + folder).pathname.slice(1)))
            throw Error('pptx_referenced_slide');
        }
      }
      for (const el of Array.from(types.documentElement.children))
        if (deleted.has(el.getAttribute('PartName')?.slice(1) ?? '')) el.remove();
      touched = true;
    }
    for (const part of order)
      if (added.has(part)) {
        write(part, blankSlide);
        write(slideRels(part), added.get(part)!);
        override(
          types,
          part,
          'application/vnd.openxmlformats-officedocument.presentationml.slide+xml',
        );
        touched = true;
      }
  }
  for (const [part, items] of changes) {
    if (!order.includes(part)) continue;
    const images = Array.from(items.values()).filter((s) => s.image);
    if (!images.length && !Array.from(items.values()).some((s) => s.template?.links.length))
      continue;
    const path = slideRels(part);
    write(path, pictureRels(await copy.file(path)?.async('string'), items));
    for (const image of images) {
      const name = 'ppt/media/' + image.image + '.png';
      if (copy.file(name)) continue;
      write(name, pictures.get(image.image!)!);
      override(types, name, 'image/png');
      touched = true;
    }
  }
  if (touched) write(content, serialize(types));
}

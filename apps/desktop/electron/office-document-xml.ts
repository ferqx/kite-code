import type JSZip from 'jszip';
import { SaxesParser, type SaxesTagNS } from 'saxes';

export const unsupported = (): never => {
  throw Error('office_edit_unsupported');
};

export type XmlNode = {
  tag: SaxesTagNS;
  start: number;
  content: number;
  close: number;
  end: number;
  children: XmlNode[];
  text: string;
};
export type Replacement = { start: number; end: number; value: string };

/** Keep the bytes of all unedited XML, including unknown extensions and namespace prefixes. */
export function parseXml(xml: string) {
  if (xml.length > 16 * 1024 * 1024 || /<!DOCTYPE|<!ENTITY/i.test(xml)) return unsupported();
  const parser = new SaxesParser({ xmlns: true });
  const stack: XmlNode[] = [];
  let root: XmlNode | undefined;
  let count = 0;
  parser.on('xmldecl', ({ encoding }) => {
    if (encoding && !/^utf-8$/i.test(encoding)) unsupported();
  });
  parser.on('opentag', (tag) => {
    if (++count > 500_000 || stack.length > 80) unsupported();
    const content = parser.position;
    const start = xml.lastIndexOf('<', content - 1);
    if (start < 0 || !xml.startsWith('<' + tag.name, start)) unsupported();
    const node: XmlNode = {
      tag,
      start,
      content,
      close: content,
      end: content,
      children: [],
      text: '',
    };
    const parent = stack.at(-1);
    if (parent) parent.children.push(node);
    else root = node;
    stack.push(node);
  });
  parser.on('text', (text) => {
    const node = stack.at(-1);
    if (node) node.text += text;
  });
  parser.on('cdata', unsupported);
  parser.on('closetag', (tag) => {
    const node = stack.pop()!;
    if (tag.isSelfClosing) return;
    node.end = parser.position;
    node.close = xml.lastIndexOf('</', node.end - 1);
    if (node.close < node.content) unsupported();
  });
  parser.write(xml).close();
  return root ?? unsupported();
}

export async function part(zip: JSZip, path: string) {
  const bytes = await zip.file(path)?.async('uint8array');
  if (!bytes || bytes.length > 16 * 1024 * 1024) return unsupported();
  const xml = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  return { xml, root: parseXml(xml) };
}

export const attr = (node: XmlNode, name: string) => node.tag.attributes[name]?.value;
export const children = (node: XmlNode, name: string, uri = node.tag.uri) =>
  node.children.filter(({ tag }) => tag.uri === uri && tag.local === name);
export function one(node: XmlNode, name: string, uri = node.tag.uri) {
  const list = children(node, name, uri);
  if (list.length !== 1) return unsupported();
  return list[0]!;
}

export function replaceXml(xml: string, changes: Replacement[]) {
  let position = 0;
  const result: string[] = [];
  for (const { start, end, value } of changes.sort((a, b) => a.start - b.start)) {
    if (start < position || end < start || end > xml.length) return unsupported();
    result.push(xml.slice(position, start), value);
    position = end;
  }
  result.push(xml.slice(position));
  const output = result.join('');
  parseXml(output);
  return output;
}

export function xmlText(value: string) {
  if (value.length > 32767 || /[\p{Cc}\p{Cs}\uFFFE\uFFFF]/u.test(value)) return unsupported();
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function textReplacement(xml: string, node: XmlNode, value: string): Replacement {
  if (node.children.length || xml.slice(node.content, node.close).includes('<'))
    return unsupported();
  let opening = xml.slice(node.start, node.content).replace(/\s*\/>$/, '>');
  if (!node.tag.attributes['xml:space']) opening = opening.slice(0, -1) + ' xml:space="preserve">';
  else if (attr(node, 'xml:space') !== 'preserve') return unsupported();
  return {
    start: node.start,
    end: node.end,
    value: opening + xmlText(value) + '</' + node.tag.name + '>',
  };
}

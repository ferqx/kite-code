import { previewZipDirectory } from '@kite-ai/trajectory';
import JSZip from 'jszip';
import { splitParagraph } from './office-document-values';
import {
  children,
  one,
  part,
  type Replacement,
  replaceXml,
  textReplacement,
  unsupported,
  type XmlNode,
} from './office-document-xml';
import { assertOfficeArchive } from './office-preview-source';
import { editSheets } from './xlsx-cell-edits';

export type DocumentEdit = { path: string; before: string; value: string };
export type DocumentKind = 'word' | 'excel';
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function paragraph(body: XmlNode, path: string) {
  if (!/^\/body(?:\/tbl\[[1-9]\d*\]\/tr\[[1-9]\d*\]\/tc\[[1-9]\d*\])*\/p\[[1-9]\d*\]$/.test(path))
    return unsupported();
  let target = body;
  for (const segment of path.split('/').slice(2)) {
    const [name, index] = segment.split('[');
    target = children(target, name!, word)[Number(index!.slice(0, -1)) - 1] ?? unsupported();
  }
  return target;
}

async function editWord(zip: JSZip, edits: DocumentEdit[]) {
  const name = 'word/document.xml';
  const { root, xml } = await part(zip, name);
  if (root.tag.uri !== word || root.tag.local !== 'document') unsupported();
  const settings = zip.file('word/settings.xml');
  if (settings) {
    const { root } = await part(zip, 'word/settings.xml');
    if (
      root.children.some(({ tag }) =>
        ['documentProtection', 'writeProtection', 'trackRevisions'].includes(tag.local),
      )
    )
      unsupported();
  }
  const body = one(root, 'body');
  const changes: Replacement[] = [];
  for (const edit of edits) {
    const block = paragraph(body, edit.path);
    if (block.children.some(({ tag }) => tag.uri !== word || !['pPr', 'r'].includes(tag.local)))
      unsupported();
    const runs = children(block, 'r').map((run) => {
      if (run.children.some(({ tag }) => tag.uri !== word || !['rPr', 't'].includes(tag.local)))
        unsupported();
      return one(run, 't');
    });
    if (!runs.length || runs.map((run) => run.text).join('') !== edit.before) unsupported();
    const values = splitParagraph(
      runs.map((run) => run.text),
      edit.value,
    );
    for (const [i, run] of runs.entries())
      if (run.text !== values[i]) changes.push(textReplacement(xml, run, values[i]!));
  }
  zip.file(name, replaceXml(xml, changes));
}

export async function editDocument(source: Uint8Array, kind: DocumentKind, payload: unknown) {
  if (!Array.isArray(payload) || payload.length > 512) return unsupported();
  const paths = new Set<string>();
  const edits: DocumentEdit[] = payload.map((entry) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Object.keys(entry).sort().join(',') !== 'before,path,value' ||
      typeof entry.path !== 'string' ||
      entry.path.length > 512 ||
      paths.has(entry.path) ||
      typeof entry.before !== 'string' ||
      typeof entry.value !== 'string' ||
      entry.before === entry.value ||
      entry.before.length > 32767 ||
      entry.value.length > 32767
    )
      return unsupported();
    paths.add(entry.path);
    return entry;
  });
  if (source.length > 32 * 1024 * 1024) return unsupported();
  await assertOfficeArchive(new Uint8Array(source).buffer);
  const zip = await JSZip.loadAsync(source, { checkCRC32: true });
  const names = Object.keys(zip.files);
  if (
    names.length !== previewZipDirectory(source)?.count ||
    new Set(names.map((name) => name.toLowerCase())).size !== names.length ||
    Object.values(zip.files).some(
      (file) =>
        (!file.dir && file.unsafeOriginalName !== file.name) ||
        /(^|\/)(_xmlsignatures|vbaProject\.bin)(\/|$)/i.test(file.name),
    )
  )
    return unsupported();
  const types = (await part(zip, '[Content_Types].xml')).xml;
  if (/digital-signature|macroEnabled|vbaProject/i.test(types)) return unsupported();
  if (!edits.length) return Buffer.from(source);
  if (kind === 'word') await editWord(zip, edits);
  else await editSheets(zip, edits);
  const result = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  if (result.length > 32 * 1024 * 1024) return unsupported();
  return result;
}

import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SaxesParser } from 'saxes';
import {
  documentTemporaryRoot,
  exportDocument,
  publishDocument,
  stageDocument,
} from './document-export';
import { createPdfDocument, inspectPdfFields } from './pdf-command';
import { readPdfForShell } from './pdf-shell';

async function sessionDocument(command: string, input: string, signal: AbortSignal) {
  const root = documentTemporaryRoot();
  if (!process.env.KITE_OUTPUT_DIR || !process.env.KITE_SCRATCH_DIR)
    throw Error('session_document_unavailable');
  const info = JSON.parse(await readFile(join(root, 'session-document.json'), 'utf8'));
  if (command === 'history' && Array.isArray(info.items)) return info;
  if (
    command !== 'checkout' ||
    input !== info.fileId ||
    !/^[a-f0-9]{64}$/.test(input) ||
    !/^version-[a-f0-9]{64}\.[a-z0-9]{1,12}$/i.test(info.draft)
  )
    throw Error('session_document_invalid');
  const digest = await exportDocument(
    join(root, 'session-document.bin'),
    join(process.env.KITE_SCRATCH_DIR, info.draft),
    signal,
  );
  if (digest !== info.sha256) throw Error('session_document_mismatch');
  return info;
}

function checkPlainXlsxFormula(input: unknown) {
  const fail = () => {
    throw Error('xlsx_sum_check_formula_unverified');
  };
  if (!input || typeof input !== 'object') return fail();
  const { xml, address, formula } = input as Record<string, unknown>;
  if (
    typeof xml !== 'string' ||
    xml.length > 256 * 1024 ||
    typeof address !== 'string' ||
    typeof formula !== 'string'
  )
    return fail();
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const cellPath = 'worksheet/sheetData/row/c',
    formulaPath = `${cellPath}/f`;
  const names: string[] = [];
  let selected = false,
    cells = 0,
    formulas = 0,
    content = '';
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', fail);
  parser.on('error', fail);
  parser.on('opentag', (tag) => {
    names.push(tag.uri === ns ? tag.local : '');
    if (names.length > 32) fail();
    const path = names.join('/');
    if (path === cellPath && tag.attributes.r?.value === address) {
      if (
        ++cells !== 1 ||
        Object.values(tag.attributes).some(({ local }) => local === 'cm' || local === 'vm')
      )
        fail();
      selected = true;
    } else if (selected && path === formulaPath) {
      if (
        ++formulas !== 1 ||
        Object.values(tag.attributes).some(
          ({ uri, local, value }) =>
            uri !== 'http://www.w3.org/2000/xmlns/' &&
            !(uri === '' && local === 't' && value === 'normal'),
        )
      )
        fail();
    } else if (selected && path.startsWith(`${formulaPath}/`)) {
      fail();
    }
  });
  parser.on('closetag', () => {
    if (names.length === 4) selected = false;
    names.pop();
  });
  const text = (chunk: string) => {
    if (selected && names.join('/') === formulaPath) content += chunk;
  };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.write(xml).close();
  if (cells !== 1 || formulas !== 1 || content !== formula) fail();
  return { success: true };
}

const options = new Map<string, string>();
try {
  const command = process.argv[2];
  const pdfRead = command === 'pdf-text' || command === 'pdf-render';
  if (
    ![
      'pdf',
      'pdf-fields',
      'pdf-text',
      'pdf-render',
      'stage',
      'publish',
      'history',
      'checkout',
      'xlsx-formula-guard',
    ].includes(command ?? '')
  )
    throw Error('documents_command_invalid');
  for (let i = 3; i < process.argv.length; i += 2) {
    const key = process.argv[i]!,
      value = process.argv[i + 1];
    if (
      ![
        '--input',
        '--out',
        ...(pdfRead ? ['--pages'] : []),
        ...(command === 'stage' ? ['--source-identity'] : []),
        ...(command === 'checkout' ? ['--mode'] : []),
      ].includes(key) ||
      value === undefined ||
      options.has(key)
    )
      throw Error('documents_arguments_invalid');
    options.set(key, value);
  }
  const input = options.get('--input'),
    out = options.get('--out');
  if (
    (options.has('--mode') &&
      !['latest', 'archived', 'specific'].includes(options.get('--mode')!)) ||
    !input ||
    (command === 'publish' || command === 'pdf' || command === 'pdf-render'
      ? !out
      : !pdfRead && out !== undefined)
  )
    throw Error('documents_arguments_invalid');
  let spec: unknown;
  if (command === 'pdf' || command === 'xlsx-formula-guard') {
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of input === '-' ? process.stdin : createReadStream(input)) {
      const bytes = Buffer.from(chunk);
      length += bytes.length;
      if (length > (command === 'xlsx-formula-guard' ? 512 * 1024 : 8 * 1024 * 1024))
        throw Error('documents_input_limit');
      chunks.push(bytes);
    }
    spec = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  const controller = new AbortController();
  const stop = () => controller.abort(Error('documents_cancelled'));
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try {
    const result =
      command === 'history' || command === 'checkout'
        ? await sessionDocument(command, input, controller.signal)
        : command === 'publish'
          ? await publishDocument(input, out!, controller.signal)
          : command === 'stage'
            ? await stageDocument(input, controller.signal, options.get('--source-identity'))
            : pdfRead
              ? await readPdfForShell({
                  input,
                  mode: command === 'pdf-render' ? 'image' : 'text',
                  pages: options.get('--pages'),
                  out,
                  signal: controller.signal,
                })
              : command === 'pdf'
                ? await createPdfDocument({ spec, out: out!, signal: controller.signal })
                : command === 'pdf-fields'
                  ? await inspectPdfFields(input, controller.signal)
                  : checkPlainXlsxFormula(spec);
    console.log(JSON.stringify(result));
  } finally {
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
  }
} catch (error) {
  console.error(
    JSON.stringify({
      success: false,
      ...(error instanceof Error && 'pdfParser' in error
        ? { parser: error.pdfParser, cleanup: 'unconfirmed' }
        : {}),
      error: error instanceof Error ? error.message.slice(0, 3000) : 'documents_failed',
    }),
  );
  process.exitCode = 1;
}

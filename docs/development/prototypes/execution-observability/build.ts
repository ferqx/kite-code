import { readFile, writeFile } from 'node:fs/promises';

const directory = new URL('./', import.meta.url);
const [layout, styles, snapshot, bundle] = await Promise.all([
  readFile(new URL('prototype.template.html', directory), 'utf8'),
  readFile(new URL('prototype.css', directory), 'utf8'),
  readFile(new URL('evidence.json', directory), 'utf8'),
  Bun.build({
    entrypoints: [import.meta.dir + '/viewer.js'],
    target: 'browser',
    format: 'iife',
    minify: { whitespace: true },
  }),
]);
const evidence = JSON.parse(snapshot);
if (evidence.schemaVersion !== 1 || !Array.isArray(evidence.cases) || !evidence.cases.length)
  throw new Error('Invalid execution evidence snapshot');
if (!bundle.success || bundle.outputs.length !== 1)
  throw new AggregateError(bundle.logs, 'Viewer bundle failed');
const viewer = await bundle.outputs[0]!.text();
if (/<\/script/i.test(viewer) || /<\/style/i.test(styles))
  throw new Error('Invalid embedded asset');

// Insert the inert snapshot last. Message text must never be parsed as HTML or template markers.
const slots = [
  ['/*__prototype.css__*/', styles],
  ['/*__VIEWER__*/', viewer],
  ['"__EVIDENCE_JSON__"', JSON.stringify(evidence).replace(/</g, '\\u003c')],
] as const;
let html = layout;
for (const [marker, value] of slots) {
  if (html.split(marker).length !== 2) throw Error(`Expected one placeholder for ${marker}`);
  html = html.replace(marker, () => value);
}
const output = new URL('index.html', directory);
await writeFile(output, html);
console.log(`Built ${output.pathname} with ${evidence.cases.length} readonly evidence cases`);

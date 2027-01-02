import { dlopen, ptr } from 'bun:ffi';
import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AgentRuntime } from '../../../../packages/agent/src/runtime/core';
import { fileLinks } from '../../../../packages/agent/src/runtime/final-files';
import type { Json } from '../../../../packages/agent/src/storage/types';
import { changedInWindow } from '../../../../packages/agent/src/tools/files-io';
import { fixture as editFixture } from './full-external-files.fixture';
import { fixture, nativeFileTest, nativeTest } from './shell-configuration.fixture';

test('native file times include both edge milliseconds and exclude newer versions', () => {
  const window = { fromMs: 1700000000000, throughMs: 1700000000100 };
  const epoch = process.platform === 'win32' ? 11_644_473_600_000_000_000n : 0n;
  const start = epoch + BigInt(window.fromMs) * 1_000_000n;
  const next = epoch + BigInt(window.throughMs + 1) * 1_000_000n;
  expect(changedInWindow({ mtimeNs: start - 1n }, window)).toBe(false);
  expect(changedInWindow({ mtimeNs: start }, window)).toBe(true);
  expect(changedInWindow({ mtimeNs: next - 1n }, window)).toBe(true);
  expect(changedInWindow({ mtimeNs: next }, window)).toBe(false);
  expect(changedInWindow({ birthtimeNs: start, mtimeNs: start - 1n }, window)).toBe(true);
  expect(changedInWindow({ birthtimeNs: start, mtimeNs: next }, window)).toBe(false);
});

test('link titles cannot promote late links or change their first position', () => {
  const refs = Array.from({ length: 1001 }, (_, i) => `[r](${i}.md)`).join(' ');
  const links = fileLinks(
    refs + ' [first](0.md "kite:deliver") [last](last.md "kite:deliver") [again](0.md)',
  );
  expect(links).toHaveLength(1000);
  expect(links[0]).toBe('0.md');
  expect(links.at(-1)).toBe('999.md');
});

test('titles on links, images and definitions never override the target type', () => {
  const text = [
    '[报告](report.pdf "下载") [source](source.ts "kite:deliver") ![图](preview.png "说明")',
    '[引文][source] [文档][report] ![图][chart] [代码][code] [虚拟](artifact://id/report.pdf)',
    '',
    '[source]: citation.csv',
    '[source]: unexpected.csv',
    '[report]: <already here.md> "文档"',
    '[chart]: image.png "预览"',
    '[code]: file.ts "kite:deliver"',
  ].join('\n');
  expect(fileLinks(text)).toEqual([
    'report.pdf',
    'preview.png',
    'citation.csv',
    'already here.md',
    'image.png',
  ]);
});

test('ordinary links select deliverable extensions from the decoded target, not the label', () => {
  const text = [
    '[报告.pdf](src/main.ts) [样式](theme.css) [配置](package.json) [网页](index.html)',
    '[伪图](diagram.svg.ts) [说明](README) [路径](assets.svg/script.py) [配置](a.yaml)',
    '[源码](diagram.SVG) [表格](report%2ExLsX) [复核](manual.PDF) [无效](bad%zz.pdf)',
    '[锚点](manual.pdf#part) [远程](https://example.org/file.pdf) [引用][id]',
    '',
    '[id]: <my notes.markdown>',
  ].join('\n');
  expect(fileLinks(text)).toEqual([
    'diagram.SVG',
    'report%2ExLsX',
    'manual.PDF',
    'my notes.markdown',
  ]);
});

test('sandbox candidates retain their entire scheme and path for workspace verification', () => {
  const text = [
    '[表格](sandbox:/workspace/result.csv) ![图](sandbox:/mnt/data/chart.svg)',
    '[根目录](sandbox:/result.csv) [盘符](sandbox:/D:/project/result.csv)',
    '[引用][ref] [虚拟](artifact://store/result.csv) [远程](https://example.org/chart.svg)',
    '[本地](workspace/result.csv) [图片](mnt/data/chart.svg) [文件](file:///D:/project/result.csv)',
    '',
    '[ref]: SANDBOX:/workspace/result.csv',
  ].join('\n');
  expect(fileLinks(text)).toEqual([
    'sandbox:/workspace/result.csv',
    'sandbox:/mnt/data/chart.svg',
    'sandbox:/result.csv',
    'sandbox:/D:/project/result.csv',
    'SANDBOX:/workspace/result.csv',
    'workspace/result.csv',
    'mnt/data/chart.svg',
    'file:///D:/project/result.csv',
  ]);
});

test('source references do not consume the automatic delivery budget', () => {
  const links = Array.from({ length: 1001 }, (_, i) => `[file](src/${i}.tsx)`);
  expect(fileLinks(`${links.join(' ')} [result](result.svg)`)).toEqual(['result.svg']);
});

test('office documents, text, tables, diagrams and images can be delivered without a marker', () => {
  const extensions = [
    'doc',
    'docx',
    'odt',
    'rtf',
    'wps',
    'xls',
    'xlsx',
    'ods',
    'et',
    'csv',
    'tsv',
    'ppt',
    'pptx',
    'odp',
    'dps',
    'pdf',
    'md',
    'markdown',
    'txt',
    'tex',
    'svg',
    'png',
    'jpg',
    'jpeg',
    'webp',
    'gif',
    'bmp',
    'tif',
    'tiff',
    'avif',
    'heic',
    'heif',
  ];
  const files = extensions.map((ext) => `report.${ext}`);
  expect(fileLinks(files.map((name) => `[file](${name})`).join(' '))).toEqual(files);
  expect(fileLinks('![image](icon.svg) ![fake](script.js) [data](output.unknown)')).toEqual([
    'icon.svg',
  ]);
});

test('Markdown links exclude code, plain filenames and comments', () => {
  expect([
    ...fileLinks(
      [
        'plain.csv',
        '`[inline](inline.csv)`',
        '~~~',
        '[code](code.csv)',
        '~~~',
        '<!-- [hidden](hidden.csv) -->',
        '[x][id]',
        '![a](<my chart.png>)',
        '',
        '[id]: foo.csv',
      ].join('\n'),
    ),
  ]).toEqual(['foo.csv', 'my chart.png']);
});
const settings = {
  mode: process.platform === 'win32' ? 'accept_edits' : 'auto',
  persistentPermissions: true,
  hostBoundary: true,
  fileReads: true,
  review: 'reject',
} as const;

nativeFileTest(
  'project references stay in the reply even with the retired delivery title',
  async () => {
    const f = await fixture({ ...settings, filesOnly: true, commands: [] });
    try {
      const paths = [
        'README.zh-CN.md',
        'docs/development/README.md',
        'docs/development/architecture/topology.md',
        'tests/README.md',
      ];
      for (const path of paths) {
        const file = join(f.workspace, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, path);
      }
      const references = paths.map((path) => `[${path}](${path})`).join('，');
      const reply = async (id: string, content: string) => {
        f.a.reply(content);
        await f.submit(id);
        const command = await f.done(id);
        const run = await f.store.getRun((command.receipt as { runId: string }).runId);
        expect(run?.status).toBe('completed');
        const [message] = await f.store.listMessages('s', { limit: 1, newestFirst: true });
        expect(message?.content).toBe(content);
        return (await f.runtime.queryOutputFiles(f.base)).items;
      };
      expect(await reply('work', references)).toEqual([]);
      expect(
        await reply('next', `${references}\n\n[测试指南](tests/README.md "kite:deliver")`),
      ).toEqual([]);
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeFileTest(
  'a code edit remains navigable but only the document and SVG become outputs',
  async () => {
    const f = await fixture({ ...settings, filesOnly: true, commands: [] });
    try {
      const source = join(f.workspace, 'app.ts');
      writeFileSync(source, 'before');
      const body =
        '[报告.pdf](app.ts "kite:deliver") [配置](app.json) [说明](guide.md "kite:deliver") [结构图](flow%2ESVG) ' +
        '[表格](sandbox:/workspace/result.csv) [文档](sandbox:/mnt/data/notes.md)';
      f.a.reply(() => {
        writeFileSync(source, 'after');
        writeFileSync(join(f.workspace, 'app.json'), '{}');
        writeFileSync(join(f.workspace, 'guide.md'), '# Guide');
        writeFileSync(join(f.workspace, 'result.csv'), 'a,b');
        writeFileSync(join(f.workspace, 'notes.md'), '# Unlinked');
        writeFileSync(join(f.workspace, 'flow.SVG'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
        return body;
      });
      await f.submit();
      await f.done();
      const [message] = await f.store.listMessages('s', { limit: 1, newestFirst: true });
      expect(message?.content).toBe(body);
      const page = await f.runtime.queryOutputFiles(f.base);
      expect(page.items.map((item) => item.name).sort()).toEqual(['flow.SVG', 'guide.md']);
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeFileTest(
  'file tool results do not override the time filter or pin attachment contents',
  async () => {
    const f = await fixture({
      ...settings,
      filesOnly: true,
      fileWrites: true,
      commands: [
        () => ({ name: 'write_file', input: { path: 'report.md', content: 'draft' } }),
        () => ({
          name: 'edit_file',
          input: { path: 'report.md', old_string: 'draft', new_string: 'final' },
        }),
        () => ({ name: 'write_file', input: { path: 'future.md', content: 'outside' } }),
      ],
    });
    try {
      const report = join(f.workspace, 'report.md');
      let edited: string | undefined;
      f.a.reply(() => {
        edited = readFileSync(report, 'utf8');
        writeFileSync(report, 'subsequent edit');
        utimesSync(join(f.workspace, 'future.md'), new Date(), new Date(Date.now() + 60_000));
        return '[report](report.md) [outside](future.md)';
      });
      await f.submit();
      await f.done();
      expect(edited).toBe('final');
      // The model receives paths and edit summaries. Immutable postimages stay on the execution.
      const writes = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'files.write' || e.definitionId === 'files.edit',
      );
      expect(writes).toHaveLength(3);
      const request = f.a.requests.at(-1)!;
      const results = (request.messages as { role: string; content: string }[])
        .filter((message) => message.role === 'tool')
        .map((message) => message.content)
        .join('\n');
      expect(results).toContain('report.md');
      expect(results).toContain('future.md');
      expect(results).toContain('Wrote');
      expect(results).not.toContain('content_refs');
      for (const write of writes) {
        const result = write.result as {
          artifactRefs: { id: string }[];
          details: { fileOutput: { path: string; snapshot: { id: string } } };
        };
        const id = result.details.fileOutput.snapshot.id;
        expect(id).toStartWith('artifact-');
        expect(result.artifactRefs[0]?.id).toBe(id);
        expect(JSON.stringify(request)).not.toContain(id);
        // Historical execution evidence may have no current tool formatter.
        const history = await (f.runtime as AgentRuntime).modelResultPresentation({
          kind: 'tool',
          execution: write,
          result: write.result as Record<string, Json>,
          definition: undefined,
        });
        expect(history).toContain(result.details.fileOutput.path);
        expect(history).not.toContain(id);
      }
      const page = await f.runtime.queryOutputFiles(f.base);
      expect(page.items.map((item) => item.name)).toEqual(['report.md']);
      const record = await f.runtime.resolveOutputFile({ ...f.base, target: page.items[0]! });
      const archived = await f.runtime.readArtifact({
        ...f.base,
        scope: record.reference.scope,
        refId: record.reference.id,
      });
      expect(Buffer.from(archived.content).toString()).toBe('subsequent edit');
    } finally {
      await f.close();
    }
  },
  40000,
);

nativeFileTest(
  'ordinary links select only files created or updated during this turn',
  async () => {
    const f = await fixture({ ...settings, filesOnly: true, commands: [] });
    try {
      const file = (path: string) => join(f.workspace, path);
      for (const name of ['source.pdf', 'edited.md', 'metadata.md', 'later.csv', 'old.md'])
        writeFileSync(file(name), 'before');
      const old = new Date('2020-01-01T00:00:00Z');
      await Bun.sleep(25);
      const body = [
        '[source](source.pdf)',
        '[edited](' + pathToFileURL(file('edited.md')).href + ') [again](./edited.md)',
        '[created][doc] ![chart](chart.png) [encoded](report%20%231%20%28final%29.xlsx)',
        `[下载预算.xlsx](sandbox:${pathToFileURL(file('预算.xlsx')).pathname})`,
        '[metadata](metadata.md) [later](later.csv) [missing](missing.md)',
        '[existing](old.md)',
        '',
        '[doc]: <new report.xlsx>',
      ].join('\n');
      f.a.reply(() => {
        readFileSync(file('source.pdf'));
        writeFileSync(file('edited.md'), 'revised');
        writeFileSync(file('new report.xlsx'), 'copy');
        writeFileSync(file('预算.xlsx'), 'original workbook');
        writeFileSync(file('report #1 (final).xlsx'), 'exact workbook');
        const copy = file('new report.xlsx');
        const created = statSync(copy, { bigint: true }).birthtimeNs;
        utimesSync(copy, old, old);
        // APFS also backdates birthtime on utimes. Restore the copy's actual creation time.
        if (process.platform === 'darwin') {
          const libc = dlopen('/usr/lib/libSystem.B.dylib', {
            setattrlist: { args: ['ptr', 'ptr', 'ptr', 'usize', 'u32'], returns: 'i32' },
          });
          try {
            const attrs = new Uint32Array([5, 0x200, 0, 0, 0, 0]); // ATTR_CMN_CRTIME
            const time = new BigInt64Array([created / 1000000000n, created % 1000000000n]);
            const path = Buffer.from(copy + '\0');
            expect(
              libc.symbols.setattrlist(ptr(path), ptr(attrs), ptr(time), time.byteLength, 0),
            ).toBe(0);
          } finally {
            libc.close();
          }
        }
        expect(statSync(copy, { bigint: true }).birthtimeNs).toBe(created);
        expect(statSync(copy).mtimeMs).toBe(old.getTime());
        utimesSync(file('metadata.md'), new Date(), old);
        utimesSync(file('later.csv'), new Date(), new Date(Date.now() + 60_000));
        writeFileSync(file('chart.png'), 'chart');
        writeFileSync(file('not-linked.txt'), 'ignore');
        return body;
      });
      await f.submit();
      await f.done();
      const page = () => f.runtime.queryOutputFiles(f.base);
      const first = await page();
      expect(first.items.map((item) => item.name).sort()).toEqual([
        'chart.png',
        'edited.md',
        'new report.xlsx',
        'report #1 (final).xlsx',
        '预算.xlsx',
      ]);
      const edited = first.items.find((item) => item.name === 'edited.md')!;
      const record = await f.runtime.resolveOutputFile({ ...f.base, target: edited });
      const snapshot = await f.runtime.readArtifact({
        ...f.base,
        scope: record.reference.scope,
        refId: record.reference.id,
      });
      expect(Buffer.from(snapshot.content).toString()).toBe('revised');
      f.a.reply('[read only](edited.md) [again](<new report.xlsx>) ![chart](chart.png)');
      await f.submit('next');
      await f.done('next');
      expect((await page()).items.map((item) => item.fileId)).toEqual(
        first.items.map((item) => item.fileId),
      );
      expect(f.a.requests).toHaveLength(2);
    } finally {
      await f.close();
    }
  },
  30000,
);

nativeTest(
  'final links select immutable snapshots across turns',
  async () => {
    const commands = [
      'mkdir sub && printf 1 > "sub/原 件.csv" && printf x > other.csv && test -z "$KITE_SCRATCH_DIR$KITE_OUTPUT_DIR$KITE_DOCUMENTS_HELPER$KITE_DOCUMENTS_BUN"',
    ];
    const f = await fixture({ ...settings, commands });
    try {
      const href = pathToFileURL(join(f.workspace, 'sub/原 件.csv')).href;
      f.a.reply('[report](<sub/原 件.csv>) [again](' + href + ') `[other](other.csv)`');
      await f.submit();
      await f.done();
      const page = () => f.runtime.queryOutputFiles({ ...f.base, includeContentHash: true });
      expect(JSON.stringify(f.a.requests[0])).not.toMatch(
        /KITE_(?:SCRATCH_DIR|OUTPUT_DIR|DOCUMENTS_)/,
      );
      const first = await page();
      expect(first.items.map((i) => i.name)).toEqual(['原 件.csv']);
      expect(
        (await f.store.listExecutions('s'))
          .filter((j) => j.definitionId === 'shell.command')
          .map((j) => j.status),
      ).toEqual(['succeeded']);
      commands.splice(0, 1, 'printf 2 >> "sub/原 件.csv"');
      f.a.reply('[again](' + href + ')');
      await f.submit('edit', '新任务：next');
      await f.done('edit');
      const outputs = (await page()).items;
      expect(outputs.length).toBe(2);
      const firstDelivery = await f.runtime.resolveOutputFile({
        ...f.base,
        target: first.items[0]!,
      });
      const archived = () =>
        f.runtime.readArtifact({
          ...f.base,
          scope: firstDelivery.reference.scope,
          refId: firstDelivery.reference.id,
        });
      expect(Buffer.from((await archived()).content).toString()).toBe('1');
      unlinkSync(new URL(href));
      const contents = [];
      for (const target of outputs) {
        const item = await f.runtime.resolveOutputFile({ ...f.base, target });
        expect(item.finalMessageId).toBeTruthy();
        const bytes = await f.runtime.readArtifact({
          ...f.base,
          scope: item.reference.scope,
          refId: item.reference.id,
        });
        contents.push(Buffer.from(bytes.content).toString());
      }
      expect(contents).toEqual(['12', '1']);
      commands.splice(0, 1, 'printf ignored > ignored.txt');
      f.a.reply('ignored.txt [ordinary reference](ignored.txt)');
      await f.submit('plain', '新任务：grant-plain');
      await f.done('plain');
      expect((await page()).items.map((item) => item.name)).toContain('ignored.txt');
    } finally {
      await f.close();
    }
  },
  30000,
);
nativeTest(
  'links confer no read authority over foreign, protected, linked or missing files',
  async () => {
    const f = await fixture({
      ...settings,
      commands: ['printf "[forged](ordinary.txt)"'],
    });
    try {
      const other = join(f.root, 'outside.txt');
      f.a.reply(() => {
        writeFileSync(other, 'private');
        writeFileSync(join(f.workspace, '.env.txt'), 'private');
        writeFileSync(join(f.workspace, 'ordinary.txt'), 'ordinary');
        symlinkSync(other, join(f.workspace, 'link.txt'));
        linkSync(other, join(f.workspace, 'alias.txt'));
        return [
          other,
          '../outside.txt',
          'link.txt',
          'alias.txt',
          '.env.txt',
          '%2eenv.txt',
          'missing.txt',
          'https://example.com/foo',
          'file://other/abc',
        ]
          .map((h) => '[x](<' + h + '>)')
          .join(' ');
      });
      await f.submit();
      await f.done();
      expect((await f.runtime.queryOutputFiles(f.base)).items).toEqual([]);
    } finally {
      await f.close();
    }
  },
  15000,
);

nativeTest(
  'Full delivery checks external filenames without excluding same-named Profile directories',
  async () => {
    const f = await fixture({ ...settings, mode: 'full', commands: ['printf x > same.csv'] });
    try {
      const other = join(f.root, 'same.csv');
      const outside = join(f.root, 'outside.xlsx');
      const nested = join(f.profile.profilePath, 'credentials.txt', 'report.csv');
      const excluded = join(f.root, 'credentials.txt');
      f.a.reply(() => {
        writeFileSync(other, 'external');
        writeFileSync(outside, 'outside the workspace');
        mkdirSync(dirname(nested));
        writeFileSync(nested, 'data example');
        writeFileSync(excluded, 'fixture');
        return `[local](same.csv) [other](<${other}>) [nested](<${nested}>) [excluded](<${excluded}>) [outside](<sandbox:${pathToFileURL(outside).pathname}>)`;
      });
      await f.submit();
      await f.done();
      const page = await f.runtime.queryOutputFiles({
        ...f.base,
        includeContentHash: true,
        includePathKey: true,
      });
      expect(page.items.map((i) => i.name).sort()).toEqual(['report.csv', 'same.csv', 'same.csv']);
      expect(new Set(page.items.map((i) => i.contentHash))).toEqual(
        new Set(
          ['x', 'external', 'data example'].map((text) =>
            createHash('sha256').update(text).digest('hex'),
          ),
        ),
      );
      expect(new Set(page.items.map((i) => i.pathKey)).size).toBe(3);
    } finally {
      await f.close();
    }
  },
  15000,
);

test('discarded links do not consume the delivery count', () => {
  const ignored = Array.from({ length: 100 }, (_, i) => `[x](#section-${i})`).join(' ');
  expect([
    ...fileLinks(`${ignored}\n\n~~[old](old.csv)~~\n\n> [x](quote.csv)\n\n[report](report.csv)`),
  ]).toEqual(['report.csv']);
});
for (const persistent of [false, true])
  test(`same-file edits retry only attachment staging (persistent failure: ${persistent})`, async () => {
    const path = 'report.txt';
    const f = await editFixture({
      mode: 'accept_edits',
      editOnly: true,
      failBatchSnapshot: persistent,
      assistantText: () => '[report](report.txt)',
      program: (_body, step) =>
        step === 0
          ? { name: 'read_file', input: { path } }
          : step === 1
            ? [
                {
                  name: 'edit_file',
                  input: { path, old_string: 'alpha 1', new_string: 'alpha 11' },
                },
                { name: 'edit_file', input: { path, old_string: 'beta 2', new_string: 'beta 22' } },
              ]
            : null,
    });
    try {
      const target = join(f.workspace, path);
      writeFileSync(target, 'alpha 1\nbeta 2\n');
      const artifacts = (f.runtime as AgentRuntime).options.artifacts!;
      const stage = artifacts.stageFinalFile!.bind(artifacts);
      const ids: string[] = [];
      artifacts.stageFinalFile = async (input) => {
        ids.push(input.refId);
        if (persistent) throw Error('private staging error');
        const ref = await stage(input);
        if (ids.length === 1) throw Error('lost response after staging bytes');
        return ref;
      };
      await f.run();
      const edits = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'files.edit',
      );
      expect(edits.map((e) => e.status)).toEqual(['succeeded', 'succeeded']);
      expect(edits.filter((e) => e.authorization?.dispatched)).toHaveLength(1);
      expect(f.requests).toHaveLength(3);
      const updated = 'alpha 11\nbeta 22\n';
      expect(readFileSync(target, 'utf8')).toBe(updated);
      expect(ids).toHaveLength(2);
      expect(ids[1]).toBe(ids[0]);
      const run = await f.store.getRun(edits[0]!.runId!);
      const output = await f.runtime.queryOutputFiles({
        expectedStoreId: f.storeId,
        sessionId: 's',
        subjectId: 'owner',
        includeContentHash: true,
      });
      if (persistent) {
        expect(run?.status).toBe('failed');
        expect(run?.reason).toBe('final_file_delivery_failed:report.txt');
        expect(output.items).toEqual([]);
        expect(
          f.requests[2]!.messages.filter(
            (m) => m.role === 'tool' && m.content.includes('snapshot_publication_failed'),
          ),
        ).toHaveLength(1);
      } else {
        expect(run?.status).toBe('completed');
        expect(output.items).toHaveLength(1);
        expect(output.items[0]?.contentHash).toBe(
          createHash('sha256').update(updated).digest('hex'),
        );
      }
    } finally {
      await f.close();
    }
  }, 20000);

for (const action of ['cancel', 'steer', 'fail']) {
  nativeFileTest(
    `no session artifact after ${action} between final files`,
    async () => {
      const f = await fixture({ ...settings, filesOnly: true, commands: [] });
      const db = new Database(f.profile.databasePath, { readonly: true });
      try {
        f.a.reply(() => {
          writeFileSync(join(f.workspace, 'a.csv'), 'a');
          writeFileSync(join(f.workspace, 'b.csv'), 'b');
          return '[a](a.csv) [b](b.csv)';
        });
        const publish = f.artifacts.stageFinalFile.bind(f.artifacts);
        let count = 0;
        f.artifacts.stageFinalFile = async (input) => {
          if (!input.refId.startsWith('reply-')) return publish(input);
          if (++count >= 2 && action === 'fail') throw Error('second file failed');
          const ref = await publish(input);
          if (count === 1) {
            if (action === 'cancel')
              await f.runtime.cancelCommand({
                ...f.base,
                commandId: 'cancel',
                targetCommandId: 'work',
              });
            if (action === 'steer') {
              f.a.reply('no files');
              const run = db
                .query('SELECT id,context_selection_id FROM run WHERE is_active=1')
                .get() as { id: string; context_selection_id: string };
              await f.runtime.submitCommand({
                ...f.base,
                commandId: 'change',
                request: {
                  kind: 'input.steer',
                  content: 'no files',
                  targetRunId: run.id,
                  contextSelectionId: run.context_selection_id,
                },
              });
            }
          }
          return ref;
        };
        await f.submit();
        await f.done();
        expect(count).toBe(action === 'cancel' ? 1 : action === 'fail' ? 3 : 2);
        if (action === 'fail')
          expect(db.query('SELECT reason FROM run').get()).toEqual({
            reason: 'final_file_delivery_failed:b.csv',
          });
        const row = db.query('SELECT status FROM run').get();
        expect(row).toEqual({
          status: action === 'cancel' ? 'cancelled' : action === 'fail' ? 'failed' : 'completed',
        });
        expect((await f.runtime.queryOutputFiles(f.base)).items).toEqual([]);
        expect(db.query("SELECT id FROM blob_ref WHERE id LIKE 'reply-%'").all()).toEqual([]);
      } finally {
        db.close();
        await f.close();
      }
    },
    20000,
  );
}

nativeFileTest(
  'canonical aliases count once across deferred artifact verification',
  async () => {
    const f = await fixture({ ...settings, filesOnly: true, commands: [] });
    try {
      const path = join(f.workspace, 'big.csv');
      f.a.reply(() => {
        writeFileSync(path, Buffer.alloc(9 * 1024 * 1024, 65));
        writeFileSync(join(f.workspace, 'small.csv'), 'x');
        return `[a](big.csv) [b](./big.csv) [c](<${path}>) [d](${pathToFileURL(path).href}) [e](small.csv)`;
      });
      await f.submit();
      await f.done();
      const page = await f.runtime.queryOutputFiles(f.base);
      expect(page.items.map((i) => i.name).sort()).toEqual(['big.csv', 'small.csv']);
    } finally {
      await f.close();
    }
  },
  20000,
);

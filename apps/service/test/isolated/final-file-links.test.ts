import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import {
  linkSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileLinks } from '../../../../packages/agent/src/runtime/final-files';
import { changedInWindow } from '../../../../packages/agent/src/tools/files-io';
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

test('repeated links and long reference lists preserve explicit deliveries', () => {
  const refs = Array.from({ length: 1001 }, (_, i) => `[r](${i}.md)`).join(' ');
  const { marked, linked } = fileLinks(
    refs + ' [first](0.md "kite:deliver") [last](last.md "kite:deliver") [again](0.md)',
  );
  expect([...marked]).toEqual(['0.md', 'last.md']);
  expect(linked).toHaveLength(998);
  expect(linked[0]).toBe('1.md');
  expect(linked.at(-1)).toBe('998.md');
});

test('only the exact Markdown title bypasses the file time check', () => {
  const text = [
    '交付物：[下载报告](report.pdf) [kite:deliver](report.md) ![预览](preview.png)',
    '[代码](source.ts "示例") [说明](readme.md "kite:deliver later")',
    '[引文][source] [文档][report] ![图][chart] [代码](file.ts "kite:deliver")',
    '',
    '[source]: citation.csv',
    '[source]: unexpected.csv "kite:deliver"',
    '[report]: <already here.md> "kite:deliver"',
    '[chart]: image.png "kite:deliver"',
  ].join('\n');
  const { marked, linked } = fileLinks(text);
  expect([...marked]).toEqual(['already here.md', 'image.png', 'file.ts']);
  expect(linked).toEqual([
    'report.pdf',
    'report.md',
    'preview.png',
    'source.ts',
    'readme.md',
    'citation.csv',
  ]);
});

test('Markdown links exclude code, plain filenames and comments', () => {
  expect([
    ...fileLinks(
      [
        'plain.csv',
        '`[inline](inline.csv "kite:deliver")`',
        '~~~',
        '[code](code.csv "kite:deliver")',
        '~~~',
        '<!-- [hidden](hidden.csv "kite:deliver") -->',
        '[x][id]',
        '![a](<my chart.png> "kite:deliver")',
        '',
        '[id]: foo.csv "kite:deliver"',
      ].join('\n'),
    ).marked,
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
  'project references stay in the reply and only a marked existing file is delivered',
  async () => {
    const f = await fixture({ ...settings, commands: [] });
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
      const items = await reply(
        'next',
        `${references}\n\n[测试指南](tests/README.md "kite:deliver")`,
      );
      expect(items.map((item) => item.name)).toEqual(['README.md']);
      const record = await f.runtime.resolveOutputFile({ ...f.base, target: items[0]! });
      const data = await f.runtime.readArtifact({
        ...f.base,
        scope: record.reference.scope,
        refId: record.reference.id,
      });
      expect(Buffer.from(data.content).toString()).toBe('tests/README.md');
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeFileTest(
  'ordinary links select only files created or updated during this turn',
  async () => {
    const f = await fixture({ ...settings, commands: [] });
    try {
      const file = (path: string) => join(f.workspace, path);
      for (const name of ['source.pdf', 'edited.md', 'metadata.md', 'later.csv', 'old.md'])
        writeFileSync(file(name), 'before');
      const old = new Date('2020-01-01T00:00:00Z');
      await Bun.sleep(25);
      const body = [
        '[source](source.pdf)',
        '[edited](' + pathToFileURL(file('edited.md')).href + ') [again](./edited.md)',
        '[created][doc] ![chart](chart.png)',
        '[metadata](metadata.md) [later](later.csv) [missing](missing.md)',
        '[existing](old.md "kite:deliver")',
        '',
        '[doc]: <new report.xlsx>',
      ].join('\n');
      f.a.reply(() => {
        readFileSync(file('source.pdf'));
        writeFileSync(file('edited.md'), 'revised');
        writeFileSync(file('new report.xlsx'), 'copy');
        utimesSync(file('new report.xlsx'), old, old);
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
        'old.md',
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
  'ordinary and explicitly marked final links select immutable snapshots across turns',
  async () => {
    const commands = [
      'mkdir sub && printf 1 > "sub/原 件.csv" && printf x > other.csv && test -z "$KITE_SCRATCH_DIR$KITE_OUTPUT_DIR$KITE_DOCUMENTS_HELPER$KITE_DOCUMENTS_BUN"',
    ];
    const f = await fixture({ ...settings, commands });
    try {
      const href = pathToFileURL(join(f.workspace, 'sub/原 件.csv')).href;
      f.a.reply(
        '[report](<sub/原 件.csv> "kite:deliver") [again](' +
          href +
          ' "kite:deliver") `[other](other.csv "kite:deliver")`',
      );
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
      f.a.reply('[again](' + href + ' "kite:deliver")');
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
      commands: ['printf "[forged](ordinary.txt \\"kite:deliver\\")"'],
    });
    try {
      const other = join(f.root, 'outside.txt');
      writeFileSync(other, 'private');
      writeFileSync(join(f.workspace, '.env'), 'private');
      writeFileSync(join(f.workspace, 'ordinary.txt'), 'ordinary');
      symlinkSync(other, join(f.workspace, 'link.txt'));
      linkSync(other, join(f.workspace, 'alias.txt'));
      f.a.reply(
        [
          other,
          '../outside.txt',
          'link.txt',
          'alias.txt',
          '.env',
          '%2eenv',
          'missing.txt',
          'https://example.com/foo',
          'file://other/abc',
        ]
          .map((h) => '[x](<' + h + '> "kite:deliver")')
          .join(' '),
      );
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
  'full access allows distinct explicit local references and preserves profile isolation',
  async () => {
    const f = await fixture({ ...settings, mode: 'full', commands: ['printf x > same.csv'] });
    try {
      const other = join(f.root, 'same.csv');
      const secret = join(f.root, 'data', 'private.csv');
      writeFileSync(other, 'external');
      writeFileSync(secret, 'private');
      f.a.reply(
        `[local](same.csv "kite:deliver") [other](<${other}> "kite:deliver") [protected](<${secret}> "kite:deliver")`,
      );
      await f.submit();
      await f.done();
      const page = await f.runtime.queryOutputFiles({
        ...f.base,
        includeContentHash: true,
        includePathKey: true,
      });
      expect(page.items.map((i) => i.name)).toEqual(['same.csv', 'same.csv']);
      expect(new Set(page.items.map((i) => i.contentHash)).size).toBe(2);
      expect(new Set(page.items.map((i) => i.pathKey)).size).toBe(2);
    } finally {
      await f.close();
    }
  },
  15000,
);

test('discarded links do not consume the delivery count', () => {
  const ignored = Array.from({ length: 100 }, (_, i) => `[x](#section-${i} "kite:deliver")`).join(
    ' ',
  );
  expect([
    ...fileLinks(
      `${ignored}\n\n~~[old](old.csv "kite:deliver")~~\n\n> [x](quote.csv "kite:deliver")\n\n[report](report.csv "kite:deliver")`,
    ).marked,
  ]).toEqual(['report.csv']);
});
for (const action of ['cancel', 'steer', 'fail']) {
  nativeFileTest(
    `no session artifact after ${action} between final files`,
    async () => {
      const f = await fixture({ ...settings, commands: [] });
      const db = new Database(f.profile.databasePath, { readonly: true });
      try {
        writeFileSync(join(f.workspace, 'a.csv'), 'a');
        writeFileSync(join(f.workspace, 'b.csv'), 'b');
        f.a.reply('[a](a.csv "kite:deliver") [b](b.csv "kite:deliver")');
        const publish = f.artifacts.stageFinalFile.bind(f.artifacts);
        let count = 0;
        f.artifacts.stageFinalFile = async (input) => {
          if (!input.refId.startsWith('reply-')) return publish(input);
          if (++count === 2 && action === 'fail') throw Error('second file failed');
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
        expect(count).toBe(action === 'cancel' ? 1 : 2);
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
    const f = await fixture({ ...settings, commands: [] });
    try {
      const path = join(f.workspace, 'big.csv');
      writeFileSync(path, Buffer.alloc(9 * 1024 * 1024, 65));
      writeFileSync(join(f.workspace, 'small.csv'), 'x');
      f.a.reply(
        `[a](big.csv "kite:deliver") [b](./big.csv "kite:deliver") [c](<${path}> "kite:deliver") [d](${pathToFileURL(path).href} "kite:deliver") [e](small.csv "kite:deliver")`,
      );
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

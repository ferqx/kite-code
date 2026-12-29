import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { linkSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileLinks } from '../../../../packages/agent/src/runtime/final-files';
import { fixture, nativeTest } from './shell-configuration.fixture';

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
  mode: 'auto',
  persistentPermissions: true,
  hostBoundary: true,
  fileReads: true,
  review: 'reject',
} as const;
nativeTest(
  'only final links select immutable snapshots across turns',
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
      f.a.reply('ignored.txt');
      await f.submit('plain', '新任务：grant-plain');
      await f.done('plain');
      expect((await page()).items.length).toBe(2);
    } finally {
      await f.close();
    }
  },
  30000,
);
nativeTest(
  'links confer no read authority over foreign, protected, linked or missing files',
  async () => {
    const f = await fixture({ ...settings, commands: ['printf "[forged](ordinary.txt)"'] });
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
          .map((h) => '[x](<' + h + '>)')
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
      f.a.reply(`[local](same.csv) [other](<${other}>) [protected](<${secret}>)`);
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
  const ignored = Array.from({ length: 100 }, (_, i) => `[x](#section-${i})`).join(' ');
  expect([
    ...fileLinks(`${ignored}\n\n~~[old](old.csv)~~\n\n> [x](quote.csv)\n\n[report](report.csv)`),
  ]).toEqual(['report.csv']);
});
for (const action of ['cancel', 'steer', 'fail']) {
  nativeTest(
    `no session artifact after ${action} between final files`,
    async () => {
      const f = await fixture({ ...settings, commands: ['printf a > a.csv && printf b > b.csv'] });
      const db = new Database(f.profile.databasePath, { readonly: true });
      try {
        f.a.reply('[a](a.csv) [b](b.csv)');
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

nativeTest(
  'canonical aliases count once across deferred artifact verification',
  async () => {
    const f = await fixture({ ...settings, commands: ['pwd'] });
    try {
      const path = join(f.workspace, 'big.csv');
      writeFileSync(path, Buffer.alloc(9 * 1024 * 1024, 65));
      writeFileSync(join(f.workspace, 'small.csv'), 'x');
      f.a.reply(
        `[a](big.csv) [b](./big.csv) [c](<${path}>) [d](${pathToFileURL(path).href}) [e](small.csv)`,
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

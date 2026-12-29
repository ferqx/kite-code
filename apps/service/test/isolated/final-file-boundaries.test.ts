import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { fileLinks } from '../../../../packages/agent/src/runtime/final-files';
import { routeId } from '../../src/user-configuration';
import { fixture, nativeFileTest, nativeTest, until } from './shell-configuration.fixture';

const settings = {
  mode: process.platform === 'win32' ? 'accept_edits' : 'auto',
  review: 'reject',
  persistentPermissions: true,
  hostBoundary: true,
  fileReads: true,
} as const;
const setup = () => fixture({ ...settings, commands: [] });
type Fixture = Awaited<ReturnType<typeof setup>>;
async function refs(f: Fixture) {
  const db = new Database(f.profile.databasePath, { readonly: true });
  try {
    return db.query("SELECT id FROM blob_ref WHERE id LIKE 'reply-%'").all();
  } finally {
    db.close();
  }
}
for (const change of ['trust', 'mode'] as const)
  nativeFileTest(
    'no stale grant after stage: ' + change,
    async () => {
      const f = await setup();
      try {
        writeFileSync(join(f.workspace, 'a.txt'), 'test');
        f.a.reply('[a](a.txt "kite:deliver")');
        const stage = f.artifacts.stageFinalFile.bind(f.artifacts);
        let changed = false;
        f.artifacts.stageFinalFile = async (input) => {
          const result = await stage(input);
          const pm = f.permissionManagement;
          if (change === 'trust') {
            const scope = { ...f.base, workspaceId: 'w' };
            const t = await pm.readTrust(scope);
            await pm.setTrust({
              ...scope,
              commandId: 'revoke',
              trusted: false,
              ifRevision: t.revision,
              canonicalIdentity: t.canonicalIdentity,
              externalReadScopeDigest: t.externalReadScopeDigest,
            });
          } else {
            const m = await pm.readMode(f.base);
            await pm.setMode({
              ...f.base,
              commandId: 'change',
              mode: m.mode === 'accept_edits' ? 'full' : 'accept_edits',
              ifRevision: m.revision,
              ifDefaultRevision: m.defaultRevision,
              makeDefault: false,
            });
          }
          changed = true;
          return result;
        };
        await f.submit();
        await f.done();
        expect(changed).toBe(true);
        expect(await refs(f)).toEqual([]);
        expect((await f.runtime.queryOutputFiles(f.base)).items).toEqual([]);
      } finally {
        await f.close();
      }
    },
    20000,
  );

nativeTest(
  'unresolvable links never block completion or leave partial entries in Full',
  async () => {
    const commands = ['pwd'];
    const f = await fixture({ ...settings, mode: 'full', commands });
    try {
      const invalid =
        '[bad](bad%zz "kite:deliver") [missing](missing.csv "kite:deliver") [directory](. "kite:deliver") [null](%00 "kite:deliver") [uri](file://host/no.csv "kite:deliver")';
      for (const id of ['work', 'next']) {
        if (id === 'next') {
          commands.push('pwd');
          writeFileSync(join(f.workspace, 'valid.csv'), 'saved');
        }
        f.a.reply(
          id === 'work'
            ? invalid
            : invalid + ' [valid](valid.csv "kite:deliver") [absent](gone.csv "kite:deliver")',
        );
        await f.submit(id, id);
        const command = await f.done(id);
        const run = await f.store.getRun((command.receipt as { runId: string }).runId);
        expect(run?.status).toBe('completed');
        const page = await f.runtime.queryOutputFiles(f.base);
        expect(page.items.map((item) => item.name)).toEqual(id === 'work' ? [] : ['valid.csv']);
        expect(await refs(f)).toHaveLength(page.items.length);
      }
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeTest(
  'mixed local links, empty files, excessive bytes, symlink parents, malformed paths',
  async () => {
    const f = await setup();
    try {
      const root = f.workspace;
      mkdirSync(join(root, 'files'));
      writeFileSync(join(root, 'files', 'ok.txt'), 'OK');
      writeFileSync(join(root, 'empty.txt'), '');
      writeFileSync(join(root, 'overflow.bin'), '');
      truncateSync(join(root, 'overflow.bin'), 256 * 1024 * 1024 + 1);
      writeFileSync(join(root, 'space #1.txt'), 'ok');
      writeFileSync(join(root, 'private.pem'), 'secret');
      symlinkSync(join(root, 'files'), join(root, 'via'));
      f.a.reply(
        [
          '[bad](overflow.bin "kite:deliver")',
          '[broken](a%zz "kite:deliver")',
          '[private](private.pem "kite:deliver")',
          '[alias](via/ok.txt "kite:deliver")',
          '[empty](empty.txt "kite:deliver")',
          '[encoded](space%20%231.txt "kite:deliver")',
          '[missing](missing.txt "kite:deliver")',
          '[ok](files/ok.txt "kite:deliver")',
          '[invalid](%00.txt "kite:deliver")',
        ].join(' '),
      );
      await f.submit();
      await f.done();
      const page = await f.runtime.queryOutputFiles(f.base);
      expect(page.items.map((i) => i.name).sort()).toEqual(['empty.txt', 'ok.txt', 'space #1.txt']);
      expect((await refs(f)).length).toBe(3);
      expect(page.items.find((i) => i.name === 'empty.txt')?.size).toBe('0');
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeFileTest(
  '100 valid deliveries after missing files and aliases, sorted and paginated without loss',
  async () => {
    const f = await setup();
    try {
      const links = Array.from({ length: 101 }, (_, i) => {
        const name = 'report-' + i + '.txt';
        writeFileSync(join(f.workspace, name), String(i));
        return '[a](' + name + ' "kite:deliver") [alias](./' + name + ' "kite:deliver")';
      });
      f.a.reply('[no](missing "kite:deliver") ' + links.join(' '));
      await f.submit();
      await f.runtime.waitForCommand('work', { timeoutMs: 45000 });
      const names = new Set<string>();
      let beforeKey: string | undefined;
      do {
        const page = await f.runtime.queryOutputFiles({ ...f.base, limit: 17, beforeKey });
        for (const item of page.items) {
          expect(names.has(item.name)).toBe(false);
          names.add(item.name);
        }
        beforeKey = page.nextCursor;
      } while (beforeKey);
      expect(names.size).toBe(100);
      expect(names.has('report-100.txt')).toBe(false);
      const runId = (await f.runtime.queryOutputFiles(f.base)).items[0]!.ownerRunId;
      const page = await f.runtime.queryOutputFiles({
        ...f.base,
        runId,
        includeReplyKeys: true,
        limit: 50,
      });
      const next = await f.runtime.queryOutputFiles({
        ...f.base,
        runId,
        includeReplyKeys: true,
        beforeKey: page.nextCursor,
        limit: 50,
      });
      expect(
        [...page.items, ...next.items].filter((item) => item.replyTargetKeys?.length === 2),
      ).toHaveLength(100);
      expect((await refs(f)).length).toBe(100);
    } finally {
      await f.close();
    }
  },
  60000,
);

nativeFileTest(
  'cross-session target substitution and cross-subject access are refused after original removal',
  async () => {
    const f = await setup();
    try {
      writeFileSync(join(f.workspace, 'doc.csv'), 'v1');
      f.a.reply('[doc](doc.csv "kite:deliver")');
      await f.submit();
      await f.done();
      const [target] = (await f.runtime.queryOutputFiles(f.base)).items;
      expect(target).toBeDefined();
      const other = { ...f.base, sessionId: 'second' };
      await f.runtime.createSession({
        ...other,
        commandId: 'create-second',
        workspaceId: 'w',
        title: 'other',
      });
      unlinkSync(join(f.workspace, 'doc.csv'));
      expect(
        await f.runtime.resolveOutputFile({ ...other, target: target! }).then(
          () => true,
          () => false,
        ),
      ).toBe(false);
      expect(
        await f.runtime
          .resolveOutputFile({ ...other, target: { ...target!, sessionId: 'second' } })
          .then(
            () => true,
            () => false,
          ),
      ).toBe(false);
      expect(
        await f.runtime
          .resolveOutputFile({ ...f.base, subjectId: 'unknown', target: target! })
          .then(
            () => true,
            () => false,
          ),
      ).toBe(false);
      const file = await f.runtime.resolveOutputFile({ ...f.base, target: target! });
      expect(
        (
          await f.runtime.readArtifact({
            ...f.base,
            refId: file.reference.id,
            scope: file.reference.scope,
          })
        ).content.length,
      ).toBe(2);
    } finally {
      await f.close();
    }
  },
  20000,
);

test('unreferenced definitions, nested formatting, quoted and crossed out examples', () => {
  expect([
    ...fileLinks(
      '[unused]: bogus.txt "kite:deliver"\n\n> [ref]: wrong.csv "kite:deliver"\n\n[**A**][ref]\n\n[ref]: correct.csv "kite:deliver"\n\n~~![x](gone.png "kite:deliver")~~',
    ).marked,
  ]).toEqual(['correct.csv']);
});

nativeTest(
  'a failed project revision must not re-deliver stale bytes as a new file',
  async () => {
    const commands = ['python3 change.py'];
    const f = await fixture({ ...settings, commands });
    try {
      writeFileSync(join(f.workspace, 'original.csv'), 'old');
      writeFileSync(join(f.workspace, 'other.csv'), 'other');
      writeFileSync(
        join(f.workspace, 'change.py'),
        "from pathlib import Path\nPath('original.csv').write_text('broken')\nraise SystemExit(1)\n",
      );
      f.a.reply('[revision](original.csv "kite:deliver") [other](other.csv "kite:deliver")');
      await f.submit();
      await f.done();
      const jobs = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.command',
      );
      expect(jobs[0]?.status).toBe('failed');
      expect(jobs[0]?.result).toMatchObject({ details: { projectRevisions: expect.any(Object) } });
      expect((await f.runtime.queryOutputFiles(f.base)).items.map((x) => x.name)).toEqual([
        'other.csv',
      ]);
      expect((await refs(f)).length).toBe(1);
      writeFileSync(
        join(f.workspace, 'change.py'),
        "from pathlib import Path\nPath('original.csv').write_text('fixed')\n",
      );
      f.a.reply('[revision](original.csv "kite:deliver")');
      await f.submit('next');
      await f.done('next');
      const target = (await f.runtime.queryOutputFiles(f.base)).items.find(
        (i) => i.name === 'original.csv',
      )!;
      const record = await f.runtime.resolveOutputFile({ ...f.base, target });
      const data = await f.runtime.readArtifact({
        ...f.base,
        scope: record.reference.scope,
        refId: record.reference.id,
      });
      expect(Buffer.from(data.content).toString()).toBe('fixed');
    } finally {
      await f.close();
    }
  },
  30000,
);
nativeFileTest(
  'sensitive workspace project inputs are not automatically archived',
  async () => {
    const f = await setup();
    try {
      const names = [
        'credentials.json',
        'Secrets.yaml',
        'id_dsa',
        'id_ed25519.pub',
        'secrets.txt',
        'debug.sqlite',
        'profile.db',
        'identity.pfx',
      ];
      for (const name of names) writeFileSync(join(f.workspace, name), 'synthetic');
      f.a.reply(names.map((n) => '[private](' + n + ' "kite:deliver")').join(' '));
      await f.submit();
      await f.done();
      expect((await f.runtime.queryOutputFiles(f.base)).items.map((r) => r.name)).toEqual([]);
    } finally {
      await f.close();
    }
  },
  15000,
);

nativeFileTest(
  'cold reopen and idempotent command replay keep the original snapshot after source deletion',
  async () => {
    const f = await setup();
    try {
      writeFileSync(join(f.workspace, 'doc.txt'), 'original');
      f.a.reply('[doc](doc.txt "kite:deliver")');
      await f.submit();
      await f.done();
      const [target] = (await f.runtime.queryOutputFiles(f.base)).items;
      const count = f.a.requests.length;
      await f.runtime.close();
      await f.artifacts.close();
      unlinkSync(join(f.workspace, 'doc.txt'));
      const store = await openSqliteStore({
        dataRoot: f.profile.dataRoot,
        profile: f.profile.profile,
      });
      const artifacts = createArtifactStore({ profile: f.profile, store });
      const host = f.createHost();
      const runtime = createRuntime({ ...host, store, artifacts, permissions: host.permissions! });
      host.permissionManagement!(runtime);
      try {
        await runtime.submitCommand({
          ...f.base,
          commandId: 'work',
          request: {
            kind: 'run.start',
            content: '新任务：work',
            modelId: routeId('model', 'model'),
          },
        });
        await runtime.waitForCommand('work', { timeoutMs: 5000 });
        expect(f.a.requests.length).toBe(count);
        const page = await runtime.queryOutputFiles(f.base);
        expect(page.items).toEqual([target!]);
        const record = await runtime.resolveOutputFile({ ...f.base, target: target! });
        const data = await runtime.readArtifact({
          ...f.base,
          refId: record.reference.id,
          scope: record.reference.scope,
        });
        expect(Buffer.from(data.content).toString()).toBe('original');
      } finally {
        await runtime.close();
        await artifacts.close();
      }
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeTest(
  'replaced path after first stage cannot mutate that snapshot or introduce a symlink in the batch',
  async () => {
    const f = await setup();
    try {
      const path = join(f.workspace, 'stable.txt'),
        second = join(f.workspace, 'replace.txt');
      const privatePath = join(f.root, 'outside.txt');
      writeFileSync(path, 'one');
      writeFileSync(second, 'two');
      writeFileSync(privatePath, 'external');
      const stage = f.artifacts.stageFinalFile.bind(f.artifacts);
      f.artifacts.stageFinalFile = async (input) => {
        const ref = await stage(input);
        writeFileSync(path, 'changed');
        unlinkSync(second);
        symlinkSync(privatePath, second);
        return ref;
      };
      f.a.reply('[stable](stable.txt "kite:deliver") [changed](replace.txt "kite:deliver")');
      await f.submit();
      await f.done();
      const page = await f.runtime.queryOutputFiles(f.base);
      expect(page.items.map((i) => i.name)).toEqual(['stable.txt']);
      const record = await f.runtime.resolveOutputFile({ ...f.base, target: page.items[0]! });
      const data = await f.runtime.readArtifact({
        ...f.base,
        refId: record.reference.id,
        scope: record.reference.scope,
      });
      expect(Buffer.from(data.content).toString()).toBe('one');
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeFileTest(
  'a transaction failure on the second delivery rolls back both references and the first delivery',
  async () => {
    const f = await setup();
    const db = new Database(f.profile.databasePath);
    try {
      for (const name of ['a.txt', 'b.txt']) writeFileSync(join(f.workspace, name), name);
      db.run(
        "CREATE TRIGGER reject_last BEFORE INSERT ON extension_record WHEN NEW.content_type='builtin.files.delivery' AND json_extract(NEW.json,'$.name')='b.txt' BEGIN SELECT RAISE(ABORT,'second delivery refused'); END",
      );
      f.a.reply('[a](a.txt "kite:deliver") [b](b.txt "kite:deliver")');
      await f.submit();
      await f.done();
      expect(db.query('SELECT status FROM run').get()).toEqual({ status: 'failed' });
      expect(await refs(f)).toEqual([]);
      expect((await f.runtime.queryOutputFiles(f.base)).items).toEqual([]);
    } finally {
      db.close();
      await f.close();
    }
  },
  20000,
);

nativeFileTest(
  'two independent hosts with identical workspace filenames and command IDs never share references',
  async () => {
    const first = await setup();
    const second = await setup();
    try {
      const hosts = [first, second];
      for (const [i, f] of hosts.entries()) {
        writeFileSync(join(f.workspace, 'shared.csv'), 'private-' + i);
        f.a.reply('[file](shared.csv "kite:deliver")');
      }
      await Promise.all(
        hosts.map(async (f) => {
          await f.submit();
          await f.done();
        }),
      );
      const targets = await Promise.all(
        hosts.map(async (f) => (await f.runtime.queryOutputFiles(f.base)).items[0]!),
      );
      expect(targets[0]?.storeId).not.toBe(targets[1]?.storeId);
      for (const [i, f] of hosts.entries()) {
        const self = await f.runtime.resolveOutputFile({ ...f.base, target: targets[i]! });
        const read = await f.runtime.readArtifact({
          ...f.base,
          scope: self.reference.scope,
          refId: self.reference.id,
        });
        expect(Buffer.from(read.content).toString()).toBe('private-' + i);
        expect(
          await f.runtime.resolveOutputFile({ ...f.base, target: targets[1 - i]! }).then(
            () => true,
            () => false,
          ),
        ).toBe(false);
      }
    } finally {
      await Promise.all([first.close(), second.close()]);
    }
  },
  30000,
);

nativeTest(
  'a hidden read capability cannot be restored by a Markdown link',
  async () => {
    const f = await fixture({ ...settings, fileReads: false, commands: ['pwd'] });
    try {
      writeFileSync(join(f.workspace, 'ordinary.csv'), 'x');
      f.a.reply('[file](ordinary.csv "kite:deliver")');
      await f.submit();
      await f.done();
      expect((await f.runtime.queryOutputFiles(f.base)).items).toEqual([]);
      expect(await refs(f)).toEqual([]);
    } finally {
      await f.close();
    }
  },
  15000,
);

nativeTest(
  'intermediate Shell stdout and inline paths do not become attachments even with a duplicate final link',
  async () => {
    const f = await fixture({
      ...settings,
      commands: ['printf "[x](draft.txt \\"kite:deliver\\")"'],
    });
    try {
      for (const name of ['draft.txt', 'saved.txt', 'snippet.txt'])
        writeFileSync(join(f.workspace, name), name);
      f.a.reply(
        '~~~\n[example](snippet.txt "kite:deliver")\n~~~\n\n[final](saved.txt "kite:deliver") [final](saved.txt "kite:deliver")',
      );
      await f.submit();
      await f.done();
      const items = (await f.runtime.queryOutputFiles(f.base)).items;
      expect(items.map((i) => i.name)).toEqual(['saved.txt']);
      expect((await refs(f)).length).toBe(1);
    } finally {
      await f.close();
    }
  },
  15000,
);

nativeFileTest(
  'nested traversal and encoded separators cannot silently resolve a different local file',
  async () => {
    const f = await setup();
    try {
      writeFileSync(join(f.workspace, 'report.txt'), 'x');
      f.a.reply(
        '[a](absent/../report.txt "kite:deliver") [b](absent/%2E%2E/report.txt "kite:deliver") [c](%2E%2Freport.txt "kite:deliver")',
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

test('candidate ceiling counts distinct local links independently of delivery quota', () => {
  const links = Array.from({ length: 1001 }, (_, i) => `[item](${i}.txt "kite:deliver")`);
  const parsed = fileLinks(
    [
      '[ordinary](other.txt)',
      '[remote](https://example.com "kite:deliver")',
      links[0],
      ...links,
    ].join(' '),
  );
  expect(parsed.marked.size).toBe(1000);
  expect(parsed.linked).toEqual([]);
  expect(parsed.marked.has('999.txt')).toBe(true);
  expect(parsed.marked.has('1000.txt')).toBe(false);
});
nativeTest(
  'a child reply cannot publish a shared file without a final root reference',
  async () => {
    const f = await fixture({
      ...settings,
      mode: 'full',
      child: true,
      command: 'printf written > child.txt',
    });
    try {
      f.a.reply('Done', '[child](child.txt "kite:deliver")');
      await f.submit();
      await f.done();
      const id = await until(async () => {
        const carrier = (await f.store.listExecutions('s')).find((e) => e.childSessionId);
        return carrier?.status === 'succeeded' ? carrier.childSessionId! : undefined;
      });
      await until(async () =>
        (await f.store.listExecutions(id)).find(
          (e) => e.definitionId === 'shell.command' && e.status === 'succeeded',
        ),
      );
      await until(
        async () =>
          (await f.store.listMessages(id, { limit: 1, newestFirst: true }))[0]?.content ===
            '[child](child.txt "kite:deliver")' || undefined,
      );
      expect((await f.runtime.queryOutputFiles({ ...f.base, sessionId: id })).items).toEqual([]);
      expect((await f.runtime.queryOutputFiles(f.base)).items).toEqual([]);
      expect(await refs(f)).toEqual([]);
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeFileTest(
  'object aliases share one delivery but distinct case-sensitive files remain separate',
  async () => {
    const f = await setup();
    try {
      writeFileSync(join(f.workspace, 'report.csv'), 'same');
      const independent = !existsSync(join(f.workspace, 'REPORT.csv'));
      if (independent) writeFileSync(join(f.workspace, 'REPORT.csv'), 'same');
      f.a.reply('[one](report.csv "kite:deliver") [two](REPORT.csv "kite:deliver")');
      await f.submit();
      await f.done();
      const items = (await f.runtime.queryOutputFiles(f.base)).items;
      expect(items).toHaveLength(independent ? 2 : 1);
      const page = await f.runtime.queryOutputFiles({
        ...f.base,
        runId: items[0]!.ownerRunId,
        includeReplyKeys: true,
      });
      const targets = page.items.flatMap((item) => item.replyTargetKeys ?? []);
      expect(new Set(targets).size).toBe(2);
      expect(items.every((item) => !item.replyTargetKeys)).toBe(true);
      expect(await refs(f)).toHaveLength(items.length);
    } finally {
      await f.close();
    }
  },
  15000,
);
for (const correction of ['none', 'in-place', 'replace'] as const)
  nativeTest(
    'failed private write followed by ordinary Shell revision: ' + correction,
    async () => {
      const commands = ['python3 change.py'];
      const f = await fixture({ ...settings, commands, review: 'approve_once' });
      try {
        writeFileSync(join(f.workspace, 'report.csv'), 'old');
        writeFileSync(
          join(f.workspace, 'change.py'),
          "open('report.csv','w').write('broken')\nraise SystemExit(1)",
        );
        if (correction !== 'none') {
          writeFileSync(
            join(f.workspace, 'fix.py'),
            correction === 'in-place'
              ? "open('report.csv','w').write('fixed')"
              : "from pathlib import Path\np=Path('temp.csv')\np.write_text('fixed')\np.replace('report.csv')",
          );
          commands.push('/usr/bin/python3 fix.py');
        }
        f.a.reply('[file](report.csv "kite:deliver") [alternate](REPORT.csv "kite:deliver")');
        await f.submit();
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (e) => e.definitionId === 'shell.command',
        );
        expect(jobs.map((j) => j.status)).toEqual(
          correction === 'none' ? ['failed'] : ['failed', 'succeeded'],
        );
        const items = (await f.runtime.queryOutputFiles(f.base)).items;
        expect(items).toHaveLength(correction === 'none' ? 0 : 1);
        expect(await refs(f)).toHaveLength(items.length);
        if (items[0]) {
          const file = await f.runtime.resolveOutputFile({ ...f.base, target: items[0] });
          expect(file.reference.hash).toBe(
            new Bun.CryptoHasher('sha256').update('fixed').digest('hex'),
          );
        }
      } finally {
        await f.close();
      }
    },
    20000,
  );

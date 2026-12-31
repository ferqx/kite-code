import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join, sep } from 'node:path';
import { AgentClient } from '@kite-ai/client';
import { startService } from '../../src';
import { fixture, nativeTest, until } from './shell-configuration.fixture';

const options = {
  fileReads: true,
  persistentPermissions: true,
  hostBoundary: true,
  mode: 'auto',
  review: 'reject',
} as const;
nativeTest(
  'a relative final link keeps the root origin even in a subdirectory',
  async () => {
    const name = '城市通勤.pptx';
    const f = await fixture({ ...options, commands: ['test "$(cat 城市通勤.pptx)" = decoy'] });
    try {
      const dir = join(f.workspace, 'reports');
      mkdirSync(dir);
      writeFileSync(join(dir, name), 'decoy');
      f.a.reply(() => {
        writeFileSync(join(f.workspace, name), 'root');
        return '[root](城市通勤.pptx)';
      });
      f.a.workdir(dir);
      await f.submit();
      await f.done();
      const job = (await f.store.listExecutions('s')).find(
        (e) => e.definitionId === 'shell.command',
      );
      expect(job?.status).toBe('succeeded');
      const target = await until(async () => (await f.runtime.queryOutputFiles(f.base)).items[0]);
      const record = await f.runtime.resolveOutputFile({ ...f.base, target });
      expect(record.reference.hash).toBe(createHash('sha256').update('root').digest('hex'));
    } finally {
      await f.close();
    }
  },
  30000,
);

for (const subdir of ['', 'reports']) {
  nativeTest(
    `final link binds the exact saved file with explicit workdir "${subdir || '.'}"`,
    async () => {
      const name = '统计 #1 (已核对).xlsx';
      const f = await fixture({ ...options, commands: [`test "$(cat '${name}')" = saved`] });
      try {
        const dir = join(f.workspace, subdir);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(f.workspace, name), 'other');
        writeFileSync(join(dir, name), 'saved');
        f.a.workdir(dir);
        f.a.reply(() => {
          writeFileSync(join(dir, name), 'saved');
          return `[file](<${join(subdir, name).replace('#', '%23')}>)`;
        });
        await f.submit();
        await f.done();
        const target = await until(async () => (await f.runtime.queryOutputFiles(f.base)).items[0]);
        const record = await f.runtime.resolveOutputFile({ ...f.base, target });
        expect(target.replyKeys).toBeUndefined();
        const runPage = await f.runtime.queryOutputFiles({
          ...f.base,
          runId: target.ownerRunId,
          includeReplyKeys: true,
          includePathKey: true,
        });
        const keys = [join(subdir, name), join(dir, name)].map((path) =>
          createHash('sha256')
            .update(JSON.stringify([target.storeId, 's', path.split(sep).join('/')]))
            .digest('hex'),
        );
        expect(runPage.items[0]?.replyKeys).toEqual(keys);
        const rootKey = createHash('sha256')
          .update(JSON.stringify([target.storeId, 's', 'collection', name]))
          .digest('hex');
        expect(runPage.items[0]?.pathKey === rootKey).toBe(!subdir);
        expect(JSON.stringify(runPage)).not.toContain(f.workspace);
        expect((await f.runtime.getExecution(record.sourceExecutionId))?.kind).toBe('model');
        writeFileSync(join(dir, name), 'edited');
        const archived = await f.runtime.readArtifact({
          ...f.base,
          refId: record.reference.id,
          scope: record.reference.scope,
        });
        expect(new TextDecoder().decode(archived.content)).toBe('saved');
      } finally {
        await f.close();
      }
    },
    30000,
  );
}

nativeTest(
  'a failed project write cannot stage its previous bytes as a revision or prevent unrelated delivery',
  async () => {
    const name = '统计表.xlsx';
    const commands = ['python3 fix.py'];
    const f = await fixture({ ...options, commands });
    try {
      writeFileSync(join(f.workspace, name), 'old');
      f.a.reply(() => {
        utimesSync(join(f.workspace, name), new Date(), new Date());
        writeFileSync(join(f.workspace, 'other.xlsx'), 'other');
        return '[x](统计表.xlsx) [other](other.xlsx)';
      });
      writeFileSync(
        join(f.workspace, 'fix.py'),
        "from pathlib import Path\nPath('统计表.xlsx').write_bytes(b'new')\n",
      );
      await f.submit();
      await f.runtime.waitForCommand('work', { timeoutMs: 20000 });
      const jobs = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.command',
      );
      expect(jobs[0]?.result).toMatchObject({ content: 'project_changes_not_published' });
      expect(readFileSync(join(f.workspace, name), 'utf8')).toBe('old');
      const files = await until(async () => {
        const page = await f.runtime.queryOutputFiles(f.base);
        return page.items.some((i) => i.name === 'other.xlsx') ? page.items : undefined;
      });
      expect(jobs).toHaveLength(1);

      expect(files.map((i) => i.name)).toEqual(['other.xlsx']);
      commands.splice(0, commands.length, 'cat 统计表.xlsx');
      f.a.reply(() => {
        writeFileSync(join(f.workspace, name), 'revised');
        return '[x](统计表.xlsx)';
      });
      await f.submit('next');
      await f.done('next');
      const next = await until(async () =>
        (await f.runtime.queryOutputFiles(f.base)).items.find((i) => i.name === name),
      );
      expect(next.ownerRunId).not.toBe(files[0]!.ownerRunId);
    } finally {
      await f.close();
    }
  },
  35000,
);

nativeTest(
  'final file snapshots become visible together through both HTTP reads',
  async () => {
    const name = '最终 版.pptx';
    const f = await fixture({
      ...options,

      fileReads: true,
      commands: [`printf version1 > '${name}'`],
    });
    f.a.reply(`[report](<${name}>)`);
    let staged = false;
    const gate = Promise.withResolvers<void>();
    const stageFile = f.artifacts.stageFinalFile.bind(f.artifacts);
    f.artifacts.stageFinalFile = async (input) => {
      const ref = await stageFile(input);
      staged = true;
      await gate.promise;
      return ref;
    };
    const profile = {
      dataRoot: f.profile.dataRoot,
      name: f.profile.profile,
      accessKey: f.profile.profileAccessKey,
    };
    const service = await startService({
      runtime: f.runtime,
      permissionManagement: f.permissionManagement,
      subjectId: f.base.subjectId,
      profile,
      buildId: 'document-delivery',
    });
    try {
      const client = new AgentClient({
        endpoint: service.endpoint,
        token: service.bootstrap.token,
        expected: { profile, apiMajor: 1, requiredCapabilities: ['commands', 'output_files'] },
      });
      await client.connect();
      const scope = { storeId: f.base.expectedStoreId, sessionId: 's' };
      await f.submit();
      await until(async () => staged || undefined);
      const jobs = (await f.store.listExecutions('s')).filter(
        (j) => j.definitionId === 'shell.command',
      );
      expect(jobs.map((j) => j.status)).toEqual(['succeeded']);
      expect((await client.queryOutputFiles({ scope })).items).toEqual([]);
      expect(readFileSync(join(f.workspace, name), 'utf8')).toBe('version1');
      writeFileSync(join(f.workspace, name), 'version2');
      gate.resolve();
      await f.done();
      const target = await until(async () => (await client.queryOutputFiles({ scope })).items[0]);
      expect(target.replyKeys).toBeUndefined();
      const runId = target.ownerRunId;
      const page = await client.queryOutputFiles({ scope, runId });
      expect(page.items).toHaveLength(1);
      expect(page.items[0]?.replyKeys).toHaveLength(2);
      const session = (await f.store.getSession('s'))!;
      const query = {
        storeId: scope.storeId,
        contextSelectionId: session.contextSelectionId,
        upperSeq: session.nextSeq,
      };
      const history = await client.readConversationWindow('s', query);
      expect(history.outputs?.find((o) => o.runId === runId)?.items).toMatchObject(page.items);
      const old = await fetch(
        `${service.endpoint}/v1/sessions/s/conversation-window?${new URLSearchParams(query)}`,
        {
          headers: {
            authorization: `Bearer ${service.bootstrap.token}`,
            'x-kite-conversation-output-files': '1',
          },
        },
      );
      expect(old.ok).toBe(true);
      const previous = await old.json();
      expect(previous.outputs[0].items[0].fileId).toBe(target.fileId);
      expect(JSON.stringify(previous.outputs)).not.toContain('replyKeys');
      const record = await f.runtime.resolveOutputFile({ ...f.base, target });
      expect(record.reference.hash).toBe(createHash('sha256').update('version1').digest('hex'));
      expect(
        (await f.store.listExecutions('s')).filter((j) => j.definitionId === 'shell.command'),
      ).toHaveLength(1);
    } finally {
      gate.resolve();
      await service.close();
      await f.close();
    }
  },
  30000,
);

nativeTest(
  'same-named deliveries from different directories remain distinct through serial updates',
  async () => {
    const a = 'a/report.xlsx',
      b = 'b/report.xlsx';
    const f = await fixture({ ...options, commands: ['pwd'] });
    try {
      f.a.reply(() => {
        for (const dir of ['a', 'b']) {
          mkdirSync(join(f.workspace, dir));
          writeFileSync(join(f.workspace, dir, 'report.xlsx'), 'same bytes');
        }
        return `[a](${a}) [b](${b}) [again](${a})`;
      });
      await f.submit();
      await f.done();
      const page = await f.runtime.queryOutputFiles({ ...f.base, includePathKey: true });
      expect(page.collections).toEqual([]);
      expect(page.items).toHaveLength(2);
      expect(new Set(page.items.map((i) => i.pathKey)).size).toBe(2);
      const records = await Promise.all(
        page.items.map((target) => f.runtime.resolveOutputFile({ ...f.base, target })),
      );
      expect(new Set(records.map((r) => r.sourceExecutionId)).size).toBe(1);
      f.a.reply(() => {
        writeFileSync(join(f.workspace, b), 'changed');
        return `[b](${b})`;
      });
      await f.submit('next');
      await f.done('next');
      const edited = await f.runtime.queryOutputFiles({ ...f.base, includePathKey: true });
      expect(edited.items).toHaveLength(3);
      expect(new Set(edited.items.map((i) => i.pathKey)).size).toBe(2);
    } finally {
      await f.close();
    }
  },
  30000,
);

nativeTest(
  'a later successful project correction clears the same-turn conflict for that path',
  async () => {
    const name = 'report.md';
    const f = await fixture({
      ...options,
      commands: ['python3 broken.py', 'python3 correct.py'],
    });
    try {
      f.a.reply('[correct](report.md)');
      writeFileSync(join(f.workspace, name), 'original');
      for (const [script, text, exit] of [
        ['broken', 'incomplete', 1],
        ['correct', 'final', 0],
      ] as const)
        writeFileSync(
          join(f.workspace, script + '.py'),
          `from pathlib import Path\nPath('report.md').write_text('${text}')\nraise SystemExit(${exit})\n`,
        );
      await f.submit();
      await f.runtime.waitForCommand('work', { timeoutMs: 20000 });
      const jobs = (await f.store.listExecutions('s')).filter(
        (j) => j.definitionId === 'shell.command',
      );
      expect(jobs.map((j) => j.status)).toEqual(['failed', 'succeeded']);

      const target = await until(async () => (await f.runtime.queryOutputFiles(f.base)).items[0]);
      const record = await f.runtime.resolveOutputFile({ ...f.base, target });
      expect(record.reference.hash).toBe(createHash('sha256').update('final').digest('hex'));
    } finally {
      await f.close();
    }
  },
  30000,
);

for (const action of ["write_bytes(b'new')", 'unlink()']) {
  nativeTest(
    `a nonzero project process cannot deliver the unchanged original after ${action}`,
    async () => {
      const f = await fixture({
        ...options,
        commands: ['python3 change.py'],
      });
      try {
        f.a.reply(() => {
          utimesSync(join(f.workspace, 'report.xlsx'), new Date(), new Date());
          return '[x](report.xlsx)';
        });
        writeFileSync(join(f.workspace, 'report.xlsx'), 'original');
        writeFileSync(
          join(f.workspace, 'change.py'),
          `from pathlib import Path\nPath('report.xlsx').${action}\nraise SystemExit(4)\n`,
        );
        await f.submit();
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (j) => j.definitionId === 'shell.command',
        );
        expect(jobs[0]?.status).toBe('failed');

        expect(readFileSync(join(f.workspace, 'report.xlsx'), 'utf8')).toBe('original');
        expect((await f.runtime.queryOutputFiles(f.base)).items).toEqual([]);
      } finally {
        await f.close();
      }
    },
    30000,
  );
}

nativeTest(
  'an absolute report link does not publish a neighboring HTML preview',
  async () => {
    const f = await fixture({
      ...options,
      commands: ['printf synthetic > report.xlsx && printf private > preview.html'],
    });
    try {
      f.a.reply(`[report](<${join(f.workspace, 'report.xlsx')}>)`);
      await f.submit();
      await f.done();
      expect(readFileSync(join(f.workspace, 'preview.html'), 'utf8')).toBe('private');
      expect((await f.runtime.queryOutputFiles(f.base)).items.map((i) => i.name)).toEqual([
        'report.xlsx',
      ]);
      expect(f.a.reviews).toEqual([]);
    } finally {
      await f.close();
    }
  },
  20000,
);

for (const scenario of [
  'pipelines',
  'serial edits',
  'replaced original',
  'moved original',
] as const)
  nativeTest(
    'ordinary cross-turn access with ' + scenario,
    async () => {
      const commands = ['printf first > local.txt && printf archived > missing.txt'];
      const f = await fixture({ ...options, commands });
      try {
        f.a.reply('[old](local.txt) [second](missing.txt)');
        await f.submit();
        await f.done();
        const first = (await f.runtime.queryOutputFiles(f.base)).items;
        expect(first).toHaveLength(2);
        const local = join(f.workspace, 'local.txt');
        if (scenario === 'moved original')
          renameSync(join(f.workspace, 'missing.txt'), join(f.workspace, 'moved.txt'));
        if (scenario === 'replaced original') renameSync(local, join(f.workspace, 'backup.txt'));
        writeFileSync(local, 'edited');
        const next =
          scenario === 'pipelines'
            ? [
                'cat local.txt | tr a-z A-Z > result.txt',
                "if test -s result.txt; then sh -c 'cat result.txt > copy.txt'; fi",
              ]
            : scenario === 'serial edits'
              ? ['printf 2 >> local.txt', 'printf 3 >> local.txt']
              : [
                  scenario === 'moved original'
                    ? 'test ! -e missing.txt && cat local.txt > result.txt'
                    : 'cat local.txt > result.txt',
                ];
        commands.splice(0, commands.length, ...next);
        const name =
          scenario === 'serial edits'
            ? 'local.txt'
            : scenario === 'pipelines'
              ? 'copy.txt'
              : 'result.txt';
        f.a.reply(`[new](${name})`);
        await f.submit('next');
        await f.done('next');
        expect(
          (await f.store.listExecutions('s'))
            .filter((e) => e.definitionId === 'shell.command')
            .map((e) => e.status),
        ).toEqual(Array(next.length + 1).fill('succeeded'));
        expect(readFileSync(join(f.workspace, name), 'utf8')).toBe(
          scenario === 'serial edits' ? 'edited23' : scenario === 'pipelines' ? 'EDITED' : 'edited',
        );
        if (scenario === 'moved original')
          expect(existsSync(join(f.workspace, 'missing.txt'))).toBe(false);
        if (scenario === 'replaced original')
          expect(readFileSync(join(f.workspace, 'backup.txt'), 'utf8')).toBe('first');
        expect((await f.runtime.queryOutputFiles(f.base)).items).toHaveLength(3);
        for (const target of first) {
          const old = await f.runtime.resolveOutputFile({ ...f.base, target });
          const bytes = await f.runtime.readArtifact({
            ...f.base,
            refId: old.reference.id,
            scope: old.reference.scope,
          });
          expect(new TextDecoder().decode(bytes.content)).toBe(
            target.name === 'local.txt' ? 'first' : 'archived',
          );
        }
      } finally {
        await f.close();
      }
    },
    20000,
  );

nativeTest(
  'Auto publishes new Office documents from an offline project script and archives the linked deck',
  async () => {
    const f = await fixture({ ...options, commands: ['python3 build.py'] });
    try {
      const name = '年终进度汇报模板.pptx';
      const cli = join(
        import.meta.dir,
        '../../../../packages/agent/dist/platform/process/tools/officecli',
      );
      for (const extension of ['docx', 'xlsx', 'pptx']) {
        const created = Bun.spawnSync([cli, 'create', 'source.' + extension], {
          cwd: f.workspace,
          env: {
            HOME: f.workspace,
            PATH: '/usr/bin:/bin',
            OFFICECLI_NO_AUTO_RESIDENT: '1',
            OFFICECLI_SKIP_UPDATE: '1',
          },
        });
        expect(created.exitCode, created.stderr.toString()).toBe(0);
      }
      writeFileSync(
        join(f.workspace, 'build.py'),
        `from pathlib import Path
for path in ['年终进度汇报模板.pptx', '表.xlsx', '报告.docx']:
    Path(path).write_bytes(Path('source' + Path(path).suffix).read_bytes())
`,
      );
      f.a.workdir(f.workspace);
      f.a.reply(`[PPT](${name})`);
      await f.submit();
      await f.done();
      const jobs = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.command',
      );
      expect(jobs.map((job) => job.status)).toEqual(['succeeded']);
      for (const file of [name, '表.xlsx', '报告.docx'])
        expect(readFileSync(join(f.workspace, file))).toEqual(
          readFileSync(join(f.workspace, 'source.' + file.split('.').at(-1))),
        );
      const files = (await f.runtime.queryOutputFiles(f.base)).items;
      expect(files.map((file) => file.name)).toEqual([name]);
      const record = await f.runtime.resolveOutputFile({ ...f.base, target: files[0]! });
      expect(record.reference.hash).toBe(
        createHash('sha256')
          .update(readFileSync(join(f.workspace, name)))
          .digest('hex'),
      );
    } finally {
      await f.close();
    }
  },
  30000,
);

nativeTest(
  'Python and Node save equivalent data in new and existing directories, independent of preview support',
  async () => {
    const f = await fixture({
      ...options,
      packagePath: process.env.PATH,
      commands: ['python3 export.py', 'node export.js'],
    });
    try {
      const bytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
        'base64',
      );
      writeFileSync(join(f.workspace, 'input.png'), bytes);
      const video = readFileSync(
        join(import.meta.dir, '../../../desktop/test/fixtures/media/playback.mp4'),
      );
      writeFileSync(join(f.workspace, 'input.mp4'), video);
      writeFileSync(
        join(f.workspace, 'export.py'),
        `from pathlib import Path
import zipfile, wave
d=Path("输出")
d.mkdir()
(d/"movie.mp4").write_bytes(Path("input.mp4").read_bytes())
with wave.open(str(d/"silence.wav"),"wb") as w:
    w.setparams((1,2,8000,0,"NONE",""))
    w.writeframes(bytes(16000))
(d/"image.png").write_bytes(Path("input.png").read_bytes())
with zipfile.ZipFile(d/"bundle.zip","w") as z:
    z.write("input.png")
`,
      );
      writeFileSync(
        join(f.workspace, 'export.js'),
        `const fs=require('fs');
fs.copyFileSync('input.png','输出/second.png');
fs.writeFileSync('输出/data.custom', Buffer.from([0,1,2]));`,
      );
      f.a.reply(
        '[png](输出/image.png) [zip](输出/bundle.zip) [data](输出/data.custom) [video](输出/movie.mp4) [audio](输出/silence.wav)',
      );
      await f.submit();
      await f.runtime.waitForCommand('work', { timeoutMs: 24000 });
      const jobs = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.command',
      );
      expect(
        jobs.map((j) => j.status),
        JSON.stringify(jobs.map((j) => j.result)).slice(0, 800),
      ).toEqual(['succeeded', 'succeeded']);
      const output = join(f.workspace, '输出');
      for (const name of ['image.png', 'second.png'])
        expect(readFileSync(join(output, name))).toEqual(bytes);
      expect(readFileSync(join(output, 'movie.mp4'))).toEqual(video);
      const audio = readFileSync(join(output, 'silence.wav'));
      expect(audio.subarray(0, 4).toString()).toBe('RIFF');
      expect(audio.subarray(44).equals(Buffer.alloc(16000))).toBeTrue();
      expect(readFileSync(join(output, 'data.custom'))).toEqual(Buffer.from([0, 1, 2]));
      const unzipped = Bun.spawnSync([
        '/usr/bin/unzip',
        '-p',
        join(output, 'bundle.zip'),
        'input.png',
      ]);
      expect(unzipped.exitCode).toBe(0);
      expect(unzipped.stdout).toEqual(bytes);
      expect((await f.runtime.queryOutputFiles(f.base)).items.map((i) => i.name)).toEqual([
        'image.png',
      ]);
    } finally {
      await f.close();
    }
  },
  30000,
);

nativeTest(
  'multiple journal batches publish in one execution',
  async () => {
    const f = await fixture({ ...options, commands: ['python3 export.py'] });
    try {
      writeFileSync(
        join(f.workspace, 'export.py'),
        "for i in range(129): open(str(i)+'.raw','wb').close()",
      );
      await f.submit();
      await f.done();
      const jobs = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.command',
      );
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.status).toBe('succeeded');
      for (let i = 0; i < 129; i++) expect(existsSync(join(f.workspace, i + '.raw'))).toBeTrue();
    } finally {
      await f.close();
    }
  },
  30000,
);

nativeTest(
  'large originals survive the next isolated command, only the small linked file is archived',
  async () => {
    const f = await fixture({ ...options, commands: ['python3 create.py', 'python3 check.py'] });
    try {
      writeFileSync(
        join(f.workspace, 'create.py'),
        `with open("large.pdf","wb") as f:
    f.write(b"%PDF-1.7\\n")
    f.seek(257 * 1024 * 1024)
    f.write(b"%%EOF")
`,
      );
      writeFileSync(
        join(f.workspace, 'check.py'),
        `from pathlib import Path
with open("large.pdf","rb") as f:
    assert f.read(8)==b"%PDF-1.7"
    f.seek(-5,2)
    assert f.read()==b"%%EOF"
Path("checked.txt").write_text("ok")
`,
      );
      f.a.reply('[original](large.pdf) [check](checked.txt)');
      await f.submit();
      await f.runtime.waitForCommand('work', { timeoutMs: 85000 });
      const jobs = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.command',
      );
      expect(jobs.map((j) => j.status)).toEqual(['succeeded', 'succeeded']);
      expect(statSync(join(f.workspace, 'large.pdf')).size).toBe(257 * 1024 * 1024 + 5);
      expect(readFileSync(join(f.workspace, 'checked.txt'), 'utf8')).toBe('ok');
      expect((await f.runtime.queryOutputFiles(f.base)).items.map((i) => i.name)).toEqual([
        'checked.txt',
      ]);
    } finally {
      await f.close();
    }
  },
  90000,
);

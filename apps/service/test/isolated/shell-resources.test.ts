import { expect } from 'bun:test';
import { mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { routeId } from '../../src/user-configuration';
import { fixture, nativeTest, until } from './shell-configuration.fixture';

const settings = {
  persistentPermissions: true,
  fileReads: true,
  hostBoundary: true,
  mode: 'auto',
  review: 'reject',
} as const;
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Input = Awaited<ReturnType<Fixture['runtime']['uploadInputFile']>>;
async function prepare(f: Fixture, commandId: string, files: Input[]) {
  const { expectedStoreId, sessionId: targetSessionId, subjectId } = f.base;
  await f.runtime.prepareWorkingInputs({
    expectedStoreId,
    targetSessionId,
    subjectId,
    commandId,
    files,
  });
  return Promise.all(
    files.map(async (file) => {
      const input = await f.store.getWorkingInput({
        ...f.base,
        commandId,
        importId: file.reference!.id.slice('input-file-'.length),
      });
      return join(f.workspace, input!.workingRelativePath);
    }),
  );
}
async function submit(f: Fixture, id: string, files: Input[]) {
  await f.runtime.submitCommand({
    ...f.base,
    commandId: id,
    request: {
      kind: 'run.start',
      modelId: routeId('model', 'model'),
      content: `新任务：grant-${id}`,
      files,
    },
  });
  await f.done(id);
}
async function jobs(f: Fixture) {
  return (await f.store.listExecutions('s')).filter((j) => j.definitionId === 'shell.command');
}
nativeTest(
  'ordinary shell uses selected upload paths and reuses an explicitly selected delivery without office programs',
  async () => {
    const scripts: string[] = [];
    const f = await fixture({ ...settings, commands: scripts });
    try {
      const upload = await f.runtime.uploadInputFile({
        ...f.base,
        id: 'one',
        name: 'raw data.log',
        mediaType: 'text/plain',
        content: [Buffer.from('alpha')],
      });
      const [path] = await prepare(f, 'original', [upload]);
      const sibling = join(dirname(path!), 'private');
      writeFileSync(sibling, 'secret');
      scripts.push(`set -eu
      src='${path}'
      test -z "${'$'}{KITE_DOCUMENTS_HELPER-}"
      if cat '${sibling}'; then exit 1; fi
      if printf bad > "$src"; then exit 2; fi
      /bin/sh -c 'cat "$1"' worker "$src" > raw
      test "$(cat raw)" = alpha
      tr a-z A-Z < raw > "result.dat"
      printf intermediate > draft`);
      f.a.reply('[result](result.dat)');
      await submit(f, 'original', [upload]);
      const initial = await jobs(f);
      expect(
        initial.map((x) => x.status),
        JSON.stringify(initial.map((j) => j.result)).slice(0, 650),
      ).toEqual(['succeeded']);
      expect(readFileSync(path!, 'utf8')).toBe('alpha');
      const source = await until(async () => (await f.runtime.queryOutputFiles(f.base)).items[0]);
      expect(source.name).toBe('result.dat');
      writeFileSync(join(f.workspace, source.name), 'unrelated');
      const selected = await f.runtime.prepareInputFromOutput({
        expectedStoreId: f.base.expectedStoreId,
        targetSessionId: 's',
        subjectId: 'user',
        importId: 'again',
        source,
        preparationId: 'picked',
      });
      const [next] = await prepare(f, 'second', [selected]);
      scripts.splice(
        0,
        scripts.length,
        `set -eu
      if cat '${path}'; then exit 3; fi
      test ! -e previous
      test "$(cat '${next}')" = ALPHA
      mkdir "sub"
      cp '${next}' "sub/answer.bin"`,
      );
      const beforeSelected = f.a.requests.length;
      f.a.reply('[answer](sub/answer.bin)');
      await submit(f, 'second', [selected]);
      expect(JSON.stringify(f.a.requests[beforeSelected])).not.toContain('current_task');
      expect((await jobs(f)).map((j) => j.status)).toEqual(['succeeded', 'succeeded']);
      const result = await until(async () =>
        (await f.runtime.queryOutputFiles(f.base)).items.find((e) => e.name === 'answer.bin'),
      );
      const file = await f.runtime.resolveOutputFile({ ...f.base, target: result });
      const got = await f.runtime.readArtifact({
        ...f.base,
        scope: file.reference.scope,
        refId: file.reference.id,
      });
      expect(Buffer.from(got.content).toString()).toBe('ALPHA');
      scripts.splice(
        0,
        scripts.length,
        `if cat '${next}'; then exit 1; fi; printf ok`,
        `printf bad > "bad.txt"; exit 4`,
      );
      f.a.reply('finished');
      await f.submit('third', '新任务：next');
      await f.done('third');
      expect((await jobs(f)).map((j) => j.status)).toEqual([
        'succeeded',
        'succeeded',
        'succeeded',
        'failed',
      ]);
      expect((await f.runtime.queryOutputFiles(f.base)).items.map((i) => i.name).sort()).toEqual([
        'answer.bin',
        'result.dat',
      ]);
      expect(f.a.reviews).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  30000,
);

for (const link of [true, false])
  nativeTest(
    'workspace rejects replaced input and does not grant its parent, symlink=' + link,
    async () => {
      const scripts: string[] = [];
      const f = await fixture({ ...settings, commands: scripts });
      try {
        const upload = await f.runtime.uploadInputFile({
          ...f.base,
          id: 'swap',
          name: 'private.txt',
          mediaType: 'text/plain',
          content: [Buffer.from('original')],
        });
        const [path] = await prepare(f, 'swap', [upload]);
        const outside = join(f.workspace, 'other');
        writeFileSync(outside, 'outside');
        renameSync(path!, path! + '.previous');
        if (link) symlinkSync(outside, path!);
        else writeFileSync(path!, 'replacement');
        scripts.push(`cat '${path}' > "unexpected"`);
        await submit(f, 'swap', [upload]);
        const list = await jobs(f);
        expect(list.map((j) => j.status)).toEqual(['failed']);
        expect(list[0]?.result).toMatchObject({ content: 'shell_input_changed' });
        expect((await f.runtime.queryOutputFiles(f.base)).items).toHaveLength(0);
        expect(readFileSync(outside, 'utf8')).toBe('outside');
      } finally {
        await f.close();
      }
    },
    20000,
  );

nativeTest(
  'a script can combine binary inputs with identical names using ordinary paths',
  async () => {
    const scripts: string[] = [];
    const f = await fixture({ ...settings, commands: scripts });
    try {
      const uploads = await Promise.all(
        ['left', 'right'].map((id, index) =>
          f.runtime.uploadInputFile({
            ...f.base,
            id,
            name: '样本 01.bin',
            mediaType: 'application/octet-stream',
            content: [Buffer.from([0, index, 255])],
          }),
        ),
      );
      const paths = await prepare(f, 'combine', uploads);
      expect(paths[0]).not.toBe(paths[1]);
      scripts.push(`set -eu
python3 - '${paths[0]}' '${paths[1]}' <<'PY'
import os,sys
with open('both.bin','xb') as result:
    for arg in sys.argv[1:]:
        with open(arg,'rb') as source:
            result.write(source.read())
PY`);
      f.a.reply('[binary](both.bin)');
      await submit(f, 'combine', uploads);
      const executed = await jobs(f);
      const out =
        executed[0] &&
        (await f.store.listExecutionOutput({
          executionId: executed[0].id,
          afterSeq: '0',
          limit: 10,
        }));
      expect(
        executed.map((j) => j.status),
        JSON.stringify(out?.items)?.slice(0, 950),
      ).toEqual(['succeeded']);
      const target = await until(async () => (await f.runtime.queryOutputFiles(f.base)).items[0]);
      const file = await f.runtime.resolveOutputFile({ ...f.base, target });
      const got = await f.runtime.readArtifact({
        ...f.base,
        scope: file.reference.scope,
        refId: file.reference.id,
      });
      expect([...got.content]).toEqual([0, 0, 255, 0, 1, 255]);
      expect(f.a.reviews).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  20000,
);

for (const mode of ['auto', 'accept_edits', 'full'] as const)
  nativeTest(
    'the same uploaded object is read-only across launch plans in ' + mode,
    async () => {
      const commands: string[] = [];
      const f = await fixture({ ...settings, mode, commands });
      try {
        const input = await f.runtime.uploadInputFile({
          ...f.base,
          id: 'src',
          name: 'data.txt',
          mediaType: 'text/plain',
          content: [Buffer.from('allowed')],
        });
        const [path] = await prepare(f, 'matrix', [input]);
        const sibling = join(dirname(path!), 'private');
        writeFileSync(sibling, 'other');
        writeFileSync(
          join(f.workspace, 'read.py'),
          `from pathlib import Path
source=Path(${JSON.stringify(path)})
print(source.read_text())
try: source.with_name('private').read_text()
except PermissionError: pass
else: raise AssertionError('unselected sibling readable')
try: source.write_text('bad')
except PermissionError: pass
else: raise AssertionError('selected input writable')`,
        );
        commands.push(
          `cat '${path}'`,
          `python3 -c "print(open('${path}').read())"`,
          'python3 read.py',
          `src='${path}'; /bin/sh -c 'cat "$1"' worker "$src"`,
        );
        await submit(f, 'matrix', [input]);
        const rows = await jobs(f);
        expect(rows.map((j) => j.status)).toEqual(commands.map(() => 'succeeded'));
        for (const j of rows) {
          const page = await f.store.listExecutionOutput({
            executionId: j.id,
            afterSeq: '0',
            limit: 16,
          });
          expect(
            page.items
              .filter((x) => x.stream === 'stdout')
              .map((x) => x.content)
              .join('')
              .trim(),
          ).toBe('allowed');
        }
        expect(readFileSync(path!, 'utf8')).toBe('allowed');
        expect(readFileSync(sibling, 'utf8')).toBe('other');
      } finally {
        await f.close();
      }
    },
    30000,
  );
nativeTest(
  'an ordinary workdir change keeps the authorized absolute input',
  async () => {
    const commands: string[] = [];
    const f = await fixture({ ...settings, commands });
    try {
      const input = await f.runtime.uploadInputFile({
        ...f.base,
        id: 'one',
        name: 'doc.txt',
        mediaType: 'text/plain',
        content: [Buffer.from('text')],
      });
      const [path] = await prepare(f, 'nested', [input]);
      mkdirSync(join(f.workspace, 'nested'));
      f.a.workdir('nested');
      commands.push(`cat '${path}' > result.txt`);
      await submit(f, 'nested', [input]);
      expect((await jobs(f))[0]?.status).toBe('succeeded');
      expect(readFileSync(join(f.workspace, 'nested/result.txt'), 'utf8')).toBe('text');
    } finally {
      await f.close();
    }
  },
  15000,
);

nativeTest(
  'a process with selected inputs cannot replay them under a recovery grant',
  async () => {
    const f = await fixture({ ...settings, commands: ['/usr/bin/python3 probe.py'] });
    try {
      const upload = await f.runtime.uploadInputFile({
        ...f.base,
        id: 'private',
        name: 'source.txt',
        mediaType: 'text/plain',
        content: [Buffer.from('private')],
      });
      const [path] = await prepare(f, 'read', [upload]);
      writeFileSync(
        join(f.workspace, 'probe.py'),
        `import socket
assert open(${JSON.stringify(path)}).read() == 'private'
print('input read',flush=True)
with socket.socket() as s:
 try:
  s.bind(('127.0.0.1',0))
  s.listen(1)
 except PermissionError:
  print('listen EPERM 127.0.0.1',flush=True)
  raise
`,
      );
      await submit(f, 'read', [upload]);
      const runs = await jobs(f);
      expect(runs.map((j) => j.status)).toEqual(['failed']);
      const output = (
        await f.store.listExecutionOutput({ executionId: runs[0]!.id, afterSeq: '0', limit: 32 })
      ).items
        .map((i) => i.content)
        .join('');
      expect(output.match(/input read/g)).toHaveLength(1);
      expect(output).toContain('listen EPERM');
      expect(runs[0]!.result).not.toHaveProperty('details.sandboxRecovery');
      expect(f.a.reviews).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  20000,
);

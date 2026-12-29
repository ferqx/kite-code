import { expect } from 'bun:test';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
      return join(fileURLToPath(input!.resourceRootUri), input!.workingRelativePath);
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
      const before = readdirSync(f.workspace);
      const [path] = await prepare(f, 'original', [upload]);
      expect(readdirSync(f.workspace)).toEqual(before);
      expect(path!.startsWith(f.profile.profilePath + '/')).toBe(true);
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
      f.a.reply('[result](result.dat "kite:deliver")');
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
      test "$(cat '${path}')" = alpha
      test ! -e previous
      test "$(cat '${next}')" = ALPHA
      mkdir "sub"
      cp '${next}' "sub/answer.bin"`,
      );
      const beforeSelected = f.a.requests.length;
      f.a.reply('[answer](sub/answer.bin "kite:deliver")');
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
        `test "$(cat '${next}')" = ALPHA`,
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
      f.a.reply('[binary](both.bin "kite:deliver")');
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

nativeTest(
  'a direct upload stays outside the project and only its owning session can read it on a later turn',
  async () => {
    const commands = ['find . -name AGENTS.md -print'];
    const f = await fixture({ ...settings, mode: 'full', commands });
    try {
      const input = await f.runtime.uploadInputFile({
        ...f.base,
        id: 'owned',
        name: 'note.txt',
        mediaType: 'text/plain',
        content: [Buffer.from('owner-only')],
      });
      const before = readdirSync(f.workspace);
      await submit(f, 'original', [input]);
      expect(readdirSync(f.workspace)).toEqual(before);
      const record = await f.store.getWorkingInput({
        ...f.base,
        commandId: 'original',
        importId: 'owned',
      });
      const path = join(fileURLToPath(record!.resourceRootUri), record!.workingRelativePath);
      expect(path).toBe(fileURLToPath(input.uri));
      expect(JSON.stringify(f.a.requests[0])).toContain(path);
      expect(JSON.stringify(f.a.requests)).not.toContain('attached_inputs');
      const other = { ...f.base, sessionId: 'other' };
      await f.runtime.createSession({
        ...other,
        commandId: 'create-other',
        workspaceId: 'w',
        title: 'other',
      });
      const mode = await f.permissionManagement.readMode(other);
      await f.permissionManagement.setMode({
        ...other,
        commandId: 'other-mode',
        mode: 'full',
        ifRevision: mode.revision,
        ifDefaultRevision: mode.defaultRevision,
        makeDefault: false,
      });
      commands[0] = `test ! -r '${path}' && ! cat '${path}' && ! ls '${dirname(path)}'`;
      await f.runtime.submitCommand({
        ...other,
        commandId: 'other-read',
        request: { kind: 'run.start', modelId: routeId('model', 'model'), content: '新任务：work' },
      });
      await f.done('other-read');
      expect(
        (await f.store.listExecutions('other'))
          .filter((j) => j.definitionId === 'shell.command')
          .map((j) => j.status),
      ).toEqual(['succeeded']);
      commands[0] = `test "$(cat '${path}')" = owner-only && ! ls '${dirname(path)}'`;
      await f.submit('next');
      await f.done('next');
      expect((await jobs(f)).map((j) => j.status)).toEqual(['succeeded', 'succeeded']);
      expect(readdirSync(f.workspace)).toEqual(before);
    } finally {
      await f.close();
    }
  },
  30000,
);

nativeTest(
  '128 distinct attachments are usable together by an ordinary shell',
  async () => {
    const commands: string[] = [];
    const f = await fixture({ ...settings, commands });
    try {
      const files: Input[] = [];
      for (let i = 0; i < 128; i++) {
        files.push(
          await f.runtime.uploadInputFile({
            ...f.base,
            id: 'data-' + i,
            name: 'same.txt',
            mediaType: 'text/plain',
            content: [Buffer.from(String(i))],
          }),
        );
      }
      const paths = files.map((file) => fileURLToPath(file.uri));
      commands.push(
        `test "$(cat '${paths[0]}')" = 0 && test "$(cat '${paths.at(-1)}')" = 127 && ! ls '${dirname(paths[0]!)}'`,
      );
      await submit(f, 'many', files);
      const list = await jobs(f);
      expect(
        list.map((item) => item.status),
        JSON.stringify(list.map((item) => item.result)).slice(0, 420),
      ).toEqual(['succeeded']);
    } finally {
      await f.close();
    }
  },
  60000,
);

nativeTest(
  'one immutable object supports different extension names without exposing siblings',
  async () => {
    const commands: string[] = [];
    const f = await fixture({ ...settings, commands });
    try {
      const names = ['预算 版本.XLSX', 'same.dat', 'duplicate.dat', 'no-suffix'];
      const files: Input[] = [];
      for (const [index, name] of names.entries()) {
        files.push(
          await f.runtime.uploadInputFile({
            ...f.base,
            id: 'same-' + index,
            name,
            mediaType: 'application/octet-stream',
            content: [Buffer.from('shared')],
          }),
        );
      }
      const unselected = await f.runtime.uploadInputFile({
        ...f.base,
        id: 'other-extension',
        name: 'private.bin',
        mediaType: 'application/octet-stream',
        content: [Buffer.from('shared')],
      });
      const paths = await prepare(f, 'names', files);
      const blob = paths[3]!;
      expect(paths).toEqual([blob + '.XLSX', blob + '.dat', blob + '.dat', blob]);
      expect(statSync(blob).nlink).toBe(1);
      expect(readlinkSync(paths[0]!)).toBe(files[0]!.reference!.hash);
      for (const p of paths) expect(realpathSync.native(p)).toBe(blob);
      commands.push(`set -e
 test "$(cat '${paths[0]}')" = shared
 test "$(cat '${paths[1]}')" = shared
 if printf changed > '${paths[0]}'; then exit 2;fi
 if ls '${dirname(blob)}';then exit 3;fi
 if cat '${fileURLToPath(unselected.uri)}';then exit 4;fi`);
      await submit(f, 'names', files);
      expect((await jobs(f)).map((job) => job.status)).toEqual(['succeeded']);
      expect(readFileSync(blob, 'utf8')).toBe('shared');
    } finally {
      await f.close();
    }
  },
  20000,
);

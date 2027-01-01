import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SourceRequest } from '../../../src/context';
import { pruneCoveredToolRequests } from '../../../src/source-request-journal';
import { createProjectSources } from '../../../src/sources';

const roots: string[] = [];
const projectText = (path: string, body: string) =>
  `<project-instructions role="workspace-context">\n${path}\n${body}\n</project-instructions>`;
const request: SourceRequest = {
  workspaceId: 'workspace',
  sessionId: 'session',
  definitionId: 'fixture.effect',
  input: {},
};
function fixture(targets?: readonly string[]) {
  const root = mkdtempSync(join(tmpdir(), 'kite-project-sources-'));
  roots.push(root);
  const sources = createProjectSources({
    async workspaceRoot() {
      return root;
    },
    ...(targets ? { targetPaths: () => targets } : {}),
  });
  return { root, sources, capture: () => sources.capture(request) };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
async function unavailable(promise: Promise<unknown>) {
  const failure = await promise.then(
    () => null,
    (error) => error,
  );
  expect(failure).toMatchObject({ code: 'context_source_unavailable' });
}

test('captures only root and trusted target ancestry in stable root-to-leaf order', async () => {
  const data = fixture(['src/deep/new.ts', 'src/deep', 'other/new.ts']);
  mkdirSync(join(data.root, 'src/deep'), { recursive: true });
  mkdirSync(join(data.root, 'other'));
  mkdirSync(join(data.root, 'unrelated'));
  writeFileSync(join(data.root, 'CLAUDE.md'), 'root Claude');
  writeFileSync(join(data.root, 'AGENTS.md'), 'root Agents');
  writeFileSync(join(data.root, 'src/AGENTS.md'), 'source Agents');
  writeFileSync(join(data.root, 'src/deep/CLAUDE.md'), 'deep Claude');
  writeFileSync(join(data.root, 'other/AGENTS.md'), 'other Agents');
  writeFileSync(join(data.root, 'unrelated/AGENTS.md'), 'must not enter context');
  const snapshot = await data.capture();
  expect(snapshot.map((source) => source.id)).toEqual([
    'project:workspace:CLAUDE.md',
    'project:workspace:AGENTS.md',
    'project:workspace:other/AGENTS.md',
    'project:workspace:src/AGENTS.md',
    'project:workspace:src/deep/CLAUDE.md',
  ]);
  expect(
    snapshot.every(
      (source) => source.kind === 'project_instruction' && /^[a-f0-9]{64}$/.test(source.digest),
    ),
  ).toBe(true);
  expect(
    snapshot.every((source) => source.role === 'user' && source.placement === 'after_history'),
  ).toBe(true);
  expect(await data.capture()).toEqual(snapshot);
  const rootOnly = createProjectSources({
    async workspaceRoot() {
      return data.root;
    },
  });
  expect((await rootOnly.capture(request)).map((source) => source.content)).toEqual([
    projectText('CLAUDE.md', 'root Claude'),
    projectText('AGENTS.md', 'root Agents'),
  ]);
});

test('re-discovers addition, same-size rewrite with restored mtime, and deletion but ignores unrelated edits', async () => {
  const data = fixture(['src/new.ts']);
  mkdirSync(join(data.root, 'src'));
  mkdirSync(join(data.root, 'unrelated'));
  writeFileSync(join(data.root, 'AGENTS.md'), 'root');
  const initial = await data.capture();
  writeFileSync(join(data.root, 'unrelated/AGENTS.md'), 'unrelated rule');
  expect(await data.capture()).toEqual(initial);
  const path = join(data.root, 'src/AGENTS.md');
  writeFileSync(path, 'old rule');
  const added = await data.capture();
  expect(added).toHaveLength(2);
  const originalStat = statSync(path);
  writeFileSync(path, 'new rule');
  utimesSync(path, originalStat.atime, originalStat.mtime);
  expect(statSync(path).size).toBe(originalStat.size);
  const rewritten = await data.capture();
  expect(rewritten[1]!.content).toBe(projectText('src/AGENTS.md', 'new rule'));
  expect(rewritten[1]!.digest).not.toBe(added[1]!.digest);
  rmSync(path);
  expect(await data.capture()).toEqual(initial);
});

test('discovers new target ancestry without recursively scanning other directories', async () => {
  const data = fixture(['future/deep/new.ts']);
  expect(await data.capture()).toEqual([]);
  mkdirSync(join(data.root, 'future/deep'), { recursive: true });
  writeFileSync(join(data.root, 'future/AGENTS.md'), 'new ancestor');
  writeFileSync(join(data.root, 'future/deep/AGENTS.md'), 'new target');
  expect((await data.capture()).map((source) => source.content)).toEqual([
    projectText('future/AGENTS.md', 'new ancestor'),
    projectText('future/deep/AGENTS.md', 'new target'),
  ]);
});

test('rejects out-of-scope paths and redirected directories before reading escaped instructions', async () => {
  const outside = fixture();
  writeFileSync(join(outside.root, 'AGENTS.md'), 'private outside marker');
  for (const target of [outside.root, '../escape/new.ts']) {
    const data = fixture([target]);
    await unavailable(data.capture());
  }
  const directory = fixture(['linked/new.ts']);
  symlinkSync(
    outside.root,
    join(directory.root, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await unavailable(directory.capture());
  expect(readFileSync(join(outside.root, 'AGENTS.md'), 'utf8')).toBe('private outside marker');
});

test('rejects a file symlink before reading escaped instructions', async () => {
  const outside = fixture();
  writeFileSync(join(outside.root, 'AGENTS.md'), 'private outside marker');
  const file = fixture();
  symlinkSync(join(outside.root, 'AGENTS.md'), join(file.root, 'AGENTS.md'), 'file');
  await unavailable(file.capture());
  expect(readFileSync(join(outside.root, 'AGENTS.md'), 'utf8')).toBe('private outside marker');
});

test('required unreadable instructions fail locally under actual host permissions', async () => {
  const data = fixture();
  const path = join(data.root, 'AGENTS.md');
  writeFileSync(path, 'required rule');
  let sid: string | undefined;
  if (process.platform === 'win32') {
    const identity = spawnSync('whoami', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' });
    expect(identity.status).toBe(0);
    sid = identity.stdout.match(/S-1-(?:\d+-)*\d+/)?.[0];
    expect(sid).toBeDefined();
    expect(spawnSync('icacls', [path, '/deny', `*${sid}:(R)`], { encoding: 'utf8' }).status).toBe(
      0,
    );
  } else chmodSync(path, 0);
  try {
    await unavailable(data.capture());
  } finally {
    if (sid)
      expect(spawnSync('icacls', [path, '/remove:d', `*${sid}`], { encoding: 'utf8' }).status).toBe(
        0,
      );
    else chmodSync(path, 0o600);
  }
});

test('required instruction snapshots reject invalid UTF-8, NUL and non-regular entries', async () => {
  const data = fixture();
  const path = join(data.root, 'AGENTS.md');
  for (const bytes of [Buffer.from([0xff]), Buffer.from([0])]) {
    writeFileSync(path, bytes);
    await unavailable(data.capture());
  }
  rmSync(path);
  mkdirSync(path);
  await unavailable(data.capture());
});

test('64 KiB per instruction does not cap targets, directory ancestry or file count', async () => {
  const data = fixture();
  writeFileSync(join(data.root, 'AGENTS.md'), 'x'.repeat(1024 * 1024 + 1));
  expect((await data.capture())[0]!.content).toBe(
    projectText(
      'AGENTS.md',
      'x'.repeat(65536) + '\n[Truncated at 64 KiB. Read the file for the remainder.]',
    ),
  );
  const count = fixture(Array.from({ length: 65 }, (_unused, index) => `target-${index}/new.ts`));
  expect(await count.capture()).toEqual([]);
  expect(await fixture([`${'a/'.repeat(33)}new.ts`]).capture()).toEqual([]);
  const directories = fixture(
    Array.from({ length: 64 }, (_unused, index) => `${index}/a/b/c/d/new.ts`),
  );
  expect(await directories.capture()).toEqual([]);
  const total = fixture(Array.from({ length: 9 }, (_unused, index) => `${index}/new.ts`));
  for (let index = 0; index < 9; index++) {
    mkdirSync(join(total.root, String(index)));
    writeFileSync(join(total.root, String(index), 'AGENTS.md'), 'x'.repeat(1024 * 1024));
  }
  const actual = await total.capture();
  expect(actual).toHaveLength(9);
  expect(
    actual.every((source) =>
      source.content.endsWith(
        `${'x'.repeat(65536)}\n[Truncated at 64 KiB. Read the file for the remainder.]\n</project-instructions>`,
      ),
    ),
  ).toBe(true);
});

test('batch deduplicates directory emission without dropping requests or workspace source identities', async () => {
  const data = fixture();
  mkdirSync(join(data.root, 'a'));
  mkdirSync(join(data.root, 'b'));
  writeFileSync(join(data.root, 'AGENTS.md'), 'root rule');
  writeFileSync(join(data.root, 'a/AGENTS.md'), 'a rule');
  writeFileSync(join(data.root, 'b/AGENTS.md'), 'b rule');
  const targets: unknown[] = [];
  const sources = createProjectSources({
    async workspaceRoot() {
      return data.root;
    },
    targetPaths(value) {
      targets.push(value.input);
      return [(value.input as { target: string }).target];
    },
  });
  const requests = [
    { ...request, input: { target: 'a/value.ts' } },
    { ...request, workspaceId: 'second', input: { target: 'value.ts' } },
    { ...request, input: { target: 'b/value.ts' } },
    { ...request, input: { target: 'a/other.ts' } },
  ];
  try {
    const initial = await sources.captureBatch!(requests);
    expect(targets).toEqual(requests.map((value) => value.input));
    expect(initial.map((source) => source.id)).toEqual([
      'project:workspace:AGENTS.md',
      'project:workspace:a/AGENTS.md',
      'project:second:AGENTS.md',
      'project:workspace:b/AGENTS.md',
    ]);
    writeFileSync(join(data.root, 'a/AGENTS.md'), 'new a rule');
    const next = await sources.captureBatch!(requests);
    expect(next.map((source) => source.id)).toEqual(initial.map((source) => source.id));
    expect(next[1]!.content).toBe(projectText('a/AGENTS.md', 'new a rule'));
    expect(next[1]!.digest).not.toBe(initial[1]!.digest);
    expect(targets).toHaveLength(8);
  } finally {
    await sources.dispose();
  }
});

test('batch preserves all target ancestry and fresh bytes without target or directory caps', async () => {
  const data = fixture();
  const targets = Array.from({ length: 80 }, (_unused, index) => `target-${index}/a/b/c/value.ts`);
  for (const target of targets) mkdirSync(join(data.root, target, '..'), { recursive: true });
  writeFileSync(join(data.root, 'AGENTS.md'), 'original root instructions');
  const finalDirectory = 'target-79/a/b/c';
  const finalPath = join(data.root, finalDirectory, 'AGENTS.md');
  const sources = createProjectSources({
    async workspaceRoot() {
      return data.root;
    },
    targetPaths(value) {
      return (value.input as { targets: string[] }).targets;
    },
  });
  const requests: SourceRequest[] = targets.map((target) => ({
    ...request,
    input: { targets: [target] },
  }));
  // 80 requests and 321 distinct directories: each original request remains within its own bounds.
  const batch = (values: readonly SourceRequest[]) => sources.captureBatch!(values);
  const initial = await batch(requests);
  expect(initial.map((source) => [source.id, source.content])).toEqual([
    ['project:workspace:AGENTS.md', projectText('AGENTS.md', 'original root instructions')],
  ]);
  writeFileSync(finalPath, 'last original rule');
  const added = await batch(requests);
  expect(added.map((source) => [source.id, source.content])).toEqual([
    ['project:workspace:AGENTS.md', projectText('AGENTS.md', 'original root instructions')],
    [
      `project:workspace:${finalDirectory}/AGENTS.md`,
      projectText(`${finalDirectory}/AGENTS.md`, 'last original rule'),
    ],
  ]);
  const originalStat = statSync(finalPath);
  writeFileSync(finalPath, 'last modified rule');
  utimesSync(finalPath, originalStat.atime, originalStat.mtime);
  expect(statSync(finalPath).size).toBe(originalStat.size);
  const rewritten = await batch(requests);
  expect(rewritten.map((source) => source.content)).toEqual([
    projectText('AGENTS.md', 'original root instructions'),
    projectText(`${finalDirectory}/AGENTS.md`, 'last modified rule'),
  ]);
  expect(rewritten[1]!.digest).not.toBe(added[1]!.digest);
  const outside = fixture();
  writeFileSync(join(outside.root, 'AGENTS.md'), 'outside must never be admitted');
  symlinkSync(
    outside.root,
    join(data.root, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  // The last request shares the Tool definition; batching must not discard its distinct input.
  await unavailable(batch([...requests, { ...request, input: { targets: ['linked/value.ts'] } }]));
  expect(
    await batch([
      {
        ...request,
        input: {
          targets: Array.from({ length: 65 }, (_unused, index) => `single-${index}/value.ts`),
        },
      },
    ]),
  ).toHaveLength(1);
});

test('a small summary tail does not keep earlier large writes to the same file alive', () => {
  const file = (content: string) => ({
    ...request,
    definitionId: 'files.write',
    input: { path: 'src/out.txt', content },
  });
  const full = new Map<string, SourceRequest>([
    ['model', request],
    ['latest', file('small')],
  ]);
  for (let i = 0; i < 64; i++) full.set(String(i), file('x'.repeat(65536) + i));
  const live = new Map(full);
  pruneCoveredToolRequests(
    live,
    [
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          { name: 'files.write', id: 'a', arguments: '{"content":"small","path":"src/out.txt"}' },
        ],
      },
    ],
    (call) => ({ ...request, definitionId: call.name, input: JSON.parse(call.arguments) }),
  );
  expect([...live.keys()]).toEqual(['model', 'latest']);
  expect(full.size).toBe(66);
});

test('identical writes retain only the epoch of the original model in the tail', () => {
  const call = { name: 'files.write', id: 'write', arguments: '{"path":"src/f","content":"same"}' };
  const input = { ...request, definitionId: call.name, input: JSON.parse(call.arguments) };
  const live = new Map(
    Array.from(
      { length: 50 },
      (_, i) => [String(i), { ...input, instructionEpoch: String(i) }] as const,
    ),
  );
  pruneCoveredToolRequests(
    live,
    [{ role: 'assistant', sourceIds: ['model-17'], content: '', toolCalls: [call] }],
    () => ({ ...input, instructionEpoch: '49' }),
    new Map([['model-17', '17']]),
  );
  expect([...live.keys()]).toEqual(['17']);
});

test('instruction reads cap raw bytes, preserve UTF-8 and distinguish a prefix from a full snapshot', async () => {
  const f = fixture();
  const path = join(f.root, 'AGENTS.md');
  const exact = 'a'.repeat(65536);
  writeFileSync(path, exact);
  const [whole] = await f.capture();
  expect(whole!.content).toBe(projectText('AGENTS.md', exact));
  writeFileSync(path, exact + 'TAIL');
  const [limited] = await f.capture();
  expect(limited!.digest).not.toBe(whole!.digest);
  expect(limited!.content).toContain('Truncated at 64 KiB');
  expect(limited!.content).not.toContain('TAIL');
  writeFileSync(path, exact.slice(1) + '雪TAIL');
  const [split] = await f.capture();
  expect(split!.content).toContain(exact.slice(1) + '\n[Truncated');
  expect(split!.content).not.toContain('�');
  expect(readFileSync(path, 'utf8')).toEndWith('雪TAIL');
  writeFileSync(path, Buffer.from([0xff]));
  await unavailable(f.capture());
  await f.sources.dispose();
});

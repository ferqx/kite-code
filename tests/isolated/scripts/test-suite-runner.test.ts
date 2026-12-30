import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { testToolchainEnvironment } from '../../../scripts/test-environment';
import { runTestPlan } from '../../../scripts/test-plan';
import { trimFailedTestHome } from '../../../scripts/test-scratch';
import { runTestJob, runTestJobs } from '../../../scripts/test-suite';
import { removeTemporaryDirectory } from '../../fixtures/test-filesystem';

const roots: string[] = [];
const jobHomes: string[] = [];

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'kite-runner-fixture-'));
  roots.push(root);
  mkdirSync(join(root, 'tests'), { recursive: true });
  return root;
}

afterEach(() => {
  for (const home of jobHomes.splice(0)) removeTemporaryDirectory(home);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('layered test runner', () => {
  test('disposes owned read-only scratch without following an external directory link', async () => {
    const root = fixture(),
      outside = join(root, 'outside'),
      output = join(root, 'scope.json');
    mkdirSync(outside);
    writeFileSync(join(outside, 'original.txt'), 'keep original');
    const program = `
      import {writeFileSync,chmodSync,symlinkSync} from 'node:fs';
      import {join} from 'node:path';
      const home=process.env.HOME;
      const file=join(home,'readonly.txt');
      writeFileSync(file,'owned');chmodSync(file,0o444);
      symlinkSync(${JSON.stringify(outside)},join(home,'external'),process.platform==='win32'?'junction':'dir');
      writeFileSync(${JSON.stringify(output)},JSON.stringify({home}));
    `;
    expect(
      await runTestJob(root, {
        label: 'owned-disposal',
        files: [],
        command: [process.execPath, '--eval', program],
      }),
    ).toBe(0);
    expect(readFileSync(join(outside, 'original.txt'), 'utf8')).toBe('keep original');
    expect(existsSync(JSON.parse(readFileSync(output, 'utf8')).home)).toBe(false);
  });
  test('two successful jobs dispose nested tmpdir files independently', async () => {
    const root = fixture();
    const output = join(root, 'scratch.txt');
    const dirs = new Set<string>();
    for (let iteration = 0; iteration < 2; iteration++) {
      const program = `
        import {tmpdir} from 'node:os';
        import {writeFileSync,mkdtempSync} from 'node:fs';
        import {join} from 'node:path';
        import assert from 'node:assert/strict';
        assert.equal(tmpdir(),join(process.env.HOME,'tmp'));
        const path=mkdtempSync(join(tmpdir(),'kite-tui-question-'));
        writeFileSync(join(path,'data'),Buffer.alloc(1024*1024));
        writeFileSync(${JSON.stringify(output)},tmpdir());`;
      expect(
        await runTestJob(root, {
          label: 'scratch',
          files: [],
          command: [process.execPath, '-e', program],
        }),
      ).toBe(0);
      const dir = readFileSync(output, 'utf8');
      expect(existsSync(dir)).toBe(false);
      dirs.add(dir);
    }
    expect(dirs.size).toBe(2);
  });

  test.skipIf(process.platform !== 'darwin')(
    'failed jobs keep diagnostics and reject external targets',
    async () => {
      const root = fixture();
      const output = join(root, 'home.txt');
      writeFileSync(join(root, 'terminal-manifest.json'), 'keep');
      const program = `
      import {tmpdir} from 'node:os';
      import {writeFileSync,mkdirSync,symlinkSync} from 'node:fs';
      import {join} from 'node:path';
      const fixture=join(tmpdir(),'kite-tui-question-ABC123');
      mkdirSync(join(fixture,'candidate'),{recursive:true});
      writeFileSync(join(fixture,'candidate','terminal-manifest.json'),'generated');
      writeFileSync(join(fixture,'failure.log'),'evidence');
      mkdirSync(join(fixture,'build'));symlinkSync(${JSON.stringify(root)},join(fixture,'build','candidate'));
      writeFileSync(${JSON.stringify(output)},process.env.HOME);
      process.exit(23);`;
      expect(
        await runTestJob(root, {
          label: 'failed-scratch',
          files: [],
          command: [process.execPath, '-e', program],
        }),
      ).toBe(23);
      const home = readFileSync(output, 'utf8');
      jobHomes.push(home);
      const dir = join(home, 'tmp', 'kite-tui-question-ABC123');
      expect(readFileSync(join(dir, 'failure.log'), 'utf8')).toBe('evidence');
      expect(existsSync(join(dir, 'candidate'))).toBe(false);
      expect(readFileSync(join(root, 'terminal-manifest.json'), 'utf8')).toBe('keep');
      expect(() => trimFailedTestHome(root)).toThrow('invalid test home');
      expect(() => removeTemporaryDirectory(root)).toThrow('temporary_cleanup_scope_changed');
      expect(readFileSync(output, 'utf8')).toBe(home);
    },
  );

  test.skipIf(process.platform !== 'darwin')(
    'cancellation waits for exit and keeps a live fixture until retry',
    async () => {
      const root = fixture();
      const ready = join(root, 'ready');
      const controller = new AbortController();
      const program = `
      import {mkdirSync,writeFileSync} from 'node:fs';
      import {join} from 'node:path';
      const path=join(process.env.TMPDIR,'kite-sdk-file-recovery-xyz123','artifacts','candidate');
      mkdirSync(path,{recursive:true});
      writeFileSync(join(path,'terminal-manifest.json'),'candidate');
      process.on('SIGTERM',()=>{writeFileSync(join(process.env.HOME,'stopped'),'stopped');process.exit(0)});
      writeFileSync(${JSON.stringify(ready)},process.env.HOME);
      setInterval(()=>{},1000);`;
      const job = runTestJob(
        root,
        { label: 'cancel', files: [], command: [process.execPath, '-e', program] },
        { signal: controller.signal },
      );
      const deadline = performance.now() + 3000;
      try {
        while (!existsSync(ready) && performance.now() < deadline) await Bun.sleep(10);
        const home = readFileSync(ready, 'utf8');
        jobHomes.push(home);
        const candidate = join(home, 'tmp/kite-sdk-file-recovery-xyz123/artifacts/candidate');
        const fd = openSync(join(candidate, 'terminal-manifest.json'), 'r');
        try {
          controller.abort();
          expect(await job).not.toBe(0);
          expect(existsSync(join(home, 'stopped'))).toBe(true);
          expect(existsSync(candidate)).toBe(true);
        } finally {
          closeSync(fd);
        }
        trimFailedTestHome(home);
        expect(existsSync(candidate)).toBe(false);
      } finally {
        controller.abort();
        await job;
      }
    },
    15000,
  );

  test.skipIf(process.platform !== 'darwin')(
    'Bun timeout preserves diagnostics without the candidate',
    async () => {
      const root = fixture();
      const file = join(root, 'tests/timeout.test.ts');
      const output = join(root, 'home');
      writeFileSync(
        file,
        `
      import {test} from 'bun:test';
      import {mkdirSync,writeFileSync} from 'node:fs';
      import {join} from 'node:path';
      test('timeout',async()=>{
        const dir=join(process.env.TMPDIR,'kite-tui-question-123abc');
        for(const pkg of ['agent','trajectory']) mkdirSync(join(dir,'candidate/node_modules/@kite-ai',pkg),{recursive:true});
        writeFileSync(join(dir,'trace.log'),'trace');
        writeFileSync(${JSON.stringify(output)},process.env.HOME);
        await Bun.sleep(5000);
      },100);`,
      );
      expect(await runTestJob(root, { label: 'timeout', files: [file] })).not.toBe(0);
      const home = readFileSync(output, 'utf8');
      jobHomes.push(home);
      const dir = join(home, 'tmp/kite-tui-question-123abc');
      expect(readFileSync(join(dir, 'trace.log'), 'utf8')).toBe('trace');
      expect(existsSync(join(dir, 'candidate'))).toBe(false);
    },
    15000,
  );

  test('Windows child TEMP has an owned private parent for real artifact admission', async () => {
    const root = fixture();
    const output = join(root, 'temporary.json');
    const scopeModule = pathToFileURL(
      resolve(import.meta.dir, '../../../packages/agent/src/platform/windows-artifact-scope.ts'),
    ).href;
    const program = `
      import assert from 'node:assert/strict';
      import {mkdirSync,writeFileSync} from 'node:fs';
      import {tmpdir} from 'node:os';
      import {join} from 'node:path';
      const home=process.env.HOME;
      if(process.platform==='win32') {
        assert.equal(process.env.USERPROFILE,home);
        assert.equal(process.env.TEMP,join(home,'tmp'));
        assert.equal(tmpdir(),process.env.TEMP);
        const child=join(tmpdir(),'artifact-parent');
        mkdirSync(child);
        const {retainWindowsArtifactScope}=await import(${JSON.stringify(scopeModule)});
        const scope=retainWindowsArtifactScope(child);
        try {scope.verify();} finally {scope.release();}
      }
      writeFileSync(${JSON.stringify(output)},JSON.stringify({home}));
    `;
    expect(
      await runTestJob(root, {
        label: 'private-temp',
        files: [],
        command: [process.execPath, '--eval', program],
      }),
    ).toBe(0);
    const result = JSON.parse(readFileSync(output, 'utf8'));
    expect(existsSync(result.home)).toBe(false);
  });
  test('uses a qualified same-byte Windows runtime and preserves entry arguments', async () => {
    const root = fixture();
    const entry = join(root, 'entry.ts');
    const output = join(root, 'runtime.json');
    const module = pathToFileURL(
      resolve(import.meta.dir, '../../../scripts/test-environment.ts'),
    ).href;
    writeFileSync(
      entry,
      `import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { withTestRuntime } from ${JSON.stringify(module)};
process.exitCode = await withTestRuntime(import.meta.filename, process.argv.slice(2), async () => {
  writeFileSync(process.argv[2], JSON.stringify({
    args: process.argv.slice(3), runtime: process.execPath, home: process.env.HOME,
    sha256: createHash('sha256').update(readFileSync(process.execPath)).digest('hex'),
    cargo: process.env.CARGO_HOME, rustup: process.env.RUSTUP_HOME,
  }));
  return 0;
});`,
    );
    const args = ['path with spaces', '中文参数', '--literal=value'];
    const toolchain = testToolchainEnvironment();
    const child = Bun.spawn([process.execPath, entry, output, ...args], {
      env: { ...process.env, ...toolchain },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: '', stderr: '' });
    const result = JSON.parse(readFileSync(output, 'utf8'));
    expect(result.args).toEqual(args);
    expect(result.home).toBe(process.env.HOME);
    expect(result.cargo).toBe(toolchain.CARGO_HOME);
    expect(result.rustup).toBe(toolchain.RUSTUP_HOME);
    expect(result.sha256).toBe(
      createHash('sha256').update(readFileSync(process.execPath)).digest('hex'),
    );
    if (result.runtime !== process.execPath) {
      expect(process.platform).toBe('win32');
      expect(existsSync(dirname(dirname(result.runtime)))).toBe(false);
    }
  }, 120_000);

  test('gives concurrent child processes unique disposable homes', async () => {
    const root = fixture();
    const toolchain = testToolchainEnvironment();
    const firstOutput = join(root, 'first-home.txt');
    const secondOutput = join(root, 'second-home.txt');
    const first = join(root, 'tests', 'first.test.ts');
    const second = join(root, 'tests', 'second.test.ts');
    writeFileSync(
      first,
      "import { expect, test } from 'bun:test'; import { writeFileSync } from 'node:fs'; import { join } from 'node:path';" +
        "test('home', () => { writeFileSync(" +
        JSON.stringify(firstOutput) +
        ", process.env.HOME!); expect(process.env.KITE_CODE_HOME).toBe(join(process.env.HOME!, '.kite-code'));" +
        'expect(process.env.CARGO_HOME).toBe(' +
        JSON.stringify(toolchain.CARGO_HOME) +
        ');' +
        'expect(process.env.RUSTUP_HOME).toBe(' +
        JSON.stringify(toolchain.RUSTUP_HOME) +
        '); });',
    );
    writeFileSync(
      second,
      "import { expect, test } from 'bun:test'; import { writeFileSync } from 'node:fs'; import { join } from 'node:path';" +
        "test('home', () => { writeFileSync(" +
        JSON.stringify(secondOutput) +
        ", process.env.HOME!); expect(process.env.KITE_CODE_HOME).toBe(join(process.env.HOME!, '.kite-code'));" +
        'expect(process.env.CARGO_HOME).toBe(' +
        JSON.stringify(toolchain.CARGO_HOME) +
        ');' +
        'expect(process.env.RUSTUP_HOME).toBe(' +
        JSON.stringify(toolchain.RUSTUP_HOME) +
        '); });',
    );
    expect(
      await runTestJobs(
        root,
        [
          { label: 'first', files: [first] },
          { label: 'second', files: [second] },
        ],
        2,
      ),
    ).toBe(0);
    const firstHome = readFileSync(firstOutput, 'utf8');
    const secondHome = readFileSync(secondOutput, 'utf8');
    expect(firstHome).not.toBe(secondHome);
    expect(existsSync(firstHome)).toBe(false);
    expect(existsSync(secondHome)).toBe(false);
  });

  test('propagates a child test failure', async () => {
    const root = fixture();
    const failure = join(root, 'tests', 'failure.test.ts');
    writeFileSync(
      failure,
      "import { expect, test } from 'bun:test'; test('failure', () => expect(false).toBe(true));",
    );
    expect(await runTestJob(root, { label: 'expected-failure', files: [failure] })).not.toBe(0);
  });

  test('stops scheduling and terminates an owned sibling process after failure', async () => {
    const root = fixture();
    const completed = join(root, 'completed.txt');
    const failure = join(root, 'tests', 'failure.test.ts');
    const slow = join(root, 'tests', 'slow.test.ts');
    const neverScheduled = join(root, 'tests', 'never-scheduled.test.ts');
    writeFileSync(
      failure,
      "import { expect, test } from 'bun:test'; test('failure', async () => { await Bun.sleep(250); expect(false).toBe(true); });",
    );
    writeFileSync(
      slow,
      "import { test } from 'bun:test'; import { writeFileSync } from 'node:fs'; test('slow', async () => { await Bun.sleep(30000); writeFileSync(" +
        JSON.stringify(completed) +
        ", 'slow'); });",
    );
    writeFileSync(
      neverScheduled,
      "import { test } from 'bun:test'; import { writeFileSync } from 'node:fs'; test('never', () => writeFileSync(" +
        JSON.stringify(completed) +
        ", 'never'));",
    );
    const startedAt = performance.now();
    expect(
      await runTestJobs(
        root,
        [
          { label: 'failure', files: [failure] },
          { label: 'slow', files: [slow] },
          { label: 'never', files: [neverScheduled] },
        ],
        2,
      ),
    ).not.toBe(0);
    expect(performance.now() - startedAt).toBeLessThan(5_000);
    expect(existsSync(completed)).toBe(false);
  });

  test('bounds the number of active child processes to the global worker count', async () => {
    const root = fixture();
    const jobs = Array.from({ length: 4 }, (_, index) => {
      const file = join(root, 'tests', `concurrent-${index}.test.ts`);
      const started = join(root, `started-${index}.txt`);
      const ended = join(root, `ended-${index}.txt`);
      writeFileSync(
        file,
        `import { test } from 'bun:test'; import { writeFileSync } from 'node:fs';
test('bounded', async () => {
  writeFileSync(${JSON.stringify(started)}, String(Date.now()));
  await Bun.sleep(400);
  writeFileSync(${JSON.stringify(ended)}, String(Date.now()));
});`,
      );
      return { label: `concurrent-${index}`, files: [file], started, ended };
    });
    expect(await runTestJobs(root, jobs, 2)).toBe(0);
    const intervals = jobs.map(({ started, ended }) => ({
      started: Number(readFileSync(started, 'utf8')),
      ended: Number(readFileSync(ended, 'utf8')),
    }));
    const peak = Math.max(
      ...intervals.map(
        ({ started }) =>
          intervals.filter((interval) => interval.started <= started && interval.ended > started)
            .length,
      ),
    );
    expect(peak).toBe(2);
  });

  test('drains an in-flight isolated file after failure without scheduling the next file', async () => {
    const root = fixture();
    const completed = join(root, 'completed.txt');
    const neverStarted = join(root, 'never-started.txt');
    const failure = join(root, 'tests', 'failure.test.ts');
    const cleanup = join(root, 'tests', 'cleanup.test.ts');
    const queued = join(root, 'tests', 'queued.test.ts');
    writeFileSync(
      failure,
      "import { expect, test } from 'bun:test'; test('failure', async () => { await Bun.sleep(150); expect(false).toBe(true); });",
    );
    writeFileSync(
      cleanup,
      `import { test } from 'bun:test'; import { writeFileSync } from 'node:fs';
test('cleanup', async () => { await Bun.sleep(450); writeFileSync(${JSON.stringify(completed)}, process.env.HOME!); });`,
    );
    writeFileSync(
      queued,
      `import { test } from 'bun:test'; import { writeFileSync } from 'node:fs';
test('queued', () => writeFileSync(${JSON.stringify(neverStarted)}, 'started'));`,
    );
    expect(
      await runTestJobs(
        root,
        [
          { label: 'failure', files: [failure], maxConcurrency: 1, drainOnFailure: true },
          { label: 'cleanup', files: [cleanup], maxConcurrency: 1, drainOnFailure: true },
          { label: 'queued', files: [queued], maxConcurrency: 1, drainOnFailure: true },
        ],
        2,
      ),
    ).not.toBe(0);
    const home = readFileSync(completed, 'utf8');
    expect(existsSync(home)).toBe(false);
    expect(existsSync(neverStarted)).toBe(false);
  });

  test('starts a declared small file in the shared queue and still runs every larger file', async () => {
    const root = fixture();
    const ready = join(root, 'priority-ready.txt');
    const priority = join(root, 'tests', 'priority.test.ts');
    const completed = join(root, 'completed.jsonl');
    writeFileSync(
      priority,
      `import { test } from 'bun:test'; import { writeFileSync, appendFileSync } from 'node:fs';
test('priority', () => { writeFileSync(${JSON.stringify(ready)}, 'ready'); appendFileSync(${JSON.stringify(completed)}, 'priority\\n'); });`,
    );
    const larger = ['first', 'second'].map((name) => {
      const file = join(root, 'tests', `${name}.test.ts`);
      writeFileSync(
        file,
        `import { test, expect } from 'bun:test'; import { existsSync, appendFileSync } from 'node:fs';
test('shared', async () => {
  const deadline = performance.now() + 1000;
  while (!existsSync(${JSON.stringify(ready)}) && performance.now() < deadline) await Bun.sleep(5);
  expect(existsSync(${JSON.stringify(ready)})).toBe(true);
  appendFileSync(${JSON.stringify(completed)}, ${JSON.stringify(`${name}\n`)});
});\n// ${'larger source '.repeat(200)}`,
      );
      return { label: name, files: [file], maxConcurrency: 1, drainOnFailure: true };
    });
    expect(
      await runTestPlan(
        root,
        {
          concurrent: [...larger, { label: 'priority', files: [priority], maxConcurrency: 1 }],
          exclusive: [],
          counts: { parallel: 0, isolated: 3, exclusive: 0 },
        },
        2,
        { firstFiles: ['tests/priority.test.ts'] },
      ),
    ).toBe(0);
    expect(readFileSync(completed, 'utf8').trim().split('\n').sort()).toEqual([
      'first',
      'priority',
      'second',
    ]);
  });

  test('runs exclusive files only after all concurrent work has exited', async () => {
    const root = fixture();
    const marker = join(root, 'concurrent-active.txt');
    const concurrent = join(root, 'tests', 'concurrent.test.ts');
    const exclusive = join(root, 'tests', 'exclusive.test.ts');
    writeFileSync(
      concurrent,
      `import { test } from 'bun:test'; import { writeFileSync, rmSync } from 'node:fs';
test('concurrent', async () => {
  writeFileSync(${JSON.stringify(marker)}, 'active');
  await Bun.sleep(400);
  rmSync(${JSON.stringify(marker)});
});`,
    );
    writeFileSync(
      exclusive,
      `import { expect, test } from 'bun:test'; import { existsSync } from 'node:fs';
test('exclusive', () => expect(existsSync(${JSON.stringify(marker)})).toBe(false));`,
    );
    expect(
      await runTestPlan(
        root,
        {
          concurrent: [{ label: 'concurrent', files: [concurrent] }],
          exclusive: [{ label: 'exclusive', files: [exclusive], maxConcurrency: 1 }],
          counts: { parallel: 1, isolated: 0, exclusive: 1 },
        },
        2,
      ),
    ).toBe(0);
    expect(existsSync(marker)).toBe(false);
  });
});

test('default and unified list argv enumerate identical files without invoking suites', async () => {
  const repository = join(import.meta.dir, '../../..');
  const lists: string[] = [];
  for (const runner of ['run-default-tests', 'run-unified-tests']) {
    const child = Bun.spawn(
      [process.execPath, join(repository, `scripts/${runner}.ts`), '--list'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const text = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    lists.push(text);
    const bad = Bun.spawn(
      [process.execPath, join(repository, `scripts/${runner}.ts`), '--list', 'extra'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    expect(await bad.exited).toBe(2);
    expect(await new Response(bad.stdout).text()).toBe('');
  }
  expect(lists[0]).toBe(lists[1]);
});

test('workspace runner dispatches current packages in order and stops a build at the first failure', async () => {
  const { runWorkspaceScript } = await import('../../../scripts/run-runtime-workspace-script');
  const { UNIFIED_RUNTIME_WORKSPACES } = await import('../../../scripts/unified-test-plan');
  const root = fixture();
  const ledger = join(root, 'ledger.jsonl');
  for (const [index, workspace] of UNIFIED_RUNTIME_WORKSPACES.entries()) {
    const dir = join(root, workspace);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'run.ts'),
      `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(ledger)}, ${JSON.stringify(`${workspace}\n`)}); process.exit(process.env.KITE_FIXTURE_FAIL === '${index}' ? 7 : 0);`,
    );
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ scripts: { build: 'bun run run.ts', typecheck: 'bun run run.ts' } }),
    );
  }
  expect(await runWorkspaceScript(root, ['build', 'extra'])).toBe(2);
  expect(existsSync(ledger)).toBe(false);
  expect(await runWorkspaceScript(root, ['typecheck'])).toBe(0);
  expect(readFileSync(ledger, 'utf8').trim().split('\n')).toEqual([...UNIFIED_RUNTIME_WORKSPACES]);
  rmSync(ledger);
  const original = process.env.KITE_FIXTURE_FAIL;
  try {
    process.env.KITE_FIXTURE_FAIL = '2';
    expect(await runWorkspaceScript(root, ['build'])).toBe(7);
    expect(readFileSync(ledger, 'utf8').trim().split('\n')).toEqual(
      UNIFIED_RUNTIME_WORKSPACES.slice(0, 3),
    );
    expect(existsSync(join(root, 'dist', 'node-development'))).toBe(false);
  } finally {
    if (original === undefined) delete process.env.KITE_FIXTURE_FAIL;
    else process.env.KITE_FIXTURE_FAIL = original;
  }
});

test('Required test children have a desktop execution scope without inheriting inventory scope', async () => {
  const repo = resolve(import.meta.dir, '../../..');
  const sandbox = fixture();
  const child = join(sandbox, 'scope.test.ts');
  writeFileSync(
    child,
    `import { expect, test } from 'bun:test';
test('immediate child scope matches the runner selection', () => {
  expect(process.env.KITE_TEST_SCOPE).toBeUndefined();
  expect(process.env.KITE_UNIT_SHARD).toBeUndefined();
  expect(process.env.KITE_TEST_EXECUTION_SCOPE).toBe(process.env.EXPECTED_EXECUTION_SCOPE);
});
`,
  );
  const runner = `
      import { runTestJob } from ${JSON.stringify(pathToFileURL(join(repo, 'scripts/test-suite.ts')).href)};
      const [cwd, file] = process.argv.slice(1);
      process.exitCode = await runTestJob(cwd, { label: 'scope-fixture', files: [file] });
    `;
  const common: NodeJS.ProcessEnv = { ...process.env, KITE_TEST_EXECUTION_SCOPE: 'stale-scope' };
  delete common.KITE_TEST_SCOPE;
  delete common.KITE_UNIT_SHARD;
  delete common.EXPECTED_EXECUTION_SCOPE;
  for (const env of [
    common,
    {
      ...common,
      KITE_TEST_SCOPE: 'required-agent',
      KITE_UNIT_SHARD: '1/8',
      EXPECTED_EXECUTION_SCOPE: 'required-agent',
    },
  ]) {
    const proc = Bun.spawn([process.execPath, '-e', runner, sandbox, child], {
      cwd: repo,
      env,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    if (exitCode !== 0) throw Error(stdout + stderr);
    expect(exitCode).toBe(0);
  }
});

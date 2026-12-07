import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTestJob } from '../../../scripts/test-suite';
import {
  defaultShardFiles,
  FINITE_ROOT_SCRIPT_TESTS,
  selectDefaultShard,
  UNIFIED_EXCLUSIVE_TEST_FILES,
  UNIFIED_RUNTIME_WORKSPACES,
  UNIFIED_TEST_SUITES,
  unifiedTestInventory,
  unifiedTestPlan,
} from '../../../scripts/unified-test-plan';

const root = join(import.meta.dir, '../../..');

test('default selection covers current public safety and formal lifecycle files exactly once', () => {
  const files = unifiedTestInventory(root);
  expect(new Set(files).size).toBe(files.length);
  const plan = unifiedTestPlan(root, 4);
  expect(plan.counts.parallel + plan.counts.isolated + plan.counts.exclusive).toBe(files.length);
  const plannedFiles = [...plan.concurrent, ...plan.exclusive].flatMap((job) =>
    job.files.map((file) => file.slice(root.length + 1).replaceAll('\\', '/')),
  );
  expect(plannedFiles.sort()).toEqual(files);
  expect(new Set(plannedFiles).size).toBe(files.length);
  for (const file of [
    'apps/service/test/isolated/default-after-turn.test.ts',
    'apps/service/test/isolated/task-packaged-default.test.ts',
    'apps/desktop/test/isolated/native-electron.test.ts',
    'apps/cli/test/isolated/file-recovery-crash.test.ts',
    'apps/cli/test/isolated/tui-file-recovery-crash.test.ts',
    'tests/isolated/unified-agent/dispatch-recovery.test.ts',
    'packages/agent/test/isolated/jobs/confined-shell.test.ts',
    'tests/isolated/unified-agent/formal-terminal-entrypoints.test.ts',
    'tests/isolated/unified-agent/native-install.test.ts',
    'tests/isolated/unified-agent/native-install-lifecycle.test.ts',
    'tests/isolated/unified-agent/terminal-install.test.ts',
  ])
    expect(files).toContain(file);
  for (const file of FINITE_ROOT_SCRIPT_TESTS) expect(files).toContain(file);
  for (const file of [
    'tests/isolated/unified-agent/native-cross-version.test.ts',
    'tests/isolated/unified-agent/terminal-cross-version.test.ts',
    'tests/isolated/unified-agent/terminal-predecessor-inputs.test.ts',
  ])
    expect(files).not.toContain(file);
  expect(UNIFIED_EXCLUSIVE_TEST_FILES).toEqual([
    'apps/cli/test/isolated/cli-caller-host.test.ts',
    'apps/cli/test/isolated/tui-export-host.test.ts',
    'tests/isolated/unified-agent/cli-registration-lifecycle.test.ts',
    'tests/isolated/unified-agent/native-install-lifecycle.test.ts',
    'tests/isolated/unified-agent/native-restore-interruption.test.ts',
    'tests/isolated/unified-agent/terminal-bundle.test.ts',
  ]);
  for (const file of UNIFIED_EXCLUSIVE_TEST_FILES) {
    expect(files).toContain(file);
    const absolute = join(root, file);
    expect(plan.concurrent.some((job) => job.files.includes(absolute))).toBe(false);
    expect(plan.exclusive.filter((job) => job.files.includes(absolute))).toEqual([
      { label: `exclusive:${file}`, files: [absolute], maxConcurrency: 1 },
    ]);
  }
  expect(UNIFIED_RUNTIME_WORKSPACES).toHaveLength(10);
  expect(
    files.some((file) => file.startsWith('apps/kite-') || file.startsWith('packages/runtime-')),
  ).toBe(false);
  expect(UNIFIED_TEST_SUITES).not.toContain('tests/integration');
  expect(UNIFIED_TEST_SUITES).not.toContain('tests/isolated');
});

test('selection uses owned paths, preserving negative legacy strings without discovering old writers', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'kite-unified-plan-'));
  try {
    const current = 'apps/service/test/negative.test.ts';
    const old = 'apps/kite-service/test/writer.test.ts';
    for (const file of [current, old]) {
      mkdirSync(join(fixture, file, '..'), { recursive: true });
      writeFileSync(
        join(fixture, file),
        file === current
          ? "const forbidden = '@kite-ai/runtime-host';\n"
          : "throw Error('old writer');\n",
      );
    }
    expect(unifiedTestInventory(fixture)).toEqual([current]);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('default jobs run only their explicit planned files despite ignored archived same-name tests', async () => {
  const fixture = mkdtempSync(join(tmpdir(), 'kite-unified-exact-plan-'));
  const planned = 'apps/service/test/isolated/only.test.ts';
  const archived = `dist/unified-evidence/original-paths/snapshot/${planned}`;
  try {
    for (const file of [planned, archived])
      mkdirSync(join(fixture, file, '..'), { recursive: true });
    writeFileSync(join(fixture, '.gitignore'), 'dist/\n');
    writeFileSync(
      join(fixture, planned),
      "import {expect,test} from 'bun:test';test('original planned file',()=>expect(true).toBe(true));\n",
    );
    writeFileSync(
      join(fixture, archived),
      "import './deliberately-unavailable-archived-fixture';\n",
    );
    for (const file of UNIFIED_EXCLUSIVE_TEST_FILES) {
      mkdirSync(join(fixture, file, '..'), { recursive: true });
      writeFileSync(
        join(fixture, file),
        "import {test} from 'bun:test';test('listed fixture',()=>{});\n",
      );
    }
    const inventory = unifiedTestInventory(fixture),
      plan = unifiedTestPlan(fixture, 2);
    const jobs = [...plan.concurrent, ...plan.exclusive];
    expect(inventory).toEqual([planned, ...UNIFIED_EXCLUSIVE_TEST_FILES].sort());
    expect(jobs).toHaveLength(1 + UNIFIED_EXCLUSIVE_TEST_FILES.length);
    const target = jobs.find((job) => job.files.includes(join(fixture, planned)))!;
    expect(target.files).toEqual([join(fixture, planned)]);
    const before = JSON.stringify(plan);
    expect(await runTestJob(fixture, target)).toBe(0);
    expect(JSON.stringify(plan)).toBe(before);
    expect(unifiedTestInventory(fixture)).toEqual(inventory);
    expect(unifiedTestPlan(fixture, 2)).toEqual(plan);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('Required test children have a desktop execution scope without inheriting inventory scope', async () => {
  const fixture = mkdtempSync(join(tmpdir(), 'kite-test-execution-scope-'));
  try {
    const child = join(fixture, 'scope.test.ts');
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
      import { runTestJob } from ${JSON.stringify(join(root, 'scripts/test-suite.ts'))};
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
      const proc = Bun.spawn([process.execPath, '-e', runner, fixture, child], {
        cwd: root,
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
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('eight default shards preserve every original file and isolation class exactly once', () => {
  const full = unifiedTestPlan(root, 2);
  const inventory = [...full.concurrent, ...full.exclusive].flatMap((job) => job.files);
  const seen = new Set<string>();
  for (let i = 0; i < 8; i++) {
    const files = defaultShardFiles(inventory, `${i}/8`);
    const plan = selectDefaultShard(full, new Set(files));
    expect(plan.counts.parallel + plan.counts.isolated + plan.counts.exclusive).toBe(files.length);
    for (const queue of ['concurrent', 'exclusive'] as const) {
      for (const job of plan[queue]) {
        const original = full[queue].find((item) => item.label === job.label)!;
        expect(job.maxConcurrency).toBe(original.maxConcurrency);
        for (const file of job.files) {
          expect(original.files).toContain(file);
          expect(seen.has(file)).toBe(false);
          seen.add(file);
        }
      }
    }
  }
  expect([...seen].sort()).toEqual(inventory.sort());
  expect(() => selectDefaultShard(full, new Set(['missing-file']))).toThrow('membership_mismatch');
  expect(() => defaultShardFiles(inventory, '8/8')).toThrow();
  expect(() => defaultShardFiles([], '0/8')).toThrow();
});

test('required Agent Linux shards partition runtime and shared coverage while leaving client-only suites local', () => {
  const local = unifiedTestInventory(root);
  const required = unifiedTestInventory(root, 'required-agent');
  const selected = new Set(required);
  expect(selected.size).toBe(required.length);
  expect(required.every((file) => local.includes(file))).toBe(true);
  const deferred = local.filter((file) => !selected.has(file));
  for (const file of [
    'packages/agent/test/isolated/recovery/history-followup-owned-service.test.ts',
    'apps/cli/test/file-recovery-pty.test.ts',
    'apps/cli/test/isolated/windows-tui-private-files.test.ts',
    'apps/cli/test/isolated/caller-kind-crash.test.ts',
    'apps/cli/test/mcp-tools-port.test.ts',
    'tests/isolated/unified-agent/formal-terminal-entrypoints.test.ts',
    'tests/isolated/unified-agent/terminal-bundle.test.ts',
    'tests/isolated/unified-agent/cli-registration-lifecycle.test.ts',
    'apps/cli/test/isolated/tui-caller-job-stop.test.ts',
    'apps/desktop/test/isolated/native-browser.test.ts',
    'apps/desktop/test/isolated/native-image-display-bundle.test.ts',
    'apps/desktop/test/isolated/native-model-preference-electron.test.ts',
    'packages/ui/test/tui/scrollback.test.tsx',
    'packages/ui/test/isolated/tui/pending-cards.test.ts',
    'tests/isolated/unified-agent/unified-soak-tui.test.ts',
    'tests/isolated/unified-agent/restored-web-model-output.test.ts',
    'apps/web/test/page.test.tsx',
  ]) {
    expect(deferred).toContain(file);
  }
  for (const file of [
    'apps/cli/test/mcp-source-mutation.test.ts',
    'apps/cli/test/file-candidate-windows-records.test.ts',
    'apps/service/test/isolated/responses-loop.test.ts',
    'packages/client/test/sse.test.ts',
    'apps/desktop/test/isolated/conversation-interactions-browser.test.ts',
    'apps/desktop/test/isolated/native-main-scheduling-lifecycle.test.ts',
    'apps/desktop/test/isolated/native-session-anomalies-electron.test.ts',
    'apps/web/test/isolated/assets.test.ts',
    'packages/ui/test/isolated/desktop-session-tabs.test.tsx',
    'tests/isolated/unified-agent/native-install-lifecycle.test.ts',
    'tests/isolated/unified-agent/restored-context.test.ts',
    'tests/isolated/unified-agent/unified-soak.test.ts',
  ]) {
    expect(selected.has(file)).toBe(true);
  }
  expect(
    deferred.filter((file) =>
      ['packages/agent', 'packages/ai', 'packages/client', 'apps/service'].some((workspace) =>
        file.startsWith(`${workspace}/test/`),
      ),
    ),
  ).toEqual(['packages/agent/test/isolated/recovery/history-followup-owned-service.test.ts']);
  expect(selected.has('apps/service/test/isolated/run-resume.test.ts')).toBe(true);
  const plan = unifiedTestPlan(root, 2);
  const absolute = required.map((file) => join(root, file));
  const assigned = Array.from({ length: 8 }, (_, i) => {
    const shard = selectDefaultShard(plan, new Set(defaultShardFiles(absolute, `${i}/8`)));
    return [...shard.concurrent, ...shard.exclusive].flatMap((job) => job.files);
  }).flat();
  expect(assigned.sort()).toEqual(absolute.sort());
  expect(() => unifiedTestInventory(root, '')).toThrow();
  expect(() => unifiedTestInventory(root, 'typo')).toThrow();
});

import { relative, resolve } from 'node:path';
import { UNIFIED_WORKSPACES as UNIFIED_RUNTIME_WORKSPACES } from './runtime-workspaces';
import { planTestSuites, runTestPlan, type TestPlan } from './test-plan';
import { collectTestFiles, shardTestFiles, testParallelism } from './test-suite';

export { UNIFIED_RUNTIME_WORKSPACES };

export const FINITE_ROOT_SCRIPT_TESTS = [
  'tests/integration/docs-structure.test.ts',
  'tests/integration/document-sync-skill.test.ts',
  'tests/integration/scripts/check-test-ownership.test.ts',
  'tests/integration/scripts/test-discovery.test.ts',
  'tests/integration/scripts/unified-workspaces.test.ts',
  'tests/integration/scripts/unified-default-plan.test.ts',
  'tests/integration/scripts/unified-ci.test.ts',
  'tests/isolated/scripts/agent-notes.test.ts',
  'tests/isolated/scripts/ci-logged-shell.test.ts',
  'tests/isolated/scripts/docs-impact-scopes.test.ts',
  'tests/isolated/scripts/source-conventions.test.ts',
  'tests/isolated/scripts/docs-structure.test.ts',
  'tests/isolated/scripts/test-suite-runner.test.ts',
  'tests/isolated/scripts/unified-agent-boundary.test.ts',
] as const;

export const UNIFIED_TEST_SUITES = [
  ...UNIFIED_RUNTIME_WORKSPACES.map((workspace) => `${workspace}/test`),
  'tests/fixtures/extensions/mini-review/test',
  'tests/isolated/unified-agent',
  ...FINITE_ROOT_SCRIPT_TESTS,
] as const;

// These tests use full artifact verification, installation, text I/O or native
// process ownership with fixed timing budgets.
// Run their complete files after the other default jobs have drained.
export const UNIFIED_EXCLUSIVE_TEST_FILES = [
  'apps/cli/test/isolated/cli-caller-host.test.ts',
  'apps/cli/test/isolated/tui-export-host.test.ts',
  'apps/cli/test/isolated/tui-mcp-source-approval-pty.test.ts',
  'apps/desktop/test/isolated/conversation-interactions-browser.test.ts',
  'apps/desktop/test/isolated/native-background-bundle.test.ts',
  'apps/desktop/test/isolated/native-browser.test.ts',
  'apps/desktop/test/isolated/native-bundle.test.ts',
  'apps/desktop/test/isolated/native-child-stream-electron.test.ts',
  'apps/desktop/test/isolated/native-extensions-bundle.test.ts',
  'apps/desktop/test/isolated/native-job-output-bundle.test.ts',
  'apps/desktop/test/isolated/native-live-permissions-bundle.test.ts',
  'apps/desktop/test/isolated/native-model-output-electron.test.ts',
  'apps/desktop/test/isolated/native-multi-session-stream-electron.test.ts',
  'apps/desktop/test/isolated/native-plan-review-dom.test.tsx',
  'apps/desktop/test/isolated/native-questionnaire-bundle.test.ts',
  'apps/desktop/test/isolated/native-restored-output-bundle.test.ts',
  'apps/desktop/test/isolated/native-restored-questionnaire-bundle.test.ts',
  'apps/desktop/test/isolated/office-readonly-host.test.ts',
  'apps/desktop/test/isolated/permission-switch-browser.test.ts',
  'apps/desktop/test/isolated/sidebar-actions-browser.test.ts',
  'apps/service/test/isolated/multi-session-stream-load.test.ts',
  'packages/agent/test/isolated/browser/executor.test.ts',
  'tests/isolated/unified-agent/cli-registration-lifecycle.test.ts',
  'tests/isolated/unified-agent/formal-terminal-entrypoints.test.ts',
  'tests/isolated/unified-agent/native-install-lifecycle.test.ts',
  'tests/isolated/unified-agent/native-restore-interruption.test.ts',
  'tests/isolated/unified-agent/terminal-bundle.test.ts',
] as const;

// Keep formal Terminal qualification intact, but out of desktop Required.
// Shared Service/Agent tests stay selected. The full local plan is unchanged.
const deferredClientTests = new Set([
  // Despite its Agent path, this fixture launches the interactive TUI in a real PTY.
  'packages/agent/test/isolated/recovery/history-followup-owned-service.test.ts',
  'apps/cli/test/caller-port.test.ts',
  'apps/cli/test/file-recovery-pty.test.ts',
  'apps/cli/test/isolated/caller-auth-contract.test.ts',
  'apps/cli/test/isolated/caller-kind-crash.test.ts',
  'apps/cli/test/isolated/caller-port-host.test.ts',
  'apps/cli/test/isolated/windows-tui-private-files.test.ts',
  'apps/cli/test/mcp-display-labels.test.ts',
  'apps/cli/test/mcp-retained-directory.test.ts',
  'apps/cli/test/mcp-tools-port.test.ts',
  'apps/cli/test/isolated/file-candidate-windows-native.test.ts',
  'apps/desktop/test/isolated/native-browser.test.ts',
  'apps/desktop/test/isolated/native-electron.test.ts',
  'apps/desktop/test/isolated/native-image-display-bundle.test.ts',
  'apps/desktop/test/isolated/native-model-preference-electron.test.ts',
  'tests/isolated/unified-agent/cli-registration-lifecycle.test.ts',
  'tests/isolated/unified-agent/development-tui.test.ts',
  'tests/isolated/unified-agent/formal-terminal-entrypoints.test.ts',
  'tests/isolated/unified-agent/restored-tui-background.test.tsx',
  'tests/isolated/unified-agent/restored-tui-context-include.test.tsx',
  'tests/isolated/unified-agent/restored-tui-model-output.test.tsx',
  'tests/isolated/unified-agent/restored-web-model-output.test.ts',
  'tests/isolated/unified-agent/terminal-bundle.test.ts',
  'tests/isolated/unified-agent/tui-startup-wait.test.ts',
  'tests/isolated/unified-agent/unified-soak-tui.test.ts',
  'tests/isolated/unified-agent/unified-tui-runner.test.ts',
]);

// The Bun predecessor suites are historical. Current installers qualify the
// Electron candidate lifecycle and rejection of an old runtime instead.
const historicalBunCompatibility = new Set([
  'tests/isolated/unified-agent/native-cross-version.test.ts',
  'tests/isolated/unified-agent/terminal-cross-version.test.ts',
  'tests/isolated/unified-agent/terminal-predecessor-inputs.test.ts',
]);

export function unifiedTestInventory(root: string, scope?: string): string[] {
  if (scope !== undefined && scope !== 'required-agent')
    throw Error('KITE_TEST_SCOPE must be required-agent when set');
  const files = UNIFIED_TEST_SUITES.flatMap((suite) => collectTestFiles(resolve(root, suite)))
    .map((file) => relative(root, file).replaceAll('\\', '/'))
    .filter((file) => !historicalBunCompatibility.has(file))
    .sort();
  if (scope === undefined) return files;
  return files.filter(
    (file) =>
      (!file.startsWith('apps/web/test/') || file === 'apps/web/test/isolated/assets.test.ts') &&
      !file.startsWith('packages/ui/test/tui/') &&
      !file.startsWith('packages/ui/test/isolated/tui/') &&
      !/^apps\/cli\/test\/(?:isolated\/)?tui-/.test(file) &&
      !deferredClientTests.has(file),
  );
}

export function unifiedTestPlan(root: string, concurrency: number): TestPlan {
  const plan = planTestSuites(root, UNIFIED_TEST_SUITES, concurrency);
  for (const file of UNIFIED_EXCLUSIVE_TEST_FILES) {
    const absolute = resolve(root, file);
    const index = plan.concurrent.findIndex((job) => job.files.includes(absolute));
    if (index < 0) {
      if (!plan.exclusive.some((job) => job.files.length === 1 && job.files[0] === absolute))
        throw new Error(`exclusive_test_unavailable:${file}`);
      continue;
    }
    const job = plan.concurrent[index]!;
    if (job.files.length !== 1) throw new Error(`exclusive_test_not_isolated:${file}`);
    plan.concurrent.splice(index, 1);
    plan.exclusive.push({ label: `exclusive:${file}`, files: job.files, maxConcurrency: 1 });
    plan.counts.isolated--;
    plan.counts.exclusive++;
  }
  plan.exclusive.sort((left, right) => left.label.localeCompare(right.label));
  const historical = new Set([...historicalBunCompatibility].map((file) => resolve(root, file)));
  const selected = [...plan.concurrent, ...plan.exclusive]
    .flatMap((job) => job.files)
    .filter((file) => !historical.has(file));
  return selectDefaultShard(plan, new Set(selected));
}

/** Partition exact files before selecting their original isolated/exclusive jobs. */
export function defaultShardFiles(files: string[], shard: string): string[] {
  if (!/^[0-7]\/8$/.test(shard)) throw Error('KITE_UNIT_SHARD must be 0/8 through 7/8');
  const selected = shardTestFiles(files, 8)[Number(shard[0])];
  if (!selected?.length) throw Error('default_test_shard_empty');
  return selected;
}

export function selectDefaultShard(plan: TestPlan, selected: ReadonlySet<string>): TestPlan {
  const jobs = (items: TestPlan['concurrent']) =>
    items.flatMap((job) => {
      const files = job.files.filter((file) => selected.has(file));
      return files.length ? [{ ...job, files }] : [];
    });
  const concurrent = jobs(plan.concurrent);
  const exclusive = jobs(plan.exclusive);
  const assigned = [...concurrent, ...exclusive].reduce(
    (count, job) => count + job.files.length,
    0,
  );
  if (assigned !== selected.size) throw Error('default_test_shard_membership_mismatch');
  const isolated = concurrent.filter((job) => job.drainOnFailure).length;
  const counts = {
    parallel: selected.size - isolated - exclusive.length,
    isolated,
    exclusive: exclusive.length,
  };
  return { concurrent, exclusive, counts };
}

export async function runUnifiedTests(root: string, args: readonly string[]): Promise<number> {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--list')) {
    console.error('usage: bun run scripts/run-default-tests.ts [--list]');
    return 2;
  }
  const shard = process.env.KITE_UNIT_SHARD;
  const scope = process.env.KITE_TEST_SCOPE;
  const inventory = unifiedTestInventory(root, scope);
  const files = inventory.map((file) => resolve(root, file));
  const selected = shard === undefined ? files : defaultShardFiles(files, shard);
  if (args[0] === '--list') {
    const paths = selected.map((file) => relative(root, file).replaceAll('\\', '/'));
    console.log(JSON.stringify({ suites: UNIFIED_TEST_SUITES, files: paths }));
    return 0;
  }
  const concurrency = testParallelism();
  const full = unifiedTestPlan(root, concurrency);
  const plan =
    scope === undefined && shard === undefined ? full : selectDefaultShard(full, new Set(selected));
  console.log(
    `[unified-agent] parallelism=${concurrency} scope=${scope ?? 'all'} shard=${shard ?? 'all'} files=${selected.length}`,
  );
  const code = await runTestPlan(root, plan, concurrency);
  if (code === 0)
    console.log(
      `[unified-agent] passed parallel=${plan.counts.parallel} isolated=${plan.counts.isolated} exclusive=${plan.counts.exclusive}`,
    );
  return code;
}

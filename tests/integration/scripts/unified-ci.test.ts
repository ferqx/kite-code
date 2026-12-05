import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { checkUnifiedAgentBoundary } from '../../../scripts/check-unified-agent-boundary';
import {
  checkUnifiedFormalConsumers,
  UNIFIED_WORKSPACES,
} from '../../../scripts/check-unified-workspaces';
import { verifyBetaElectron } from '../../../scripts/ci/verify-beta-electron';
import { verifyBetaMedia } from '../../../scripts/ci/verify-beta-media';

const roots: string[] = [];
function put(root: string, path: string, value: unknown) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}
function fixture(command = 'bun run extra') {
  const root = mkdtempSync(join(tmpdir(), 'kite-unified-ci-'));
  roots.push(root);
  put(root, 'package.json', { scripts: { extra: 'bun run scripts/extra.ts' } });
  for (const workspace of UNIFIED_WORKSPACES)
    put(root, `${workspace}/package.json`, { scripts: {} });
  put(root, 'scripts/extra.ts', 'export {};');
  put(
    root,
    '.github/workflows/probe.yml',
    `name: probe\non: workflow_dispatch\njobs:\n  probe:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${'a'.repeat(40)}\n      - run: ${command}\n`,
  );
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('quality prepares Web exports without install scripts and retains every quality gate', () => {
  const root = resolve(import.meta.dir, '../../..');
  const workflow = parse(readFileSync(join(root, '.github/workflows/required.yml'), 'utf8'));
  const commands = (workflow.jobs.quality.steps as { run?: string }[])
    .map((step) => step.run)
    .filter(Boolean);
  expect(commands).toEqual([
    'echo "BUN_INSTALL_CACHE_DIR=$RUNNER_TEMP/kite-bun-install-cache" >> "$GITHUB_ENV"',
    'bun install --frozen-lockfile --ignore-scripts',
    'bun run build',
    'bun run typecheck',
    'bun run format:check',
    'bun run check:runtime-packages',
    'bun run check:unified-api',
    'bun run check:test-ownership',
    'bun run check:docs',
    'bun run check:plan-evidence',
    'bun run check:docs-impact --scope=range',
  ]);
  expect(
    workflow.jobs.quality.steps.find((step: { run?: string }) => step.run === 'bun run build')[
      'working-directory'
    ],
  ).toBe('apps/web');
  for (const [name, job] of Object.entries(workflow.jobs)) {
    if (name === 'quality') continue;
    const installs = (job as { steps: { run?: string }[] }).steps
      .map((step) => step.run)
      .filter((command) => command?.startsWith('bun install'));
    for (const install of installs) expect(install).toBe('bun install --frozen-lockfile');
  }
});

test('quality caches only Bun downloads by exact platform, runtime and dependency inputs', () => {
  const root = resolve(import.meta.dir, '../../..');
  const workflow = parse(readFileSync(join(root, '.github/workflows/required.yml'), 'utf8'));
  const quality = workflow.jobs.quality;
  expect(quality.env).toBeUndefined();
  expect(quality.steps[0].run).toBe(
    'echo "BUN_INSTALL_CACHE_DIR=$RUNNER_TEMP/kite-bun-install-cache" >> "$GITHUB_ENV"',
  );
  const caches = quality.steps.filter((step: { uses?: string }) =>
    step.uses?.startsWith('actions/cache@'),
  );
  expect(caches).toHaveLength(1);
  const cache = caches[0];
  expect(cache.with.path).toBe('${{ env.BUN_INSTALL_CACHE_DIR }}');
  expect(cache.with.key).toStartWith('quality-bun-${{ runner.os }}-${{ runner.arch }}-1.4.4-');
  for (const path of [
    'bun.lock',
    'package.json',
    'bunfig.toml',
    '.npmrc',
    'patches/**',
    ...UNIFIED_WORKSPACES.map((path) => `${path}/package.json`),
  ])
    expect(cache.with.key).toContain(`'${path}'`);
  expect(cache.with['restore-keys']).toBeUndefined();
  expect(cache.if).toBeUndefined();
  const install = quality.steps.find(
    (step: { run?: string }) => step.run === 'bun install --frozen-lockfile --ignore-scripts',
  );
  expect(install.if).toBeUndefined();
  expect(quality.steps.indexOf(cache)).toBeLessThan(quality.steps.indexOf(install));
  for (const [name, job] of Object.entries(workflow.jobs)) {
    if (name === 'quality') continue;
    expect(
      (job as { steps: { uses?: string }[] }).steps.some((step) =>
        step.uses?.startsWith('actions/cache@'),
      ),
    ).toBe(false);
  }
});

test('quality and local gates retain one combined boundary check and independent diagnostic aliases', () => {
  const root = resolve(import.meta.dir, '../../..');
  const workflow = parse(readFileSync(join(root, '.github/workflows/required.yml'), 'utf8'));
  const commands = (workflow.jobs.quality.steps as { run?: string }[]).map((step) => step.run);
  expect(commands.filter((command) => command === 'bun run check:runtime-packages')).toHaveLength(
    1,
  );
  expect(commands).not.toContain('bun run check:unified-agent-boundary');
  const hook = parse(readFileSync(join(root, 'lefthook.yml'), 'utf8'));
  expect(hook['pre-commit'].commands['unified-boundary'].run).toBe(
    'bun run check:runtime-packages',
  );
  expect(hook['pre-commit'].commands.typecheck.run).toBe('bun check -p tsconfig.json');
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  expect(scripts['check:pre-release-architecture']).toBe(
    'bun run scripts/check-unified-workspaces.ts && bun run scripts/generate-unified-api.ts --check',
  );
  expect(scripts['check:unified-agent-boundary']).toBe(
    'bun run scripts/check-unified-agent-boundary.ts',
  );
  expect(scripts['check:core-boundary']).toBe('bun run scripts/check-unified-agent-boundary.ts');
});
test('actual workflows and all recursive ten-workspace script consumers remain new; historical files do not imply execution', () => {
  const root = resolve(import.meta.dir, '../../..');
  const report = checkUnifiedFormalConsumers(root);
  expect(report.violations).toEqual([]);
  expect(report.entrypoints).toContain('scripts/release/unified.ts');
  const local = fixture();
  put(local, 'apps/kite-service/src/executable.ts', 'export {};');
  expect(checkUnifiedFormalConsumers(local).violations).toEqual([]);
});
test('explicit test files must exist without treating generated build outputs as test inputs', () => {
  for (const [command, file] of [
    [
      'bun test --parallel=1 --max-concurrency=1 ./tests/isolated/current.test.ts',
      'tests/isolated/current.test.ts',
    ],
    ['bun --cwd packages/agent test ./test/current.test.ts', 'packages/agent/test/current.test.ts'],
  ] as const) {
    const root = fixture(command);
    expect(checkUnifiedFormalConsumers(root).violations).toContainEqual({
      code: 'formal-test-file-missing',
      path: file,
      message: 'explicit bun test input must exist',
    });
    put(root, file, 'export {};');
    expect(checkUnifiedFormalConsumers(root).violations).toEqual([]);
  }
  const root = fixture('bun build src/entry.ts --outfile dist/generated.test.ts');
  put(root, 'src/entry.ts', 'export {};');
  expect(checkUnifiedFormalConsumers(root).violations).toEqual([]);
});
test('unlisted aliases, cwd and CI direct old source are rejected before execution; computed fixture qualification stays pending', () => {
  for (const command of [
    'bun run --cwd apps/kite-service build',
    'bun apps/kite-service/src/executable.ts',
    'node apps/kite-cli/src/index.js',
    'bun run hidden',
  ]) {
    const root = fixture(command);
    put(root, 'package.json', {
      scripts: {
        extra: 'bun run scripts/extra.ts',
        hidden: 'bun run apps/kite-service/src/executable.ts',
      },
    });
    expect(
      checkUnifiedFormalConsumers(root).violations.some((v) => v.code === 'formal-legacy-command'),
    ).toBe(true);
  }
  const root = fixture('node scripts/extra.ts');
  put(root, 'scripts/extra.ts', 'export * from "./bridge";');
  put(root, 'scripts/bridge.ts', 'type Old=import("../packages/runtime-host/src/index").Old;');
  put(root, 'packages/runtime-host/src/index.ts', 'export type Old=unknown;');
  const report = checkUnifiedFormalConsumers(root);
  expect(
    checkUnifiedAgentBoundary(root, report.entrypoints).violations.some(
      (v) => v.rule === 'target-no-legacy-engine',
    ),
  ).toBe(true);
});
test('YAML duplicate or unknown primary keys, mutable actions and quiet qualification failures cannot be treated as a passing guard', () => {
  for (const suffix of ['name: duplicate\n', 'unexpected: true\n']) {
    const root = fixture();
    const file = join(root, '.github/workflows/probe.yml');
    writeFileSync(file, readFileSync(file, 'utf8') + suffix);
    expect(
      checkUnifiedFormalConsumers(root).violations.some((v) => v.code === 'formal-ci-invalid'),
    ).toBe(true);
  }
  for (const mutation of [
    (s: string) => s.replace('a'.repeat(40), 'main'),
    (s: string) => s.replace('run: bun run extra', 'run: bun run extra || true'),
    (s: string) =>
      s.replace('runs-on: ubuntu-latest', 'continue-on-error: true\n    runs-on: ubuntu-latest'),
  ]) {
    const root = fixture(),
      file = join(root, '.github/workflows/probe.yml');
    writeFileSync(file, mutation(readFileSync(file, 'utf8')));
    expect(checkUnifiedFormalConsumers(root).violations.length).toBeGreaterThan(0);
  }
});
test('release source binding and three-platform matrix cannot silently shrink', () => {
  const source = readFileSync(
    resolve(import.meta.dir, '../../../.github/workflows/release-candidate.yml'),
    'utf8',
  );
  for (const mutate of [
    (s: string) => s.replace(`ref: \${{ env.KITE_EXPECTED_CANDIDATE_COMMIT }}`, 'ref: main'),
    (s: string) => s.replace('windows-2025', 'ubuntu-24.04'),
  ]) {
    const root = fixture();
    put(root, '.github/workflows/release-candidate.yml', mutate(source));
    const codes = checkUnifiedFormalConsumers(root).violations.map((v) => v.code);
    expect(
      codes.some((code) =>
        ['formal-ci-source-unpinned', 'formal-ci-platform-matrix'].includes(code),
      ),
    ).toBe(true);
  }
});

test('shared TUI caller tests run whole on every OS after the current build', () => {
  const source = readFileSync(
    resolve(import.meta.dir, '../../../.github/workflows/runtime-transport-qualification.yml'),
    'utf8',
  );
  const command =
    'bun test --parallel=1 --max-concurrency=1\n          apps/cli/test/file-recovery-pty.test.ts\n          apps/cli/test/isolated/tui-drafts-host.test.ts\n          apps/cli/test/isolated/file-recovery-argv.test.ts\n          apps/cli/test/isolated/tui-file-recovery.test.ts\n          apps/cli/test/isolated/tui-file-recovery-lost-replies.test.ts\n          apps/cli/test/isolated/tui-file-recovery-scopes.test.ts\n          apps/cli/test/isolated/tui-file-recovery-crash.test.ts\n          apps/cli/test/isolated/tui-recovery-host.test.ts\n          apps/cli/test/isolated/tui-preferences-host.test.ts\n          apps/cli/test/isolated/tui-mcp-connection-pty.test.ts\n          apps/cli/test/isolated/tui-composer-host.test.ts\n          apps/cli/test/isolated/tui-planning-host.test.ts\n          tests/isolated/unified-agent/extension-upgrade.test.ts';
  for (const mutate of [
    (s: string) => s.replace('run: bun run build', 'run: bun run extra'),
    (s: string) =>
      s
        .replace('      - run: bun run test:runtime:transport\n', '')
        .replace(
          '      - name: Complete MCP Tools caller',
          '      - run: bun run test:runtime:transport\n      - name: Complete MCP Tools caller',
        ),
    (s: string) => s.replace(command, 'echo shared caller'),
    (s: string) => {
      const candidates =
        '      - name: Complete Workspace file candidates and original draft completion\n        run: bun test --parallel=1 --max-concurrency=1 apps/cli/test/isolated/tui-file-candidates-host.test.ts\n';
      return s
        .replace(candidates, '')
        .replace(
          '      - run: bun run test:runtime:transport\n',
          `${candidates}      - run: bun run test:runtime:transport\n`,
        );
    },
    ...[
      'apps/cli/test/isolated/tui-mcp-tools-pty.test.ts',
      'apps/cli/test/isolated/tui-mcp-source-mutation-pty.test.ts',
      'apps/cli/test/isolated/tui-mcp-source-approval-pty.test.ts',
      'apps/cli/test/isolated/tui-mcp-reconnection-pty.test.ts',
      'apps/cli/test/isolated/tui-mcp-auth-pty.test.ts',
      'apps/cli/test/isolated/tui-mcp-pty.test.ts',
      'apps/cli/test/isolated/tui-mcp-cold-pty.test.ts',
      'apps/cli/test/isolated/tui-skills-host.test.ts',
      'apps/cli/test/isolated/tui-permissions-host.test.ts',
      'apps/cli/test/isolated/tui-file-candidates-host.test.ts',
      'apps/cli/test/file-candidate-windows-records.test.ts',
      'apps/cli/test/isolated/file-candidate-windows-native.test.ts',
      'apps/cli/test/isolated/tui-export-host.test.ts',
      'apps/cli/test/isolated/tui-question-pty.test.ts',
      'apps/cli/test/isolated/tui-caller-intents-host.test.ts',
      'apps/cli/test/isolated/tui-caller-job-stop.test.ts',
      'apps/cli/test/isolated/cli-caller-library.test.ts',
      'apps/cli/test/isolated/cli-caller-host.test.ts',
      'apps/cli/test/isolated/cli-caller-kinds.test.ts',
      'apps/cli/test/isolated/caller-kind-crash.test.ts',
      'apps/cli/test/isolated/tui-management-host.test.ts',
      'apps/cli/test/isolated/tui-models-host.test.ts',
      'apps/cli/test/isolated/tui-status-host.test.ts',
      'apps/cli/test/isolated/tui-scrollback-pty.test.ts',
      'apps/service/test/isolated/run-resume.test.ts',
      'apps/service/test/isolated/job-report-resume.test.ts',
      'apps/service/test/isolated/job-reconcile.test.ts',
      'apps/service/test/isolated/recovery-preparation-ownership.test.ts',
    ].flatMap((file) => {
      const run = `run: bun test --parallel=1 --max-concurrency=1 ${file}`;
      return [
        (s: string) => s.replace(run, 'run: echo MCP caller'),
        (s: string) =>
          s.replace(run, run.replace('bun test ', 'bun test --test-name-pattern=never-match ')),
        (s: string) =>
          file.endsWith('file-candidate-windows-native.test.ts')
            ? s.replace(
                `if: runner.os == 'Windows'\n        ${run}`,
                `if: runner.os != 'Windows'\n        ${run}`,
              )
            : s.replace(run, `if: runner.os != 'Windows'\n        ${run}`),
      ];
    }),
    (s: string) =>
      s
        .replace(
          'run: bun test --parallel=1 --max-concurrency=1 apps/cli/test/isolated/tui-mcp-tools-pty.test.ts',
          'run: bun test --parallel=1 --max-concurrency=1 apps/cli/test/isolated/tui-mcp-tools-pty.test.ts apps/cli/test/isolated/tui-mcp-source-mutation-pty.test.ts',
        )
        .replace(
          'run: bun test --parallel=1 --max-concurrency=1 apps/cli/test/isolated/tui-mcp-source-mutation-pty.test.ts',
          'run: echo combined caller',
        ),
    ...[
      'apps/cli/test/isolated/tui-mcp-source-approval-pty.test.ts',
      'apps/cli/test/isolated/tui-mcp-reconnection-pty.test.ts',
      'apps/cli/test/isolated/tui-mcp-auth-pty.test.ts',
      'apps/cli/test/isolated/tui-mcp-pty.test.ts',
      'apps/cli/test/isolated/tui-mcp-cold-pty.test.ts',
      'apps/cli/test/isolated/tui-skills-host.test.ts',
      'apps/cli/test/isolated/tui-permissions-host.test.ts',
      'apps/cli/test/isolated/tui-file-candidates-host.test.ts',
      'apps/cli/test/file-candidate-windows-records.test.ts',
      'apps/cli/test/isolated/file-candidate-windows-native.test.ts',
      'apps/cli/test/isolated/tui-export-host.test.ts',
      'apps/cli/test/isolated/tui-question-pty.test.ts',
      'apps/cli/test/isolated/tui-caller-intents-host.test.ts',
      'apps/cli/test/isolated/tui-caller-job-stop.test.ts',
      'apps/cli/test/isolated/cli-caller-library.test.ts',
      'apps/cli/test/isolated/cli-caller-host.test.ts',
      'apps/cli/test/isolated/cli-caller-kinds.test.ts',
      'apps/cli/test/isolated/caller-kind-crash.test.ts',
      'apps/cli/test/isolated/tui-management-host.test.ts',
      'apps/cli/test/isolated/tui-models-host.test.ts',
      'apps/cli/test/isolated/tui-status-host.test.ts',
      'apps/cli/test/isolated/tui-scrollback-pty.test.ts',
      'apps/service/test/isolated/run-resume.test.ts',
      'apps/service/test/isolated/job-report-resume.test.ts',
      'apps/service/test/isolated/job-reconcile.test.ts',
      'apps/service/test/isolated/recovery-preparation-ownership.test.ts',
    ].map(
      (file) => (s: string) =>
        s
          .replace(
            'run: bun test --parallel=1 --max-concurrency=1 apps/cli/test/isolated/tui-mcp-tools-pty.test.ts',
            `run: bun test --parallel=1 --max-concurrency=1 apps/cli/test/isolated/tui-mcp-tools-pty.test.ts ${file}`,
          )
          .replace(
            `run: bun test --parallel=1 --max-concurrency=1 ${file}`,
            'run: echo combined caller',
          ),
    ),
    (s: string) =>
      s.replace(command, command.replace('bun test ', 'bun test --test-name-pattern=never-match ')),
    (s: string) => s.replace('          apps/cli/test/isolated/file-recovery-argv.test.ts', ''),
    ...[
      'apps/cli/test/file-recovery-pty.test.ts',
      'apps/cli/test/isolated/tui-file-recovery.test.ts',
      'apps/cli/test/isolated/tui-file-recovery-lost-replies.test.ts',
      'apps/cli/test/isolated/tui-file-recovery-scopes.test.ts',
      'apps/cli/test/isolated/tui-file-recovery-crash.test.ts',
      'apps/cli/test/isolated/tui-recovery-host.test.ts',
      'apps/cli/test/isolated/tui-preferences-host.test.ts',
      'apps/cli/test/isolated/tui-mcp-connection-pty.test.ts',
      'apps/cli/test/isolated/tui-composer-host.test.ts',
      'apps/cli/test/isolated/tui-planning-host.test.ts',
    ].map((file) => (s: string) => s.replace(`          ${file}`, '')),
    (s: string) =>
      s.replace('          tests/isolated/unified-agent/extension-upgrade.test.ts', ''),
    (s: string) =>
      s.replace(
        '      - name: Shared TUI drafts',
        '      - if: false\n        name: Shared TUI drafts',
      ),
    (s: string) =>
      s.replace('conformance:\n', 'conformance:\n    if: "runner.os != \'Windows\'"\n'),
    ...['macos-15', 'ubuntu-24.04', 'windows-2025'].map(
      (os) => (s: string) => s.replace(os, 'unsupported-runner'),
    ),
  ]) {
    const root = fixture();
    put(root, 'scripts/release/prepare-windows-native-ci.ts', 'export {};');
    const changed = mutate(source);
    expect(changed).not.toBe(source);
    put(root, '.github/workflows/runtime-transport-qualification.yml', changed);
    expect(
      checkUnifiedFormalConsumers(root).violations.some(
        (v) => v.code === 'formal-ci-shared-caller-tests-missing',
      ),
    ).toBe(true);
  }
});

test('Windows Native environment precedes both consumers and transport results stay on the original PR head', () => {
  const actual = resolve(import.meta.dir, '../../..');
  for (const workflow of ['release-candidate.yml', 'runtime-transport-qualification.yml']) {
    const source = readFileSync(resolve(actual, '.github/workflows', workflow), 'utf8');
    for (const mutate of [
      (s: string) =>
        s.replace(
          'run: bun run scripts/release/prepare-windows-native-ci.ts',
          'run: bun run extra',
        ),
      (s: string) => s.replace(`ref: \${{ env.KITE_EXPECTED_CANDIDATE_COMMIT }}`, 'ref: main'),
      (s: string) => s.replace('fetch-depth: 0', 'fetch-depth: 1'),
      (s: string) => s.replace('persist-credentials: false', 'persist-credentials: true'),
    ]) {
      const root = fixture();
      put(root, 'scripts/release/prepare-windows-native-ci.ts', 'export {};');
      put(root, `.github/workflows/${workflow}`, mutate(source));
      const codes = checkUnifiedFormalConsumers(root).violations.map((v) => v.code);
      expect(
        codes.some((code) =>
          ['formal-ci-native-build-environment-missing', 'formal-ci-source-unpinned'].includes(
            code,
          ),
        ),
      ).toBe(true);
    }
    const missing = fixture();
    put(missing, `.github/workflows/${workflow}`, source);
    expect(
      checkUnifiedFormalConsumers(missing).violations.some(
        (v) => v.code === 'formal-ci-native-build-environment-missing',
      ),
    ).toBe(true);
  }
  const root = fixture();
  put(root, 'scripts/release/prepare-windows-native-ci.ts', 'export {};');
  const transport = readFileSync(
    resolve(actual, '.github/workflows/runtime-transport-qualification.yml'),
    'utf8',
  );
  put(
    root,
    '.github/workflows/runtime-transport-qualification.yml',
    transport.replace(
      'apps/desktop/test/isolated/windows-node-access.test.ts',
      'packages/agent/test/isolated/windows-path-security/default.test.ts',
    ),
  );
  expect(
    checkUnifiedFormalConsumers(root).violations.some(
      (v) => v.code === 'formal-ci-native-build-environment-missing',
    ),
  ).toBe(true);
  for (const replacement of [
    'echo apps/desktop/test/isolated/windows-node-access.test.ts',
    'bun test --test-name-pattern=never-match apps/desktop/test/isolated/windows-node-access.test.ts',
  ]) {
    const filtered = fixture();
    put(filtered, 'scripts/release/prepare-windows-native-ci.ts', 'export {};');
    put(
      filtered,
      '.github/workflows/runtime-transport-qualification.yml',
      transport.replace(
        /bun test --parallel=1 --max-concurrency=1\s+packages\/agent\/test\/isolated\/windows-path-security\/default.test.ts\s+packages\/agent\/test\/isolated\/config\/mcp-selection-windows.test.ts\s+apps\/desktop\/test\/isolated\/windows-node-access.test.ts/,
        replacement,
      ),
    );
    expect(
      checkUnifiedFormalConsumers(filtered).violations.some(
        (v) => v.code === 'formal-ci-native-build-environment-missing',
      ),
    ).toBe(true);
  }
});

test('release candidate must execute the complete installed Terminal lifecycle on both POSIX platforms', () => {
  const source = readFileSync(
    resolve(import.meta.dir, '../../../.github/workflows/release-candidate.yml'),
    'utf8',
  );
  for (const mutate of [
    (s: string) =>
      s.replace("runner.os == 'macOS' || runner.os == 'Linux'", "runner.os == 'macOS'"),
    (s: string) =>
      s.replace(
        'run: bun test --parallel=1 --max-concurrency=1 tests/isolated/unified-agent/terminal-bundle.test.ts',
        'run: echo tests/isolated/unified-agent/terminal-bundle.test.ts',
      ),
    (s: string) =>
      s.replace(
        'run: bun test --parallel=1 --max-concurrency=1 tests/isolated/unified-agent/terminal-bundle.test.ts',
        'run: bun test --parallel=1 --max-concurrency=1 --test-name-pattern=never-match tests/isolated/unified-agent/terminal-bundle.test.ts',
      ),
  ]) {
    const root = fixture();
    put(root, '.github/workflows/release-candidate.yml', mutate(source));
    expect(
      checkUnifiedFormalConsumers(root).violations.some(
        (v) => v.code === 'formal-ci-terminal-lifecycle-missing',
      ),
    ).toBe(true);
  }
});

test('Linux release must execute the whole installed Native lifecycle in an actual display', () => {
  const source = readFileSync(
    resolve(import.meta.dir, '../../../.github/workflows/release-candidate.yml'),
    'utf8',
  );
  const command =
    'run: xvfb-run -a bun test --parallel=1 --max-concurrency=1 tests/isolated/unified-agent/native-install-lifecycle.test.ts';
  for (const mutate of [
    (s: string) =>
      s.replace(
        "- if: runner.os == 'Linux'\n        name: Actual source-free Linux Native Main",
        "- if: runner.os == 'macOS'\n        name: Actual source-free Linux Native Main",
      ),
    (s: string) => s.replace(command, 'run: echo native-install-lifecycle.test.ts'),
    (s: string) =>
      s.replace(command, command.replace('bun test', 'bun test --test-name-pattern=never-match')),
    (s: string) => s.replace(command, command.replace('xvfb-run -a ', '')),
  ]) {
    const root = fixture();
    put(root, '.github/workflows/release-candidate.yml', mutate(source));
    expect(
      checkUnifiedFormalConsumers(root).violations.some(
        (v) => v.code === 'formal-ci-linux-native-lifecycle-missing',
      ),
    ).toBe(true);
  }
});

test('release runs complete Electron-only admission tests on every target after both candidates are verified', () => {
  const source = readFileSync(
    resolve(import.meta.dir, '../../../.github/workflows/release-candidate.yml'),
    'utf8',
  );
  const step = '      - name: Verify Electron-only installation and rollback admission';
  const start = source.indexOf(step);
  expect(start).toBeGreaterThan(0);
  const end = source.indexOf('\n      - ', start + step.length);
  expect(end).toBeGreaterThan(start);
  const block = source.slice(start, end);
  const paths = [
    'tests/isolated/unified-agent/terminal-install.test.ts',
    'tests/isolated/unified-agent/native-install.test.ts',
  ];
  const check = (workflow: string, missing?: string) => {
    const root = fixture();
    for (const path of paths) if (path !== missing) put(root, path, 'export {};');
    put(root, '.github/workflows/release-candidate.yml', workflow);
    return checkUnifiedFormalConsumers(root).violations.filter(
      (violation) => violation.code === 'formal-ci-runtime-admission-missing',
    );
  };
  expect(check(source)).toEqual([]);
  for (const path of paths) expect(check(source, path)).not.toEqual([]);
  for (const workflow of [
    source.replace(block, ''),
    source.replace(
      step,
      '      - if: false\n        name: Verify Electron-only installation and rollback admission',
    ),
    source.replace(block, block.replace('bun test', 'echo bun test')),
    source.replace(block, block.replace('bun test', 'bun test --test-name-pattern=excluded')),
    source.replace(block, block + '\n        continue-on-error: true'),
    source
      .replace(block, '')
      .replace(
        '      - name: Build source-bound Terminal candidate and archive',
        block + '\n      - name: Build source-bound Terminal candidate and archive',
      ),
  ])
    expect(check(workflow)).not.toEqual([]);
});
test('Required Linux units run every selected agent shard with its actual display', () => {
  const source = readFileSync(
    resolve(import.meta.dir, '../../../.github/workflows/required.yml'),
    'utf8',
  );
  for (const [before, after] of [
    ['run: xvfb-run -a bun run test', 'run: bun run test'],
    ['run: xvfb-run -a bun run test', 'run: echo xvfb-run -a bun run test'],
    ['run: xvfb-run -a bun run test', 'if: false\n        run: xvfb-run -a bun run test'],
    ['KITE_TEST_SCOPE: required-agent', 'KITE_TEST_SCOPE: default'],
    [`KITE_UNIT_SHARD: \${{ matrix.shard }}/8`, 'KITE_UNIT_SHARD: 0/8'],
  ] as const) {
    const root = fixture();
    put(root, '.github/workflows/required.yml', source.replace(before, after));
    expect(
      checkUnifiedFormalConsumers(root).violations.some(
        (v) => v.code === 'required-ci-agent-shard-missing',
      ),
    ).toBe(true);
  }
});

test('Required rejects TUI system aliases even through another package script', () => {
  const actual = resolve(import.meta.dir, '../../..');
  const scripts = JSON.parse(readFileSync(join(actual, 'package.json'), 'utf8')).scripts;
  for (const key of ['test:tui:integration', 'test:tui:system'])
    expect(scripts[key]).toBe('bun run scripts/run-unified-tui-system-tests.ts');
  const workflow = parse(readFileSync(join(actual, '.github/workflows/required.yml'), 'utf8'));
  expect(workflow.jobs['tui-system']).toBeUndefined();
  expect(workflow.jobs['tui-system-shard']).toBeUndefined();
  for (const key of ['test:tui:system', 'test:tui:integration']) {
    const root = fixture();
    put(root, 'package.json', {
      scripts: { alias: 'bun run forwarded', forwarded: `bun run ${key}`, [key]: scripts[key] },
    });
    put(root, '.github/workflows/required.yml', {
      on: 'pull_request',
      jobs: { regression: { 'runs-on': 'ubuntu-latest', steps: [{ run: 'bun run alias' }] } },
    });
    expect(
      checkUnifiedFormalConsumers(root).violations.some((v) => v.code === 'required-ci-tui-suite'),
    ).toBe(true);
  }
});

test('desktop acceptance requires native Windows and macOS renderer and platform tests', () => {
  const path = '.github/workflows/required.yml';
  const workflow = parse(readFileSync(resolve(import.meta.dir, '../../..', path), 'utf8'));
  const source = JSON.stringify(workflow);
  const desktop = workflow.jobs['desktop-client'];
  expect(desktop.strategy['fail-fast']).toBe(false);
  const configured = fixture();
  put(configured, path, source);
  expect(
    checkUnifiedFormalConsumers(configured).violations.some(
      (v) => v.code === 'required-ci-desktop-client-missing',
    ),
  ).toBe(false);
  for (const [before, after] of [
    ['"desktop-client":', '"other":'],
    ['windows-2025', 'ubuntu-24.04'],
    ['macos-15', 'ubuntu-24.04'],
    ['bun apps/desktop/test/file-ui-electron-runner.fixture.ts', 'echo renderer'],
    ['native-browser.test.ts', 'unrelated.test.ts'],
    ['native-model-preference-electron.test.ts', 'unrelated.test.ts'],
    ['native-image-display-bundle.test.ts', 'unrelated.test.ts'],
    ['file-ui-electron-*/narrow-edit.png', 'file-ui-electron-*/*.png'],
    ['windows-office-editor.test.ts', 'unrelated.test.ts'],
    ['native-electron.test.ts', 'unrelated.test.ts'],
    ["runner.os == 'macOS'", "runner.os == 'Windows'"],
    ['"id":"desktop-build"', '"id":"other-build"'],
    ['"id":"desktop-file-window"', '"id":"other-window"'],
    ["!cancelled() && steps.desktop-build.outcome == 'success'", 'success()'],
    ["steps.desktop-file-window.outcome == 'success'", "steps.desktop-build.outcome == 'success'"],
    ['"id":"desktop-build"', '"id":"desktop-build","continue-on-error":true'],
  ]) {
    const root = fixture();
    const changed = source.replace(before!, after!);
    expect(changed).not.toBe(source);
    put(root, path, changed);
    expect(
      checkUnifiedFormalConsumers(root).violations.some(
        (v) => v.code === 'required-ci-desktop-client-missing',
      ),
    ).toBe(true);
  }
});

test('native desktop preserves assertion reports, screenshots and process logs on each host', () => {
  const path = '.github/workflows/required.yml';
  const workflow = parse(readFileSync(resolve(import.meta.dir, '../../..', path), 'utf8'));
  const steps = workflow.jobs['desktop-client'].steps as {
    uses?: string;
    if?: string;
    with?: Record<string, unknown>;
  }[];
  const upload = steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'));
  expect(upload?.if).toBe('always()');
  expect(upload?.with).toMatchObject({
    name: `desktop-client-\${{ matrix.os }}`,
    'if-no-files-found': 'error',
    'include-hidden-files': true,
  });
  expect(String(upload?.with?.path).trim().split(/\s+/)).toEqual([
    'dist/unified-evidence/desktop-*.log',
    '.cache/file-ui-electron-*/report.json',
    '.cache/file-ui-electron-*/*.png',
  ]);
});

test('a platform slice must retain the formal verifier, not only a diagnostic report', () => {
  const root = fixture('bun run scripts/release/unified-platform-probe.ts --output=owned.json');
  expect(
    checkUnifiedFormalConsumers(root).violations.some(
      (v) => v.code === 'formal-ci-qualification-gate-missing',
    ),
  ).toBe(true);
  const file = join(root, '.github/workflows/probe.yml');
  writeFileSync(
    file,
    readFileSync(file, 'utf8') +
      '      - run: bun run scripts/release/unified-platform-verify.ts --report=owned.json --mode=formal\n',
  );
  expect(checkUnifiedFormalConsumers(root).violations).toEqual([]);
});

test('platform diagnostics and explicit promotion each require their original verifier', () => {
  const path = '.github/workflows/platform-capability-probe.yml';
  const source = readFileSync(resolve(import.meta.dir, '../../..', path), 'utf8');
  for (const [before, after] of [
    ['scripts/release/unified-platform-probe.ts', 'scripts/release/missing.ts'],
    [`--report=\${{ github.workspace }}/dist/unified-evidence/platform.json`, '--report=old.json'],
    ['--mode=diagnostic', '--mode=formal'],
    ['--mode=formal', '--mode=diagnostic'],
    ["always() && github.event_name == 'workflow_dispatch'", "github.event_name == 'push'"],
  ]) {
    const root = fixture();
    put(root, path, source.replace(before!, after!));
    expect(
      checkUnifiedFormalConsumers(root).violations.some(
        (v) => v.code === 'formal-ci-qualification-gate-missing',
      ),
    ).toBe(true);
  }
});

test('CI working-directory and command indirection cannot resolve an undeclared legacy workspace', () => {
  const root = fixture(),
    file = join(root, '.github/workflows/probe.yml');
  writeFileSync(
    file,
    readFileSync(file, 'utf8').replace(
      'run: bun run extra',
      'working-directory: apps/kite-service\n        run: bun run build',
    ),
  );
  expect(
    checkUnifiedFormalConsumers(root).violations.some((v) => v.code === 'formal-legacy-command'),
  ).toBe(true);
  const dynamic = fixture(`\${{ env.RUN }}`);
  expect(
    checkUnifiedFormalConsumers(dynamic).violations.some(
      (v) => v.code === 'formal-command-unresolved',
    ),
  ).toBe(true);
});

test('Windows release must prepare the compiler before building and execute the exact installed paired consumer qualification', () => {
  const source = readFileSync(
    resolve(import.meta.dir, '../../../.github/workflows/release-candidate.yml'),
    'utf8',
  );
  const prepare =
    "- if: runner.os == 'Windows'\n        name: Prepare installed Windows x64 Native compiler\n        run: bun run scripts/release/prepare-windows-native-ci.ts";
  const step =
    "- if: runner.os == 'Windows'\n        name: Actual installed Windows Terminal paired version selection and data retention";
  const command = `bun run tests/fixtures/unified-agent/windows-terminal-installation.qualification.ts "--candidate=\${{ github.workspace }}/dist/unified-terminal"`;
  const build =
    'bun run release:build --directory dist/unified-terminal --archive dist/unified-terminal.tar.gz';
  const codes = [
    'formal-ci-windows-terminal-installation-missing',
    'formal-ci-windows-terminal-build-environment-missing',
  ];
  const original = fixture();
  put(original, 'scripts/release/prepare-windows-native-ci.ts', 'export {};');
  put(original, '.github/workflows/release-candidate.yml', source);
  expect(
    checkUnifiedFormalConsumers(original).violations.filter((v) => codes.includes(v.code)),
  ).toEqual([]);
  for (const mutate of [
    (s: string) => s.replace(step, step.replace("runner.os == 'Windows'", 'false')),
    (s: string) => s.replace(step, step.replace("runner.os == 'Windows'", "runner.os == 'Linux'")),
    (s: string) => s.replace(`run: ${command}`, `run: echo ${command}`),
    (s: string) => s.replace(`run: ${command}`, `run: ${command} --test-name-pattern=never-match`),
    (s: string) =>
      s.replace(
        `run: ${command}`,
        `run: ${command.replace(`\${{ github.workspace }}/dist/unified-terminal`, 'dist/unified-terminal')}`,
      ),
    (s: string) =>
      s.replace(
        `run: ${command}`,
        `run: ${command.replace('dist/unified-terminal', 'dist/another-candidate')}`,
      ),
    (s: string) => s.replace(step, `${step}\n        continue-on-error: true`),
    (s: string) =>
      s.replace(prepare, prepare.replace("runner.os == 'Windows'", "runner.os == 'Linux'")),
    (s: string) =>
      s.replace(prepare, '').replace(`run: ${build}`, `run: ${build}\n      ${prepare}`),
    (s: string) => s.replace(`run: ${build}`, 'run: echo build-terminal'),
    (s: string) =>
      s
        .replace(`run: ${command}`, '')
        .replace(`run: ${build}`, `run: ${command}\n      - run: ${build}`),
  ]) {
    const root = fixture();
    put(root, 'scripts/release/prepare-windows-native-ci.ts', 'export {};');
    put(root, '.github/workflows/release-candidate.yml', mutate(source));
    expect(checkUnifiedFormalConsumers(root).violations.some((v) => codes.includes(v.code))).toBe(
      true,
    );
  }
});

test('Windows Native release executes its complete installed caller after unconditional build verify and smoke', () => {
  const source = readFileSync(
    resolve(import.meta.dir, '../../../.github/workflows/release-candidate.yml'),
    'utf8',
  );
  const path = 'tests/fixtures/unified-agent/windows-native-installation.qualification.ts';
  const command = `bun run ${path} "--candidate=\${{ github.workspace }}/dist/unified-native"`;
  const lines = source.split('\n');
  const commandIndex = lines.findIndex((line) => line.trim() === `run: ${command}`);
  expect(commandIndex).toBeGreaterThan(0);
  let start = commandIndex;
  while (start > 0 && !lines[start]!.startsWith('      - ')) start--;
  const block = lines.slice(start, commandIndex + 1).join('\n');
  const anchors = [
    '      - name: Build complete Native candidate and archive',
    '      - name: Verify complete Native source and physical closure',
    '      - name: Verify embedded Electron and independent SQLite engine',
  ];
  const code = 'formal-ci-windows-native-installation-missing';
  const check = (workflow: string, exists = true) => {
    const root = fixture();
    if (exists) put(root, path, 'export {};');
    put(root, 'scripts/release/prepare-windows-native-ci.ts', 'export {};');
    put(root, '.github/workflows/release-candidate.yml', workflow);
    return checkUnifiedFormalConsumers(root).violations.filter((v) => v.code === code);
  };
  expect(check(source)).toEqual([]);
  expect(check(source, false).some((v) => v.code === code)).toBe(true);
  for (const mutate of [
    (s: string) => s.replace(block, ''),
    (s: string) =>
      s.replace(block, block.replace("runner.os == 'Windows'", "runner.os == 'Linux'")),
    (s: string) => s.replace(block, block.replace("runner.os == 'Windows'", 'false')),
    (s: string) => s.replace(`run: ${command}`, `run: echo ${command}`),
    (s: string) => s.replace(`run: ${command}`, `run: ${command} --test-name-pattern=never-match`),
    (s: string) => s.replace(block, `${block}\n        continue-on-error: true`),
    (s: string) =>
      s.replace(
        `run: ${command}`,
        `run: ${command.replace('dist/unified-native', 'dist/unified-terminal')}`,
      ),
    (s: string) => s.replace(`runs-on: \${{ matrix.os }}`, 'runs-on: ubuntu-latest'),
    ...anchors.map(
      (anchor) => (s: string) => s.replace(block, '').replace(anchor, `${block}\n${anchor}`),
    ),
  ])
    expect(check(mutate(source)).some((v) => v.code === code)).toBe(true);
});

test('Windows installed TUI requires both admitted candidates and the preceding Native installed caller', () => {
  const source = readFileSync(
    resolve(import.meta.dir, '../../../.github/workflows/release-candidate.yml'),
    'utf8',
  );
  const path = 'tests/fixtures/unified-agent/windows-installed-tui.qualification.ts';
  const nativePath = 'tests/fixtures/unified-agent/windows-native-installation.qualification.ts';
  const command = `bun run ${path} "--terminal=\${{ github.workspace }}/dist/unified-terminal" "--native=\${{ github.workspace }}/dist/unified-native"`;
  const lines = source.split('\n');
  const commandIndex = lines.findIndex((line) => line.trim() === `run: ${command}`);
  expect(commandIndex).toBeGreaterThan(0);
  let start = commandIndex;
  while (start > 0 && !lines[start]!.startsWith('      - ')) start--;
  const block = lines.slice(start, commandIndex + 1).join('\n');
  const prerequisites = [
    'bun run release:build --directory dist/unified-terminal --archive dist/unified-terminal.tar.gz',
    `bun run release:verify --directory dist/unified-terminal --source-commit "\${{ env.KITE_EXPECTED_CANDIDATE_COMMIT }}" --clean-source true`,
    'bun run release:smoke --directory dist/unified-terminal',
    'bun run release:build --product native --directory dist/unified-native --terminal dist/unified-terminal --archive dist/unified-native.tar.gz',
    `bun run release:verify --product native --directory dist/unified-native --source-commit "\${{ env.KITE_EXPECTED_CANDIDATE_COMMIT }}" --clean-source true`,
    'bun run release:smoke --product native --directory dist/unified-native',
    `bun run ${nativePath} "--candidate=\${{ github.workspace }}/dist/unified-native"`,
  ];
  const code = 'formal-ci-windows-installed-tui-missing';
  const check = (workflow: string, exists = true) => {
    const root = fixture();
    if (exists) put(root, path, 'export {};');
    put(root, nativePath, 'export {};');
    put(root, 'scripts/release/prepare-windows-native-ci.ts', 'export {};');
    put(root, '.github/workflows/release-candidate.yml', workflow);
    return checkUnifiedFormalConsumers(root).violations.filter((v) => v.code === code);
  };
  expect(check(source)).toEqual([]);
  expect(check(source, false).some((v) => v.code === code)).toBe(true);
  for (const mutate of [
    (s: string) => s.replace(block, ''),
    (s: string) => s.replace(block, block.replace("runner.os == 'Windows'", 'false')),
    (s: string) =>
      s.replace(block, block.replace("runner.os == 'Windows'", "runner.os == 'Linux'")),
    (s: string) => s.replace(`run: ${command}`, `run: echo ${command}`),
    (s: string) => s.replace(`run: ${command}`, `run: ${command} --test-name-pattern=never-match`),
    (s: string) => s.replace(block, `${block}\n        continue-on-error: true`),
    (s: string) => s.replace(`runs-on: \${{ matrix.os }}`, 'runs-on: ubuntu-latest'),
    ...['terminal', 'native'].map(
      (candidate) => (s: string) =>
        s.replace(
          `--${candidate}=\${{ github.workspace }}/dist/unified-${candidate}`,
          `--${candidate}=dist/unified-${candidate}`,
        ),
    ),
    ...prerequisites.map(
      (prerequisite) => (s: string) =>
        s.replace(`run: ${prerequisite}`, `run: echo ${prerequisite}`),
    ),
    ...[
      '      - name: Build source-bound Terminal candidate and archive',
      '      - name: Verify complete Native source and physical closure',
      "      - if: runner.os == 'Windows'\n        name: Actual installed Windows Native windows, version selection and maintenance restore",
    ].map((anchor) => (s: string) => s.replace(block, '').replace(anchor, `${block}\n${anchor}`)),
  ])
    expect(check(mutate(source)).some((v) => v.code === code)).toBe(true);
});

function nativeStdioFixture(source?: string) {
  const actual = resolve(import.meta.dir, '../../..');
  const command = JSON.parse(readFileSync(join(actual, 'package.json'), 'utf8')).scripts[
    'test:runtime:stdio'
  ] as string;
  const root = fixture();
  put(root, 'package.json', {
    scripts: { extra: 'bun run scripts/extra.ts', 'test:runtime:stdio': command },
  });
  for (const path of command.split(' ').filter((token) => token.endsWith('.test.ts')))
    put(root, path, 'export {};');
  for (const path of [
    'scripts/ci/logged-shell.ts',
    'scripts/release/prepare-windows-native-ci.ts',
    'tests/isolated/scripts/ci-logged-shell.test.ts',
  ])
    put(root, path, 'export {};');
  put(
    root,
    '.github/workflows/runtime-stdio-smoke.yml',
    source ?? readFileSync(join(actual, '.github/workflows/runtime-stdio-smoke.yml'), 'utf8'),
  );
  return { root, command };
}

test('MCP protocol and authentication run on relevant PRs with independent mandatory reports', () => {
  const path = '.github/workflows/mcp-conformance.yml';
  const actual = resolve(import.meta.dir, '../../..');
  const source = readFileSync(join(actual, path), 'utf8');
  const workflow = parse(source);
  expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'workflow_dispatch']);
  expect(Object.keys(workflow.jobs)).toEqual(['mcp-conformance', 'macos-stdio-resources']);
  expect(workflow.permissions).toEqual({ contents: 'read' });
  for (const owner of [
    'packages/agent/**',
    'packages/ai/**',
    'packages/client/**',
    'apps/service/**',
    'scripts/runtime/unified-mcp*',
    'scripts/ci/verify-mcp-junit.py',
    'tests/fixtures/mcp*/**',
    'tests/isolated/unified-agent/**',
    'package.json',
    'bun.lock',
    path,
  ])
    expect(workflow.on.pull_request.paths).toContain(owner);
  const check = (changed: string) => {
    const root = fixture();
    put(root, 'package.json', {
      scripts: { 'test:mcp:conformance': 'bun run scripts/runtime/unified-mcp-smoke.ts' },
    });
    put(root, 'scripts/runtime/unified-mcp-smoke.ts', 'export {};');
    put(root, 'scripts/ci/verify-mcp-junit.py', '');
    for (const file of workflow.jobs['mcp-conformance'].env.MCP_TEST_FILES.split(' '))
      put(root, file, 'export {};');
    put(root, path, changed);
    return checkUnifiedFormalConsumers(root).violations.filter(
      (v) => v.code === 'formal-ci-mcp-conformance-missing',
    );
  };
  expect(check(source)).toEqual([]);
  const build = 'bun packages/agent/src/mcp/build-assets.ts packages/agent/dist';
  for (const jobName of Object.keys(workflow.jobs)) {
    const changed = structuredClone(workflow);
    const steps = changed.jobs[jobName].steps as { run?: string }[];
    const index = steps.findIndex((step) => step.run === build);
    expect(index).toBeGreaterThan(0);
    const [removed] = steps.splice(index, 1);
    expect(check(JSON.stringify(changed)), `${jobName}: missing assets`).not.toEqual([]);
    steps.push(removed!);
    expect(check(JSON.stringify(changed)), `${jobName}: assets built after use`).not.toEqual([]);
  }
  for (const [before, after] of [
    [`run: ${build}`, `if: false\n        run: ${build}`],
    [`run: ${build}`, `continue-on-error: true\n        run: ${build}`],
    [`run: ${build}`, `working-directory: packages/agent\n        run: ${build}`],
    ['bun run test:mcp:conformance', 'echo smoke'],
    ['build-essential bubblewrap openssl', 'build-essential openssl'],
    ['mcp-source-configuration.test.ts', 'other.test.ts'],
    ['mcp-source-oauth-integration.test.ts', 'other.test.ts'],
    ['mcp-oauth-network.test.ts', 'other.test.ts'],
    ['mcp-oauth-session.test.ts', 'other.test.ts'],
    ['mcp-resources-prompts.test.ts', 'other.test.ts'],
    ["!cancelled() && steps.evidence.outcome == 'success'", 'success()'],
    ['path: dist/unified-evidence/mcp-conformance.json', 'path: dist/unified-evidence/'],
    ['path: dist/unified-evidence/mcp-contracts.xml', 'path: dist/unified-evidence/'],
    ['runs-on: macos-15', 'runs-on: ubuntu-24.04'],
    ['path: dist/unified-evidence/mcp-macos-stdio.xml', 'path: dist/unified-evidence/'],
    ['python3 scripts/ci/verify-mcp-junit.py', 'echo skipped-verifier'],
    ['if-no-files-found: error', 'if-no-files-found: warn'],
  ] as const) {
    expect(check(source.replace(before, after)), before).not.toEqual([]);
  }
});

test('native stdio retains every complete MCP suite and the original unfiltered paired caller', () => {
  const code = 'formal-ci-mcp-stdio-missing';
  const { root, command } = nativeStdioFixture();
  expect(checkUnifiedFormalConsumers(root).violations).toEqual([]);
  for (const path of [
    'packages/agent/test/isolated/mcp/linux-stdio-port.test.ts',
    'packages/agent/test/isolated/mcp/linux-owned-program.test.ts',
    'packages/agent/test/isolated/mcp/windows-stdio-port.test.ts',
    'apps/service/test/isolated/mcp-source-packaged-default.test.ts',
  ]) {
    expect(command.split(' ')).toContain(path);
    const missingAlias = nativeStdioFixture();
    put(missingAlias.root, 'package.json', {
      scripts: { 'test:runtime:stdio': command.replace(` ${path}`, '') },
    });
    expect(
      checkUnifiedFormalConsumers(missingAlias.root).violations.some((v) => v.code === code),
    ).toBe(true);
    const missingFile = nativeStdioFixture();
    rmSync(join(missingFile.root, path));
    expect(
      checkUnifiedFormalConsumers(missingFile.root).violations.some((v) => v.code === code),
    ).toBe(true);
  }
  const filtered = nativeStdioFixture();
  put(filtered.root, 'package.json', {
    scripts: { 'test:runtime:stdio': `${command} --test-name-pattern=never-match` },
  });
  expect(checkUnifiedFormalConsumers(filtered.root).violations.some((v) => v.code === code)).toBe(
    true,
  );
  const sharedProcess = nativeStdioFixture();
  put(sharedProcess.root, 'package.json', {
    scripts: {
      'test:runtime:stdio': command.replace(' && bun test --parallel=1 --max-concurrency=1', ''),
    },
  });
  expect(
    checkUnifiedFormalConsumers(sharedProcess.root).violations.some((v) => v.code === code),
  ).toBe(true);
});

test('native stdio binds original PR source and actual three runners without suppressing its full caller', () => {
  const source = readFileSync(
    resolve(import.meta.dir, '../../../.github/workflows/runtime-stdio-smoke.yml'),
    'utf8',
  );
  for (const [before, after, code] of [
    [`ref: \${{ env.KITE_EXPECTED_CANDIDATE_COMMIT }}`, 'ref: main', 'formal-ci-source-unpinned'],
    [
      `repository: \${{ env.KITE_CANDIDATE_REPOSITORY }}`,
      'repository: other/repo',
      'formal-ci-source-unpinned',
    ],
    ['fetch-depth: 0', 'fetch-depth: 1', 'formal-ci-source-unpinned'],
    ['persist-credentials: false', 'persist-credentials: true', 'formal-ci-source-unpinned'],
    ['windows-2025', 'ubuntu-24.04', 'formal-ci-platform-matrix'],
    [`runs-on: \${{ matrix.os }}`, 'runs-on: ubuntu-latest', 'formal-ci-mcp-stdio-missing'],
    [
      'run: bun run test:runtime:stdio',
      'run: echo bun run test:runtime:stdio',
      'formal-ci-mcp-stdio-missing',
    ],
    [
      'run: bun run test:runtime:stdio',
      'run: bun run test:runtime:stdio --test-name-pattern=never-match',
      'formal-ci-mcp-stdio-missing',
    ],
  ] as const) {
    const { root } = nativeStdioFixture(source.replace(before, after));
    expect(checkUnifiedFormalConsumers(root).violations.some((v) => v.code === code)).toBe(true);
  }
});

for (const [file, job, consumer, condition] of [
  ['platform-capability-probe.yml', 'native-probe', 'files-native-boundary.test.ts', undefined],
  [
    'runtime-stdio-smoke.yml',
    'parent-owned-child',
    'bun run test:runtime:stdio',
    "runner.os == 'macOS'",
  ],
] as const) {
  test(`${job} builds the MCP schema worker before its first source consumer`, () => {
    const workflow = parse(
      readFileSync(resolve(import.meta.dir, '../../../.github/workflows', file), 'utf8'),
    );
    const steps = workflow.jobs[job].steps;
    const runs: string[] = steps.map((step: { run?: string }) => step.run ?? '');
    const command = 'bun packages/agent/src/mcp/build-assets.ts packages/agent/dist';
    const install = runs.indexOf('bun install --frozen-lockfile');
    const build = runs.indexOf(command);
    expect(runs.filter((run) => run === command)).toHaveLength(1);
    expect(install).toBeGreaterThanOrEqual(0);
    expect(build).toBeGreaterThan(install);
    if (job === 'native-probe') {
      expect(build).toBeGreaterThan(
        runs.findIndex((run) => run.includes('build-essential bubblewrap')),
      );
      expect(build).toBeGreaterThan(
        runs.indexOf('bun run scripts/release/prepare-windows-native-ci.ts'),
      );
    }
    expect(build).toBeLessThan(runs.findIndex((run) => run.includes(consumer)));
    expect(steps[build].if).toBe(condition);
    expect(steps[build]['working-directory']).toBeUndefined();
    expect(steps[build]['continue-on-error'] ?? false).toBe(false);
  });
}

test('current native CI consumers prepare Linux isolation and display plus the Windows compiler before execution', () => {
  const actual = resolve(import.meta.dir, '../../..');
  for (const name of [
    'release-candidate.yml',
    'runtime-stdio-smoke.yml',
    'platform-capability-probe.yml',
    'runtime-transport-qualification.yml',
    'required.yml',
  ]) {
    const source = readFileSync(join(actual, '.github/workflows', name), 'utf8');
    const check = (value: string) => {
      const { root } = nativeStdioFixture();
      put(root, `.github/workflows/${name}`, value);
      return checkUnifiedFormalConsumers(root).violations.filter(
        (v) =>
          v.path === `.github/workflows/${name}` &&
          v.code === 'formal-ci-linux-native-dependencies-missing',
      );
    };
    expect(check(source)).toEqual([]);
    expect(
      check(source.replace('build-essential bubblewrap', 'build-essential')).length,
    ).toBeGreaterThan(0);
    if (name === 'release-candidate.yml' || name === 'required.yml')
      expect(check(source.replace('bubblewrap xvfb', 'bubblewrap')).length).toBeGreaterThan(0);
    if (name !== 'required.yml')
      expect(
        check(source.replace("if: runner.os == 'Linux'", "if: runner.os == 'Windows'")).length,
      ).toBeGreaterThan(0);
  }
  for (const name of ['runtime-stdio-smoke.yml', 'platform-capability-probe.yml']) {
    const source = readFileSync(join(actual, '.github/workflows', name), 'utf8');
    const { root } = nativeStdioFixture();
    put(
      root,
      `.github/workflows/${name}`,
      source.replace(
        'run: bun run scripts/release/prepare-windows-native-ci.ts',
        'run: echo unavailable',
      ),
    );
    expect(
      checkUnifiedFormalConsumers(root).violations.some(
        (v) =>
          v.path === `.github/workflows/${name}` &&
          v.code === 'formal-ci-native-build-environment-missing',
      ),
    ).toBe(true);
  }
});

test('complete qualification logs keep one literal script argument, distinct paths and always-upload on failure', () => {
  const actual = resolve(import.meta.dir, '../../..');
  for (const name of ['release-candidate.yml', 'runtime-stdio-smoke.yml']) {
    const source = readFileSync(join(actual, '.github/workflows', name), 'utf8');
    const shells = [
      ...source.matchAll(
        /shell: (bun run scripts\/ci\/logged-shell\.ts --log=dist\/unified-evidence\/[a-z0-9-]+\.log "\{0\}")/g,
      ),
    ];
    expect(shells.length).toBeGreaterThan(1);
    const check = (value: string, missing = false) => {
      const { root } = nativeStdioFixture();
      if (missing) rmSync(join(root, 'scripts/ci/logged-shell.ts'));
      put(root, `.github/workflows/${name}`, value);
      return checkUnifiedFormalConsumers(root).violations.filter(
        (v) =>
          v.path === `.github/workflows/${name}` &&
          v.code.startsWith('formal-ci-qualification-log-'),
      );
    };
    expect(check(source)).toEqual([]);
    expect(check(source, true).length).toBeGreaterThan(0);
    if (name === 'release-candidate.yml') {
      const windows = shells.find((match) => match[1]!.includes('/windows-native-installed.log'));
      expect(windows).toBeDefined();
      expect(check(source.replace(windows![0], 'shell: pwsh')).length).toBeGreaterThan(0);
    }
    for (const mutation of [
      source.replace(shells[0]![0], 'shell: bash'),
      source.replace(shells[0]![0], shells[0]![0].replace('"{0}"', '{0}')),
      source.replace(shells[1]![0], shells[0]![0]),
      source.replace('if-no-files-found: error', 'if-no-files-found: ignore'),
      source.replace('path: |', 'path: unrelated\n          ignored: |'),
      source.replace(/if: always\(\)/g, "if: runner.os == 'macOS'"),
    ])
      expect(check(mutation).length).toBeGreaterThan(0);
  }
  expect(checkUnifiedFormalConsumers(actual).entrypoints).toContain('scripts/ci/logged-shell.ts');
});

test('native stdio schedules the real host logged-shell tests before the complete MCP caller', () => {
  const source = readFileSync(
    resolve(import.meta.dir, '../../../.github/workflows/runtime-stdio-smoke.yml'),
    'utf8',
  );
  const command =
    'bun test --parallel=1 --max-concurrency=1 tests/isolated/scripts/ci-logged-shell.test.ts';
  for (const mutation of [
    source.replace(`run: ${command}`, `run: echo ${command}`),
    source.replace(`run: ${command}`, `if: runner.os == 'macOS'\n        run: ${command}`),
  ]) {
    const { root } = nativeStdioFixture(mutation);
    expect(
      checkUnifiedFormalConsumers(root).violations.some(
        (v) => v.code === 'formal-ci-qualification-shell-test-missing',
      ),
    ).toBe(true);
  }
});

test('required workflow limits push branches and preserves PR checks and isolation', () => {
  const root = resolve(import.meta.dir, '../../..');
  const workflow = parse(readFileSync(join(root, '.github/workflows/required.yml'), 'utf8'));
  expect(workflow.on).toEqual({
    pull_request: null,
    push: { branches: ['main', 'compact', 'man', 'el-refactor'] },
  });
  expect(workflow.permissions).toEqual({ contents: 'read' });
  expect(workflow.concurrency).toEqual({
    group: '${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}',
    'cancel-in-progress': true,
  });
  expect(workflow.jobs['protected-branch'].if).toBe("github.ref == 'refs/heads/man'");
});

test('required workflow prepares runner paths inside steps', () => {
  const root = resolve(import.meta.dir, '../../..');
  const workflow = parse(readFileSync(join(root, '.github/workflows/required.yml'), 'utf8'));
  for (const job of Object.values(workflow.jobs) as { env?: Record<string, string> }[]) {
    for (const value of Object.values(job.env ?? {}))
      expect(value).not.toMatch(/\$\{\{[^}]*\brunner\./u);
  }
  expect(workflow.jobs['unit-shard'].env).toBeUndefined();
  expect(workflow.jobs['unit-shard'].steps[0].run).toBe(
    'echo "PLAYWRIGHT_BROWSERS_PATH=$RUNNER_TEMP/kite-playwright-browsers" >> "$GITHUB_ENV"',
  );
});

test('Required unit shards build the Web Fetch parser asset before running tests', () => {
  const root = resolve(import.meta.dir, '../../..');
  const workflow = parse(readFileSync(join(root, '.github/workflows/required.yml'), 'utf8'));
  const steps = workflow.jobs['unit-shard'].steps as Record<string, unknown>[];
  const install = steps.findIndex((step) => step.run === 'bun install --frozen-lockfile');
  const build = steps.findIndex(
    (step) =>
      step.run === 'bun packages/agent/src/tools/web-fetch/build-assets.ts packages/agent/dist',
  );
  const unit = steps.findIndex((step) => step.run === 'xvfb-run -a bun run test');
  expect(install).toBeGreaterThanOrEqual(0);
  expect(build).toBeGreaterThan(install);
  expect(unit).toBeGreaterThan(build);
  expect(steps[build]?.if).toBeUndefined();
  expect(steps[build]?.['continue-on-error'] ?? false).toBe(false);
});

test('unit aggregation retains every mandatory shard and rejects failed, skipped or cancelled work', () => {
  const workflow = parse(
    readFileSync(resolve(import.meta.dir, '../../../.github/workflows/required.yml'), 'utf8'),
  );
  const shards = workflow.jobs['unit-shard'];
  expect(shards.strategy.matrix.shard).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(shards.strategy['fail-fast']).toBe(false);
  const commands = shards.steps.map((step: { run?: string }) => step.run);
  const install = commands.indexOf('bun install --frozen-lockfile');
  const compiler = commands.indexOf(
    'sudo apt-get update && sudo apt-get install --no-install-recommends -y build-essential bubblewrap xvfb',
  );
  const build = commands.indexOf('bun packages/agent/src/mcp/build-assets.ts packages/agent/dist');
  expect(install).toBeGreaterThanOrEqual(0);
  expect(compiler).toBeGreaterThan(install);
  expect(build).toBeGreaterThan(compiler);
  expect(build).toBeLessThan(commands.indexOf('xvfb-run -a bun run test'));
  expect(shards.steps[build].if).toBeUndefined();
  expect(shards.steps[build]['working-directory']).toBeUndefined();
  expect(shards.steps[build]['continue-on-error'] ?? false).toBe(false);
  expect(
    shards.steps.find((step: { run?: string }) => step.run === 'xvfb-run -a bun run test').env,
  ).toMatchObject({
    KITE_UNIT_SHARD: `\${{ matrix.shard }}/8`,
    KITE_TEST_SCOPE: 'required-agent',
  });
  expect(workflow.jobs.unit).toMatchObject({
    name: 'unit',
    if: 'always()',
    needs: 'unit-shard',
    steps: [
      {
        name: 'Require every default test shard',
        env: { RESULT: `\${{ needs.unit-shard.result }}` },
        run: 'test "$RESULT" = success',
      },
    ],
  });
});

test('fault and bounded soak keep independent exits and mandatory evidence', () => {
  const workflow = parse(
    readFileSync(resolve(import.meta.dir, '../../../.github/workflows/required.yml'), 'utf8'),
  );
  const steps = workflow.jobs['runtime-fault-soak'].steps as {
    id?: string;
    run?: string;
    if?: string;
    shell?: string;
    'continue-on-error'?: boolean;
    uses?: string;
    with?: { path?: string; 'if-no-files-found'?: string };
  }[];
  const ready = steps.findIndex(
    (step) => step.id === 'native-deps' && step.run?.includes('bubblewrap'),
  );
  const fault = steps.findIndex((step) => step.run === 'bun run test:runtime:fault');
  const diagnostic = steps.findIndex((step) => step.run?.includes('unified-soak.ts --profile=ci'));
  expect(ready).toBeGreaterThanOrEqual(0);
  expect(fault).toBeGreaterThan(ready);
  expect(diagnostic).toBeGreaterThan(fault);
  expect(steps[fault]?.if).toBeUndefined();
  expect(steps[fault]?.['continue-on-error']).toBeUndefined();
  expect(steps[diagnostic]?.if).toBe("!cancelled() && steps.native-deps.outcome == 'success'");
  expect(steps[diagnostic]?.['continue-on-error']).toBeUndefined();
  for (const file of ['runtime-fault.log', 'unified-soak-ci.json']) {
    const upload = steps.find(
      (step) =>
        step.uses?.startsWith('actions/upload-artifact@') &&
        step.with?.path === `dist/unified-evidence/${file}`,
    );
    expect(upload?.if).toBe('always()');
    expect(upload?.with?.['if-no-files-found']).toBe('error');
  }
});

test('desktop Beta media verification requires the exact named, unchanged installer', async () => {
  const root = fixture();
  const name = 'KiteDesktopSetup.exe';
  const path = join(root, name);
  const contents = 'fixed desktop media fixture';
  const sha = createHash('sha256').update(contents).digest('hex');
  put(root, name, contents);
  await expect(verifyBetaMedia(path)).rejects.toThrow();
  put(root, name + '.sha256', sha + '  KiteDesktop-arm64.dmg\n');
  await expect(verifyBetaMedia(path)).rejects.toThrow('exact media');
  put(root, name + '.sha256', sha.toUpperCase() + '  ' + name + '\n');
  expect(await verifyBetaMedia(path)).toBe(sha);
  put(root, name, contents + '!');
  await expect(verifyBetaMedia(path)).rejects.toThrow('checksum mismatch');
});

test('desktop Beta loop and media run independently on Windows and macOS', () => {
  const source = readFileSync(
    resolve(import.meta.dir, '../../../.github/workflows/desktop-beta-ci.yml'),
    'utf8',
  );
  const workflow = parse(source);
  expect(workflow.permissions).toEqual({ contents: 'read' });
  expect(workflow.jobs['agent-loop'].strategy.matrix.os).toEqual(['windows-2025', 'macos-15']);
  expect(
    workflow.jobs.package.strategy.matrix.include.map((entry: { os: string }) => entry.os),
  ).toEqual(['windows-2025', 'macos-15']);
  expect(workflow.jobs['agent-loop'].needs).toBeUndefined();
  expect(workflow.jobs.package.needs).toBeUndefined();
  const commands = workflow.jobs.package.steps
    .map((step: { run?: string }) => step.run ?? '')
    .join('\n');
  expect(commands).not.toMatch(/release:(?:install|rollback|uninstall)|\.qualification\.ts/);
  expect(commands).toContain('--clean-source true');
  const names = workflow.jobs.package.steps.map((step: { name?: string }) => step.name ?? '');
  expect(names.indexOf('Verify final media SHA-256')).toBeGreaterThan(-1);
  expect(names.indexOf('Upload verified unsigned media')).toBeGreaterThan(
    names.indexOf('Verify final media SHA-256'),
  );
});

test('desktop Beta packaging verifies the frozen Electron distribution before either platform builds', () => {
  const workflows = resolve(import.meta.dir, '../../../.github/workflows');
  const required = parse(readFileSync(join(workflows, 'required.yml'), 'utf8'));
  const beta = parse(readFileSync(join(workflows, 'desktop-beta-ci.yml'), 'utf8'));
  const install = 'node apps/desktop/node_modules/electron/install.js';
  const verify = 'bun run scripts/ci/verify-beta-electron.ts';
  const steps: { run?: string; if?: string }[] = beta.jobs.package.steps;
  const commands = steps.map((step) => step.run ?? '');
  const at = commands.indexOf(install);
  expect(JSON.stringify(required.jobs)).toContain(install);
  expect(at).toBeGreaterThan(0);
  expect(commands[at - 1]).toBe('bun install --frozen-lockfile');
  expect(commands[at + 1]).toBe(verify);
  expect(steps[at]!.if).toBe("runner.os == 'macOS'");
  expect(steps[at + 1]!.if).toBe("runner.os == 'macOS'");
  const windowsPrep = commands.indexOf('bun run scripts/ci/prepare-beta-windows.ts');
  const windowsBuild = commands.findIndex((run) => run.startsWith('bun run release:windows-setup'));
  const macBuild = commands.findIndex((run) => run.startsWith('bun run release:build'));
  expect(windowsPrep).toBeGreaterThan(at - 1);
  expect(steps[windowsPrep]!.if).toBe("runner.os == 'Windows'");
  expect(windowsBuild).toBeGreaterThan(windowsPrep);
  expect(commands[windowsBuild]).toContain('--electron ".cache/kite-ci-input/electron/dist"');
  expect(macBuild).toBeGreaterThan(at + 1);
});

test('desktop Beta Electron check rejects missing and mismatched assets without executing them', () => {
  const root = fixture();
  const pkg = 'apps/desktop/node_modules/electron';
  const expected = '1.2.3';
  put(root, 'apps/desktop/package.json', { devDependencies: { electron: expected } });
  put(root, pkg + '/package.json', { name: 'electron', version: '1.2.0' });
  expect(() => verifyBetaElectron(root, 'darwin')).toThrow('package version mismatch');
  put(root, pkg + '/package.json', { name: 'electron', version: expected });
  expect(() => verifyBetaElectron(root, 'darwin')).toThrow('distribution version:');
  put(root, pkg + '/dist/version', '1.2.1');
  expect(() => verifyBetaElectron(root, 'win32')).toThrow('distribution version mismatch');
  put(root, pkg + '/dist/version', expected);
  for (const [platform, exe] of [
    ['darwin', 'Electron.app/Contents/MacOS/Electron'],
    ['win32', 'electron.exe'],
  ] as const) {
    expect(() => verifyBetaElectron(root, platform)).toThrow('executable:');
    put(root, pkg + '/dist/' + exe, 'fixture bytes');
    expect(verifyBetaElectron(root, platform)).toBe(expected);
  }
});

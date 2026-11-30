import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { parseDocument } from 'yaml';
import {
  checkUnifiedAgentBoundary,
  type UnifiedBoundaryReport,
} from './check-unified-agent-boundary';

export const UNIFIED_WORKSPACES = Object.freeze([
  'packages/trajectory',
  'packages/trace-extension-sdk',
  'packages/ai',
  'packages/agent',
  'packages/client',
  'packages/ui',
  'apps/service',
  'apps/cli',
  'apps/desktop',
  'apps/web',
] as const);
export interface UnifiedWorkspaceViolation {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}
export interface UnifiedWorkspaceReport {
  readonly violations: readonly UnifiedWorkspaceViolation[];
  readonly checked: readonly string[];
  readonly boundary: UnifiedBoundaryReport;
}
const names = new Map(UNIFIED_WORKSPACES.map((path) => [`@kite-ai/${path.split('/')[1]}`, path]));
const formalScripts: Readonly<Record<string, string>> = {
  build: 'bun run scripts/run-runtime-workspace-script.ts build',
  test: 'bun run scripts/run-default-tests.ts',
  'test:all': 'bun run test',
  typecheck: 'bun check -b -p tsconfig.typecheck.json',
  agent: 'bun run scripts/release/entrypoints/cli.ts',
  tui: 'bun run scripts/release/entrypoints/tui.ts',
  'prod:tui': 'NODE_ENV=production bun run scripts/release/entrypoints/tui.ts',
  server: 'bun run scripts/development/ensure-web.ts',
  desktop: 'bun run scripts/release/native.ts launch',
  'release:terminal': 'bun run scripts/release/terminal.ts',
  'release:build': 'bun run scripts/release/unified.ts build',
  'release:verify': 'bun run scripts/release/unified.ts verify',
  'release:smoke': 'bun run scripts/release/unified.ts smoke',
  'release:install': 'bun run scripts/release/unified.ts install',
  'release:native': 'bun run scripts/release/native.ts',
  'check:runtime-packages': 'bun run scripts/check-unified-workspaces.ts',
};
const legacyConsumer =
  /(?:@kite-ai\/|packages\/|#)(?:agent-api-(?:contract|client)|agent-kernel|builtin-runtime|runtime-(?:host|spi|contract|protocol|server|client|storage-sqlite)|kite-(?:app-contract|local-runtime|client-ui|cli|service|web|desktop))(?:\/|\b)|(?:^|[\s'"/])apps\/kite-(?:cli|service|web|desktop)(?:\/|\b)|scripts\/(?:run-tui-system-tests|runtime\/(?:run-fault-soak|verify-fault-soak-qualification)|release\/(?:oss-candidate|build-oss-candidate|build-artifact|verify-artifact|bootstrap-verifier|prepare-desktop-service|platform-capability-probe|session-log-acl-smoke))\.ts/;
const mcpContractSuites = [
  'packages/agent/test/isolated/mcp/mcp.test.ts',
  'packages/agent/test/isolated/mcp/reads.test.ts',
  'packages/agent/test/isolated/mcp/failure-feedback.test.ts',
  'apps/service/test/isolated/mcp-resources-prompts.test.ts',
  'apps/service/test/isolated/mcp-source-configuration.test.ts',
  'apps/service/test/isolated/mcp-credentials.test.ts',
  'apps/service/test/isolated/mcp-oauth-actions.test.ts',
  'apps/service/test/isolated/mcp-oauth-session.test.ts',
  'apps/service/test/isolated/mcp-oauth-network.test.ts',
  'apps/service/test/isolated/mcp-source-oauth-integration.test.ts',
] as const;
const stdioSuites = [
  'packages/agent/test/isolated/mcp/stdio-port.test.ts',
  'apps/service/test/isolated/paired.test.ts',
  'apps/service/test/isolated/startup-frame.test.ts',
  'apps/service/test/isolated/lifecycle.test.ts',
  'apps/cli/test/stdio-grants.test.ts',
  'apps/cli/test/stdio-interactions.test.ts',
  'packages/agent/test/isolated/mcp/linux-stdio-port.test.ts',
  'packages/agent/test/isolated/mcp/linux-owned-program.test.ts',
  'packages/agent/test/isolated/mcp/windows-stdio-port.test.ts',
  'apps/service/test/isolated/mcp-source-packaged-default.test.ts',
] as const;
export function checkUnifiedFormalConsumers(root: string): {
  violations: UnifiedWorkspaceViolation[];
  entrypoints: string[];
} {
  const violations: UnifiedWorkspaceViolation[] = [],
    entrypoints = new Set<string>(),
    visited = new Set<string>();
  const add = (code: string, path: string, message: string) =>
    violations.push({ code, path, message });
  const packageAt = (cwd: string): Record<string, unknown> =>
    JSON.parse(readFileSync(resolve(root, cwd, 'package.json'), 'utf8'));
  const paths = (path: string, explicitTestFile = false): void => {
    path = path.replaceAll('\\', '/');
    if (!path || path === '.' || path === 'tests' || path === 'packages' || path === 'apps') {
      add('formal-discovery-too-wide', path, 'requires finite current suites/entrypoints');
      return;
    }
    if (relative(root, resolve(root, path)).startsWith('..')) {
      add('formal-command-escape', path, 'outside repository');
      return;
    }
    if (!existsSync(resolve(root, path))) {
      if (explicitTestFile)
        add('formal-test-file-missing', path, 'explicit bun test input must exist');
      return;
    }
    if (statSync(resolve(root, path)).isDirectory())
      for (const child of readdirSync(resolve(root, path))) paths(`${path}/${child}`);
    else if (/\.[cm]?[jt]sx?$/.test(path)) entrypoints.add(path.replaceAll('\\', '/'));
  };
  const inspect = (command: string, location: string, cwd = '', required = false): void => {
    if (
      required &&
      /\b(?:test:tui:(?:system|integration)|run-unified-tui-system-tests\.ts|tests\/tui-system\/scenarios)\b/.test(
        command,
      )
    )
      add('required-ci-tui-suite', location, command);
    if (legacyConsumer.test(command) || legacyConsumer.test(cwd))
      add('formal-legacy-command', location, command);
    if (/^\s*\$/.test(command)) add('formal-command-unresolved', location, 'computed command head');
    for (const match of command.matchAll(/\b(?:bun|node)\s+([^\s;]+\.[cm]?[jt]sx?)(?=\s|$)/g))
      paths(relative(root, resolve(root, cwd, match[1]!)));
    for (const match of command.matchAll(
      /\bbun\s+((?:--cwd\s+[^\s;]+\s+)?(?:run|test|build))\s+([^;\n|&]+)/g,
    )) {
      const raw = `${match[1]} ${match[2]}`,
        tokens =
          raw
            .match(/"[^"\n]*"|'[^'\n]*'|[^\s]+/g)
            ?.map((token) => token.replace(/^['"]|['"]$/g, '')) ?? [];
      const cwdIndex = tokens.indexOf('--cwd');
      let selected = cwd;
      if (cwdIndex !== -1) {
        selected = relative(root, resolve(root, cwd, tokens[cwdIndex + 1] ?? '')).replaceAll(
          '\\',
          '/',
        );
        tokens.splice(cwdIndex, 2);
      }
      if (selected && !UNIFIED_WORKSPACES.includes(selected as (typeof UNIFIED_WORKSPACES)[number]))
        add('formal-command-cwd-forbidden', location, selected);
      const kind = tokens.shift();
      const args = tokens.filter((token) => !token.startsWith('-'));
      if (kind === 'run') {
        const target = args[0];
        if (!target) {
          add('formal-command-invalid', location, command);
          continue;
        }
        if (/\.[cm]?[jt]sx?$/.test(target)) paths(relative(root, resolve(root, selected, target)));
        else {
          const key = `${selected}:${target}`;
          const traversal = required ? `required:${key}` : key;
          if (visited.has(traversal)) continue;
          visited.add(traversal);
          try {
            const scripts = packageAt(selected).scripts as Record<string, unknown> | undefined;
            const value = scripts?.[target];
            if (typeof value !== 'string') add('formal-command-unresolved', location, key);
            else inspect(value, `${selected || '.'}/package.json#${target}`, selected, required);
          } catch (error) {
            add('formal-command-unresolved', location, String(error));
          }
        }
      } else
        for (const arg of args)
          if (
            arg.includes('/') ||
            /\.[cm]?[jt]sx?$/.test(arg) ||
            existsSync(resolve(root, selected, arg))
          )
            paths(
              relative(root, resolve(root, selected, arg)),
              kind === 'test' && /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(arg),
            );
    }
  };
  try {
    const top = packageAt('');
    for (const [name, value] of Object.entries((top.scripts ?? {}) as Record<string, unknown>))
      if (typeof value === 'string') inspect(value, `package.json#${name}`);
    for (const workspace of UNIFIED_WORKSPACES) {
      const manifest = packageAt(workspace);
      for (const [name, value] of Object.entries(
        (manifest.scripts ?? {}) as Record<string, unknown>,
      ))
        if (typeof value === 'string')
          inspect(value, `${workspace}/package.json#${name}`, workspace);
    }
  } catch (error) {
    add('formal-manifest-unavailable', 'package.json', String(error));
  }
  const directory = resolve(root, '.github/workflows');
  if (existsSync(directory))
    for (const name of readdirSync(directory).filter((name) => /\.ya?ml$/.test(name))) {
      const location = `.github/workflows/${name}`;
      try {
        const doc = parseDocument(readFileSync(resolve(root, location), 'utf8'), {
          uniqueKeys: true,
        });
        if (doc.errors.length) throw Error(doc.errors.map((e) => e.message).join(';'));
        const value = doc.toJS() as Record<string, unknown>;
        if (
          !value ||
          Array.isArray(value) ||
          Object.keys(value).some(
            (key) =>
              ![
                'name',
                'run-name',
                'on',
                'permissions',
                'concurrency',
                'jobs',
                'env',
                'defaults',
              ].includes(key),
          )
        )
          throw Error('workflow primary keys');
        const jobs = value.jobs as Record<string, Record<string, unknown>>;
        if (!jobs || Array.isArray(jobs)) throw Error('workflow jobs');
        if (name === 'required.yml' && !jobs['desktop-client'])
          add('required-ci-desktop-client-missing', location, 'desktop-client');
        const platforms = new Set<string>();
        for (const [jobName, job] of Object.entries(jobs)) {
          if (
            !job ||
            Array.isArray(job) ||
            Object.keys(job).some(
              (key) =>
                ![
                  'name',
                  'runs-on',
                  'strategy',
                  'timeout-minutes',
                  'steps',
                  'needs',
                  'if',
                  'env',
                  'permissions',
                  'concurrency',
                  'continue-on-error',
                  'defaults',
                  'environment',
                  'outputs',
                  'container',
                  'services',
                ].includes(key),
            )
          )
            throw Error('workflow job keys');
          const matrix = (
            job.strategy as { matrix?: { os?: unknown; include?: unknown } } | undefined
          )?.matrix;
          for (const os of [
            ...(Array.isArray(matrix?.os) ? matrix.os : []),
            ...(Array.isArray(matrix?.include)
              ? matrix.include.map((value) => (value as { os?: unknown }).os)
              : []),
          ])
            if (typeof os === 'string') platforms.add(os.split('-')[0]!);
          if (
            [
              'release-candidate.yml',
              'runtime-transport-qualification.yml',
              'runtime-stdio-smoke.yml',
            ].includes(name)
          ) {
            const checkout = (job.steps as Record<string, unknown>[] | undefined)?.find(
              (step) => typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@'),
            );
            const withValue = checkout?.with as Record<string, unknown> | undefined;
            if (
              withValue?.ref !== `\${{ env.KITE_EXPECTED_CANDIDATE_COMMIT }}` ||
              withValue?.repository !== `\${{ env.KITE_CANDIDATE_REPOSITORY }}` ||
              withValue?.['persist-credentials'] !== false ||
              withValue?.['fetch-depth'] !== 0 ||
              (job.env as Record<string, unknown> | undefined)?.KITE_EXPECTED_CANDIDATE_COMMIT !==
                `\${{ github.event.pull_request.head.sha || github.sha }}` ||
              (job.env as Record<string, unknown> | undefined)?.KITE_CANDIDATE_REPOSITORY !==
                `\${{ github.event.pull_request.head.repo.full_name || github.repository }}`
            )
              add('formal-ci-source-unpinned', location, jobName);
          }
          if (job['continue-on-error'] !== undefined && job['continue-on-error'] !== false)
            add('formal-ci-quiet-failure', location, jobName);
          if (job.if === false || job.if === 'false')
            add('formal-ci-quiet-failure', location, jobName);
          const steps = job.steps;
          if (!Array.isArray(steps)) throw Error('workflow steps');
          const runs = (steps as Record<string, unknown>[]).flatMap((step) =>
            typeof step.run === 'string' ? [step.run] : [],
          );
          if (name === 'runtime-transport-qualification.yml') {
            const required =
              'bun test --parallel=1 --max-concurrency=1 apps/cli/test/isolated/file-recovery-argv.test.ts tests/isolated/unified-agent/extension-upgrade.test.ts';
            const atHost = (step: Record<string, unknown>, condition?: string) =>
              step.if === condition &&
              step['working-directory'] === undefined &&
              (step['continue-on-error'] === undefined || step['continue-on-error'] === false);
            const build = steps.findIndex((step) => step.run === 'bun run build' && atHost(step));
            const caller = steps.findIndex(
              (step) =>
                typeof step.run === 'string' &&
                step.run.trim().replace(/\s+/g, ' ') === required &&
                atHost(step),
            );
            const callerIndex = (file: string) =>
              steps.findIndex(
                (step) =>
                  step.run === `bun test --parallel=1 --max-concurrency=1 ${file}` &&
                  atHost(
                    step,
                    file === 'apps/cli/test/isolated/file-candidate-windows-native.test.ts'
                      ? "runner.os == 'Windows'"
                      : undefined,
                  ),
              );
            const completeCallers = [
              'apps/cli/test/file-candidate-windows-records.test.ts',
              'apps/cli/test/isolated/file-candidate-windows-native.test.ts',
              'apps/cli/test/isolated/cli-caller-library.test.ts',
              'apps/cli/test/isolated/cli-caller-host.test.ts',
              'apps/cli/test/isolated/cli-caller-kinds.test.ts',
            ].map(callerIndex);
            const transport = steps.findIndex(
              (step) => step.run === 'bun run test:runtime:transport' && atHost(step),
            );
            const recoveryCallers = [
              'apps/service/test/isolated/run-resume.test.ts',
              'apps/service/test/isolated/job-report-resume.test.ts',
              'apps/service/test/isolated/job-reconcile.test.ts',
              'apps/service/test/isolated/recovery-preparation-ownership.test.ts',
            ].map(callerIndex);
            const prepare = steps.findIndex(
              (step) =>
                step.if === "runner.os == 'Windows'" &&
                step.run === 'bun run scripts/release/prepare-windows-native-ci.ts',
            );
            if (
              build <= prepare ||
              caller <= build ||
              caller < 0 ||
              completeCallers.some((index) => index <= build || index >= caller) ||
              completeCallers.some((index) => index >= transport) ||
              recoveryCallers.some((index) => index <= transport || index >= caller) ||
              job.if !== undefined ||
              job['runs-on'] !== `\${{ matrix.os }}` ||
              !['macos-15', 'ubuntu-24.04', 'windows-2025'].every(
                (os) => Array.isArray(matrix?.os) && matrix.os.includes(os),
              )
            )
              add('formal-ci-shared-caller-tests-missing', location, jobName);
          }
          if (
            [
              'release-candidate.yml',
              'runtime-stdio-smoke.yml',
              'platform-capability-probe.yml',
              'runtime-transport-qualification.yml',
            ].includes(name) ||
            (name === 'required.yml' && jobName === 'unit-shard')
          ) {
            const display = name === 'release-candidate.yml' || name === 'required.yml';
            const prepare = steps.findIndex(
              (step) =>
                step.if === (name === 'required.yml' ? undefined : "runner.os == 'Linux'") &&
                step.run ===
                  `sudo apt-get update && sudo apt-get install --no-install-recommends -y build-essential bubblewrap${display ? ' xvfb' : ''}` &&
                (step['continue-on-error'] === undefined || step['continue-on-error'] === false),
            );
            const consumer = steps.findIndex(
              (step) =>
                typeof step.run === 'string' &&
                /\bbun (?:test|run (?:test(?::|\b)|release:build))/.test(step.run),
            );
            if (prepare < 0 || consumer <= prepare)
              add('formal-ci-linux-native-dependencies-missing', location, jobName);
          }
          if (name === 'mcp-conformance.yml') {
            const linux = jobName === 'mcp-conformance';
            const suites = linux
              ? mcpContractSuites
              : ['apps/service/test/isolated/mcp-resources-prompts.test.ts'];
            const junit = `dist/unified-evidence/${linux ? 'mcp-contracts' : 'mcp-macos-stdio'}.xml`;
            const json = 'dist/unified-evidence/mcp-conformance.json';
            const run = (command: string) =>
              steps.findIndex(
                (step) =>
                  step.run === command &&
                  step.if === undefined &&
                  step['working-directory'] === undefined &&
                  (step['continue-on-error'] === undefined || step['continue-on-error'] === false),
              );
            const install = run('bun install --frozen-lockfile');
            const build = run('bun packages/agent/src/mcp/build-assets.ts packages/agent/dist');
            const ready = run('mkdir -p dist/unified-evidence');
            const tests = steps.findIndex(
              (step) =>
                step.shell === 'bash' &&
                step.if ===
                  (linux ? "!cancelled() && steps.evidence.outcome == 'success'" : undefined) &&
                step.run?.trim() ===
                  [
                    'read -r -a files <<< "$MCP_TEST_FILES"',
                    `bun test --parallel=1 --max-concurrency=1 --reporter=junit --reporter-outfile="$MCP_JUNIT" "\${files[@]}"`,
                    `python3 scripts/ci/verify-mcp-junit.py "$MCP_JUNIT" "\${files[@]}"`,
                  ].join('\n'),
            );
            const uploaded = (path: string) =>
              steps.some(
                (step, index) =>
                  index > tests &&
                  step.uses?.startsWith('actions/upload-artifact@') &&
                  step.if === 'always()' &&
                  step.with?.path === path &&
                  step.with?.['if-no-files-found'] === 'error',
              );
            const env = job.env as Record<string, unknown> | undefined;
            if (
              job.if !== undefined ||
              job['runs-on'] !== (linux ? 'ubuntu-24.04' : 'macos-15') ||
              env?.MCP_TEST_FILES !== suites.join(' ') ||
              env.MCP_JUNIT !== junit ||
              !suites.every((path) => existsSync(resolve(root, path))) ||
              !existsSync(resolve(root, 'scripts/ci/verify-mcp-junit.py')) ||
              install < 0 ||
              build <= install ||
              ready <= build ||
              tests <= ready ||
              !uploaded(junit)
            )
              add(
                'formal-ci-mcp-conformance-missing',
                location,
                `${jobName}: owner suites and JUnit`,
              );
            if (linux) {
              const script = 'scripts/runtime/unified-mcp-smoke.ts';
              const scripts = packageAt('').scripts as Record<string, unknown>;
              const prepare = run(
                'sudo apt-get update && sudo apt-get install --no-install-recommends -y build-essential bubblewrap openssl',
              );
              const smoke = run(
                `bun run test:mcp:conformance "--output=\${{ github.workspace }}/${json}"`,
              );
              if (
                scripts['test:mcp:conformance'] !== `bun run ${script}` ||
                !existsSync(resolve(root, script)) ||
                prepare < 0 ||
                install <= prepare ||
                steps[ready]?.id !== 'evidence' ||
                smoke <= ready ||
                tests <= smoke ||
                !uploaded(json)
              )
                add(
                  'formal-ci-mcp-conformance-missing',
                  location,
                  `${jobName}: smoke setup and evidence`,
                );
            }
          }
          if (name === 'runtime-stdio-smoke.yml') {
            const qualify = steps.findIndex(
              (step) =>
                step.if === undefined &&
                step.run === 'bun run test:runtime:stdio' &&
                step['working-directory'] === undefined &&
                (step['continue-on-error'] === undefined || step['continue-on-error'] === false),
            );
            const scripts = packageAt('').scripts as Record<string, unknown> | undefined;
            if (
              qualify < 0 ||
              job['runs-on'] !== `\${{ matrix.os }}` ||
              scripts?.['test:runtime:stdio'] !==
                `bun test --parallel=1 --max-concurrency=1 ${stdioSuites.slice(0, -1).join(' ')} && bun test --parallel=1 --max-concurrency=1 ${stdioSuites.at(-1)}` ||
              !stdioSuites.every((path) => existsSync(resolve(root, path)))
            )
              add('formal-ci-mcp-stdio-missing', location, jobName);
            const prepare = steps.findIndex(
              (step) =>
                step.if === "runner.os == 'Windows'" &&
                step.run === 'bun run scripts/release/prepare-windows-native-ci.ts',
            );
            if (
              prepare < 0 ||
              qualify <= prepare ||
              !existsSync(resolve(root, 'scripts/release/prepare-windows-native-ci.ts'))
            )
              add('formal-ci-native-build-environment-missing', location, jobName);
            const shellTest = steps.findIndex(
              (step) =>
                step.if === undefined &&
                step.run ===
                  'bun test --parallel=1 --max-concurrency=1 tests/isolated/scripts/ci-logged-shell.test.ts',
            );
            if (
              shellTest < 0 ||
              shellTest >= qualify ||
              !existsSync(resolve(root, 'tests/isolated/scripts/ci-logged-shell.test.ts'))
            )
              add('formal-ci-qualification-shell-test-missing', location, jobName);
          }
          if (['release-candidate.yml', 'runtime-stdio-smoke.yml'].includes(name)) {
            const logs = new Set<string>();
            for (const step of steps) {
              if (
                typeof step.run !== 'string' ||
                !/\bbun (?:test|run (?:test:runtime:stdio\b|release:|scripts\/release\/unified-platform-|tests\/fixtures\/unified-agent\/windows-(?:terminal-installation|native-installation|installed-tui|cross-version)\.qualification\.ts\b))/.test(
                  step.run,
                )
              )
                continue;
              const match =
                typeof step.shell === 'string'
                  ? /^bun run scripts\/ci\/logged-shell\.ts --log=(dist\/unified-evidence\/[a-z0-9-]+\.log) "\{0\}"$/.exec(
                      step.shell,
                    )
                  : null;
              const log = match?.[1];
              if (
                !log ||
                logs.has(log) ||
                !existsSync(resolve(root, 'scripts/ci/logged-shell.ts'))
              ) {
                add('formal-ci-qualification-log-missing', location, String(step.name ?? step.run));
                continue;
              }
              logs.add(log);
            }
            if (
              logs.size === 0 ||
              !steps.some((step) => {
                const withValue = step.with as Record<string, unknown> | undefined;
                const paths =
                  typeof withValue?.path === 'string' ? withValue.path.trim().split(/\s+/) : [];
                return (
                  typeof step.uses === 'string' &&
                  step.uses.startsWith('actions/upload-artifact@') &&
                  step.if === 'always()' &&
                  withValue?.['if-no-files-found'] === 'error' &&
                  [...logs].every(
                    (log) => paths.includes(log) || paths.includes('dist/unified-evidence/'),
                  )
                );
              })
            )
              add('formal-ci-qualification-log-upload-missing', location, jobName);
          }
          if (
            name === 'required.yml' &&
            jobName === 'unit-shard' &&
            !steps.some(
              (step) =>
                step.if === undefined &&
                step.run === 'xvfb-run -a bun run test' &&
                step.env?.KITE_TEST_SCOPE === 'required-agent' &&
                step.env?.KITE_CI_NO_TUI === '1' &&
                step.env?.KITE_UNIT_SHARD === `\${{ matrix.shard }}/8`,
            )
          )
            add('required-ci-agent-shard-missing', location, jobName);
          if (name === 'required.yml' && jobName === 'desktop-client') {
            const ready = "!cancelled() && steps.desktop-build.outcome == 'success'";
            const macReady = ready + " && runner.os == 'macOS'";
            const winReady = ready + " && runner.os == 'Windows'";
            const stepIndex = (command: string, condition?: string) =>
              steps.findIndex(
                (step) =>
                  typeof step.run === 'string' &&
                  step.run.trim().replace(/\s+/g, ' ') === command &&
                  step.if === condition &&
                  step['working-directory'] === undefined &&
                  (step['continue-on-error'] === undefined || step['continue-on-error'] === false),
              );
            const prepare = stepIndex(
              'bun run scripts/release/prepare-windows-native-ci.ts',
              "runner.os == 'Windows'",
            );
            const install = stepIndex('bun install --frozen-lockfile');
            const electron = stepIndex('node apps/desktop/node_modules/electron/install.js');
            const build = stepIndex('bun run build');
            const fileWindow = stepIndex(
              'bun apps/desktop/test/file-ui-electron-runner.fixture.ts',
              ready,
            );
            const nativeTest =
              'bun test --parallel=1 --max-concurrency=1 apps/desktop/test/isolated/';
            const fixtures: readonly (readonly [string, string])[] = [
              [ready, 'native-browser.test.ts'],
              [ready, 'native-model-preference-electron.test.ts'],
              [ready, 'native-image-display-bundle.test.ts'],
              [winReady, 'windows-office-editor.test.ts'],
              [macReady, 'native-electron.test.ts'],
              [ready, 'native-draft-flush.test.ts'],
              [ready, 'native-input-attachments-persistence-dom.test.tsx'],
              [ready, 'native-recovery-scope-dom.test.tsx'],
              [ready, 'native-pending-attachment-store.test.ts'],
              [ready, 'native-approval-dom.test.tsx'],
              [ready, 'native-approval-group-dom.test.tsx'],
              [ready, 'native-plugins-settings-dom.test.tsx'],
              [ready, 'native-skills-settings.test.tsx'],
              [ready, 'native-new-conversation-dom.test.tsx'],
              [ready, 'native-mcp-auth-status.test.ts'],
              [ready, 'native-workspace-changes-dom.test.tsx'],
              [ready, 'native-approval-dismissal-dom.test.tsx'],
              [ready, 'native-approval-feedback-dom.test.tsx'],
              [ready, 'native-context-usage-dom.test.tsx'],
              [ready, 'native-plan-review-dom.test.tsx'],
              [ready, 'native-session-navigation-dom.test.tsx'],
              [ready, 'native-scheduled-tasks-dom.test.tsx'],
              [ready, 'native-session-search-host.test.ts'],
              [ready, 'native-browser-unified-flow.test.tsx'],
              [ready, 'native-local-file-preview-dom.test.tsx'],
              [ready, 'native-provider-model-settings-dom.test.tsx'],
              [ready, 'native-history-presentation-dom.test.tsx'],
              [ready, 'native-agent-plugins.test.ts'],
              [ready, 'native-mcp-settings.test.tsx'],
              [ready, 'native-user-mcp-main.test.ts'],
              [ready, 'native-pdf-preview-dom.test.tsx'],
              [ready, 'native-browser-restore-root-dom.test.tsx'],
              [ready, 'native-settings-layout-dom.test.tsx'],
              [macReady, 'native-multi-session-stream-electron.test.ts'],
              [macReady, 'native-compression-electron.test.ts'],
              [macReady, 'native-history-electron.test.ts'],
              [ready, 'native-input-queue-dom.test.tsx'],
              [ready, 'native-agent-activity-dom.test.tsx'],
              [ready, 'native-tool-messages-dom.test.tsx'],
              [ready, 'native-startup-dom.test.tsx'],
              [ready, 'native-model-picker-dom.test.tsx'],
              [ready, 'native-interaction-composer-dom.test.tsx'],
              [ready, 'native-environment-stop-dom.test.tsx'],
              [ready, 'native-live-tool-aggregation-dom.test.tsx'],
              [ready, 'native-tool-receipt-render-dom.test.tsx'],
              [ready, 'native-child-output-files-dom.test.tsx'],
              [ready, 'native-image-gallery-dom.test.tsx'],
              [ready, 'native-output-files-dom.test.tsx'],
              [ready, 'native-full-permission-context-dom.test.tsx'],
              [ready, 'native-theme-dom.test.tsx'],
              [ready, 'native-scheduled-hook-dom.test.tsx'],
              [ready, 'native-browser-human-control-dom.test.tsx'],
              [ready, 'native-diagnostics-dom.test.tsx'],
              [macReady, 'native-human-input-electron.test.ts'],
              [macReady, 'native-caller-electron.test.ts'],
              [macReady, 'native-recovery-electron.test.ts'],
              [macReady, 'native-drafts-electron.test.ts'],
              [macReady, 'pending-attachments-electron.test.ts'],
              [macReady, 'native-permissions-electron.test.ts'],
              [macReady, 'native-auto-approval-bundle.test.ts'],
              [macReady, 'native-skills-bundle.test.ts'],
              [macReady, 'native-mcp-bundle.test.ts'],
            ];
            const suiteIndexes = fixtures.map(([condition, file]) =>
              stepIndex(nativeTest + file, condition),
            );
            const evidence = stepIndex(
              'exit 1',
              "!cancelled() && steps.desktop-file-window.outcome == 'success' && (hashFiles('.cache/file-ui-electron-*/report.json') == '' || hashFiles('.cache/file-ui-electron-*/narrow-edit.png') == '')",
            );
            const realGit = stepIndex(
              'bun test --parallel=1 --max-concurrency=1 apps/desktop/test/workspace-changes.test.ts',
              ready,
            );
            const workspaceRemoval = stepIndex(
              'bun test --parallel=1 --max-concurrency=1 apps/desktop/test/native-workspace-removal.test.ts',
              ready,
            );
            const webSearch = stepIndex(
              'bun test --parallel=1 --max-concurrency=1 apps/desktop/test/native-web-search.test.ts',
              ready,
            );
            const workspaceChangesIpc = stepIndex(
              'bun test --parallel=1 --max-concurrency=1 apps/desktop/test/workspace-changes-ipc.test.ts',
              ready,
            );
            const startupContract = stepIndex(
              'bun test --parallel=1 --max-concurrency=1 apps/service/test/isolated/native-runtime-startup.test.ts',
              ready,
            );
            const marketplaceCatalog = stepIndex(
              'bun test --parallel=1 --max-concurrency=1 apps/desktop/test/native-market-catalog.test.ts',
              ready,
            );
            const requiredSteps = [
              prepare,
              install,
              electron,
              build,
              fileWindow,
              realGit,
              workspaceRemoval,
              webSearch,
              workspaceChangesIpc,
              startupContract,
              marketplaceCatalog,
              ...suiteIndexes,
            ];
            const stepLogs = new Set(
              requiredSteps.flatMap((index) => {
                const log =
                  /^bun run scripts\/ci\/logged-shell\.ts --log=(dist\/unified-evidence\/desktop-[a-z0-9-]+\.log) "\{0\}"$/.exec(
                    String(steps[index]?.shell ?? ''),
                  )?.[1];
                return log ? [log] : [];
              }),
            );
            const upload = steps.find(
              (step) =>
                typeof step.uses === 'string' && step.uses.startsWith('actions/upload-artifact@'),
            );
            const uploadSettings = upload?.with as Record<string, unknown> | undefined;
            const evidencePaths = String(uploadSettings?.path ?? '')
              .trim()
              .split(/\s+/);
            if (
              job.if !== undefined ||
              job['runs-on'] !== `\${{ matrix.os }}` ||
              (job.strategy as Record<string, unknown> | undefined)?.['fail-fast'] !== false ||
              !matrix ||
              Object.keys(matrix).length !== 1 ||
              !Array.isArray(matrix.os) ||
              matrix.os.length !== 2 ||
              !matrix.os.includes('windows-2025') ||
              !matrix.os.includes('macos-15') ||
              prepare < 0 ||
              install <= prepare ||
              electron <= install ||
              build <= electron ||
              steps[build]?.id !== 'desktop-build' ||
              fileWindow <= build ||
              [
                realGit,
                workspaceRemoval,
                webSearch,
                workspaceChangesIpc,
                startupContract,
                marketplaceCatalog,
              ].some((index) => index <= build) ||
              steps[fileWindow]?.id !== 'desktop-file-window' ||
              suiteIndexes.some((index) => index <= build) ||
              evidence <= fileWindow ||
              stepLogs.size !== requiredSteps.length ||
              upload?.if !== 'always()' ||
              uploadSettings?.['if-no-files-found'] !== 'error' ||
              ![
                'dist/unified-evidence/desktop-*.log',
                '.cache/file-ui-electron-*/report.json',
                '.cache/file-ui-electron-*/*.png',
                '.cache/pending-attachments-electron/*.png',
                'dist/acceptance/automatic-check-*/owned-cleanup.json',
              ].every((path) => evidencePaths.includes(path))
            )
              add('required-ci-desktop-client-missing', location, jobName);
          }
          if (
            name === 'release-candidate.yml' &&
            !steps.some(
              (step) =>
                step.if === "runner.os == 'macOS' || runner.os == 'Linux'" &&
                typeof step.run === 'string' &&
                step.run.trim().replace(/\s+/g, ' ') ===
                  'bun test --parallel=1 --max-concurrency=1 tests/isolated/unified-agent/terminal-bundle.test.ts',
            )
          )
            add('formal-ci-terminal-lifecycle-missing', location, jobName);
          if (
            name === 'release-candidate.yml' &&
            !steps.some(
              (step) =>
                step.if === "runner.os == 'Linux'" &&
                typeof step.run === 'string' &&
                step.run.trim().replace(/\s+/g, ' ') ===
                  'xvfb-run -a bun test --parallel=1 --max-concurrency=1 tests/isolated/unified-agent/native-install-lifecycle.test.ts',
            )
          )
            add('formal-ci-linux-native-lifecycle-missing', location, jobName);
          if (name === 'release-candidate.yml') {
            const prepare = steps.findIndex(
              (step) =>
                step.if === "runner.os == 'Windows'" &&
                step.run === 'bun run scripts/release/prepare-windows-native-ci.ts' &&
                (step['continue-on-error'] === undefined || step['continue-on-error'] === false),
            );
            const build = steps.findIndex(
              (step) =>
                step.if === undefined &&
                typeof step.run === 'string' &&
                step.run.trim().replace(/\s+/g, ' ') ===
                  'bun run release:build --directory dist/unified-terminal --archive dist/unified-archives/unified-terminal.tar.gz' &&
                (step['continue-on-error'] === undefined || step['continue-on-error'] === false),
            );
            const qualify = steps.findIndex(
              (step) =>
                step.if === "runner.os == 'Windows'" &&
                typeof step.run === 'string' &&
                step.run.trim().replace(/\s+/g, ' ') ===
                  `bun run tests/fixtures/unified-agent/windows-terminal-installation.qualification.ts "--candidate=\${{ github.workspace }}/dist/unified-terminal"` &&
                (step['continue-on-error'] === undefined || step['continue-on-error'] === false),
            );
            if (qualify < 0 || build < 0 || qualify <= build)
              add('formal-ci-windows-terminal-installation-missing', location, jobName);
            if (
              prepare < 0 ||
              build <= prepare ||
              !existsSync(resolve(root, 'scripts/release/prepare-windows-native-ci.ts'))
            )
              add('formal-ci-windows-terminal-build-environment-missing', location, jobName);
            const nativeCommands = [
              'bun run release:build --product native --directory dist/unified-native --terminal dist/unified-terminal --archive dist/unified-archives/unified-native.tar.gz',
              `bun run release:verify --product native --directory dist/unified-native --source-commit "\${{ env.KITE_EXPECTED_CANDIDATE_COMMIT }}" --clean-source true`,
              'bun run release:smoke --product native --directory dist/unified-native',
            ];
            const nativePrerequisites = nativeCommands.map((command) =>
              steps.findIndex(
                (step) =>
                  step.if === undefined &&
                  typeof step.run === 'string' &&
                  step.run.trim().replace(/\s+/g, ' ') === command &&
                  (step['continue-on-error'] === undefined || step['continue-on-error'] === false),
              ),
            );
            const nativeQualification = steps.findIndex(
              (step) =>
                step.if === "runner.os == 'Windows'" &&
                typeof step.run === 'string' &&
                step.run.trim().replace(/\s+/g, ' ') ===
                  `bun run tests/fixtures/unified-agent/windows-native-installation.qualification.ts "--candidate=\${{ github.workspace }}/dist/unified-native"` &&
                (step['continue-on-error'] === undefined || step['continue-on-error'] === false),
            );
            const desktopPrerequisites = [
              [
                'release-desktop-build',
                "!cancelled() && (runner.os == 'macOS' || runner.os == 'Windows') && steps.release-native-smoke.outcome == 'success'",
                'bun run release:build --product native --directory dist/unified-desktop --desktop-only true',
              ],
              [
                'release-desktop-verify',
                "!cancelled() && runner.os == 'Windows' && steps.release-desktop-build.outcome == 'success'",
                `bun run release:verify --product native --directory dist/unified-desktop --source-commit "\${{ env.KITE_EXPECTED_CANDIDATE_COMMIT }}" --clean-source true`,
              ],
              [
                'release-desktop-smoke',
                "!cancelled() && runner.os == 'Windows' && steps.release-desktop-verify.outcome == 'success'",
                'bun run release:smoke --product native --directory dist/unified-desktop',
              ],
            ].map(([id, condition, command]) =>
              steps.findIndex(
                (step) =>
                  step.id === id &&
                  step.if === condition &&
                  step.run === command &&
                  step['working-directory'] === undefined &&
                  (step['continue-on-error'] === undefined || step['continue-on-error'] === false),
              ),
            );
            const stopColdQualification = steps.findIndex(
              (step) =>
                step.if ===
                  "!cancelled() && runner.os == 'Windows' && steps.release-desktop-smoke.outcome == 'success'" &&
                step.run ===
                  `bun run tests/fixtures/unified-agent/windows-native-installation.qualification.ts "--candidate=\${{ github.workspace }}/dist/unified-desktop" --agent-loop-stop-cold` &&
                step.shell ===
                  'bun run scripts/ci/logged-shell.ts --log=dist/unified-evidence/windows-agent-loop-stop-cold.log "{0}"' &&
                step['working-directory'] === undefined &&
                (step['continue-on-error'] === undefined || step['continue-on-error'] === false),
            );
            const windowsRunner =
              job['runs-on'] === `\${{ matrix.os }}` &&
              [
                ...(Array.isArray(matrix?.os) ? matrix.os : []),
                ...(Array.isArray(matrix?.include)
                  ? matrix.include.map((row) => (row as { os?: unknown }).os)
                  : []),
              ].some((os) => typeof os === 'string' && /^windows(?:-|$)/.test(os));
            if (
              !windowsRunner ||
              nativeQualification < 0 ||
              nativePrerequisites.some((index) => index < 0 || index >= nativeQualification) ||
              !(
                nativePrerequisites[0]! < nativePrerequisites[1]! &&
                nativePrerequisites[1]! < nativePrerequisites[2]!
              ) ||
              !existsSync(
                resolve(
                  root,
                  'tests/fixtures/unified-agent/windows-native-installation.qualification.ts',
                ),
              )
            )
              add('formal-ci-windows-native-installation-missing', location, jobName);
            if (
              !windowsRunner ||
              nativePrerequisites.some((index) => index < 0 || index >= desktopPrerequisites[0]!) ||
              desktopPrerequisites.some(
                (index, position) =>
                  index < 0 ||
                  index >= (desktopPrerequisites[position + 1] ?? stopColdQualification),
              ) ||
              nativeQualification < 0 ||
              nativeQualification >= stopColdQualification ||
              steps[nativePrerequisites[2]!]?.id !== 'release-native-smoke'
            )
              add('formal-ci-windows-loop-stop-cold-missing', location, jobName);

            const terminalCommands = [
              'bun run release:build --directory dist/unified-terminal --archive dist/unified-archives/unified-terminal.tar.gz',
              `bun run release:verify --directory dist/unified-terminal --source-commit "\${{ env.KITE_EXPECTED_CANDIDATE_COMMIT }}" --clean-source true`,
              'bun run release:smoke --directory dist/unified-terminal',
            ];
            const terminalPrerequisites = terminalCommands.map((command) =>
              steps.findIndex(
                (step) =>
                  step.if === undefined &&
                  typeof step.run === 'string' &&
                  step.run.trim().replace(/\s+/g, ' ') === command &&
                  (step['continue-on-error'] === undefined || step['continue-on-error'] === false),
              ),
            );
            const orderedPrerequisites = [...terminalPrerequisites, ...nativePrerequisites];
            if (
              orderedPrerequisites.some((index) => index < 0 || index >= nativeQualification) ||
              orderedPrerequisites.some(
                (index, position) => position > 0 && index <= orderedPrerequisites[position - 1]!,
              )
            )
              add('formal-ci-release-prerequisites-missing', location, jobName);
            if (
              (job.env as Record<string, unknown> | undefined)?.KITE_CI_NO_TUI !== '1' ||
              steps.some((step) =>
                Object.hasOwn(
                  (step.env as Record<string, unknown> | undefined) ?? {},
                  'KITE_CI_NO_TUI',
                ),
              )
            )
              add('formal-ci-release-tui-scope', location, jobName);
            const admissionTests = [
              'tests/isolated/unified-agent/terminal-install.test.ts',
              'tests/isolated/unified-agent/native-install.test.ts',
            ];
            const admissionCommand = [
              'bun test --parallel=1 --max-concurrency=1',
              ...admissionTests,
            ].join(' ');
            const admission = steps.findIndex(
              (step) =>
                step.if === undefined &&
                typeof step.run === 'string' &&
                step.run.trim().replace(/\s+/g, ' ') === admissionCommand &&
                (step['continue-on-error'] === undefined || step['continue-on-error'] === false),
            );
            if (
              admission < 0 ||
              [...terminalPrerequisites, ...nativePrerequisites].some(
                (index) => index < 0 || index >= admission,
              ) ||
              admissionTests.some((path) => !existsSync(resolve(root, path)))
            )
              add('formal-ci-runtime-admission-missing', location, jobName);
          }
          if (
            [
              'release-candidate.yml',
              'runtime-transport-qualification.yml',
              'platform-capability-probe.yml',
            ].includes(name)
          ) {
            const prepare = steps.findIndex(
              (step) =>
                step.if === "runner.os == 'Windows'" &&
                step.run === 'bun run scripts/release/prepare-windows-native-ci.ts',
            );
            const requiredConsumer =
              name === 'release-candidate.yml'
                ? 'bun run release:build --product native --directory dist/unified-native --terminal dist/unified-terminal --archive dist/unified-archives/unified-native.tar.gz'
                : name === 'platform-capability-probe.yml'
                  ? 'bun run release:build --directory dist/unified-terminal'
                  : 'bun test --parallel=1 --max-concurrency=1 packages/agent/test/isolated/windows-path-security/default.test.ts packages/agent/test/isolated/config/mcp-selection-windows.test.ts apps/desktop/test/isolated/windows-node-access.test.ts';
            const consumer = steps.findIndex(
              (step) =>
                typeof step.run === 'string' &&
                step.run.trim().replace(/\s+/g, ' ') === requiredConsumer &&
                (name !== 'runtime-transport-qualification.yml' ||
                  step.if === "runner.os == 'Windows'"),
            );
            if (
              prepare < 0 ||
              consumer <= prepare ||
              !existsSync(resolve(root, 'scripts/release/prepare-windows-native-ci.ts'))
            )
              add('formal-ci-native-build-environment-missing', location, jobName);
          }
          const platformDiagnostic = name === 'platform-capability-probe.yml';
          const platformRelease = name === 'release-candidate.yml';
          const platformProbe = 'bun run scripts/release/unified-platform-probe.ts';
          const platformVerify = 'bun run scripts/release/unified-platform-verify.ts';
          if (platformDiagnostic || platformRelease) {
            const report = `\${{ github.workspace }}/dist/unified-evidence/platform.json`;
            const candidate = `\${{ github.workspace }}/dist/unified-terminal`;
            const commandIndex = (command: string, condition?: string) =>
              steps.findIndex(
                (step) =>
                  step.if === condition &&
                  typeof step.run === 'string' &&
                  step.run.trim().replace(/\s+/g, ' ') === command,
              );
            const probe = commandIndex(
              `${platformProbe} "--candidate=${candidate}" "--output=${report}"`,
            );
            const verify = `${platformVerify} "--report=${report}"`;
            const diagnostic = commandIndex(`${verify} --mode=diagnostic`);
            const formal = commandIndex(
              `${verify} --mode=formal`,
              platformDiagnostic
                ? "always() && github.event_name == 'workflow_dispatch'"
                : 'always()',
            );
            if (probe < 0 || diagnostic <= probe || formal <= diagnostic)
              add('formal-ci-qualification-gate-missing', location, jobName);
          } else if (
            runs.some((run) => run.includes('scripts/release/unified-platform-probe.ts')) &&
            !steps.some(
              (step) =>
                (step.if === undefined || step.if === 'always()') &&
                typeof step.run === 'string' &&
                step.run.trim().startsWith(`${platformVerify} `) &&
                step.run.trim().endsWith(' --mode=formal'),
            )
          )
            add('formal-ci-qualification-gate-missing', location, jobName);
          if (
            runs.some(
              (run) =>
                run.includes('scripts/runtime/unified-soak.ts') &&
                run.includes('--profile=qualification'),
            ) &&
            !runs.some((run) => run.includes('scripts/runtime/unified-soak-verify.ts'))
          )
            add('formal-ci-qualification-gate-missing', location, jobName);
          const hasScopedSoak = (script: string, profile?: string) =>
            runs.some(
              (run) =>
                run.includes(script) &&
                (!profile || run.includes(`--profile=${profile}`)) &&
                run.split(/\s+/).includes('--exclude-tui'),
            );
          if (
            (name === 'required.yml' &&
              jobName === 'runtime-fault-soak' &&
              !hasScopedSoak('scripts/runtime/unified-soak.ts', 'ci')) ||
            (name === 'runtime-resilience-qualification.yml' &&
              (!hasScopedSoak('scripts/runtime/unified-soak.ts', 'qualification') ||
                !hasScopedSoak('scripts/runtime/unified-soak-verify.ts')))
          )
            add('formal-ci-soak-tui-scope', location, jobName);
          for (const step of steps as Record<string, unknown>[]) {
            if (
              !step ||
              Array.isArray(step) ||
              Object.keys(step).some(
                (key) =>
                  ![
                    'name',
                    'uses',
                    'run',
                    'with',
                    'env',
                    'if',
                    'shell',
                    'working-directory',
                    'id',
                    'timeout-minutes',
                    'continue-on-error',
                  ].includes(key),
              )
            )
              throw Error('workflow step keys');
            if (step.if === false || step.if === 'false')
              add('formal-ci-quiet-failure', location, jobName);
            if (step['continue-on-error'] !== undefined && step['continue-on-error'] !== false)
              add('formal-ci-quiet-failure', location, jobName);
            if (
              typeof step.uses === 'string' &&
              !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[a-f0-9]{40}$/.test(step.uses)
            )
              add('formal-ci-action-unpinned', location, step.uses);
            if (typeof step.run === 'string') {
              if (
                /\b(?:test:tui:[\w-]+|run-unified-tui-system-tests\.ts|tests\/tui-system\/|windows-installed-tui\.qualification\.ts|(?:[\w-]*-)?tui-[\w-]+\.test\.[jt]sx?|file-recovery-pty\.test\.ts|caller-kind-crash\.test\.ts|history-followup-owned-service\.test\.ts)\b/.test(
                  step.run,
                )
              )
                add('formal-ci-tui-journey', location, step.run);
              if (/\|\|\s*(?:true|exit\s+0)\b/.test(step.run))
                add('formal-ci-quiet-failure', location, step.run);
              inspect(
                step.run,
                `${location}#${jobName}`,
                typeof step['working-directory'] === 'string' ? step['working-directory'] : '',
                name === 'required.yml',
              );
              if (typeof step.shell === 'string')
                inspect(step.shell, `${location}#${jobName}:shell`);
            }
          }
        }
        if (
          [
            'release-candidate.yml',
            'platform-capability-probe.yml',
            'execution-boundary-conformance.yml',
            'mcp-native-keyring-smoke.yml',
            'runtime-transport-qualification.yml',
            'runtime-stdio-smoke.yml',
          ].includes(name) &&
          !['macos', 'ubuntu', 'windows'].every((platform) => platforms.has(platform))
        )
          add('formal-ci-platform-matrix', location, 'requires actual three OS matrix');
      } catch (error) {
        add('formal-ci-invalid', location, String(error));
      }
    }
  return { violations, entrypoints: [...entrypoints] };
}
/** Static manifest/source boundary only: no installed node_modules or execution authority. */
export function checkUnifiedWorkspaces(repositoryRoot: string): UnifiedWorkspaceReport {
  const root = resolve(repositoryRoot),
    violations: UnifiedWorkspaceViolation[] = [],
    checked: string[] = [];
  const add = (code: string, path: string, message: string) =>
    violations.push({ code, path, message });
  const manifest = (path: string): Record<string, unknown> | undefined => {
    try {
      const value = JSON.parse(readFileSync(resolve(root, path), 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('not an object');
      return value;
    } catch (error) {
      add('manifest-unavailable', path, String(error));
      return undefined;
    }
  };
  const dependencies = (value: Record<string, unknown>, path: string) => {
    for (const field of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ]) {
      const declared = value[field];
      if (declared === undefined) continue;
      if (!declared || typeof declared !== 'object' || Array.isArray(declared)) {
        add('dependencies-invalid', path, field);
        continue;
      }
      for (const [name, version] of Object.entries(declared))
        if (name.startsWith('@kite-ai/')) {
          if (!names.has(name)) add('workspace-dependency-forbidden', path, `${field}: ${name}`);
          else if (version !== 'workspace:*')
            add('workspace-dependency-version', path, `${field}: ${name} must use workspace:*`);
        }
    }
  };
  const top = manifest('package.json');
  if (top) {
    if (JSON.stringify(top.workspaces) !== JSON.stringify(UNIFIED_WORKSPACES))
      add(
        'workspaces-not-exact',
        'package.json',
        `must match ordered ${UNIFIED_WORKSPACES.join(', ')}`,
      );
    dependencies(top, 'package.json');
    if (top.module !== 'scripts/release/source-terminal.ts')
      add(
        'formal-module-invalid',
        'package.json',
        'module must be scripts/release/source-terminal.ts',
      );
    const scripts = top.scripts as Record<string, unknown> | undefined;
    for (const [name, expected] of Object.entries(formalScripts)) {
      if (scripts?.[name] !== expected)
        add('formal-script-invalid', 'package.json', `${name} must be ${expected}`);
      const entry = expected.match(/bun run (\S+\.ts)(?: |$)/)?.[1];
      if (entry && !existsSync(resolve(root, entry))) add('formal-entry-missing', entry, name);
    }
    if (!existsSync(resolve(root, 'scripts/release/source-terminal.ts')))
      add('formal-entry-missing', 'scripts/release/source-terminal.ts', 'root module');
  }
  const typecheck = manifest('tsconfig.typecheck.json');
  const references = ['.', ...UNIFIED_WORKSPACES].map((path) => ({
    path: path === '.' ? './tsconfig.json' : `./${path}/tsconfig.json`,
  }));
  if (
    typecheck &&
    (Object.keys(typecheck).length !== 2 ||
      !Array.isArray(typecheck.files) ||
      typecheck.files.length !== 0 ||
      JSON.stringify(typecheck.references) !== JSON.stringify(references))
  )
    add(
      'typecheck-projects-invalid',
      'tsconfig.typecheck.json',
      'requires root and exact eight projects',
    );
  for (const path of UNIFIED_WORKSPACES) {
    const location = `${path}/package.json`,
      value = manifest(location);
    if (!value) continue;
    checked.push(path);
    if (
      value.name !== `@kite-ai/${path.split('/')[1]}` ||
      value.type !== 'module' ||
      value.private !== true
    )
      add('workspace-identity-invalid', location, 'requires exact name, private ESM');
    dependencies(value, location);
    const scripts = value.scripts as Record<string, unknown> | undefined;
    for (const name of ['build', 'typecheck', 'test'])
      if (typeof scripts?.[name] !== 'string' || !(scripts[name] as string).trim())
        add('workspace-script-missing', location, name);
    const exports = value.exports;
    if (
      !exports ||
      typeof exports !== 'object' ||
      Array.isArray(exports) ||
      !Object.hasOwn(exports, '.')
    )
      add('workspace-exports-invalid', location, 'requires public root exports map');
    else {
      const checkExport = (key: string, target: unknown): void => {
        if (target && typeof target === 'object' && !Array.isArray(target)) {
          if (!Object.keys(target).length) add('workspace-export-invalid', location, key);
          for (const [condition, value] of Object.entries(target))
            checkExport(`${key}:${condition}`, value);
          return;
        }
        if (
          typeof target !== 'string' ||
          !target.startsWith('./') ||
          relative(resolve(root, path), resolve(root, path, target)).startsWith('..') ||
          !existsSync(resolve(root, path, target))
        )
          add('workspace-export-invalid', location, `${key}: ${String(target)}`);
      };
      for (const [key, target] of Object.entries(exports)) {
        if (key !== '.' && !key.startsWith('./')) add('workspace-export-invalid', location, key);
        checkExport(key, target);
      }
    }
  }
  const consumers = checkUnifiedFormalConsumers(root);
  violations.push(...consumers.violations);
  const boundary = checkUnifiedAgentBoundary(root, consumers.entrypoints);
  for (const violation of boundary.violations)
    add(
      'source-boundary',
      violation.file,
      `${violation.rule}:${violation.line} ${violation.detail}`,
    );
  return { violations, checked, boundary };
}
if (import.meta.main) {
  const report = checkUnifiedWorkspaces(process.argv[2] ?? process.cwd());
  for (const violation of report.violations)
    console.error(`${violation.code}: ${violation.path}: ${violation.message}`);
  for (const item of report.boundary.checked) console.log(`checked ${item}`);
  for (const item of report.boundary.pending) console.log(`pending ${item}`);
  console.log('Legacy retirement remains pending; this check does not certify final cutover.');
  console.log(
    `unified workspaces checked=${report.checked.length} violations=${report.violations.length}; static only, not install/runtime qualification`,
  );
  process.exitCode = report.violations.length ? 1 : 0;
}

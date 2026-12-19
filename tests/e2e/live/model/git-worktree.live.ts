import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { createCodexLocalSource } from '../../../../apps/service/src/codex-auth';
import { createUserConfiguration } from '../../../../apps/service/src/configuration';
import { newLiveOutputRoot } from './git-worktree-evidence';
import type { Case } from './git-worktree-observations';
import { runGitWorktreeLive } from './git-worktree-scenarios';

if (import.meta.main) {
  const args = process.argv.slice(2);
  const outputArgs = args.filter((value) => value.startsWith('--output=')),
    caseArgs = args.filter((value) => value.startsWith('--case=')),
    providerArgs = args.filter((value) => value.startsWith('--provider-configuration=')),
    modelArgs = args.filter((value) => value.startsWith('--model=')),
    effortArgs = args.filter((value) => value.startsWith('--reasoning-effort=')),
    preflightArgs = args.filter((value) => value === '--launch-preflight');
  const selectedCase = (caseArgs[0]?.slice('--case='.length) ?? 'primary') as Case;
  const launchPreflightOnly = preflightArgs.length === 1;
  assert(
    outputArgs.length === 1 &&
      caseArgs.length <= 1 &&
      providerArgs.length <= 1 &&
      modelArgs.length <= 1 &&
      effortArgs.length <= 1 &&
      preflightArgs.length <= 1 &&
      args.length ===
        outputArgs.length +
          caseArgs.length +
          providerArgs.length +
          preflightArgs.length +
          modelArgs.length +
          effortArgs.length &&
      [
        'primary',
        'child-approval',
        'child-readonly',
        'child-auto',
        'child-notification',
        'child-default',
      ].includes(selectedCase),
    'live-worktree-arguments',
  );
  assert(
    launchPreflightOnly || selectedCase === 'child-notification',
    'This historical runner case requires retired model actions; select child-notification or use --launch-preflight.',
  );
  const output = outputArgs[0]!.slice('--output='.length);
  const model = modelArgs[0]?.slice('--model='.length);
  const reasoningEffort = effortArgs[0]?.slice('--reasoning-effort='.length) ?? 'medium';
  assert(
    (model === undefined || ['gpt-6-luna', 'gpt-6.1-terra'].includes(model)) &&
      ['low', 'medium', 'high'].includes(reasoningEffort) &&
      (effortArgs.length === 0 || model !== undefined),
    'live-worktree-model-selection-invalid',
  );
  const modelSelection = model
    ? { model, reasoningEffort: reasoningEffort as 'low' | 'medium' | 'high' }
    : undefined;
  const providerConfigurationPath = providerArgs[0]?.slice('--provider-configuration='.length);
  if (providerConfigurationPath === undefined) {
    // No credentials are copied. The child resolves the same original user
    // document through the normal fixture after its isolated HOME is selected.
    const outputRoot = newLiveOutputRoot(output);
    const startupHome = `${outputRoot}.home`;
    newLiveOutputRoot(startupHome);
    const originalConfigurationPath = resolve(createUserConfiguration().path);
    const child = Bun.spawn(
      [
        process.execPath,
        import.meta.path,
        ...args,
        `--provider-configuration=${originalConfigurationPath}`,
      ],
      {
        env: {
          ...process.env,
          ...(modelSelection ? { CODEX_HOME: dirname(createCodexLocalSource().authPath) } : {}),
          HOME: startupHome,
          USERPROFILE: startupHome,
        },
        stdin: 'inherit',
        stdout: 'inherit',
        stderr: 'inherit',
      },
    );
    const forwardInterrupt = () => {
      if (child.exitCode === null) child.kill('SIGINT');
    };
    const forwardTerminate = () => {
      if (child.exitCode === null) child.kill('SIGTERM');
    };
    process.on('SIGINT', forwardInterrupt);
    process.on('SIGTERM', forwardTerminate);
    try {
      process.exitCode = await child.exited;
    } finally {
      process.removeListener('SIGINT', forwardInterrupt);
      process.removeListener('SIGTERM', forwardTerminate);
    }
  } else {
    const cancellation = new AbortController();
    const interrupt = () => cancellation.abort(new Error('live-worktree-operator-interrupted'));
    // Terminal delivery and parent forwarding may both arrive. Keep cancellation
    // idempotent while the original Runtime performs its supervised shutdown.
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    try {
      const report = await runGitWorktreeLive(
        output,
        cancellation.signal,
        selectedCase,
        providerConfigurationPath,
        launchPreflightOnly,
        modelSelection,
      );
      console.log(
        JSON.stringify({
          status: report.status,
          result: join(output, launchPreflightOnly ? 'launch-preflight.json' : 'result.json'),
        }),
      );
      if (report.status !== (launchPreflightOnly ? 'launch_preflight_passed' : 'assertions_passed'))
        process.exitCode = 1;
    } finally {
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', interrupt);
    }
  }
}

export { runGitWorktreeLive } from './git-worktree-scenarios';

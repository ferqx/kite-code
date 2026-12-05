import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { join, resolve } from 'node:path';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import { parseTUIArguments } from '@kite-ai/cli/tui-main';
import {
  resolveTerminalBundleRoot,
  verifyTerminalBundle,
} from '../../apps/cli/host/terminal-artifact';
import { parseCLIArguments } from '../../apps/cli/src/arguments';
import { runInstalledTerminalCLI } from './entrypoints/terminal-cli';
import { releaseErrorCode, sourceCandidateBuildHint } from './release-arguments';

const repositoryRoot = resolve(import.meta.dir, '../..');
/** Trusted checkout selection, never an argv override or a development fallback. */
export function sourceTerminalRoot(root = repositoryRoot): string {
  return resolve(root, 'dist/unified-terminal');
}
async function runCandidateProcess(
  kind: 'cli' | 'tui',
  argv: readonly string[],
  candidateRoot: string,
): Promise<number | undefined> {
  const root = resolveTerminalBundleRoot(candidateRoot);
  const lease = acquireArtifactAccess({ root, mode: 'shared' });
  try {
    const selected = verifyTerminalBundle(root);
    if (!selected.manifest.electronRuntime) {
      if (candidateRoot === sourceTerminalRoot()) throw Error('terminal_bundle_unavailable');
      return;
    }
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' } as NodeJS.ProcessEnv;
    for (const key of ['NODE_PATH', 'NODE_OPTIONS', 'BUN_OPTIONS']) delete env[key];
    const child = spawn(
      selected.artifact.executable,
      [join(root, selected.manifest.entries[kind]), ...argv],
      { stdio: 'inherit', env },
    );
    const ignoreInterrupt = () => {};
    const terminate = () => child.kill('SIGTERM');
    process.on('SIGINT', ignoreInterrupt);
    process.on('SIGTERM', terminate);
    try {
      return await new Promise<number>((done, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) =>
          done(code ?? (signal ? 128 + constants.signals[signal] : 1)),
        );
      });
    } finally {
      process.off('SIGINT', ignoreInterrupt);
      process.off('SIGTERM', terminate);
    }
  } finally {
    lease.release();
  }
}
export async function runSourceTerminalCLI(
  argv: readonly string[] = process.argv.slice(2),
  root = repositoryRoot,
): Promise<number> {
  const candidate = sourceTerminalRoot(root);
  if (!['help', 'version', 'trace'].includes(parseCLIArguments(argv).kind)) {
    const code = await runCandidateProcess('cli', argv, candidate);
    if (code !== undefined) return code;
  }
  return runInstalledTerminalCLI(argv, candidate);
}
export async function runSourceTerminalTUI(
  argv: readonly string[] = process.argv.slice(2),
  root = repositoryRoot,
  /** Trusted fixture option; ordinary argv cannot enable test diagnostics. */
  options: { readonly testDiagnostics?: boolean } = {},
): Promise<number> {
  const { runInstalledTerminalTUI } = await import('./entrypoints/terminal-tui');
  const candidate = sourceTerminalRoot(root);
  if (parseTUIArguments(argv).kind === 'tui' && process.stdin.isTTY && process.stdout.isTTY) {
    const code = await runCandidateProcess('tui', argv, candidate);
    if (code !== undefined) return code;
  }
  return runInstalledTerminalTUI(argv, candidate, options);
}
export async function terminalEntrypoint(run: () => Promise<number>): Promise<void> {
  try {
    process.exitCode = await run();
  } catch (error) {
    const code = releaseErrorCode(error, 'terminal_host_failed');
    process.stderr.write(`${code}\n${sourceCandidateBuildHint(code)}`);
    process.exitCode = 1;
  }
}
if (import.meta.main) await terminalEntrypoint(() => runSourceTerminalCLI());

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import { isRuntimeEntrypoint } from '@kite-ai/agent/platform-runtime';
import { runCLIProcess } from '@kite-ai/cli/main';
import { assertRunningElectronRuntime } from '@kite-ai/service/runtime-assets';
import {
  resolveTerminalBundleRoot,
  verifyTerminalBundle,
} from '../../../apps/cli/host/terminal-artifact';
import { parseCLIArguments } from '../../../apps/cli/src/arguments';
import { releaseErrorCode } from '../release-arguments';

/** import.meta.dirname belongs to this candidate, never the installer's mutable active pointer. */
const bundleRoot = resolve(import.meta.dirname, '..');
export async function runInstalledTerminalCLI(
  argv: readonly string[] = process.argv.slice(2),
  candidateRoot: string = bundleRoot,
) {
  const args = parseCLIArguments(argv);
  const pure = ['help', 'version', 'trace'].includes(args.kind);
  const root = pure ? undefined : resolveTerminalBundleRoot(candidateRoot);
  const access = root ? acquireArtifactAccess({ root, mode: 'shared' }) : undefined;
  try {
    const bundle = root ? verifyTerminalBundle(root) : undefined;
    assertRunningElectronRuntime(bundle?.manifest.electronRuntime);
    return await runCLIProcess({
      argv,
      ...(bundle ? { artifact: bundle.artifact, resolveArtifact: () => bundle.artifact } : {}),
      dataRoot: join(homedir(), '.kite-code', 'unified-agent'),
      profile: 'default',
    });
  } finally {
    access?.release();
  }
}
if (process.versions.bun ? import.meta.main : isRuntimeEntrypoint(import.meta.url)) {
  try {
    process.exitCode = await runInstalledTerminalCLI();
  } catch (error) {
    const code = releaseErrorCode(error, 'terminal_cli_failed');
    process.stderr.write(`${code}\n`);
    process.exitCode = 1;
  }
}

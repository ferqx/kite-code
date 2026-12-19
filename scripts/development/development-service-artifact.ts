import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CLIHostError, type CLIServiceArtifact, parseCLIServiceArtifact } from '@kite-ai/cli/host';

const repositoryRoot = resolve(import.meta.dirname, '../..');
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Shared exact development Service bytes for the CLI and terminal host. */
export function selectDevelopmentServiceArtifact(
  root = repositoryRoot,
  executable = process.execPath,
): Readonly<CLIServiceArtifact> {
  const entrypoint = join(
    root,
    process.versions.bun ? 'apps/service/dist/main.js' : 'dist/node-development/node-service.js',
  );
  try {
    const stat = lstatSync(entrypoint);
    if (!stat.isFile() || stat.isSymbolicLink())
      throw new CLIHostError('development_service_asset_unavailable');
    const entrypointSha256 = hash(readFileSync(entrypoint));
    const actualExecutable = realpathSync(executable);
    const artifact = parseCLIServiceArtifact({
      entrypoint,
      entrypointSha256,
      executable: actualExecutable,
      executableSha256: hash(readFileSync(actualExecutable)),
      // This qualifies the exact development entry bytes, not a complete installed release.
      buildId: `development-${
        process.versions.bun
          ? entrypointSha256
          : hash(
              Buffer.concat([
                readFileSync(entrypoint),
                readFileSync(join(root, 'apps/service/dist/main.js')),
              ]),
            )
      }`,
      apiMajor: 1,
    });
    return artifact;
  } catch (error) {
    if (error instanceof CLIHostError) throw error;
    throw new CLIHostError('development_service_asset_unavailable');
  }
}

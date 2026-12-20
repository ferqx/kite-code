import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildNodeSqliteEngine } from '../../packages/agent/scripts/build-node-sqlite';

const root = resolve(import.meta.dir, '../..');
const entries = Object.freeze({
  cli: 'unified-cli',
  tui: 'unified-tui',
  web: 'unified-web',
});

export function developmentElectronExecutable(root: string): string {
  const require = createRequire(join(root, 'apps/desktop/package.json'));
  const executable: unknown = require('electron');
  if (typeof executable !== 'string') throw Error('development_electron_asset_unavailable');
  return realpathSync.native(executable);
}

export async function buildNodeDevelopmentEntrypoints(root: string) {
  await buildNodeSqliteEngine(join(root, 'packages/agent/dist'));
  const result = await Bun.build({
    entrypoints: [
      ...Object.values(entries),
      'node-workspaces',
      'node-workspace-resolution',
      'node-service',
      'node-daemon',
    ].map((name) => join(root, 'scripts/development', name + '.ts')),
    target: 'node',
    packages: 'external',
    outdir: join(root, 'dist/node-development'),
  });
  if (!result.success) throw new AggregateError(result.logs, 'development_node_build_failed');
}

if (import.meta.main) {
  const [kind, ...args] = process.argv.slice(2);
  if (!kind || !Object.hasOwn(entries, kind)) {
    process.stderr.write('Unknown development runtime entry.\n');
    process.exitCode = 2;
  } else {
    try {
      const executable = developmentElectronExecutable(root);
      const directory = join(root, 'dist/node-development');
      const env = { ...process.env };
      for (const key of ['NODE_PATH', 'NODE_OPTIONS', 'BUN_OPTIONS', 'ELECTRON_RUN_AS_NODE'])
        delete env[key];
      const child = Bun.spawn(
        [
          executable,
          '--import',
          pathToFileURL(join(directory, 'node-workspaces.js')).href,
          join(directory, entries[kind as keyof typeof entries] + '.js'),
          ...args,
        ],
        {
          env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
          stdin: 'inherit',
          stdout: 'inherit',
          stderr: 'inherit',
        },
      );
      const interrupt = () => child.kill('SIGINT');
      const terminate = () => child.kill('SIGTERM');
      process.on('SIGINT', interrupt);
      process.on('SIGTERM', terminate);
      try {
        process.exitCode = await child.exited;
      } finally {
        process.off('SIGINT', interrupt);
        process.off('SIGTERM', terminate);
      }
    } catch (error) {
      process.stderr.write(
        `Unable to launch the Electron development runtime. ${(error as Error).message}\n`,
      );
      process.exitCode = 1;
    }
  }
}

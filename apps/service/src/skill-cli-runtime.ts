import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { userConfigurationPath } from './user-configuration-path';

/** Only the launcher beside this compiled service generation may enter the Shell. */
export function skillCliRuntime(
  module = fileURLToPath(import.meta.url),
  configuration = userConfigurationPath(homedir()),
) {
  if (!module.endsWith('.js')) return;
  const root = join(dirname(module), 'skill-cli');
  const launcher = join(
    root,
    process.platform === 'win32' ? 'kite-skill-cli.exe' : 'kite-skill-cli',
  );
  if (!lstatSync(root, { throwIfNoEntry: false })) return;
  if (!lstatSync(root).isDirectory() || relative(realpathSync.native(root), root) !== '')
    throw Error('skill_cli_directory_invalid');
  const read = (path: string) => {
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1 || file.size > 32 * 1024 * 1024)
      throw Error('skill_cli_asset_invalid');
    return readFileSync(path);
  };
  const manifest = JSON.parse(read(join(root, 'manifest.json')).toString('utf8'));
  const hash = (path: string) => createHash('sha256').update(read(path)).digest('hex');
  if (manifest.launcher !== hash(launcher) || manifest.script !== hash(join(root, 'main.mjs')))
    throw Error('skill_cli_asset_changed');
  return {
    root,
    env: {
      KITE_SKILL_CLI: launcher,
      KITE_SKILL_NODE: process.execPath,
      KITE_SKILL_USER_ROOT: join(dirname(configuration), 'skills'),
    },
  };
}

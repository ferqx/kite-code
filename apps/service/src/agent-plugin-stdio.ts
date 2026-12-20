import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { type McpSourceEntry, validateMcpSourceEntry } from '@kite-ai/agent/mcp-entry';
import type { AgentPluginStdio } from './agent-plugin-package';
import { type McpEnvironmentReader, resolveMcpLaunchEntry } from './mcp-launch-configuration';

/** The package root and writable data root never accept paths that resolve outside them. */
export function withinPluginDirectory(root: string, value: string) {
  const path = resolve(root, value);
  const difference = relative(root, path);
  if (difference === '..' || difference.startsWith(`..${sep}`) || isAbsolute(difference))
    throw Error('plugin_mcp_path_invalid');
  return path;
}

export function pluginStdioEntry(
  input: AgentPluginStdio,
  root: string,
  data: string,
  environment?: McpEnvironmentReader,
  runtime?: { command: string; args: string[]; env?: Record<string, string> },
): Extract<McpSourceEntry, { type: 'stdio' }> {
  const expand = (text: string) =>
    text.replace(/\$\{PLUGIN_(ROOT|DATA)\}/gu, (_match, scope) => (scope === 'ROOT' ? root : data));
  const bundled = input.command.startsWith('./');
  const command = bundled ? withinPluginDirectory(root, input.command) : input.command;
  if (bundled) {
    const stat = lstatSync(command, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1 || relative(command, realpathSync.native(command)))
      throw Error('plugin_mcp_path_invalid');
  }
  const launcher = runtime
    ? { type: 'stdio' as const, command: runtime.command, args: runtime.args }
    : resolveMcpLaunchEntry({ type: 'stdio', command }, environment);
  if (launcher.type !== 'stdio') throw Error('plugin_mcp_source_unavailable');
  const cwd = input.cwd;
  const cwdRoot = cwd?.startsWith(`\${PLUGIN_DATA}`) ? data : root;
  const env = Object.fromEntries(
    Object.entries(input.env).map(([name, value]) => [
      process.platform === 'win32' ? name.toUpperCase() : name,
      expand(value),
    ]),
  );
  if (Object.keys(env).length !== Object.keys(input.env).length)
    throw Error('plugin_mcp_environment_invalid');
  const entry = {
    ...launcher,
    cwd: cwd === undefined ? root : withinPluginDirectory(cwdRoot, expand(cwd)),
    args: [...(launcher.args ?? []), ...input.args.map(expand)],
    env: {
      ...env,
      ...runtime?.env,
      PLUGIN_ROOT: root,
      PLUGIN_DATA: data,
    },
  };
  validateMcpSourceEntry(entry, { literalStdio: true, sourceDocument: true });
  return entry;
}

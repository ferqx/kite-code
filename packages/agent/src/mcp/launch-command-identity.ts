import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { McpStdioPortError } from './stdio-error';

/** A stored canonical target narrows the admitted invocation, never replaces it. */
export function assertMcpLaunchCommandIdentity(command: string, commandTarget?: string): void {
  // Old configurations without the new field retain their original behavior.
  if (commandTarget === undefined) return;
  try {
    if (
      !isAbsolute(commandTarget) ||
      realpathSync.native(command) !== commandTarget ||
      !statSync(commandTarget).isFile() ||
      (process.platform === 'win32' && !/\.exe$/i.test(commandTarget))
    )
      throw Error('identity_changed');
  } catch {
    // Never fall back to the canonical program or to a re-resolved different target.
    throw new McpStdioPortError('mcp_source_conflict');
  }
}

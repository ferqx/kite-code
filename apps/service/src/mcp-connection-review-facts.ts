import { lstatSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { Json } from '@kite-ai/agent/extensions';
import type { McpTransportConfiguration } from '@kite-ai/agent/mcp';

/** Review context only, never a source grant or a claim that a process is network-isolated.
 * Arguments are not generic text. Expose only syntactic flag names and actual
 * local path metadata, never arbitrary values, environment, auth or URL paths.
 */
export function mcpConnectionReviewTransport(
  transport: McpTransportConfiguration,
): Record<string, Json> {
  if (transport.type === 'http') {
    const url = new URL(transport.url);
    return {
      kind: 'http',
      protocol: url.protocol,
      hostname: url.hostname,
      ...(url.port ? { port: url.port } : {}),
      urlPathQueryAndCredentialsOmitted: true,
    };
  }
  const safePath = (value: string) =>
    isAbsolute(value) &&
    value.length <= 1024 &&
    !/^[\\/]{2}/.test(value) &&
    !/[?=#]/.test(value) &&
    [...value].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127);
  const pathKind = (value: string) => {
    if (!safePath(value)) return;
    try {
      const stat = lstatSync(value);
      if (stat.isSocket()) return 'socket' as const;
      if (stat.isFile()) return 'file' as const;
      if (stat.isDirectory()) return 'directory' as const;
    } catch {
      /* Unknown paths are not disclosed or treated as proof. */
    }
    return undefined;
  };
  const sensitive =
    /(?:pass(?:word)?|secret|token|(?:^|[-_])key(?:[-_]|$)|api[-_]?key|credential|cookie|header|authorization|auth|bearer|identity|private[-_]?key)/i;
  let redactNext = false;
  const args = (transport.args ?? []).slice(0, 64).map((value, index): Json => {
    const flag = /^--?[a-zA-Z][a-zA-Z0-9-]{0,40}$/.test(value);
    if (redactNext) {
      redactNext = false;
      return { index, kind: 'redacted' as const };
    }
    if (flag) {
      redactNext = sensitive.test(value);
      return { index, kind: 'flag' as const, name: value };
    }
    const kind = pathKind(value);
    return kind
      ? {
          index,
          kind,
          ...(kind === 'socket' || (index === 0 && kind === 'file') ? { path: value } : {}),
        }
      : { index, kind: 'redacted' as const };
  });
  return {
    kind: 'stdio',
    ...(safePath(transport.command) ? { invocationPath: transport.command } : {}),
    ...(transport.commandTarget && safePath(transport.commandTarget)
      ? { verifiedTarget: transport.commandTarget }
      : {}),
    ...(transport.cwd && safePath(transport.cwd) ? { cwd: transport.cwd } : {}),
    arguments: args,
    argumentCount: transport.args?.length ?? 0,
    arbitraryValuesAndEnvironmentOmitted: true,
    executionScope: 'local_process_network_access_not_established',
    networkAccess: 'unknown',
  };
}

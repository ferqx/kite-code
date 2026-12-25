import { gitVerbOffset } from '../permissions/git-read';
import type { ShellAccess } from '../shell-access';

// Shared grammar only. DNS and destination checks remain with the broker.
export function managedTarget(command: string) {
  const match = /^kite get (https?:\/\/[a-zA-Z0-9.:-]+(?:\/[\w./-]*)?)$/u.exec(command);
  if (!match || match[0] !== command || command.length > 2048)
    throw Error('network_target_invalid');
  const url = new URL(match[1]!);
  const local = url.protocol === 'http:';
  if (local) {
    if (
      !/^http:\/\/(?:127\.0\.0\.1|localhost):[0-9]+(?:\/|$)/u.test(match[1]!) ||
      Number(url.port) < 1024
    )
      throw Error('network_target_invalid');
  } else if (url.protocol !== 'https:' || url.port || !url.hostname.includes('.'))
    throw Error('network_target_invalid');
  return { local, host: url.hostname, port: local ? Number(url.port) : 443, path: url.pathname };
}

export function managedNetwork(urls: readonly string[]): ShellAccess | undefined {
  if (!urls.length) return;
  try {
    const targets = urls.map((url) => managedTarget('kite get ' + url));
    if (targets.every((target) => !target.local)) return { network: 'public' };
    if (targets.length === 1 && targets[0]!.local) return { network: 'localhost' };
  } catch {
    // Invalid managed targets never fall back to a broader grant.
  }
  return undefined;
}

type Analysis = {
  plainCommands: readonly (readonly string[])[] | null;
  networkOperands?: readonly (readonly string[])[];
  hazards?: readonly { reason: string }[];
  powerShell?: { network: boolean; operandCommands?: readonly (readonly string[])[] | null };
};

// Only parsed executable positions count. Descriptions, quoted script bodies
// and arbitrary URL-looking arguments are not evidence of a connection.
export function processNetwork(analysis: Analysis) {
  const commands =
    analysis.networkOperands ?? analysis.plainCommands ?? analysis.powerShell?.operandCommands;
  let network: 'localhost' | 'internet' | undefined;
  for (const [program, ...args] of commands ?? []) {
    const name = program
      ?.split(/[\\/]/)
      .pop()
      ?.toLowerCase()
      .replace(/\.exe$/, '');
    if (!name || args.includes('--help') || args.includes('--version')) continue;
    if (['curl', 'wget', 'invoke-webrequest', 'invoke-restmethod'].includes(name)) {
      const urls = args.filter((arg) => /^https?:\/\//i.test(arg));
      if (!urls.length && !analysis.powerShell?.network) continue;
      if (
        urls.length &&
        urls.every((url) =>
          /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(url),
        )
      ) {
        network = 'localhost';
        continue;
      }
      return 'internet';
    }
    if (name === 'git') {
      const index = gitVerbOffset(args);
      const remote = args[index + 1];
      if (remote && /^(?:file:|\.{0,2}\/)/i.test(remote)) continue;
      if (['clone', 'fetch', 'pull', 'push', 'ls-remote'].includes(args[index] ?? ''))
        return 'internet';
    }
    if (
      ['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'cargo'].includes(name) &&
      ['install', 'ci', 'add', 'fetch', 'publish', 'update', 'download'].includes(args[0] ?? '') &&
      !args.includes('--offline') &&
      !args.includes('--no-index')
    )
      return 'internet';
    if (['ssh', 'scp', 'sftp'].includes(name)) return 'internet';
  }
  if (network) return network;
  return analysis.powerShell?.network ||
    analysis.hazards?.some((action) => action.reason === 'remote_change')
    ? 'internet'
    : undefined;
}

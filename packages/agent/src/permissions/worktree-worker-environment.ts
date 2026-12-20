import { dirname, join } from 'node:path';
import type { ShellConfigurationOptions } from './shell';

export function workerEnvironment(options: ShellConfigurationOptions, git: string, bun: string) {
  const result: Record<string, string> = {};
  const allowed = new Set(
    options.platform === 'win32'
      ? [
          'SYSTEMROOT',
          'WINDIR',
          'COMSPEC',
          'USERPROFILE',
          'LOCALAPPDATA',
          'HOMEDRIVE',
          'HOMEPATH',
          'HOME',
          'TEMP',
          'TMP',
        ]
      : ['HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ'],
  );
  for (const [key, value] of Object.entries(options.env).sort(([a], [b]) => a.localeCompare(b)))
    if (allowed.has(options.platform === 'win32' ? key.toUpperCase() : key)) result[key] = value;
  result.PATH =
    options.platform === 'win32'
      ? [
          dirname(git),
          dirname(bun),
          dirname(options.shellExecutable),
          join(result.SystemRoot ?? result.SYSTEMROOT ?? 'C:\\Windows', 'System32'),
        ].join(';')
      : '/usr/bin:/bin:/usr/sbin:/sbin';
  return Object.freeze(result);
}

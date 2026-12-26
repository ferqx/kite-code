import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import type { HostDenial } from './diagnosis';

const run = promisify(execFile);

// A program can print an arbitrary diagnosis. Read only kernel records with
// this attempt's sandbox label, including descendants. Keep paths out of review.
export function seatbeltEvents(rows: string, tag: string): HostDenial[] {
  const signals = new Set<HostDenial>();
  for (const line of rows.split('\n')) {
    if (!line) continue;
    let event: { processID?: unknown; subsystem?: unknown; eventMessage?: unknown } | null;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const message = event?.eventMessage;
    if (
      event?.processID !== 0 ||
      event?.subsystem !== 'com.apple.sandbox.reporting' ||
      typeof message !== 'string' ||
      !message.endsWith('\n' + tag)
    )
      continue;
    const operation = /^Sandbox: .*?\(\d+\) deny\(\d+\) ([\w-]+) (.*)/u.exec(message);
    if (!operation) continue;
    const [, kind, target] = operation;
    if (kind === 'file-issue-extension') signals.add('sandbox_extension');
    if (kind === 'mach-lookup' && target?.startsWith('com.apple.')) signals.add('system_service');
    if (
      kind === 'process-exec' ||
      kind === 'file-map-executable' ||
      ((kind === 'file-read-metadata' || kind === 'file-read-data') &&
        target?.includes('.app/Contents/MacOS/'))
    )
      signals.add('application_runtime');
  }
  return [...signals];
}

export async function readSeatbeltEvents(root: string) {
  const tag = basename(root);
  if (process.platform !== 'darwin' || !/^kite-host-job-[a-f0-9]{20}-[A-Za-z0-9]{6}$/.test(tag))
    return [];
  try {
    const { stdout } = await run(
      '/usr/bin/log',
      [
        'show',
        '--style',
        'ndjson',
        '--last',
        '2m',
        '--predicate',
        `processID == 0 AND subsystem == "com.apple.sandbox.reporting" AND eventMessage ENDSWITH "${tag}"`,
      ],
      { timeout: 2500, maxBuffer: 512 * 1024, env: { PATH: '/usr/bin:/bin' } },
    );
    return seatbeltEvents(stdout, tag);
  } catch {
    // Log privacy, retention and availability differ across installations.
    return [];
  }
}

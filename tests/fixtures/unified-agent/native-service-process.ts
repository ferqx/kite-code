import { execFileSync } from 'node:child_process';

/** Observe the fixture-owned Main's Service by its verified executable and entrypoint. */
export function nativeServicePids(parentPid: number, runtime: string, entry: string): number[] {
  const output = execFileSync('/bin/ps', ['-wwaxo', 'pid=,ppid=,args='], { encoding: 'utf8' });
  return output.split('\n').flatMap((line) => {
    const row = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (!row || Number(row[2]) !== parentPid) return [];
    const command = row[3]!;
    if (!command.startsWith(`${runtime} `) || !` ${command} `.includes(` ${entry} `)) return [];
    return [Number(row[1])];
  });
}

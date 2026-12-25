// Standalone prerequisite for hosted Windows tests. No project build needed.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';

for (const [image, ...args] of [
  [process.execPath, '-e', 'console.log("owned-pipe")'],
  [
    join(process.env.ProgramFiles!, 'Git', 'usr', 'bin', 'bash.exe'),
    '--noprofile',
    '--norc',
    '-c',
    'set -eo pipefail; test -s /etc/profile; /usr/bin/printf OWNED-PIPE | /usr/bin/tr A-Z a-z',
  ],
]) {
  const result = Bun.spawnSync([image!, ...args], { stdout: 'pipe', stderr: 'pipe' });
  const actual = result.stdout.toString().trim();
  console.log(image, result.exitCode, actual, result.stderr.toString());
  assert.equal(result.exitCode, 0);
  assert.equal(actual, 'owned-pipe');
}

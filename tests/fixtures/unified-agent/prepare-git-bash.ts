import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { msysCompatibilityImage } from '../../../packages/agent/src/jobs/windows-msys-image';

// Use only the runner's Git installation. Nothing is written to that installation.
const bin = resolve(dirname(realpathSync(Bun.which('git')!)), '../usr/bin');
const fixture = join(process.env.RUNNER_TEMP!, 'kite-test-bash');
const output = join(fixture, 'usr/bin');
mkdirSync(output, { recursive: true });
const files = [];
for (const name of [...readdirSync(bin).filter((n) => /\.(dll|exe)$/i.test(n)), 'ktipc.dll']) {
  const original = readFileSync(
    name === 'ktipc.dll' ? 'native/windows-msys-compat/target/release/ktipc.dll' : join(bin, name),
  );
  const bytes = name === 'msys-2.0.dll' ? msysCompatibilityImage(original) : original;
  writeFileSync(join(output, name), bytes, { flag: 'wx' });
  files.push({ name: 'usr/bin/' + name, sha256: createHash('sha256').update(bytes).digest('hex') });
}
writeFileSync(join(fixture, 'manifest.json'), JSON.stringify({ files }));

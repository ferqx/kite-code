import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installRustup, prepareFilesCargo } from '../../../scripts/prepare-files-cargo';

test('rejects a failed rustup download before installation', async () => {
  await expect(
    installRustup('aarch64-apple-darwin', {}, async () => new Response(null, { status: 503 })),
  ).rejects.toThrow('HTTP 503');
});

test('rejects unexpected rustup bytes before execution', async () => {
  await expect(
    installRustup('aarch64-apple-darwin', {}, async () => new Response('invalid')),
  ).rejects.toThrow('SHA-256 mismatch');
});

test.skipIf(process.platform === 'win32')(
  'finds rustup outside PATH and installs missing pinned Rust only once',
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'kite-cargo-test-'));
    try {
      mkdirSync(join(home, 'bin'));
      const rustup = join(home, 'bin', 'rustup');
      writeFileSync(
        rustup,
        `#!/bin/sh
if [ "$1" = run ]; then test -f "$CARGO_HOME/log"; exit $?; fi
echo "$@" >> "$CARGO_HOME/log"
`,
        { mode: 0o700 },
      );
      writeFileSync(join(home, 'rust-toolchain.toml'), '[toolchain]\nchannel = "1.97.1"');
      const env = { PATH: home, CARGO_HOME: home };
      for (let i = 0; i < 2; i++) {
        expect(await prepareFilesCargo('aarch64-apple-darwin', home, env)).toEqual([
          rustup,
          'run',
          '1.97.1',
          'cargo',
        ]);
      }
      expect(readFileSync(join(home, 'log'), 'utf8')).toBe(
        'toolchain install 1.97.1 --profile minimal --component rustfmt --no-self-update\n',
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

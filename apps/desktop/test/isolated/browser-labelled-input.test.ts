import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('real Chromium labelled input activation uses its exact visible target', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-labelled-input-'));
  try {
    const bundle = await Bun.build({
      entrypoints: [resolve(import.meta.dir, '../browser-labelled-input.fixture.ts')],
      target: 'node',
      format: 'esm',
      outdir: root,
      naming: 'driver.mjs',
      external: ['playwright'],
    });
    expect(bundle.success).toBe(true);
    const child = Bun.spawn(
      [
        Bun.which('node')!,
        join(root, 'driver.mjs'),
        resolve(import.meta.dir, '../../package.json'),
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const timeout = setTimeout(() => child.kill(), 40_000);
    try {
      const [error, exit] = await Promise.all([new Response(child.stderr).text(), child.exited]);
      if (exit !== 0) throw Error(error);
      expect(exit).toBe(0);
    } finally {
      clearTimeout(timeout);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 50000);

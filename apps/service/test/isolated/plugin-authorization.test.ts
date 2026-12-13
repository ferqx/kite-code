import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { managedPluginCertificate } from './mcp-source-configuration.fixture';

test('a bundled plugin starts isolated OAuth in a trusted workspace before any connection approval', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-plugin-auth-')));
  try {
    managedPluginCertificate(root);
    // Keep the temporary bundled release table entirely outside the test process.
    const processFixture = Bun.spawn(
      [process.execPath, join(import.meta.dir, 'plugin-authorization.fixture.ts'), root],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const [code, out, err] = await Promise.all([
      processFixture.exited,
      new Response(processFixture.stdout).text(),
      new Response(processFixture.stderr).text(),
    ]);
    if (code !== 0) throw Error(out + err);
    expect(out).toContain('verified browser grant');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

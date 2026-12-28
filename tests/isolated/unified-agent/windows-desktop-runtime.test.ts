import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  buildDesktopWorkspace,
  desktopUndiciLinkProbe,
  verifyDesktopUndici,
  writeDesktopImports,
  writeDesktopUndiciShim,
} from '../../../scripts/release/desktop-runtime';

test('the desktop compiler resolves imports and shared requires within the portable artifact', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-desktop-link-'));
  const source = join(root, 'source');
  const code = join(root, 'code');
  const service = join(code, '@kite-ai/service');
  const agent = join(code, '@kite-ai/agent/artifact-access.js');
  const entry = join(service, 'nested/main.js');
  const modules = new Map([
    ['@kite-ai/agent/artifact-access', './@kite-ai/agent/artifact-access.js'],
  ]);
  try {
    mkdirSync(dirname(agent), { recursive: true });
    mkdirSync(join(source, 'nested'), { recursive: true });
    writeFileSync(agent, 'export const proof = {};\n');
    writeFileSync(
      join(source, 'shared.ts'),
      'export const required = require("@kite-ai/agent/artifact-access");\n',
    );
    writeFileSync(
      join(source, 'nested/main.ts'),
      `import { required } from "../shared";
const imported = await import("@kite-ai/agent/artifact-access");
console.log(required.proof === imported.proof);`,
    );
    await buildDesktopWorkspace(
      source,
      [
        './nested/main.ts',
        './shared.ts',
        '--target=bun',
        '--packages=bundle',
        '--splitting',
        '--external=@kite-ai/agent',
        '--root=.',
        `--outdir=${service}`,
      ],
      modules,
    );
    writeDesktopImports(code, [service], modules);
    const result = spawnSync(process.execPath, ['--no-env-file', '--no-install', entry], {
      cwd: root,
      env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', BUN_OPTIONS: '' },
      encoding: 'utf8',
      timeout: 5000,
    });
    expect({ status: result.status, stderr: result.stderr, stdout: result.stdout.trim() }).toEqual({
      status: 0,
      stderr: '',
      stdout: 'true',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Node links the generated desktop undici shim and rejects a missing WebSocket', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-desktop-undici-link-'));
  const vendor = join(root, 'code/vendor');
  const shim = join(vendor, 'undici.mjs');
  try {
    mkdirSync(vendor, { recursive: true });
    const require = createRequire(new URL('../../../apps/service/package.json', import.meta.url));
    const built = await Bun.build({
      entrypoints: [join(dirname(require.resolve('undici/package.json')), 'index.js')],
      outdir: vendor,
      naming: 'undici.cjs',
      target: 'node',
      format: 'cjs',
      minify: true,
    });
    expect(built.success).toBe(true);
    const link = () =>
      spawnSync('node', ['--input-type=module', '-e', desktopUndiciLinkProbe], {
        cwd: join(root, 'code'),
        env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' },
        encoding: 'utf8',
        timeout: 5000,
      });

    writeDesktopUndiciShim(vendor);
    const code = join(root, 'code');
    writeDesktopImports(code, [], new Map([['undici', './vendor/undici.mjs']]));
    verifyDesktopUndici(root);
    const manifest = join(code, 'package.json');
    const valid = readFileSync(manifest, 'utf8');
    writeFileSync(manifest, valid.replace('undici.mjs', 'other.mjs'));
    expect(() => verifyDesktopUndici(root)).toThrow('desktop_undici_module_invalid');
    expect(link().status).toBe(1);
    writeFileSync(manifest, valid);
    expect(link().status).toBe(0);

    const source = readFileSync(shim, 'utf8');
    writeFileSync(shim, source.replace(', WebSocket', ''));
    expect(() => verifyDesktopUndici(root)).toThrow('desktop_undici_module_invalid');
    const missing = link();
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("does not provide an export named 'WebSocket'");

    writeFileSync(shim, source.replace('} = undici;', '} = { ...undici, WebSocket: undefined };'));
    const undefinedExport = link();
    expect(undefinedExport.status).toBe(1);
    expect(undefinedExport.stderr).toContain('desktop_undici_export_not_constructor');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

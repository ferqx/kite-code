import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registryLocalStartupFailure } from '../../../src/mcp/errors';

test.each([
  'verified',
  'wrong_origin',
  'wrong_bin',
  'dependency_failed',
  'application_failed',
])('Registry npm launch uses separate app environment and verified tree (%s)', async (mode) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-local-npm-fixture-')));
  try {
    const stagingRoot = join(root, 'stage');
    const cache = join(root, 'cache');
    for (const path of [stagingRoot, cache]) mkdirSync(path);
    const npmCli = join(root, 'npm-cli.js');
    writeFileSync(
      npmCli,
      `
        const assert = require('node:assert/strict');
        const fs = require('node:fs');
        const path = require('node:path');
        const args = process.argv.slice(2);
        assert.equal(process.env.FIXTURE_SECRET, undefined);
        assert.equal(process.env.FIXTURE_OPTION, undefined);
        assert.equal(process.env.UNRELATED_FIXTURE_VALUE, undefined);
        assert.equal(process.env.PLUGIN_DATA, undefined);
        assert.ok(args.includes('--prefix=' + process.cwd()));
        for (const flag of ['--ignore-scripts', '--no-bin-links', '--allow-git=none', '--allow-remote=none', '--allow-file=none', '--allow-directory=none']) assert.ok(args.includes(flag));
        const mode = ${JSON.stringify(mode)};
        if (args[0] === 'install') {
          assert.ok(args.includes('--package-lock-only'));
          if (mode === 'dependency_failed') process.exit(6);
          const host = mode === 'wrong_origin' ? 'outside.fixture.invalid' : 'npm.fixture.invalid';
          fs.writeFileSync('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: {
            '': { dependencies: { 'kite-fixture': '1.2.3' } },
            'node_modules/kite-fixture': { version: '1.2.3', resolved: 'https://' + host + '/kite-fixture.tgz', integrity: 'sha512-' + Buffer.alloc(64).toString('base64') }
          }}));
        } else {
          assert.equal(args[0], 'ci');
          assert.notEqual(mode, 'wrong_origin');
          const packageRoot = path.join('node_modules', 'kite-fixture');
          fs.mkdirSync(packageRoot, { recursive: true });
          fs.writeFileSync(path.join(packageRoot, 'package.json'), JSON.stringify({ name: 'kite-fixture', version: '1.2.3', bin: { 'kite-fixture': mode === 'wrong_bin' ? '../outside.cjs' : './app.cjs' } }));
          fs.writeFileSync(path.join(packageRoot, 'app.cjs'),
            "const assert = require('node:assert/strict'); assert.deepEqual(process.argv.slice(2), ['--scope=reviewed', 'two words']); assert.equal(process.env.FIXTURE_SECRET, 'synthetic-only'); assert.equal(process.env.FIXTURE_OPTION, 'reviewed'); assert.equal(process.env.UNRELATED_FIXTURE_VALUE, undefined); process.stdout.write('fixture-app-ready');" +
            (mode === 'application_failed' ? "process.exitCode = ${registryLocalStartupFailure.dependencies.exit};" : ''));
        }
      `,
    );
    const runtime = await Bun.build({
      entrypoints: [join(import.meta.dir, '../../../src/mcp/registry-local-launcher.ts')],
      naming: 'registry-local-launcher.js',
      outdir: root,
      target: 'node',
    });
    expect(runtime.success).toBe(true);
    const result = Bun.spawnSync({
      cmd: [
        process.execPath,
        join(root, 'registry-local-launcher.js'),
        JSON.stringify({
          kind: 'npm',
          name: 'kite-fixture',
          version: '1.2.3',
          stagingRoot,
          cache,
          index: 'https://npm.fixture.invalid/',
          environmentNames: ['FIXTURE_SECRET', 'FIXTURE_OPTION'],
          npmCli,
        }),
        '--scope=reviewed',
        'two words',
      ],
      cwd: root,
      env: {
        ...(process.env.SystemRoot ? { SYSTEMROOT: process.env.SystemRoot } : {}),
        FIXTURE_SECRET: 'synthetic-only',
        FIXTURE_OPTION: 'reviewed',
        UNRELATED_FIXTURE_VALUE: 'not-authorized',
        PLUGIN_DATA: root,
      },
    });
    const launched = mode === 'verified' || mode === 'application_failed';
    expect(result.exitCode).toBe(
      {
        verified: 0,
        wrong_origin: registryLocalStartupFailure.entry.exit,
        wrong_bin: registryLocalStartupFailure.entry.exit,
        dependency_failed: registryLocalStartupFailure.dependencies.exit,
        application_failed: 1,
      }[mode],
    );
    expect(result.stdout.toString()).toBe(launched ? 'fixture-app-ready' : '');
    expect(result.stderr.toString()).toBe('');
    expect(readdirSync(stagingRoot)).toHaveLength(launched ? 1 : 0);
  } finally {
    if (realpathSync.native(root) === root) rmSync(root, { recursive: true, force: true });
  }
}, 15000);

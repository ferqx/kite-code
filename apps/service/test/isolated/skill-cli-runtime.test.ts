import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createBuiltinSkillSources } from '@kite-ai/agent/skills';
import { buildSkillCli, desktopBin } from '../../scripts/build-skill-cli';
import { skillCliRuntime } from '../../src/skill-cli-runtime';

test('only matching skill CLI assets beside this service generation enter the shell', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'kite installer ')));
  const entry = join(base, 'service.js');
  const root = join(base, 'skill-cli');
  const launcher = join(
    root,
    process.platform === 'win32' ? 'kite-skill-cli.exe' : 'kite-skill-cli',
  );
  const configuration = join(base, 'custom profile', 'kite-code.jsonc');
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  try {
    expect(skillCliRuntime(entry, configuration)).toBeUndefined();
    mkdirSync(root);
    writeFileSync(launcher, 'launcher');
    writeFileSync(join(root, 'main.mjs'), 'program');
    writeFileSync(
      join(root, 'manifest.json'),
      JSON.stringify({ launcher: hash('launcher'), script: hash('program') }),
    );
    expect(skillCliRuntime(join(base, 'main.ts'), configuration)).toBeUndefined();
    expect(skillCliRuntime(entry, configuration)).toEqual({
      root,
      installer: {
        launcher,
        runtime: process.execPath,
        configuration,
      },
    });
    writeFileSync(join(root, 'main.mjs'), 'other');
    expect(() => skillCliRuntime(entry, configuration)).toThrow('skill_cli_asset_changed');
    writeFileSync(join(root, 'main.mjs'), 'program');
    writeFileSync(launcher, 'other');
    expect(() => skillCliRuntime(entry, configuration)).toThrow('skill_cli_asset_changed');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== 'win32')(
  'packaged Windows publisher rejects a replacement after inspection and never overwrites a destination',
  async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'kite owned move ')));
    try {
      await buildSkillCli(base);
      const exe = join(base, 'skill-cli', 'kite-skill-cli.exe');
      const config = join(base, "profile's O’Brien ‘‚‛ data", 'kite-code.jsonc');
      mkdirSync(dirname(config));
      writeFileSync(config, '{}');
      const resource = skillCliRuntime(join(base, 'service.js'), config)!.installer;
      const { source } = createBuiltinSkillSources(resource).find(
        (item) => item.id === 'kite.skill-installer',
      )!;
      const [summary] = (await source.list()).entries;
      expect(JSON.stringify(summary)).not.toContain(base);
      const loaded = await source.load({ id: summary!.id });
      expect(loaded.body).toContain(exe);
      expect(loaded.body).toContain("profile''s O’’Brien ‘‘‚‚‛‛ data");
      expect(skillCliRuntime(join(base, 'service.js'))!.installer).not.toHaveProperty(
        'configuration',
      );
      const prefix = loaded.body.split('PowerShell:\n').at(-1)!;
      const result = Bun.spawnSync(
        ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', prefix + ' list'],
        { cwd: base },
      );
      expect(result.stderr.toString()).toBe('');
      expect(JSON.parse(result.stdout.toString())).toMatchObject({ status: 'listed', items: [] });
      await source.dispose();
      const src = join(base, '原技能'),
        dest = join(base, 'previous');
      mkdirSync(src);
      const id = statSync(src, { bigint: true });
      const move = () =>
        Bun.spawnSync([exe, '--move-owned-directory', src, dest, String(id.dev), String(id.ino)])
          .exitCode;
      const original = join(base, 'original');
      renameSync(src, original);
      mkdirSync(src);
      const replacement = statSync(src, { bigint: true });
      expect(move()).not.toBe(0);
      expect(statSync(src, { bigint: true }).ino).toBe(replacement.ino);
      expect(existsSync(dest)).toBeFalse();
      renameSync(src, dest);
      renameSync(original, src);
      expect(move()).not.toBe(0);
      expect(statSync(dest, { bigint: true }).ino).toBe(replacement.ino);
      renameSync(dest, join(base, 'retained'));
      expect(move()).toBe(0);
      expect(statSync(dest, { bigint: true }).ino).toBe(id.ino);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  },
  30000,
);

test('packaged desktop CLI and platform helpers are checked before host discovery', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'kite desktop ')));
  try {
    await buildSkillCli(base);
    const entry = join(base, 'service.js');
    const executable = skillCliRuntime(entry)!.desktopCli!;
    expect(skillCliRuntime(entry)!.desktopCliDigest).toBe(
      createHash('sha256').update(readFileSync(executable)).digest('hex'),
    );
    if (process.platform === 'win32' && process.arch === 'x64') {
      const disclosure = join(dirname(executable), 'kite-disclosure.exe');
      expect(skillCliRuntime(entry)?.desktopDisclosureDigest).toBe(
        createHash('sha256').update(readFileSync(disclosure)).digest('hex'),
      );
      renameSync(disclosure, `${disclosure}.original`);
      expect(skillCliRuntime(entry)?.desktopDisclosureDigest).toBeUndefined();
      expect(skillCliRuntime(entry)?.desktopCli).toBe(executable);
      writeFileSync(disclosure, 'changed');
      expect(skillCliRuntime(entry)?.desktopDisclosureDigest).toBeUndefined();
      expect(skillCliRuntime(entry)?.desktopCli).toBe(executable);
    }
    const version = Bun.spawnSync([executable, '--version']);
    expect(version.exitCode).toBe(0);
    expect(version.stdout.toString().trim()).toBe('agent-desktop 1.4.1');
    renameSync(executable, `${executable}.original`);
    expect(skillCliRuntime(entry)?.desktopCli).toBeUndefined();
    writeFileSync(executable, 'changed', { mode: 0o755 });
    expect(skillCliRuntime(entry)?.desktopCli).toBeUndefined();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}, 30000);

test('desktop build accepts a hoisted dependency but rejects missing or stale installs', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-deps-'));
  try {
    const service = join(root, 'apps/service');
    mkdirSync(service, { recursive: true });
    writeFileSync(join(service, 'package.json'), '{"devDependencies":{"agent-desktop":"1.0.0"}}');
    expect(() => desktopBin(service)).toThrow('bun install --frozen-lockfile');
    const pkg = join(root, 'node_modules/agent-desktop');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), '{"name":"agent-desktop","version":"1.0.0"}');
    expect(desktopBin(service)).toBe(join(pkg, 'bin'));
    const local = join(service, 'node_modules/agent-desktop');
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, 'package.json'), '{"name":"agent-desktop","version":"0.9.0"}');
    expect(() => desktopBin(service)).toThrow('agent-desktop@1.0.0');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSkillCli } from '../../scripts/build-skill-cli';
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
      env: {
        KITE_SKILL_CLI: launcher,
        KITE_SKILL_NODE: process.execPath,
        KITE_SKILL_USER_ROOT: join(base, 'custom profile', 'skills'),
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

test('packaged desktop CLI and platform helpers are checked before Shell discovery', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'kite desktop ')));
  try {
    await buildSkillCli(base);
    const entry = join(base, 'service.js');
    const executable = skillCliRuntime(entry)!.env.KITE_AGENT_DESKTOP!;
    const version = Bun.spawnSync([executable, '--version']);
    expect(version.exitCode).toBe(0);
    expect(version.stdout.toString().trim()).toBe('agent-desktop 1.4.1');
    renameSync(executable, `${executable}.original`);
    expect(skillCliRuntime(entry)?.env.KITE_AGENT_DESKTOP).toBeUndefined();
    writeFileSync(executable, 'changed', { mode: 0o755 });
    expect(skillCliRuntime(entry)?.env.KITE_AGENT_DESKTOP).toBeUndefined();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}, 30000);

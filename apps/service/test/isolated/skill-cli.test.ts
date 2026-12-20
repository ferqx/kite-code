import { expect, test } from 'bun:test';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cli-skill-')));
  const userRoot = join(dir, '.kite-code', 'skills');
  const projectRoot = join(dir, '.agents', 'skills');
  const source = join(dir, 'inbox');
  function skill(name: string, text: string) {
    const path = join(source, name);
    mkdirSync(path, { recursive: true });
    writeFileSync(
      join(path, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Local checklist.\n---\n${text}`,
    );
    writeFileSync(join(path, 'data.bin'), Buffer.from([0, 255, 13, 10]));
    return path;
  }
  function run(...args: string[]) {
    const result = Bun.spawnSync(
      [
        process.execPath,
        join(
          import.meta.dir,
          '../../../../packages/agent/assets/skills/skill-installer/scripts/main.ts',
        ),
        ...args,
      ],
      {
        cwd: dir,
        env: { ...process.env, HOME: dir, USERPROFILE: dir },
      },
    );
    const output = JSON.parse(result.stdout.toString());
    expect(result.exitCode).toBe(
      ['failed', 'partial', 'selection-required'].includes(output.status) ? 1 : 0,
    );
    return output;
  }
  return {
    dir,
    userRoot,
    projectRoot,
    source,
    run,
    skill,
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('installer runs outside the workspace with only its declared dependencies', () => {
  const f = fixture();
  try {
    const scripts = join(f.dir, 'scripts');
    cpSync(
      join(import.meta.dir, '../../../../packages/agent/assets/skills/skill-installer/scripts'),
      scripts,
      {
        recursive: true,
        filter: (path) => !path.endsWith('node_modules'),
      },
    );
    const { dependencies } = JSON.parse(readFileSync(join(scripts, 'package.json'), 'utf8'));
    expect(Object.keys(dependencies).sort()).toEqual(['jsonc-parser', 'yaml']);
    for (const name of Object.keys(dependencies)) {
      const root = dirname(Bun.resolveSync(`${name}/package.json`, import.meta.dir));
      cpSync(root, join(scripts, 'node_modules', name), {
        recursive: true,
        filter: (path) => !path.endsWith('node_modules'),
      });
    }
    const result = Bun.spawnSync(
      [
        process.execPath,
        '--no-install',
        join(scripts, 'main.ts'),
        'install',
        f.skill('one', 'Independent'),
        '--scope',
        'project',
      ],
      { cwd: f.dir },
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString()).results[0]).toMatchObject({
      status: 'installed',
      verified: true,
    });
    expect(existsSync(join(f.projectRoot, 'one', 'SKILL.md'))).toBe(true);
  } finally {
    f.close();
  }
});

test('CLI requires an exact choice, binds inspected bytes and reports partial batch outcomes', () => {
  const f = fixture();
  try {
    const a = f.skill('one', 'First');
    f.skill('two', 'Second');
    const listing = f.run('install', f.source);
    expect(listing.status).toBe('selection-required');
    expect(existsSync(f.userRoot)).toBe(false);
    const inspected = f.run('inspect', a).items[0];
    f.skill('one', 'Changed');
    expect(f.run('install', a, '--digest', inspected.digest).reason).toBe('source_changed');
    expect(f.run('install', a, '--user-root', join(f.dir, 'override')).status).toBe('failed');
    expect(existsSync(join(f.dir, 'override'))).toBe(false);
    expect(f.run('install', a).results[0]).toMatchObject({
      runtimeChecked: false,
      description: 'Local checklist.',
      status: 'installed',
      verified: true,
      tracked: true,
    });
    f.skill('one', 'Third');
    const batch = f.run('install', f.source, '--all');
    expect(batch.status).toBe('partial');
    expect(batch.results.map((entry: { status: string }) => entry.status)).toEqual([
      'conflict',
      'installed',
    ]);
    expect(f.run('list').items).toHaveLength(2);
    expect(readFileSync(join(f.userRoot, 'one', 'SKILL.md'), 'utf8')).toEndWith('Changed');
    expect(existsSync(f.projectRoot)).toBe(false);
  } finally {
    f.close();
  }
}, 30000);

test('project update requires a clean baseline, keeps comments and recovers an intact backup', () => {
  const f = fixture();
  try {
    const args = ['--scope', 'project'];
    const path = f.skill('demo', 'v1');
    mkdirSync(join(f.dir, '.kite-code'), { recursive: true });
    const cfg = join(f.dir, '.kite-code', 'kite-code.jsonc');
    writeFileSync(cfg, '{ // preserve\n "skillSources":[] }');
    const destination = join(f.projectRoot, 'demo');
    const initial = f.run('install', path, ...args).results[0];
    expect(initial.verified).toBe(true);
    const config = readFileSync(cfg, 'utf8');
    expect(config).toContain('// preserve');
    expect(f.run('install', path, ...args).results[0].status).toBe('already-installed');
    f.skill('demo', 'v2');
    const updated = f.run('update', path, ...args).results[0];
    expect(updated.status).toBe('updated');
    expect(readFileSync(join(updated.backup, 'SKILL.md'), 'utf8')).toEndWith('v1');
    expect(f.run('verify', 'demo', ...args).digest).toBe(updated.digest);
    expect(f.run('verify', 'demo', ...args, '--digest', initial.digest).status).toBe('failed');
    writeFileSync(join(destination, 'data.bin'), 'private');
    expect(f.run('update', path, ...args).results[0].reason).toBe(
      'local_changes_or_unknown_origin',
    );
    expect(f.run('update', path, ...args, '--from', destination).results[0].reason).toBe(
      'independent_baseline_required',
    );
    expect(f.run('recover', updated.backup, ...args).status).toBe('failed');
    expect(readFileSync(join(destination, 'data.bin'), 'utf8')).toBe('private');
    renameSync(destination, join(f.dir, 'edited'));
    expect(f.run('recover', updated.backup, ...args).results[0].digest).toBe(initial.digest);
    expect(readFileSync(cfg, 'utf8')).toBe(config);
    expect(readdirSync(destination).sort()).toEqual(['SKILL.md', 'data.bin']);
    writeFileSync(join(updated.backup, 'data.bin'), 'tampered');
    expect(f.run('recover', updated.backup, ...args).results[0].reason).toBe('invalid_backup');
  } finally {
    f.close();
  }
}, 30000);

test('ambiguous registrations and a live document used as baseline cannot authorize updates', () => {
  const f = fixture();
  try {
    const args = ['--scope', 'project'];
    const src = f.skill('guide', 'v1');
    expect(f.run('install', src, ...args).status).toBe('ok');
    mkdirSync(join(f.dir, '.kite-code'), { recursive: true });
    const cfg = join(f.dir, '.kite-code', 'kite-code.jsonc');
    const entry = { id: 'guide', path: '.agents/skills/guide' };
    const dest = join(f.projectRoot, 'guide', 'SKILL.md');
    f.skill('guide', 'v2');
    expect(f.run('update', src, ...args, '--from', dest).results[0].reason).toBe(
      'independent_baseline_required',
    );
    for (const alias of [
      { id: 'alias', path: entry.path },
      { id: 'guide', path: 'other' },
    ]) {
      writeFileSync(cfg, JSON.stringify({ skillSources: [entry, alias] }));
      expect(f.run('verify', 'guide', ...args).reason).toBe('project_registration_conflict');
      expect(f.run('update', src, ...args).results[0].reason).toBe('project_registration_conflict');
      expect(readFileSync(dest, 'utf8')).toEndWith('v1');
    }
  } finally {
    f.close();
  }
}, 30000);

test('custom user config selects its sibling skills directory and never falls back on invalid input', () => {
  const f = fixture();
  try {
    const custom = join(f.dir, 'O’Brien');
    mkdirSync(custom);
    const config = join(custom, 'kite-code.jsonc');
    const path = f.skill('demo', 'Custom');
    expect(f.run('--user-config', config, 'install', path).status).toBe('failed');
    writeFileSync(config, '{}');
    expect(f.run('--user-config', config, 'install', path).results[0]).toMatchObject({
      verified: true,
      destination: join(custom, 'skills', 'demo'),
    });
    expect(existsSync(f.userRoot)).toBeFalse();
  } finally {
    f.close();
  }
}, 30000);

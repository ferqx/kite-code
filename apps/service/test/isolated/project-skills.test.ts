import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NamedConfiguration } from '@kite-ai/agent/config';
import { projectSkills } from '../../src/project-skills';

test('project discovery is read-only, respects explicit IDs and paths and skips unsafe entries', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-project-skills-')));
  try {
    const base = join(root, '.kite-code', 'skills');
    const user = join(root, 'home', '.kite-code', 'kite-code.jsonc');
    const project = join(root, '.kite-code', 'kite-code.jsonc');
    expect(projectSkills(root, user)).toEqual([]);
    for (const name of [
      'guide',
      'alias',
      'disabled',
      'pinned',
      'computer-use',
      '.system',
      'partial',
    ]) {
      mkdirSync(join(base, name), { recursive: true });
      if (name !== 'partial')
        writeFileSync(
          join(base, name, 'SKILL.md'),
          '---\nname: guide\ndescription: Test\n---\nBody',
        );
    }
    symlinkSync(
      join(base, 'guide'),
      join(base, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const configured: NamedConfiguration[] = [
      { id: 'alias', path: 'elsewhere' },
      { id: 'off', path: '.kite-code/skills/disabled/SKILL.md', enabled: false },
      { id: 'locked', path: '.kite-code/skills/pinned', digest: 'a'.repeat(64) },
    ];
    expect(projectSkills(root, user, configured)).toEqual([
      ...configured,
      { id: 'guide', path: '.kite-code/skills/guide' },
    ]);
    expect(projectSkills(root, project)).toEqual([]);
    expect(existsSync(project)).toBeFalse();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

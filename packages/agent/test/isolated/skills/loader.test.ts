import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSkillSource } from '../../../src/skills';
import { createBuiltinMarkdownSkill } from '../../../src/skills/builtin-markdown';

test('packaged and external skills share discovery, preview, access and resource semantics', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'kite-skill-loader-'));
  const root = join(temp, 'example');
  mkdirSync(root);
  const body =
    '---\nname: example\ndescription: Test\nrequired-capabilities: [example.read]\n---\n[资料](notes.md)';
  const text = '内容';
  const path = 'notes.md';
  const external = createSkillSource({ trustedRoots: [root], locations: [root] });
  const { source: builtin } = createBuiltinMarkdownSkill(
    'example',
    '',
    body,
    ['example.read'],
    'example',
    { [path]: text },
  );
  try {
    writeFileSync(join(root, 'SKILL.md'), body);
    writeFileSync(join(root, path), text);
    for (const source of [external, builtin]) {
      await expect(source.load({ id: 'unknown' })).rejects.toThrow('skill_not_discovered');
      const entry = (await source.list()).entries[0]!;
      const { id, version } = entry;
      entry.requiredCapabilities.length = 0;
      entry.version = 'mutated';
      const input = { id, version };
      const maxTextBytes = Buffer.byteLength(body);
      // An unversioned preview must not silently use the last discovered document.
      await expect(
        source.readDocument({ id, version: undefined as unknown as string, maxTextBytes }),
      ).rejects.toThrow('skill_version_changed');
      expect(await source.readDocument({ ...input, maxTextBytes })).toMatchObject({
        body,
        version,
        requiredCapabilities: ['example.read'],
      });
      await expect(
        source.readDocument({ ...input, maxTextBytes: maxTextBytes - 1 }),
      ).rejects.toThrow('skill_text_limit');
      await expect(source.load({ ...input, version: 'old' })).rejects.toThrow(
        'skill_version_changed',
      );
      await expect(source.load(input)).rejects.toThrow('skill_capability_missing');
      const request = { skillId: id, version, path };
      await expect(source.readResource(request)).rejects.toThrow('skill_capability_missing');
      const availableCapabilities = ['example.read'];
      const loaded = await source.load({ ...input, availableCapabilities });
      const resource = await source.readResource({ ...request, availableCapabilities });
      expect(loaded.resources).toEqual(source === external ? [] : [{ id: resource.id, path }]);
      expect(resource.body).toBe(text);
      await expect(
        source.readResource({ ...request, availableCapabilities, path: 'other.md' }),
      ).rejects.toThrow(source === external ? 'ENOENT' : 'skill_resource_not_declared');
    }
  } finally {
    await Promise.all([external.dispose(), builtin.dispose()]);
    rmSync(temp, { recursive: true, force: true });
  }
});

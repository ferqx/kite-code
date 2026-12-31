import { expect, test } from 'bun:test';
import { createBuiltinSkillSource } from '../../../src/skills/builtin-source';
import { createBuiltinSkillSources } from '../../../src/skills/registry';

test('builtins defer reads until discovery, version, capability and resource checks pass', async () => {
  const reads: string[] = [];
  const { source } = createBuiltinSkillSource({
    id: 'example',
    name: 'example',
    version: 'current',
    description: 'example',
    requiredCapabilities: ['example.read'],
    readDocument: async () => {
      reads.push('document');
      return '字';
    },
    resources: [
      {
        path: 'reference',
        version: 'revision',
        read: () => {
          reads.push('reference');
          return 'content';
        },
      },
    ],
  });
  const request = { id: 'builtin:example', version: 'current' };
  const resource = { skillId: request.id, version: request.version, path: 'reference' };
  await expect(source.load(request)).rejects.toThrow('skill_not_discovered');
  await source.list();
  await expect(source.load({ ...request, version: 'old' })).rejects.toThrow(
    'skill_version_changed',
  );
  await expect(source.load(request)).rejects.toThrow('skill_capability_missing');
  await expect(source.readResource({ ...resource, path: 'unknown' })).rejects.toThrow(
    'skill_capability_missing',
  );
  const availableCapabilities = ['example.read'];
  await expect(
    source.readResource({ ...resource, availableCapabilities, path: 'unknown' }),
  ).rejects.toThrow('skill_resource_not_declared');
  expect(reads).toEqual([]);
  await expect(source.readDocument({ ...request, maxTextBytes: 2 })).rejects.toThrow(
    'skill_text_limit',
  );
  const loaded = await source.load({ ...request, availableCapabilities });
  expect(reads).toEqual(['document', 'document']);
  const result = await source.readResource({ ...resource, availableCapabilities });
  expect(result).toEqual({ id: loaded.resources[0]!.id, version: 'revision', body: 'content' });
  await source.dispose();
  await expect(source.readResource({ ...resource, availableCapabilities })).rejects.toThrow(
    'knowledge_source_closed',
  );
  expect(reads).toEqual(['document', 'document', 'reference']);
});

test('all builtin providers preserve source identity, resource hashes and independent lifetimes', async () => {
  const hash = (text: string) => Bun.SHA256.hash(text, 'hex');
  for (const { id, source } of createBuiltinSkillSources()) {
    const summary = (await source.list()).entries[0]!;
    expect(summary.id).toBe(`builtin:${id}`);
    const input = {
      id: summary.id,
      version: summary.version,
      availableCapabilities: summary.requiredCapabilities,
    };
    const loaded = await source.load(input);
    expect(
      (await source.readDocument({ ...input, maxTextBytes: Buffer.byteLength(loaded.body) })).body,
    ).toBe(loaded.body);
    for (const resource of loaded.resources) {
      expect(resource.id).toBe(hash(`${summary.id}:${summary.version}:${resource.path}`));
      const read = await source.readResource({
        ...input,
        skillId: summary.id,
        path: resource.path,
      });
      expect(read.id).toBe(resource.id);
      expect(read.version).toBe(hash(read.body));
    }
    await source.dispose();
    await expect(source.list()).rejects.toThrow('knowledge_source_closed');
  }
});

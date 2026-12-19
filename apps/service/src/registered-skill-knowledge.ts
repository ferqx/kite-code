import { createHash } from 'node:crypto';
import { type BigIntStats, constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createSkillSource, type SkillBody, SkillError } from '@kite-ai/agent/skills';
import { installedUserSkillDocument } from './installed-user-skills';
import { installedSkillIdPrefix, isSkillMarketplaceSelection } from './skill-marketplace-contract';
import { documentBytes } from './skill-snapshot-limits';

/**
 * Read once inline after registration, with the ordinary Skill knowledge loader's
 * content, capability and resource-path semantics. This is never a mutation or an
 * execution grant. A failure here says nothing about the completed installation.
 */
export async function loadRegisteredSkillKnowledge(input: {
  userSkillRoot: string;
  name: string;
  approvedDocumentSha256: string;
  availableCapabilities?: readonly string[];
  signal?: AbortSignal;
}): Promise<SkillBody & { installedId: string }> {
  const { userSkillRoot, name, approvedDocumentSha256, signal } = input;
  const availableCapabilities = [...(input.availableCapabilities ?? [])];
  if (
    !isAbsolute(userSkillRoot) ||
    !isSkillMarketplaceSelection({ source: 'local/custom', skillId: name }) ||
    !/^[a-f0-9]{64}$/u.test(approvedDocumentSha256)
  )
    throw new SkillError('invalid_skill_configuration');
  signal?.throwIfAborted();
  const installedId = installedSkillIdPrefix + name;
  const installed = { id: installedId, path: join(userSkillRoot, name), root: userSkillRoot };
  const document = await installedUserSkillDocument(installed);
  const before = await lstat(document, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) throw new SkillError('skill_path_denied');
  if (before.size > BigInt(documentBytes)) throw new SkillError('skill_text_limit');
  signal?.throwIfAborted();

  const same = (stat: BigIntStats) =>
    stat.isFile() &&
    stat.nlink === 1n &&
    stat.dev === before.dev &&
    stat.ino === before.ino &&
    stat.size === before.size &&
    stat.mtimeNs === before.mtimeNs &&
    stat.ctimeNs === before.ctimeNs;
  const handle = await open(
    document,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    if (!same(await handle.stat({ bigint: true }))) throw new SkillError('skill_version_changed');
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (
      offset !== Number(before.size) ||
      createHash('sha256').update(bytes.subarray(0, offset)).digest('hex') !==
        approvedDocumentSha256
    )
      throw new SkillError('skill_version_changed');
    signal?.throwIfAborted();

    const source = createSkillSource({
      trustedRoots: [installed.path],
      locations: [document],
      limits: { maxSkills: 1, maxTextBytes: documentBytes },
    });
    const listed = await source.list();
    if (listed.errors.length) throw new SkillError(listed.errors[0]!.code);
    const candidate = listed.entries[0];
    if (listed.entries.length !== 1 || !candidate || candidate.version !== approvedDocumentSha256)
      throw new SkillError('skill_version_changed');
    const body = await source.load({
      id: candidate.id,
      version: approvedDocumentSha256,
      availableCapabilities,
    });
    await installedUserSkillDocument(installed);
    if (
      !same(await handle.stat({ bigint: true })) ||
      !same(await lstat(document, { bigint: true }))
    )
      throw new SkillError('skill_version_changed');
    signal?.throwIfAborted();
    return { ...body, installedId };
  } finally {
    await handle.close();
  }
}

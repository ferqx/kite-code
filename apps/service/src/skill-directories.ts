import { lstat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { AgentError } from '@kite-ai/agent';
import type { ToolResult } from '@kite-ai/agent/extensions';
import type { KnowledgeReadScope } from '@kite-ai/agent/skills';
import { type InstalledUserSkill, installedPluginResourceManifest } from './installed-user-skills';

function child(root: string, path: string) {
  const part = relative(root, path);
  return part !== '' && part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

/** Each assembly belongs to one Run. Discovery alone grants no directory access. */
export function loadedSkillDirectories(
  options: {
    installedUserSkills?: readonly InstalledUserSkill[];
    skillRefusal?: (id: string) => Promise<ToolResult | undefined>;
    profileSkillsAllowed?: () => Promise<boolean>;
    profile: { profilePath: string };
  },
  scope: KnowledgeReadScope,
) {
  const loaded = new Map<string, string>();
  async function check(id: string, root: string) {
    const refusal = await options.skillRefusal?.(id);
    if (refusal)
      throw new AgentError(
        refusal.content === 'skill_disabled' ? 'skill_disabled' : 'skill_resource_denied',
      );
    if (
      child(join(options.profile.profilePath, 'skills'), root) &&
      !options.installedUserSkills?.some((s) => s.id === id) &&
      options.profileSkillsAllowed &&
      !(await options.profileSkillsAllowed())
    )
      throw new AgentError('skill_path_denied');
  }
  return {
    loaded(id: string, location: string) {
      if (isAbsolute(location)) loaded.set(id, dirname(location));
    },
    has(id: string) {
      return loaded.has(id);
    },
    async resolve(path: string) {
      if (!isAbsolute(path)) return;
      for (const [id, root] of loaded) {
        if (!child(root, path)) continue;
        await check(id, root);
        return { root };
      }
      // A plugin's siblings are not part of the editable directory. Shared references
      // remain read-only, identified by the installed package manifest.
      for (const skill of options.installedUserSkills ?? []) {
        const snapshot = skill.pluginResourceSnapshot;
        if (!snapshot || !loaded.has(skill.id) || !child(snapshot.root, path)) continue;
        const key = relative(snapshot.root, path).split(sep).join('/');
        if (key.startsWith('skills/') || key.split('/').some((part) => part.startsWith('.')))
          continue;
        await check(skill.id, skill.path);
        const manifest = await scope.run((files) =>
          installedPluginResourceManifest(snapshot, files),
        );
        const digest = manifest.get(key);
        if (!digest) throw new AgentError('skill_resource_missing');
        const stat = await lstat(path).catch(() => undefined);
        if (!stat) throw new AgentError('skill_resource_missing');
        if (!stat.isFile() || stat.nlink !== 1) throw new AgentError('skill_resource_denied');
        return { root: snapshot.root, digest };
      }
      return undefined;
    },
  };
}

import { isAbsolute, relative, resolve, sep } from 'node:path';
import {
  type JsonObject,
  type NamedConfiguration,
  resolveConfiguration,
  resourceFilter,
} from '@kite-ai/agent/config';
import type { ToolResult } from '@kite-ai/agent/extensions';
import type { ConfigurationLayer } from './configuration-document';

// The paired project's settings already allow discovery of disabled project metadata.
// Keep those summaries in the model catalogue without promoting user or host paths.
export function projectCatalogueSkills(
  skills: readonly NamedConfiguration[] | undefined,
  root: string,
  project: JsonObject,
  explicit: JsonObject,
) {
  if (!skills?.some((item) => typeof item.enabled === 'boolean')) return skills;
  const declared = resolveConfiguration({ defaults: {}, workspace: project }).skills ?? [];
  const locked = resolveConfiguration({ defaults: {}, explicit }).skills ?? [];
  return skills.map((skill) => {
    if (
      typeof skill.enabled !== 'boolean' ||
      typeof skill.path !== 'string' ||
      !skill.path ||
      locked.some((item) => item.id === skill.id && item.enabled === false) ||
      !declared.some(
        (item) =>
          item.id === skill.id && item.enabled === skill.enabled && item.path === skill.path,
      )
    )
      return skill;
    const path = relative(root, resolve(root, skill.path));
    if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) return skill;
    const { enabled: _enabled, ...summary } = skill;
    return summary;
  });
}

export function controlSettings(
  read: () => ConfigurationLayer,
  computerAccess?: () => Promise<boolean>,
) {
  function enabled(id: string) {
    try {
      return resourceFilter(read().resources.skills)(id);
    } catch {
      return false;
    }
  }
  async function refusal(
    id: string,
    available?: (user: JsonObject) => boolean,
  ): Promise<ToolResult | undefined> {
    if (id !== 'browser-use' && id !== 'computer-use') {
      try {
        const user = read();
        if (resourceFilter(user.resources.skills)(id) && (!available || available(user.value)))
          return;
      } catch {
        return {
          outcome: 'failed',
          content: 'skill_unavailable',
          details: { code: 'skill_unavailable' },
        };
      }
      return { outcome: 'failed', content: 'skill_disabled', details: { code: 'skill_disabled' } };
    }
    const browser = id === 'browser-use';
    if (!enabled(id))
      return {
        outcome: 'failed',
        content:
          (browser ? 'Browser control' : 'Computer control') +
          ' is disabled in settings. Do not retry or use another tool to bypass it.',
        details: { code: browser ? 'browser_control_disabled' : 'computer_control_disabled' },
      };
    if (!browser && computerAccess && !(await computerAccess().catch(() => false)))
      return {
        outcome: 'failed',
        content: 'Computer control requires macOS Accessibility permission.',
        details: { code: 'computer_access_required' },
      };
    return undefined;
  }
  return { enabled, refusal };
}

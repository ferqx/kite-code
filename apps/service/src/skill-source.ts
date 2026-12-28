import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { AgentError } from '@kite-ai/agent';
import type { JsonObject } from '@kite-ai/agent/config';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import {
  createBuiltinSkillSources,
  createSkillSource,
  SkillError,
  type SkillSummary,
} from '@kite-ai/agent/skills';
import {
  createKnowledgeReadScope,
  KnowledgeReadCleanupError,
  type KnowledgeReadScope,
} from '@kite-ai/agent/sources';
import {
  type InstalledUserSkill,
  installedPluginResourceManifest,
  installedUserSkillDocument,
  pluginSkillSnapshotIdentity,
  verifyInstalledUserSkillResource,
} from './installed-user-skills';

export interface ConfiguredSkillState {
  id: string;
  /** Configured location metadata only; never installation or execution authority. */
  source: {
    scope: 'project' | 'user';
    origin: '.agents' | '.kite-code' | 'profile' | 'configured';
  } | null;
  name: string | null;
  description: string | null;
  version: string | null;
  enabled: boolean;
  state: 'available' | 'disabled' | 'unavailable';
  reason: string | null;
  requiredCapabilities: string[];
  missingCapabilities: string[];
}
function inside(root: string, path: string) {
  const part = relative(root, path);
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`));
}

export function disabledUserSkillIds(configuration: JsonObject): ReadonlySet<string> {
  const ids = configuration.disabledSkillIds ?? [];
  if (
    !Array.isArray(ids) ||
    !ids.every((id) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u.test(id))
  )
    throw new AgentError('configuration_unavailable');
  return new Set(ids as string[]);
}

/** Shared catalogue and body bindings. Only enabled entries can enter runtime bindings. */
export function createConfiguredSkillSource(
  options: (
    | {
        workspaceRoot: string;
        userRoot?: never;
      }
    | {
        userRoot: string;
        workspaceRoot?: never;
      }
  ) & {
    profile: ProfileSelection;
    profileSkillsAllowed?: () => Promise<boolean>;
    skills?: readonly JsonObject[];
    diagnosticSkills?: readonly JsonObject[];
    installedUserSkills?: readonly InstalledUserSkill[];
    disabledSkills?: ReadonlySet<string>;
    skillAllowed?: (id: string) => boolean;
    includeDisabledProjectMetadata?: boolean;
    toolIds: readonly string[];
    allowedCapabilities?: readonly string[];
    /** One trusted owner, independent of the replaceable catalogue metadata. */
    knowledgeScope?: KnowledgeReadScope;
  },
) {
  const modelSkills = structuredClone(options.skills ?? []);
  const diagnosticSkills =
    options.diagnosticSkills === undefined
      ? modelSkills
      : structuredClone(options.diagnosticSkills);
  const installed = structuredClone(options.installedUserSkills ?? []);
  const disabled = new Set(options.disabledSkills);
  const configurationRoot = options.userRoot ?? options.workspaceRoot;
  const userScope = options.userRoot !== undefined;
  const profileRoot = join(options.profile.profilePath, 'skills');
  const allowed = [...(options.allowedCapabilities ?? [])].filter((id) =>
    options.toolIds.includes(id),
  );
  const builtins = createBuiltinSkillSources();
  type KnowledgeSource =
    | ReturnType<typeof createSkillSource>
    | ReturnType<typeof createBuiltinSkillSources>[number]['source'];
  const builtinSources = new Set<KnowledgeSource>(builtins.map((entry) => entry.source));
  const profileSources = new WeakSet<KnowledgeSource>();
  async function checkProfile(source: KnowledgeSource) {
    if (
      profileSources.has(source) &&
      options.profileSkillsAllowed &&
      !(await options.profileSkillsAllowed())
    )
      throw new SkillError('skill_path_denied');
  }
  type KnowledgeBinding = { source: KnowledgeSource; installed?: InstalledUserSkill };
  type DocumentBinding = KnowledgeBinding & { id: string };
  let sources = new Map<string, KnowledgeBinding>();
  let configuredIds = new Map<string, string>();
  let documents = new Map<string, DocumentBinding>();
  const knowledgeScope = options.knowledgeScope ?? createKnowledgeReadScope();
  const pending = new Set<Promise<unknown>>();
  let sealed = false;
  let disposal: Promise<void> | undefined;
  function admitted<T>(operation: () => Promise<T>): Promise<T> {
    if (sealed) return Promise.reject(new AgentError('knowledge_source_closed'));
    const task = Promise.resolve().then(operation);
    pending.add(task);
    void task.then(
      () => pending.delete(task),
      () => pending.delete(task),
    );
    return task;
  }
  return {
    knowledgeScope,
    dispose() {
      if (disposal) return disposal;
      sealed = true;
      disposal = Promise.allSettled([...pending]).then(async () => {
        await Promise.all(builtins.map((entry) => entry.source.dispose()));
        await knowledgeScope.dispose();
      });
      void disposal.catch(() => {});
      return disposal;
    },
    configuredId(summary: SkillSummary) {
      return configuredIds.get(summary.id) ?? summary.id;
    },
    isBuiltin(summary: SkillSummary) {
      const source = sources.get(summary.id)?.source;
      return source !== undefined && builtinSources.has(source);
    },
    installedBinding(summary: Pick<SkillSummary, 'id'>) {
      return sources.get(summary.id)?.installed;
    },
    list(view?: 'project-diagnostics', additions: readonly JsonObject[] = []) {
      return admitted(async () => {
        const diagnostic = view === 'project-diagnostics';
        const configured = [...(diagnostic ? diagnosticSkills : modelSkills), ...additions];
        const states = new Map<string, ConfiguredSkillState>();
        const outsideWorkspace = new Set<string>();
        const summaries = new Map<string, SkillSummary>();
        const nextSources = new Map<string, KnowledgeBinding>();
        const nextIds = new Map<string, string>();
        const nextDocuments = new Map<string, DocumentBinding>();
        for (const { id: builtinId, source: builtin } of builtins) {
          const enabled = !disabled.has(builtinId) && options.skillAllowed?.(builtinId) !== false;
          const entry = (await builtin.list()).entries[0]!;
          const missingCapabilities = entry.requiredCapabilities.filter(
            (id) => !allowed.includes(id),
          );
          states.set(builtinId, {
            id: builtinId,
            source: null,
            name: entry.name,
            description: entry.description,
            version: entry.version,
            enabled,
            state: !enabled ? 'disabled' : missingCapabilities.length ? 'unavailable' : 'available',
            reason: enabled && missingCapabilities.length ? 'skill_capability_missing' : null,
            requiredCapabilities: [...entry.requiredCapabilities],
            missingCapabilities,
          });
          if (!enabled) continue;
          nextIds.set(entry.id, builtinId);
          // Installation is global and independent of a workspace path or Tool selection.
          // Keeping its reader does not grant dependencies; load rechecks the host's allowed set.
          nextSources.set(entry.id, { source: builtin });
          nextDocuments.set(builtinId, { source: builtin, id: entry.id });
          if (!missingCapabilities.length) summaries.set(entry.id, entry);
        }
        const publish = () => {
          // Inspecting project status is read-only. It must not replace the
          // model's selected document bindings, including concurrent reads.
          if (!diagnostic) {
            sources = nextSources;
            configuredIds = nextIds;
            documents = nextDocuments;
          }
          return {
            entries: [...summaries.values()].sort((a, b) =>
              (nextIds.get(a.id) ?? a.id) < (nextIds.get(b.id) ?? b.id) ? -1 : 1,
            ),
            states: [...states.values()]
              .filter(
                (entry) =>
                  view !== 'project-diagnostics' ||
                  (entry.source?.scope === 'project' && !outsideWorkspace.has(entry.id)),
              )
              .sort((a, b) => (a.id < b.id ? -1 : 1)),
          };
        };
        if (configured.length === 0 && installed.length === 0) return publish();
        let root = configurationRoot;
        let profileRootAvailable = false;
        if (configured.length) {
          root = await realpath(configurationRoot);
          const stat = await lstat(configurationRoot);
          if (!stat.isDirectory() || stat.isSymbolicLink())
            throw new AgentError(
              userScope ? 'configuration_unavailable' : 'workspace_configuration_unavailable',
            );
        }
        if (configured.length || installed.some((skill) => inside(profileRoot, skill.path))) {
          try {
            const entry = await lstat(profileRoot);
            profileRootAvailable =
              entry.isDirectory() &&
              !entry.isSymbolicLink() &&
              (!options.profileSkillsAllowed || (await options.profileSkillsAllowed()));
          } catch {
            // Unavailable external metadata must not hide project Skills.
          }
        }
        const trustedRoots = [root, ...(profileRootAvailable ? [profileRoot] : [])];
        const locations: {
          skill: JsonObject;
          state: ConfiguredSkillState;
          path?: string;
          roots: string[];
          installed?: InstalledUserSkill;
        }[] = configured.map((skill) => {
          if (typeof skill.id !== 'string' || !skill.id || states.has(skill.id))
            throw new AgentError('invalid_skill_configuration');
          const enabled =
            skill.enabled !== false &&
            !disabled.has(skill.id) &&
            options.skillAllowed?.(skill.id) !== false;
          const state: ConfiguredSkillState = {
            id: skill.id,
            source: null,
            name: null,
            description: null,
            version: null,
            enabled,
            state: enabled ? 'unavailable' : 'disabled',
            reason: null,
            requiredCapabilities: [],
            missingCapabilities: [],
          };
          states.set(skill.id, state);
          // Classify configured locations before reading their metadata.
          const path =
            typeof skill.path === 'string' && skill.path.length > 0
              ? isAbsolute(skill.path)
                ? resolve(skill.path)
                : resolve(root, skill.path)
              : undefined;
          if (
            path &&
            !path.includes('\0') &&
            trustedRoots.some((trusted) => inside(trusted, path))
          ) {
            state.source =
              profileRootAvailable && inside(profileRoot, path)
                ? { scope: 'user', origin: 'profile' }
                : {
                    scope: userScope ? 'user' : 'project',
                    origin: inside(join(root, '.agents', 'skills'), path)
                      ? '.agents'
                      : inside(join(root, '.kite-code', 'skills'), path)
                        ? '.kite-code'
                        : 'configured',
                  };
          }
          return { skill, state, path, roots: trustedRoots };
        });
        const pathKey = (path: string) =>
          process.platform === 'win32' ? path.toLowerCase() : path;
        const configuredDocuments = new Set(
          locations.flatMap(({ path, state }) =>
            path && state.source
              ? [pathKey(path.endsWith('SKILL.md') ? path : join(path, 'SKILL.md'))]
              : [],
          ),
        );
        for (const skill of installed) {
          if (
            states.has(skill.id) ||
            configuredDocuments.has(pathKey(join(skill.path, 'SKILL.md')))
          )
            continue;
          const enabled = !disabled.has(skill.id) && options.skillAllowed?.(skill.id) !== false;
          const state: ConfiguredSkillState = {
            id: skill.id,
            source: {
              scope: 'user',
              origin: skill.plugin ? 'configured' : (skill.origin ?? '.kite-code'),
            },
            name: null,
            description: null,
            version: null,
            enabled,
            state: enabled ? 'unavailable' : 'disabled',
            reason: null,
            requiredCapabilities: [],
            missingCapabilities: [],
          };
          states.set(state.id, state);
          locations.push({
            skill: { id: skill.id, ...(skill.digest ? { digest: skill.digest } : {}) },
            state,
            path: skill.path,
            roots: [skill.path],
            installed: skill,
          });
        }
        // Re-read every location, but bound independent I/O. Fold in configured
        // order so completion order cannot choose a duplicate location's owner.
        for (let offset = 0; offset < locations.length; offset += 4) {
          const discovered = await Promise.all(
            locations
              .slice(offset, offset + 4)
              .map(async ({ skill, state, path, roots, installed }) => {
                if (
                  skill.enabled === false &&
                  !(options.includeDisabledProjectMetadata && state.source?.scope === 'project')
                )
                  return;
                try {
                  if (!path) throw new AgentError('invalid_skill_configuration');
                  if (
                    (!profileRootAvailable && inside(profileRoot, path)) ||
                    !roots.some((trusted) => inside(trusted, path))
                  )
                    throw new AgentError('skill_path_denied');
                  if (
                    skill.options !== undefined &&
                    (!skill.options ||
                      typeof skill.options !== 'object' ||
                      Array.isArray(skill.options) ||
                      Object.keys(skill.options).length)
                  )
                    throw new AgentError('unsupported_skill_options');
                  let target: string;
                  if (installed) {
                    try {
                      target = await installedUserSkillDocument(installed);
                    } catch {
                      // No managed catalogue entry is published for a linked or incomplete directory.
                      states.delete(state.id);
                      return;
                    }
                  } else
                    target = await realpath(
                      path.endsWith('SKILL.md') ? path : join(path, 'SKILL.md'),
                    );
                  // A lexically local alias can resolve to a separately authorized
                  // profile document. It is not part of a project-only audit.
                  if (view === 'project-diagnostics' && !inside(root, target))
                    outsideWorkspace.add(state.id);
                  if (
                    (!profileRootAvailable && inside(profileRoot, target)) ||
                    !roots.some((trusted) => inside(trusted, target))
                  )
                    throw new AgentError('skill_path_denied');
                  const pluginSnapshot = installed?.pluginResourceSnapshot;
                  const source = createSkillSource({
                    trustedRoots: roots,
                    locations: [installed ? target : path],
                    knowledgeScope,
                    ...(installed?.pluginSnapshotPath
                      ? {
                          sealedIdentity: pluginSkillSnapshotIdentity(installed.pluginSnapshotPath),
                        }
                      : {}),
                    ...(pluginSnapshot
                      ? {
                          sharedResources: {
                            root: pluginSnapshot.root,
                            manifest: (files) =>
                              installedPluginResourceManifest(pluginSnapshot, files),
                          },
                        }
                      : {}),
                  });
                  if (inside(profileRoot, target)) profileSources.add(source);
                  const listed = await source.list();
                  if (listed.errors.length) throw new SkillError(listed.errors[0]!.code);
                  const summary = listed.entries[0];
                  if (!summary) throw new SkillError('skill_unavailable');
                  if (
                    installed &&
                    !installed.plugin &&
                    builtins.some((builtin) => summary.name === builtin.id)
                  )
                    throw new SkillError('invalid_skill_configuration');
                  Object.assign(state, {
                    name: summary.name,
                    description: summary.description,
                    version: summary.version,
                    requiredCapabilities: summary.requiredCapabilities,
                    missingCapabilities: summary.requiredCapabilities.filter(
                      (id) => !allowed.includes(id),
                    ),
                  });
                  return { skill, state, summary, source, installed };
                } catch (error) {
                  if (error instanceof KnowledgeReadCleanupError) throw error;
                  if (error instanceof AgentError && error.code === 'skill_path_denied')
                    state.source = null;
                  if (!state.enabled) return;
                  state.reason =
                    error instanceof AgentError || error instanceof SkillError
                      ? error.code
                      : 'skill_unavailable';
                  return;
                }
              }),
          );
          for (const entry of discovered) {
            if (!entry) continue;
            const { skill, state, summary, source, installed } = entry;
            if (!state.enabled) continue;
            const duplicate = nextIds.get(summary.id);
            if (duplicate) {
              if (installed) {
                // An explicitly configured alias retains ownership of its canonical file.
                states.delete(state.id);
                continue;
              }
              states.get(duplicate)!.state = 'unavailable';
              states.get(duplicate)!.reason = 'duplicate_skill_location';
              summaries.delete(summary.id);
              nextSources.delete(summary.id);
              nextDocuments.delete(duplicate);
              state.reason = 'duplicate_skill_location';
              continue;
            }
            nextIds.set(summary.id, state.id);
            if (skill.digest !== undefined && skill.digest !== summary.version) {
              state.reason = 'skill_version_changed';
              continue;
            }
            nextDocuments.set(state.id, { source, id: summary.id, installed });
            if (state.missingCapabilities.length) {
              state.reason = 'skill_capability_missing';
              continue;
            }
            state.state = 'available';
            summaries.set(summary.id, summary);
            nextSources.set(summary.id, { source, installed });
          }
        }
        return publish();
      });
    },
    readDocument(input: { id: string; version: string }) {
      const document = documents.get(input.id);
      if (!document) throw new SkillError('skill_not_discovered');
      return admitted(async () => {
        await checkProfile(document.source);
        if (document.installed) await installedUserSkillDocument(document.installed);
        return document.source.readDocument({
          id: document.id,
          version: input.version,
          maxTextBytes: 1048576,
        });
      });
    },
    load(input: Parameters<ReturnType<typeof createSkillSource>['load']>[0]) {
      const binding = sources.get(input.id);
      if (!binding) throw new SkillError('skill_not_discovered');
      const { source, installed } = binding;
      return admitted(async () => {
        await checkProfile(source);
        if (installed) await installedUserSkillDocument(installed);
        return source.load(
          builtinSources.has(source)
            ? {
                ...input,
                availableCapabilities: input.availableCapabilities?.filter((id) =>
                  allowed.includes(id),
                ),
              }
            : input,
        );
      });
    },
    readResource(input: Parameters<ReturnType<typeof createSkillSource>['readResource']>[0]) {
      const binding = sources.get(input.skillId);
      if (!binding) throw new SkillError('skill_not_discovered');
      const { source, installed } = binding;
      return admitted(async () => {
        await checkProfile(source);
        if (installed) {
          await installedUserSkillDocument(installed);
          if (!(installed.pluginResourceSnapshot && input.path.split(/[\\/]/).includes('..'))) {
            const skill = await source.load({
              id: input.skillId,
              version: input.version,
              availableCapabilities: input.availableCapabilities,
            });
            if (!skill.resources.some((resource) => resource.path === input.path))
              throw new SkillError('skill_resource_not_declared');
            await verifyInstalledUserSkillResource(installed, input.path);
          }
        }
        return source.readResource(
          builtinSources.has(source)
            ? {
                ...input,
                availableCapabilities: input.availableCapabilities?.filter((id) =>
                  allowed.includes(id),
                ),
              }
            : input,
        );
      });
    },
  };
}

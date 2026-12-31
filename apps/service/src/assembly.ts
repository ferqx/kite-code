import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { AgentError, ConfigurationPreparationCleanupError } from '@kite-ai/agent';
import type { JsonObject, NamedConfiguration } from '@kite-ai/agent/config';
import {
  defineExtension,
  type Extension,
  type Json,
  type ToolContext,
  type ToolDefinition,
  type ToolResult,
} from '@kite-ai/agent/extensions';
import { createFileTools, createWorkspaceFiles } from '@kite-ai/agent/files';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import { inspectGitCheckout, inspectGitCheckoutObservation } from '@kite-ai/agent/shell';
import {
  registerSkillReadTool,
  type SkillBody,
  SkillError,
  type SkillSummary,
} from '@kite-ai/agent/skills';
import {
  agentContractSource,
  type ContextSource,
  type ContextSources,
  createProjectSources,
  KnowledgeReadCleanupError,
  skillCatalogueModelContent,
  skillCatalogueSourceIds,
  skillKnowledgeSourceId,
  type WorkingEnvironment,
} from '@kite-ai/agent/sources';
import {
  type InstalledUserSkill,
  isManagedPluginSkillId,
  type SealedPluginSkill,
} from './installed-user-skills';
import { skillFilePath, skillFileTarget } from './skill-file-reads';
import { skillSearch } from './skill-search';
import { createConfiguredSkillSource } from './skill-source';

const fileIds = ['files.read', 'files.write', 'files.edit'];
const optionalFileIds = ['files.view_images'];
const skillIds = ['skills.load', 'skills.search'];
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
function source(id: string, kind: string, content: string): ContextSource {
  return { id, kind, scope: 'run-knowledge', digest: digest(content), content };
}
function object(input: Json): JsonObject {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new AgentError('skill_input_invalid');
  return input;
}
function recoverySkillCapabilities(saved: Json | undefined, skill: SealedPluginSkill): string[] {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved) || !Array.isArray(saved.skills))
    throw new AgentError('run_configuration_mismatch');
  const matches = saved.skills.filter(
    (row) => row && typeof row === 'object' && !Array.isArray(row) && row.id === skill.id,
  );
  const row = matches[0];
  if (
    matches.length !== 1 ||
    !row ||
    typeof row !== 'object' ||
    Array.isArray(row) ||
    row.version !== skill.digest ||
    Object.keys(row).length !== 3 ||
    !Array.isArray(row.requiredCapabilities) ||
    row.requiredCapabilities.length > 64 ||
    !row.requiredCapabilities.every((item) => typeof item === 'string' && item.length <= 512)
  )
    throw new AgentError('run_configuration_mismatch');
  return row.requiredCapabilities as string[];
}
const bySkillId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);

async function skillContentAlreadyVisible(
  context: ToolContext,
  definitionId: string,
  sourceId: string,
  version: string,
  catalogueDigest: string,
  body: string,
): Promise<boolean> {
  if (await context.hasDecisionSkillSource?.(sourceId, body)) return true;
  const results = await context.readDecisionToolResults?.();
  return (
    results?.some(({ execution, content }) => {
      if (
        execution.definitionId !== definitionId ||
        execution.status !== 'succeeded' ||
        content !== body
      )
        return false;
      const details = (
        execution.result as {
          details?: { sourceId?: string; version?: string; catalogueDigest?: string };
        } | null
      )?.details;
      return (
        details?.sourceId === sourceId &&
        details.version === version &&
        (details.catalogueDigest === undefined || details.catalogueDigest === catalogueDigest)
      );
    }) ?? false
  );
}

/** Per-Run host registrations. Configuration chooses capabilities but never creates trusted roots or permission. */
export async function createWorkspaceAssembly(options: {
  workspaceRoot: string;
  workspaceUnavailable?: boolean;
  sessionProjectInstructions?: (
    request: Parameters<ContextSources['capture']>[0],
    capture: () => Promise<ContextSource[]>,
  ) => Promise<ContextSource[]>;
  disabledSkills?: ReadonlySet<string>;
  skillAllowed?: (id: string) => boolean;
  skillRefusal?: (id: string) => Promise<ToolResult | undefined>;
  workingEnvironment?: WorkingEnvironment;
  projectRoot?: string;
  readPermissionMode?: () => Promise<string | undefined>;
  profile: ProfileSelection;
  profileSkillsAllowed?: () => Promise<boolean>;
  toolIds: readonly string[];
  systemSkills?: import('./system-skills').SystemSkills;
  toolConfigurations?: readonly JsonObject[];
  skills?: readonly JsonObject[];
  /** Effective configuration, before any model catalogue metadata projection. */
  diagnosticSkills?: readonly JsonObject[];
  /** Implicitly discovered at admission, excluding configured and explicitly selected skills. */
  discoveredProjectSkills?: ReadonlySet<string>;
  /** Newly installed project entries, for on-demand search and load only. */
  projectSkillAdditions?: () => readonly NamedConfiguration[];
  remoteSkills?: import('./mcp-skills').McpSkills;
  installedUserSkills?: readonly InstalledUserSkill[];
  /** Original per-Run selectors from the configured catalogue; never a path or capability. */
  selectedSkills?: readonly string[];
  /** Trusted parent binding fence: exact configured IDs, never name selectors. */
  inheritedSkillIds?: readonly string[];
  inheritedInstalledSkills?: ReadonlyMap<string, string>;
  /** Original Runtime facts only. A missing managed pin stays in the proof, not the catalogue. */
  recoveredPluginSkills?: {
    readonly pins: readonly SealedPluginSkill[];
    readonly actualCapabilities: Json | undefined;
  };
  knownToolIds?: readonly string[];
  allowedCapabilities?: readonly string[];
  /** One trusted global builtin.files registration; this assembly keeps only its selection/facts. */
  externallyRegisteredFileTools?: readonly ToolDefinition[];
  /** Trusted globally registered definitions, kept in the actual selected facts. */
  externallyRegisteredExtensions?: readonly Extension[];
}) {
  const selectedToolIds = options.toolIds;
  const externalExtensions = options.externallyRegisteredExtensions ?? [];
  const externalFiles = options.externallyRegisteredFileTools;
  const known = new Set([
    ...fileIds,
    ...(externalFiles ?? []).map((tool) => tool.id),
    ...skillIds,
    ...(options.knownToolIds ?? []),
    ...externalExtensions.flatMap((extension) => (extension.tools ?? []).map((tool) => tool.id)),
  ]);
  if (selectedToolIds.some((id) => !known.has(id)))
    throw new AgentError('tool_definition_unavailable');
  if (
    externalFiles &&
    (new Set(externalFiles.map((tool) => tool.id)).size !== externalFiles.length ||
      fileIds.some((id) => !externalFiles.some((tool) => tool.id === id)) ||
      externalFiles.some((tool) => ![...fileIds, ...optionalFileIds].includes(tool.id)))
  )
    throw new AgentError('file_registration_conflict');
  for (const selected of options.toolConfigurations ?? []) {
    if (!selectedToolIds.includes(String(selected.id))) continue;
    if (
      selected.options !== undefined &&
      (!selected.options ||
        typeof selected.options !== 'object' ||
        Array.isArray(selected.options) ||
        Object.keys(selected.options).length)
    )
      throw new AgentError('unsupported_tool_options');
  }
  const projectSnapshots = new Map<string, Promise<ContextSource[]>>();
  const sessionProjectInstructions = (
    request: Parameters<ContextSources['capture']>[0],
    capture: () => Promise<ContextSource[]>,
  ) => {
    const key = JSON.stringify([request.sessionId, request.workspaceId]);
    let pending = projectSnapshots.get(key);
    if (!pending) {
      pending = (options.sessionProjectInstructions?.(request, capture) ?? capture()).catch(
        (error) => {
          projectSnapshots.delete(key);
          throw error;
        },
      );
      projectSnapshots.set(key, pending);
    }
    return pending;
  };
  if (options.workspaceUnavailable) {
    const sources: ContextSources = {
      freezeSessionSystem: true,
      capture: (request) => sessionProjectInstructions(request, async () => []),
    };
    const facts = {
      tools: externalExtensions.flatMap((extension) =>
        (extension.tools ?? [])
          .filter((tool) => selectedToolIds.includes(tool.id))
          .map((tool) => ({
            id: tool.id,
            definitionVersion: tool.version,
            extensionId: extension.id,
          })),
      ),
      skills: [],
      allowedCapabilities: [],
    };
    return {
      extensions: [] as Extension[],
      toolIds: selectedToolIds,
      async readSkillFile(_path: string): Promise<never> {
        throw new AgentError('skill_unavailable');
      },
      sources,
      skillConfigurations: [],
      projectSkillBindings: [],
      snapshotFacts: { ...facts, digest: digest(JSON.stringify(facts)) },
      async dispose() {},
    };
  }
  const root = await realpath(options.workspaceRoot);
  const stat = await lstat(options.workspaceRoot);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new AgentError('workspace_configuration_unavailable');
  const files =
    !externalFiles && selectedToolIds.some((id) => fileIds.includes(id))
      ? createWorkspaceFiles({ root })
      : undefined;
  let skills: ReturnType<typeof createConfiguredSkillSource> | undefined;
  let project: ReturnType<typeof createProjectSources> | undefined;
  let disposal: Promise<void> | undefined;
  const dispose = () => {
    disposal ??= Promise.allSettled([
      Promise.resolve().then(() => files?.close()),
      Promise.resolve().then(() => skills?.dispose()),
      Promise.resolve().then(() => project?.dispose()),
    ]).then((results) => {
      const failures = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : [],
      );
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, 'Workspace assembly cleanup failed.', {
          cause: failures[0],
        });
    });
    void disposal.catch(() => {});
    return disposal;
  };
  try {
    const configured = (options.skills ?? []).filter((skill) => skill.enabled !== false);
    const skillSource = createConfiguredSkillSource(options);
    skills = skillSource;
    const initial = await skillSource.list();
    const configuredId = (entry: SkillSummary) => skillSource.configuredId(entry);
    const failSelected = (selector: string) => {
      const unavailable = initial.states.find(
        (entry) => entry.id === selector && entry.state !== 'available',
      );
      if (unavailable) throw new AgentError(unavailable.reason ?? 'skill_not_discovered');
    };
    const selected = new Set<string>();
    const unavailablePluginPins: SealedPluginSkill[] = [];
    const recoveryPins = new Map(options.recoveredPluginSkills?.pins.map((pin) => [pin.id, pin]));
    if (options.inheritedSkillIds !== undefined) {
      for (const id of options.inheritedSkillIds) {
        const matches = initial.entries.filter((entry) => (configuredId(entry) ?? entry.id) === id);
        const pin = recoveryPins.get(id);
        if (pin) {
          const exact = matches.length === 1 ? matches[0] : undefined;
          const installed = exact && skillSource.installedBinding(exact);
          if (
            !isManagedPluginSkillId(id) ||
            options.inheritedInstalledSkills?.get(id) !== pin.digest
          )
            throw new AgentError('run_configuration_mismatch');
          if (
            !exact ||
            !installed?.plugin ||
            (installed.pluginSnapshotPath ?? installed.path) !== pin.path ||
            exact.version !== pin.digest
          ) {
            unavailablePluginPins.push(pin);
            continue;
          }
        }
        if (matches.length !== 1) {
          // Automatically discovered parent skills are optional after the child's
          // capability ceiling narrows. Explicit requirements and bad IDs still fail.
          if (
            options.selectedSkills === undefined &&
            matches.length === 0 &&
            initial.states.some(
              (entry) =>
                entry.id === id &&
                entry.state === 'unavailable' &&
                entry.reason === 'skill_capability_missing',
            )
          )
            continue;
          failSelected(id);
          throw new AgentError('skill_not_discovered');
        }
        const match = matches[0]!;
        const inheritedDigest = options.inheritedInstalledSkills?.get(id);
        if (
          inheritedDigest !== undefined &&
          (skillSource.installedBinding(match)?.id !== id || match.version !== inheritedDigest)
        )
          throw new AgentError('skill_version_changed');
        selected.add(match.id);
      }
    } else if (options.selectedSkills !== undefined)
      for (const selector of options.selectedSkills) {
        const exact = initial.states.find((entry) => entry.id === selector);
        if (isManagedPluginSkillId(selector)) {
          // A stale Desktop selection can outlive its on-disk package.
          // This namespace is never interpreted as a display-name selector.
          if (!exact) continue;
          if (
            exact.state === 'unavailable' &&
            exact.reason !== 'skill_capability_missing' &&
            options.installedUserSkills?.some((skill) => skill.plugin && skill.id === selector)
          )
            continue;
        }
        const states = initial.states.filter(
          (entry) =>
            entry.id === selector ||
            (!isManagedPluginSkillId(selector) &&
              entry.name === selector &&
              (!exact || !isManagedPluginSkillId(entry.id))),
        );
        if (!states.length) throw new AgentError('skill_not_discovered');
        if (states.length !== 1) throw new AgentError('skill_selection_ambiguous');
        const state = states[0]!;
        if (state.state !== 'available')
          throw new AgentError(state.reason ?? 'skill_not_discovered');
        if (await options.skillRefusal?.(state.id)) throw new AgentError('skill_not_discovered');
        const entry = initial.entries.find((entry) => configuredId(entry) === state.id);
        if (!entry) throw new AgentError('skill_not_discovered');
        selected.add(entry.id);
      }
    else for (const entry of initial.entries) selected.add(entry.id);
    const selectedEntries = initial.entries.filter((entry) => selected.has(entry.id));
    const selectedBindings = selectedEntries.map((entry) => ({
      id: configuredId(entry),
      sourceId: entry.id,
      installed: skillSource.installedBinding(entry),
      version: entry.version,
    }));
    const selectedIds = new Set(selectedBindings.map((entry) => entry.id));
    const optionalCatalogueIds = new Set(
      selectedBindings.flatMap((entry) =>
        entry.installed?.plugin ||
        ((entry.installed || options.discoveredProjectSkills?.has(entry.id)) &&
          options.selectedSkills === undefined &&
          options.inheritedSkillIds === undefined) ||
        initial.states.some((state) => state.id === entry.id && state.source?.origin === 'profile')
          ? [entry.id]
          : [],
      ),
    );
    const allowed = [...(options.allowedCapabilities ?? [])].filter((id) =>
      selectedToolIds.includes(id),
    );
    const reservedIds = new Set(initial.states.map(({ id }) => id));
    const addedVersions = new Map<string, string>();
    function additions() {
      if (options.selectedSkills !== undefined || options.inheritedSkillIds !== undefined)
        return [];
      return (options.projectSkillAdditions?.() ?? [])
        .filter(({ id }) => !reservedIds.has(id))
        .map((skill) => {
          const digest = addedVersions.get(skill.id);
          return digest ? { ...skill, digest } : skill;
        });
    }
    async function listSkills(extra: readonly NamedConfiguration[], view?: 'project-diagnostics') {
      const current = await skillSource.list(view, extra);
      // Reuse the normal digest check on subsequent reads. Never silently
      // substitute a different document between search and load.
      for (const row of current.states) {
        if (!reservedIds.has(row.id) && row.state === 'available' && row.version) {
          const previous = addedVersions.get(row.id);
          if (previous && previous !== row.version) throw new AgentError('skill_version_changed');
          addedVersions.set(row.id, row.version);
        }
      }
      return current;
    }
    async function catalogue(targetId?: string, extra: readonly NamedConfiguration[] = []) {
      const added = new Set(extra.map(({ id }) => id));
      const current = extra.length ? await listSkills(extra) : await skillSource.list();
      const unavailable = new Set<string>();
      const replaced = new Set<string>();
      for (const row of current.states) {
        if (
          (targetId === undefined || row.id === targetId) &&
          (selectedIds.has(row.id) || (targetId !== undefined && added.has(row.id))) &&
          row.state !== 'available'
        ) {
          if (targetId === undefined && optionalCatalogueIds.has(row.id)) {
            unavailable.add(row.id);
            continue;
          }
          throw new AgentError(row.reason ?? 'skill_not_discovered');
        }
      }
      const byId = new Map(current.entries.map((entry) => [configuredId(entry), entry]));
      for (const original of selectedBindings) {
        if (targetId !== undefined && original.id !== targetId) continue;
        const entry = byId.get(original.id);
        const sameSource =
          entry?.id === original.sourceId &&
          (!original.installed || !!skillSource.installedBinding(entry));
        if (sameSource && entry.version === original.version) continue;
        // Keep the original identity for verified receipts. A replacement can
        // neither enter search results nor supply new bytes in this Run.
        if (sameSource && !original.installed && !skillSource.isBuiltin(entry)) {
          replaced.add(original.id);
          continue;
        }
        if (targetId === undefined && optionalCatalogueIds.has(original.id)) {
          unavailable.add(original.id);
          continue;
        }
        throw new AgentError('skill_version_changed');
      }
      return current.entries
        .filter(
          (entry) =>
            (selected.has(entry.id) || added.has(configuredId(entry))) &&
            !unavailable.has(configuredId(entry)),
        )
        .map((entry) => ({
          ...entry,
          id: configuredId(entry) ?? entry.id,
          sourceId: entry.id,
          builtin: skillSource.isBuiltin(entry),
          replaced: replaced.has(configuredId(entry)),
        }));
    }
    async function find(id: string, entries?: Awaited<ReturnType<typeof catalogue>>) {
      const entry = (entries ?? (await catalogue(id))).find((entry) => entry.id === id);
      if (!entry) {
        const unavailable = initial.states.find(
          (row) => row.id === id && row.state === 'unavailable',
        );
        throw new AgentError(unavailable?.reason ?? 'skill_not_discovered');
      }
      const pinned = configured.find((skill) => skill.id === id)?.digest;
      if (entry.replaced || (pinned !== undefined && entry.version !== pinned))
        throw new AgentError('skill_version_changed');
      return entry;
    }
    async function body(
      id: string,
      version?: string,
      entries?: Awaited<ReturnType<typeof catalogue>>,
    ) {
      const entry = await find(id, entries);
      try {
        const loaded = await skillSource.load({
          id: entry.sourceId,
          version: version ?? entry.version,
          availableCapabilities: allowed,
        });
        if (!entry.builtin || !options.systemSkills) return loaded;
        options.systemSkills.verify(id, loaded.version);
        const directory = options.systemSkills.directory(id, loaded.version);
        return { ...loaded, location: join(directory, 'SKILL.md') };
      } catch (error) {
        if (error instanceof KnowledgeReadCleanupError) throw error;
        throw new AgentError(error instanceof SkillError ? error.code : 'skill_unavailable');
      }
    }
    const workspaceSkillDirectory = (
      skill: Pick<SkillSummary, 'id' | 'location'>,
    ): string | undefined => {
      if (
        !isAbsolute(skill.location) ||
        skillSource.installedBinding(skill) ||
        skill.id.startsWith('builtin:')
      )
        return;
      const path = relative(root, skill.location);
      if (path && !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`))
        return dirname(skill.location);
      return undefined;
    };
    function skillBodyContent(id: string, skill: SkillBody) {
      if (skillSource.isBuiltin(skill)) {
        if (!isAbsolute(skill.location)) return skill.body;
        return `Skill directory: ${JSON.stringify(dirname(skill.location))}\nResolve relative paths from this directory. Use absolute paths with read_file.\n\n${skill.body}`;
      }
      const text = isAbsolute(skill.location)
        ? `Skill directory: ${JSON.stringify(dirname(skill.location))}\nResolve relative paths from this directory. For read_file, use the mapped paths below when provided.\n\n${skill.body}`
        : skill.body;
      if (
        !selectedToolIds.includes('files.read') ||
        workspaceSkillDirectory(skill) ||
        !skill.resources.length
      )
        return text;
      const paths = Object.fromEntries(
        skill.resources.map(({ path }) => [path, skillFilePath(id, skill.version, path)]),
      );
      return `${text}\n\nSkill file paths for read_file:\n${JSON.stringify(paths)}`;
    }
    async function readSkillFile(path: string) {
      const system = options.systemSkills?.resource(path);
      const target = system ?? skillFileTarget(path);
      const refusal = await options.skillRefusal?.(target.id);
      if (refusal)
        throw new AgentError(
          refusal.content === 'skill_disabled' ? 'skill_disabled' : 'skill_resource_denied',
        );
      const entry = await find(target.id);
      if (entry.builtin) {
        if (!system || !options.systemSkills || entry.version !== system.version)
          throw new AgentError('skill_resource_denied');
        try {
          const content = options.systemSkills.verify(system.id, system.version, system.path);
          if (content === undefined) throw new AgentError('skill_resource_not_declared');
          return { body: content, version: digest(content) };
        } catch (error) {
          if (error instanceof SkillError) throw new AgentError(error.code);
          throw error;
        }
      }
      if (system) throw new AgentError('skill_resource_denied');
      const skill = await body(target.id, target.version, [entry]);
      if (workspaceSkillDirectory(skill)) throw new AgentError('skill_resource_denied');
      try {
        return await skillSource.readResource({
          skillId: skill.id,
          version: skill.version,
          path: target.path,
          availableCapabilities: allowed,
        });
      } catch (error) {
        if (error instanceof KnowledgeReadCleanupError) throw error;
        throw new AgentError(error instanceof SkillError ? error.code : 'skill_unavailable');
      }
    }
    const tools: ToolDefinition[] = [
      skillSearch(
        async () =>
          (await catalogue(undefined, additions()))
            .filter((entry) => !entry.builtin && !entry.replaced)
            .map((entry) => {
              const source = { id: entry.sourceId, location: entry.location };
              const directory = workspaceSkillDirectory(source);
              return {
                ...entry,
                directory,
                source: skillSource.installedBinding(source)?.plugin
                  ? 'plugin'
                  : directory
                    ? 'project'
                    : 'user',
              };
            }),
        async (id) => options.skillRefusal?.(id),
        options.remoteSkills,
        async () => (await listSkills(additions(), 'project-diagnostics')).states,
      ),
      {
        id: 'skills.load',
        version: '1',
        model: {
          name: 'load_skill',
          snakeCase: true,
          parameterNames: { id: 'skill_id' },
          omitParameters: ['version'],
        },
        description: [
          'Load selected Skill knowledge on demand; never execute its resources.',
          'Reuse the full text if already in context. After compaction, read it again only if it is missing and needed.',
          'Wait for a successful result and read the returned guidance before planning dependent tool calls. Do not batch dependent commands with this call.',
        ].join(' '),
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['id'],
          properties: {
            id: { type: 'string', maxLength: 128 },
            version: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          },
        },
        async execute(input, context): Promise<ToolResult> {
          if (context.signal.aborted)
            return { outcome: 'cancelled', content: 'cancelled_before_skill_read' };
          try {
            const value = object(input);
            if (typeof value.id !== 'string') throw new AgentError('skill_input_invalid');
            const refusal = await options.skillRefusal?.(value.id);
            if (refusal) return refusal;
            if (
              options.remoteSkills &&
              !selectedIds.has(value.id) &&
              /^mcp-(skill|file)\.[a-f0-9]{64}$/.test(value.id)
            )
              return options.remoteSkills.load(value.id, context, options.skillRefusal);
            const selected = await body(
              value.id,
              typeof value.version === 'string' ? value.version : undefined,
              selectedIds.has(value.id) ? undefined : await catalogue(value.id, additions()),
            );
            if (context.signal.aborted)
              return { outcome: 'cancelled', content: 'cancelled_after_skill_read' };
            const sourceId = skillKnowledgeSourceId(value.id);
            const content = skillBodyContent(value.id, selected);
            const alreadyLoaded = await skillContentAlreadyVisible(
              context,
              'skills.load',
              sourceId,
              selected.version,
              digest(selected.id),
              content,
            );
            if (context.signal.aborted)
              return { outcome: 'cancelled', content: 'cancelled_after_skill_read' };
            return {
              outcome: 'succeeded',
              content: alreadyLoaded
                ? 'already_loaded: The complete Skill instructions are already in this request.'
                : content,
              details: {
                skillId: value.id,
                version: selected.version,
                sourceId,
                catalogueDigest: digest(selected.id),
                resources: selected.resources as unknown as Json,
                ...(alreadyLoaded
                  ? { alreadyLoaded: true, verifiedModelContentDigest: digest(content) }
                  : {}),
              },
            };
          } catch (error) {
            if (error instanceof KnowledgeReadCleanupError) throw error;
            if (context.signal.aborted)
              return { outcome: 'cancelled', content: 'cancelled_skill_read' };
            const code =
              error instanceof AgentError || error instanceof SkillError
                ? error.code
                : 'skill_unavailable';
            return { outcome: 'failed', content: code, details: { code } };
          }
        },
      },
    ];
    const projectSource = createProjectSources({ workspaceRoot: async () => root });
    project = projectSource;
    const contract = agentContractSource(
      root,
      options.workingEnvironment ?? { platform: process.platform },
    );
    const captureSources: NonNullable<ContextSources['captureBatch']> = async (
      requests,
      selection,
    ) => {
      const result = [{ ...contract }];
      const request = requests[0];
      if (!request) return result;
      result.push(
        ...(await sessionProjectInstructions(request, async () =>
          (
            await projectSource.capture(request)
          ).map(({ id, kind, scope, digest, content }) => ({
            id,
            kind,
            scope,
            digest,
            content,
            role: 'system' as const,
          })),
        )),
      );
      if (selection?.workspaceRead) return result;
      const current = await catalogue();
      const bodies = new Map<string, Awaited<ReturnType<typeof body>> | undefined>();
      async function optionalManagedRead<T>(id: string, read: () => Promise<T>) {
        try {
          return await read();
        } catch (error) {
          // Passive context can omit unavailable optional knowledge; explicit
          // tool calls and cleanup failures still return their original errors.
          if (
            optionalCatalogueIds.has(id) &&
            !(error instanceof KnowledgeReadCleanupError) &&
            error &&
            typeof error === 'object' &&
            [
              'skill_not_discovered',
              'skill_unavailable',
              'skill_version_changed',
              'skill_resource_not_declared',
              'skill_resource_missing',
              'skill_resource_changed',
              'skill_resource_snapshot_unavailable',
              'skill_path_changed',
              'skill_path_denied',
              'skill_resource_denied',
              'skill_text_invalid',
              'skill_text_limit',
              'ENOENT',
              'ENOTDIR',
              'ELOOP',
              'EACCES',
              'EPERM',
            ].includes(String((error as { code?: unknown }).code))
          )
            return undefined;
          throw error;
        }
      }
      const checkpointBody = async (id: string) => {
        if (bodies.has(id)) return bodies.get(id);
        const value = await optionalManagedRead(id, () => body(id, undefined, current));
        bodies.set(id, value);
        return value;
      };
      const builtin = current
        .filter((entry) => entry.builtin)
        .map(({ id, version, name, description, requiredCapabilities }) => {
          const directory = options.systemSkills?.directory(id, version);
          return {
            id,
            name,
            description,
            requiredCapabilities,
            ...(directory ? { directory } : {}),
          };
        });
      if (builtin.length)
        result.push({
          ...source(
            skillCatalogueSourceIds.builtin,
            'skill_catalogue',
            skillCatalogueModelContent(JSON.stringify(builtin)),
          ),
          role: 'system',
        });
      const entries = new Map(current.map((entry) => [entry.id, entry]));
      const bodyIds = new Set<string>();
      const refusals = new Map<string, ToolResult | undefined>();
      for (const read of selection?.skillReads ?? []) {
        const entry = entries.get(read.skillId);
        if (read.path !== undefined || !selectedToolIds.includes('skills.load') || !entry) continue;
        if (read.catalogueDigest !== undefined) {
          if (read.catalogueDigest !== digest(entry.sourceId)) continue;
        } else if (read.version !== entry.version) {
          continue;
        }
        if (!refusals.has(read.skillId))
          refusals.set(
            read.skillId,
            entry.replaced
              ? { outcome: 'failed', content: 'skill_version_changed' }
              : await options.skillRefusal?.(read.skillId),
          );
        if (refusals.get(read.skillId)) {
          // No filesystem refresh. The Core only supplies verified, uncompressed tool text.
          const sourceId = skillKnowledgeSourceId(read.skillId);
          if (
            (!selection?.skillBodyIds || selection.skillBodyIds.has(sourceId)) &&
            read.retainedContent !== undefined
          )
            result.push(source(sourceId, 'skill', read.retainedContent));
          continue;
        }
        bodyIds.add(read.skillId);
      }
      for (const id of [...bodyIds].sort()) {
        const sourceId = skillKnowledgeSourceId(id);
        if (selection?.skillBodyIds && !selection.skillBodyIds.has(sourceId)) continue;
        const selected = await checkpointBody(id);
        if (selected) result.push(source(sourceId, 'skill', skillBodyContent(id, selected)));
      }
      return result;
    };
    const projectRoot = options.projectRoot ?? root;
    const verifyWorktreeActivity = (directory: string, created: boolean) => {
      if (directory === root || directory === projectRoot) return;
      const verified = inspectGitCheckoutObservation(projectRoot, directory);
      if (
        !verified ||
        verified.directory === projectRoot ||
        verified.directory === root ||
        (created && verified.directory !== directory)
      )
        return;
      return verified;
    };
    const sources: ContextSources = {
      verifyWorktreeActivity(directory, created) {
        const checkout = verifyWorktreeActivity(directory, created);
        return checkout?.checkoutIdentity
          ? { directory: checkout.directory, checkoutIdentity: checkout.checkoutIdentity }
          : undefined;
      },
      freezeSessionSystem: true,
      async modelEnvironment(activity, taskActivity, activityCheckoutIdentity) {
        const observed =
          activity && activity !== root && activityCheckoutIdentity
            ? verifyWorktreeActivity(activity, false)
            : undefined;
        const checkout =
          observed && observed.checkoutIdentity === activityCheckoutIdentity
            ? { directory: observed.directory, branch: observed.branch }
            : inspectGitCheckout(projectRoot, root);
        const taskWorktrees: NonNullable<
          Awaited<ReturnType<NonNullable<ContextSources['modelEnvironment']>>>['taskWorktrees']
        >[number][] = [];
        if (taskActivity?.length) {
          const inspected = new Map<string, ReturnType<typeof verifyWorktreeActivity>>();
          for (const { directory, status, priorRun, checkoutIdentity } of taskActivity) {
            const key = JSON.stringify([directory, status]);
            if (!inspected.has(key))
              inspected.set(key, verifyWorktreeActivity(directory, status === 'created'));
            const verified = inspected.get(key);
            if (!verified || !checkoutIdentity || verified.checkoutIdentity !== checkoutIdentity)
              continue;
            const existing = taskWorktrees.find(
              ({ directory }) => directory === verified.directory,
            );
            if (existing) {
              if (status === 'used' && existing.priorRun === priorRun) existing.status = status;
            } else if (taskWorktrees.length < 3)
              taskWorktrees.push({
                directory: verified.directory,
                branch: verified.branch,
                status,
                ...(priorRun && { priorRun }),
              });
          }
        }
        return {
          ...(options.workingEnvironment ?? { platform: process.platform }),
          projectRoot,
          cwd: root,
          checkout: checkout ?? undefined,
          ...(taskWorktrees.length && { taskWorktrees }),
          permissionMode: await options.readPermissionMode?.().catch(() => undefined),
        };
      },
      capture: (request, selection) => captureSources([request], selection),
      captureBatch: captureSources,
    };
    const extensions: Extension[] = [];
    if (files && !externalFiles)
      extensions.push(
        defineExtension({
          id: 'builtin.files',
          version: '1',
          apiMajor: 1,
          tools: createFileTools(files),
        }),
      );
    if (
      configured.length ||
      selectedEntries.length ||
      unavailablePluginPins.length ||
      selectedToolIds.some((id) => skillIds.includes(id))
    ) {
      registerSkillReadTool(tools.find((tool) => tool.id === 'skills.load')!);
      extensions.push(defineExtension({ id: 'builtin.skills', version: '1', apiMajor: 1, tools }));
    }
    const actualTools = new Map([
      ...(externalFiles ?? []).map((tool) => [tool.id, tool] as const),
      ...[...extensions, ...externalExtensions].flatMap((extension) =>
        (extension.tools ?? []).map((tool) => [tool.id, tool] as const),
      ),
    ]);
    for (const selected of options.toolConfigurations ?? []) {
      if (!selectedToolIds.includes(String(selected.id))) continue;
      if (
        selected.definitionVersion !== undefined &&
        actualTools.has(String(selected.id)) &&
        selected.definitionVersion !== actualTools.get(String(selected.id))?.version
      )
        throw new AgentError('tool_definition_version_unavailable');
    }
    const snapshotFacts = {
      tools: [
        ...(externalFiles ?? [])
          .filter((tool) => selectedToolIds.includes(tool.id))
          .map((tool) => ({
            id: tool.id,
            definitionVersion: tool.version,
            extensionId: 'builtin.files',
          })),
        ...[...extensions, ...externalExtensions].flatMap(
          (extension) =>
            extension.tools
              ?.filter((tool) => selectedToolIds.includes(tool.id))
              .map((tool) => ({
                id: tool.id,
                definitionVersion: tool.version,
                extensionId: extension.id,
              })) ?? [],
        ),
      ],
      skills: [
        ...selectedEntries.map((entry) => ({
          id: configuredId(entry) ?? entry.id,
          version: entry.version,
          requiredCapabilities: entry.requiredCapabilities,
        })),
        ...unavailablePluginPins.map((pin) => ({
          id: pin.id,
          version: pin.digest,
          requiredCapabilities: recoverySkillCapabilities(
            options.recoveredPluginSkills?.actualCapabilities,
            pin,
          ),
        })),
      ].sort(bySkillId),
      allowedCapabilities: allowed,
    };
    const projectSkillBindings = selectedEntries.flatMap((entry) => {
      const id = configuredId(entry) ?? entry.id;
      const path = relative(root, entry.location);
      return isAbsolute(entry.location) &&
        path &&
        !isAbsolute(path) &&
        path !== '..' &&
        !path.startsWith(`..${sep}`) &&
        !skillSource.installedBinding(entry) &&
        configured.find((skill) => skill.id === id)?.digest === undefined
        ? [{ id, source: digest(entry.id), path }]
        : [];
    });
    return {
      extensions,
      toolIds: [...selectedToolIds],
      readSkillFile,
      sources,
      knowledgeScope: skillSource.knowledgeScope,
      skillConfigurations: [
        ...configured
          .filter((entry) => selectedIds.has(String(entry.id)))
          .map((entry): NamedConfiguration => ({ ...entry, id: String(entry.id) })),
        ...[
          ...selectedBindings.flatMap(({ id, installed, version }): NamedConfiguration[] =>
            installed
              ? [
                  {
                    id,
                    path: installed.pluginSnapshotPath ?? installed.path,
                    digest: version,
                    options: installed.plugin
                      ? { managedPluginSkill: true }
                      : { installedUserSkill: true },
                  },
                ]
              : [],
          ),
          ...unavailablePluginPins.map(({ id, path, digest }) => ({
            id,
            path,
            digest,
            options: { managedPluginSkill: true },
          })),
        ].sort(bySkillId),
      ],
      dispose,
      projectSkillBindings,
      snapshotFacts: { ...snapshotFacts, digest: digest(JSON.stringify(snapshotFacts)) },
    };
  } catch (error) {
    try {
      await dispose();
    } catch (cleanupError) {
      throw new ConfigurationPreparationCleanupError({
        originalError: error,
        cleanupError,
        resources: { files, skills, project },
      });
    }
    if (error instanceof AgentError) throw error;
    throw new AgentError(error instanceof SkillError ? error.code : 'assembly_unavailable');
  }
}

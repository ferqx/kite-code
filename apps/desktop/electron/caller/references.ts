import { ClientError } from '@kite-ai/client';
import { pluginApp } from '@kite-ai/plugins';
import { managedPluginSkillId } from '@kite-ai/service/agent-plugins';
import type { DesktopEditor } from '../../src/file-changes-bridge';
import type { NativeCreation, NativeRequest, NativeResult } from '../../src/native-bridge';
import type { NativeInstalledPlugin } from '../../src/plugin-bridge';
import {
  type NativeDraftReferencesRequest,
  type NativeDraftReferencesResult,
  type NativePromptReference,
  type NativePromptReferencesRequest,
  type NativePromptReferencesResult,
  nativeReferenceMatches,
} from '../../src/prompt-references-bridge';
import { isNativeBuiltinSkill } from '../../src/skills-bridge';
import type { DesktopFileApplicationHost } from '../desktop-file-applications';
import type { EditorHandoff } from '../editor';
import { openEditor as launchEditor } from '../editor';
import { nativeText } from '../native-copy';
import { searchPromptFiles } from '../prompt-reference-files';
import type { PreviewRequestInputs } from './contracts';
import type { NativeCaller } from './core';

function connectablePluginServers(plugin: NativeInstalledPlugin) {
  return plugin.mcp.flatMap(({ name, available, serverId }) =>
    available && serverId && !plugin.disabledComponents?.mcp?.includes(name) ? [serverId] : [],
  );
}

export async function promptReferenceScope(
  this: NativeCaller,
  request: NativePromptReferencesRequest | NativeDraftReferencesRequest,
) {
  const { generation, expectedStoreId: storeId, workspaceId, sessionId } = request;
  const preparing = sessionId === 'new-conversation';
  const selection = preparing ? this.pluginDraftSelection : this.controller.snapshot;
  if (preparing) await this.pluginDraftWorkspaceCheck;
  const assertScope = () => {
    this.assertGeneration(generation);
    if (this.client.serverInfo?.storeId !== storeId || this.observationUnavailable)
      throw new ClientError('native_selection_changed');
    if (preparing) {
      if (
        selection !== this.pluginDraftSelection ||
        (workspaceId !== undefined && workspaceId !== this.pluginDraftWorkspaceId)
      )
        throw new ClientError('native_selection_changed');
    } else {
      const visible = this.controller.snapshot;
      if (
        !visible ||
        workspaceId === undefined ||
        this.selected !== sessionId ||
        visible.sessionId !== sessionId ||
        visible.view.storeId !== storeId ||
        visible.view.session.workspaceId !== workspaceId ||
        visible.workspaceUnavailable ||
        visible.view.session.deletedAt !== null ||
        visible.view.session.parentSessionId !== null
      )
        throw new ClientError('native_selection_changed');
    }
  };
  return assertScope;
}

export async function readGlobalPromptSkills(
  this: NativeCaller,
  storeId: string,
  signal: AbortSignal,
  assertScope: () => void,
) {
  let page = await this.client.listUserSkills({ storeId, signal });
  const revision = page.revision;
  const entries = [];
  for (;;) {
    assertScope();
    signal.throwIfAborted();
    if (page.availability !== 'available') {
      throw new ClientError('prompt_references_unavailable');
    }
    entries.push(
      ...page.entries.filter(
        (entry) =>
          entry.enabled &&
          entry.state === 'available' &&
          (entry.source?.scope === 'user' || isNativeBuiltinSkill(entry)),
      ),
    );
    if (page.complete) return entries;
    page = await this.client.listUserSkills({
      storeId,
      signal,
      revision,
      afterId: page.nextAfterId!,
    });
  }
}

export async function readDraftReferences(
  this: NativeCaller,
  request: NativeDraftReferencesRequest,
): Promise<NativeDraftReferencesResult> {
  const assertScope = await this.promptReferenceScope(request);
  assertScope();
  // Distinguish a missing identity in a verified catalogue from an unavailable catalogue.
  const readSkills = async () => {
    if (!request.ids.some((id) => id.startsWith('skill:'))) return [];
    const signal = AbortSignal.timeout(3200);
    if (!request.workspaceId)
      return (await this.readGlobalPromptSkills(request.expectedStoreId, signal, assertScope)).map(
        (entry) => `skill:${entry.id}`,
      );
    const catalogue = await this.client
      .listAllSkills(request.workspaceId, {
        storeId: request.expectedStoreId,
        signal,
      })
      .catch(() => undefined);
    assertScope();
    if (catalogue?.availability !== 'available') {
      const globalIds = (
        await this.readGlobalPromptSkills(
          request.expectedStoreId,
          AbortSignal.timeout(3200),
          assertScope,
        )
      ).map((entry) => `skill:${entry.id}`);
      // A missing project catalogue cannot invalidate existing project references.
      if (request.ids.some((id) => id.startsWith('skill:') && !globalIds.includes(id)))
        throw new ClientError('prompt_references_unavailable');
      return globalIds;
    }
    return catalogue.entries
      .filter((entry) => entry.enabled && entry.state === 'available')
      .map((entry) => `skill:${entry.id}`);
  };
  const readPlugins = async () => {
    if (!request.ids.some((id) => id.startsWith('plugin:'))) return [];
    const catalogue = await this.agentPlugins?.invoke(
      {
        method: 'settings.plugins.list',
        generation: request.generation,
        expectedStoreId: request.expectedStoreId,
      },
      undefined,
      { includeAccounts: true },
    );
    if (catalogue?.kind !== 'settings.plugins.list')
      throw new ClientError('prompt_references_unavailable');
    return catalogue.plugins
      .filter((entry) => {
        if (!entry.enabled) return false;
        if (!pluginApp(entry.marketplaceEntryId)) return !!request.workspaceId;
        if (entry.account === 'unavailable' && request.ids.includes(`plugin:${entry.pluginId}`))
          throw new ClientError('prompt_references_unavailable');
        return entry.account === 'authorized' && connectablePluginServers(entry).length > 0;
      })
      .map((entry) => `plugin:${entry.pluginId}`);
  };
  const [skills, plugins] = await Promise.all([readSkills(), readPlugins()]);
  assertScope();
  const available = new Set([...skills, ...plugins]);
  return {
    kind: 'input.references.resolve',
    unavailableIds: request.ids.filter((id) => !available.has(id)),
  };
}

export async function readPromptReferences(
  this: NativeCaller,
  request: NativePromptReferencesRequest,
): Promise<NativePromptReferencesResult> {
  const { generation, expectedStoreId: storeId, workspaceId, sessionId, query } = request;
  const preparing = sessionId === 'new-conversation';
  const assertScope = await this.promptReferenceScope(request);
  assertScope();
  this.referenceRead?.abort();
  const abort = new AbortController();
  this.referenceRead = abort;
  const timer = setTimeout(() => abort.abort(), 6400);
  const signal = abort.signal;
  const projectSignal = AbortSignal.any([signal, AbortSignal.timeout(3200)]);
  const hasQuery = Boolean(query.trim());
  const previewLimit = hasQuery ? 4 : 1;
  try {
    const files = async () => {
      if (!workspaceId || !this.localFileReferences) return [];
      const workspace = this.workspaceObservation?.workspaces.find(
        (item) => item.id === workspaceId,
      );
      const root = preparing
        ? workspace
        : await this.client.getSessionExecutionRoot(sessionId, {
            storeId,
            workspaceId,
            signal,
          });
      assertScope();
      if (!root) return [];
      const matches = await searchPromptFiles(
        root.rootUri,
        query,
        this.referenceProtectedRoots,
        signal,
      );
      return matches.slice(0, previewLimit);
    };
    const pluginMatches = async (includeAccounts = false) => {
      const result = await this.agentPlugins?.invoke(
        {
          method: 'settings.plugins.list',
          generation,
          expectedStoreId: storeId,
        },
        undefined,
        includeAccounts ? { includeAccounts: true } : undefined,
      );
      assertScope();
      return result?.kind === 'settings.plugins.list'
        ? result.plugins.filter(
            (plugin) =>
              plugin.enabled &&
              (!!workspaceId || !!pluginApp(plugin.marketplaceEntryId)) &&
              nativeReferenceMatches(
                query,
                plugin.pluginId,
                plugin.manifest.name,
                plugin.manifest.description,
              ),
          )
        : [];
    };
    let cacheable = true;
    const matching = pluginMatches().catch(() => {
      cacheable = false;
      return [];
    });
    const availableSkills = (async () => {
      if (workspaceId) {
        const catalogue = await this.client
          .listAllSkills(workspaceId, { storeId, signal: projectSignal })
          .catch(() => undefined);
        assertScope();
        if (catalogue?.availability === 'available')
          return catalogue.entries.filter((entry) => entry.enabled && entry.state === 'available');
        // A project may still require access preparation. Never read its files
        // or infer project skills from a failed catalogue.
        cacheable = false;
        signal.throwIfAborted();
      }
      return this.readGlobalPromptSkills(storeId, signal, assertScope);
    })();
    const skillEntries = availableSkills.then((entries) =>
      entries.flatMap((item): NativePromptReference[] =>
        item.name &&
        nativeReferenceMatches(query, item.id, item.name, item.description ?? undefined)
          ? [
              {
                kind: 'skill',
                id: item.id,
                name: item.name,
                source: isNativeBuiltinSkill(item)
                  ? 'builtin'
                  : item.source?.scope === 'project'
                    ? 'workspace'
                    : item.source?.scope,
                detail: item.description?.replace(/\s+/gu, ' ').slice(0, 180),
              },
            ]
          : [],
      ),
    );
    const plugins = async () => {
      const matchingPlugins = await matching;
      if (!matchingPlugins.length) return [];
      const needsMcp =
        workspaceId &&
        matchingPlugins.some(
          (plugin) =>
            !pluginApp(plugin.marketplaceEntryId) && connectablePluginServers(plugin).length,
        );
      const needsAccounts = matchingPlugins.some((plugin) => pluginApp(plugin.marketplaceEntryId));
      const readiness =
        workspaceId && needsMcp
          ? await this.client
              .getPluginReadiness(workspaceId, storeId, { signal: projectSignal })
              .catch(() => {
                cacheable = false;
                return undefined;
              })
          : undefined;
      const availableSkillIds = new Set(
        matchingPlugins.some((plugin) => plugin.skills.length)
          ? (await availableSkills.catch(() => [])).map((entry) => entry.id)
          : [],
      );
      const observed = new Map(matchingPlugins.map((plugin) => [plugin.pluginId, plugin.revision]));
      const current = await pluginMatches(needsAccounts);
      assertScope();
      signal.throwIfAborted();
      const ready = new Set(readiness?.readyServerIds);
      const readyPlugins: NativePromptReference[] = [];
      const connectionActions: NativePromptReferencesResult['entries'][number][] = [];
      for (const plugin of current) {
        if (observed.get(plugin.pluginId) !== plugin.revision) continue;
        const serverIds = connectablePluginServers(plugin);
        const detail = {
          id: plugin.pluginId,
          name: plugin.manifest.name,
          detail: plugin.manifest.description?.replace(/\s+/gu, ' ').slice(0, 180),
        };
        const readySkill = plugin.skills.some(
          ({ name }) =>
            !plugin.disabledComponents?.skill?.includes(name) &&
            availableSkillIds.has(managedPluginSkillId(plugin.pluginId, name)),
        );
        if (pluginApp(plugin.marketplaceEntryId)) {
          // Referencing a global app does not select it for a workspace or grant execution.
          cacheable = false;
          if (!serverIds.length) continue;
          if (plugin.account === 'authorized')
            readyPlugins.push({
              kind: 'plugin',
              ...detail,
              detail: nativeText('authorizedConnectionCheckedOnUse'),
            });
          else if (!preparing && (plugin.account === 'missing' || plugin.account === 'reauth'))
            connectionActions.push({ kind: 'plugin-connection', ...detail });
        } else if (readySkill || serverIds.some((id) => ready.has(id)))
          readyPlugins.push({ kind: 'plugin', ...detail });
        else if (!preparing && readiness && serverIds.length)
          connectionActions.push({ kind: 'plugin-connection', ...detail });
      }
      // Recheck connection actions whenever the user returns to the menu.
      if (connectionActions.length) cacheable = false;
      return hasQuery
        ? [...readyPlugins.slice(0, previewLimit), ...connectionActions.slice(0, previewLimit)]
        : [...readyPlugins, ...connectionActions];
    };
    const groups = await Promise.allSettled([files(), skillEntries, plugins()]);
    assertScope();
    if (this.referenceRead !== abort) throw new ClientError('native_selection_changed');
    return {
      kind: 'input.references.search',
      entries: groups.flatMap((group) => (group.status === 'fulfilled' ? group.value : [])),
      ...(!cacheable || signal.aborted || groups.some((group) => group.status === 'rejected')
        ? { cacheable: false }
        : {}),
    };
  } finally {
    clearTimeout(timer);
    if (this.referenceRead === abort) this.referenceRead = undefined;
  }
}

export function invalidatePromptReferences(this: NativeCaller, refreshPluginCatalogue = true) {
  this.promptReferenceRevision++;
  if (refreshPluginCatalogue) this.pluginCatalogueRevision++;
  this.changed();
}

export async function lookupCreation(
  this: NativeCaller,
  commandId: string,
): Promise<NativeCreation> {
  const original = this.creations.get(commandId) ?? this.requirePrivateData().creation(commandId);
  if (!original) throw new ClientError('creation_intent_missing');
  if (original.input.expectedStoreId !== this.client.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const command = await this.client.getCommand(commandId);
  if (!command) return original;
  if (
    command.id !== commandId ||
    command.sessionId !== original.input.sessionId ||
    command.originStoreId !== original.input.expectedStoreId ||
    command.kind !== 'session.create'
  )
    throw new ClientError('creation_identity_mismatch');
  let value = original;
  if (command.status === 'applied') {
    if (
      !command.receipt ||
      typeof command.receipt !== 'object' ||
      Array.isArray(command.receipt) ||
      command.receipt.sessionId !== original.input.sessionId
    )
      throw new ClientError('creation_identity_mismatch');
    const view = await this.client.getView(original.input.sessionId);
    if (
      view.storeId !== original.input.expectedStoreId ||
      view.session.id !== original.input.sessionId ||
      view.session.workspaceId !== original.input.workspaceId ||
      view.session.parentSessionId !== null ||
      view.session.deletedAt !== null
    )
      throw new ClientError('creation_identity_mismatch');
    value = this.requirePrivateData().finish(commandId, 'created');
  } else if (command.status === 'rejected')
    value = this.requirePrivateData().finish(commandId, 'rejected');
  this.creations.set(commandId, value);
  this.changed();
  return value;
}

export async function openEditor(
  this: NativeCaller,
  editor: 'vscode' | 'zed' | 'textedit',
  target: string,
  line?: number,
  handoff?: EditorHandoff,
): Promise<void> {
  if (this.closed) throw new ClientError('native_draining');
  await launchEditor(editor, target, this.processes, line, handoff);
}

export async function listFileApplications(
  this: NativeCaller,
  generation: number,
  host: DesktopFileApplicationHost,
) {
  this.assertGeneration(generation);
  const result = await this.fileApplications.list(host);
  this.assertGeneration(generation);
  return result;
}

export function openFileApplication(
  this: NativeCaller,
  editor: DesktopEditor,
  target: string,
  line: number | undefined,
  host: DesktopFileApplicationHost,
  check: () => void,
) {
  if (this.closed) throw new ClientError('native_draining');
  return this.fileApplications.open(editor, target, line, host, check);
}

export async function openChangedFile(
  this: NativeCaller,
  request: Extract<NativeRequest, { method: 'fileChanges.open' }>,
  perform: (
    editor: DesktopEditor,
    target: string,
    line: undefined,
    check: () => void,
  ) => Promise<void>,
) {
  await this.drainRefresh();
  this.assertGeneration(request.generation);
  this.availableWorkspaceScope(this.selected ?? '');
  await this.fileChanges.open(request.changeId, request.editor, perform);
  this.assertGeneration(request.generation);
}

export async function openMessageFile(
  this: NativeCaller,
  request: Extract<NativeRequest, { method: 'messageFile.open' }>,
  perform: (
    editor: DesktopEditor,
    target: string,
    line: number | undefined,
    check: () => void,
  ) => Promise<void>,
) {
  await this.drainRefresh();
  this.messagePreviewScope(request.generation, request);
  await this.fileChanges.openMessageFile(request, perform);
  this.assertGeneration(request.generation);
}

export async function submitLocalPreview(
  this: NativeCaller,
  request: Extract<NativeRequest, { method: 'localPreview.submit' }>,
  content: string,
  check: () => Promise<void>,
  inputs: PreviewRequestInputs,
): Promise<NativeResult> {
  if (request.intent.files?.length || request.intent.images?.length)
    throw new ClientError('local_preview_request_invalid');
  return this.invoke(
    {
      method: 'submit',
      generation: request.generation,
      sessionId: request.sessionId,
      intent: { ...request.intent, content },
    },
    check,
    inputs,
  );
}

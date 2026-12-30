import { ClientError } from '@kite-ai/client';
import { editableUserMessage } from '../../src/message-edit';
import { forkReplySource } from '../../src/message-fork';
import type { NativeRequest, NativeResult } from '../../src/native-bridge';
import { nativeHasUnsettledWork } from '../../src/native-execution-observation';
import { previousSessionEffort } from '../../src/native-model-preference-bridge';
import { nativeReadDeadline } from '../../src/native-read-deadline';
import { isWorkspaceDisplayName } from '../../src/native-workspace-name-policy';
import type { NativeInstalledPlugin } from '../../src/plugin-bridge';
import type { NativeCaller } from './core';
import { readSidebarSearchDirectory } from './directory';
import { invokeMessages, withReferenceSpans } from './messages';
import { projectSkill } from './project-skill';
import { listProjectSkills } from './project-skills';
import type { RequestContext } from './request';
import { sidebarPages } from './sidebar-pages';

// An approval or permission change can revoke the snapshot while Git is
// loading. The replacement GET may still be waiting behind the refresh timer.
async function joinSelectionRefresh(
  caller: NativeCaller,
  generation: number,
  selection: number,
  sessionId: string,
) {
  const signal = caller.observer?.signal;
  const until = Date.now() + 2500;
  while (
    !caller.controller.snapshot &&
    caller.generation === generation &&
    caller.selection === selection &&
    caller.selected === sessionId &&
    signal &&
    !signal.aborted &&
    !caller.closed &&
    !caller.observationUnavailable
  ) {
    const remaining = until - Date.now();
    if (remaining <= 0) throw Error('native_read_timeout');
    if (!caller.refreshing && !caller.executionRefreshing && caller.refreshRequested) {
      clearTimeout(caller.refreshTimer);
      caller.refreshTimer = undefined;
      caller.scheduleSelectionRefresh(signal);
    }
    const pending = caller.refreshing ?? caller.executionRefreshing;
    if (!pending) break;
    await nativeReadDeadline(pending, remaining);
  }
}

/** The same local evidence as the composer. A failed read leaves status unknown. */
async function readyPluginServers(
  caller: NativeCaller,
  scope: { generation: number; expectedStoreId: string; workspaceId: string; sessionId?: string },
) {
  const result = await caller.client
    .getPluginReadiness(scope.workspaceId, scope.expectedStoreId, {
      signal: AbortSignal.timeout(3200),
    })
    .catch(() => undefined);
  if (
    caller.closed ||
    caller.generation !== scope.generation ||
    caller.client.serverInfo?.storeId !== scope.expectedStoreId ||
    (scope.sessionId && caller.selected !== scope.sessionId)
  )
    throw new ClientError('plugin_mcp_scope_changed');
  return result && new Set(result.readyServerIds);
}

export async function invokeSettings(
  this: NativeCaller,
  request: Exclude<NativeRequest, { method: 'attach' }>,
  context: RequestContext,
): Promise<NativeResult> {
  const { generation } = context;
  let result: NativeResult;
  switch (request.method) {
    case 'settings.googleWorkspace.read':
    case 'settings.googleWorkspace.import':
    case 'settings.googleWorkspace.connect':
    case 'settings.googleWorkspace.disconnect':
      if (!this.agentPlugins) throw new ClientError('native_host_operation_unavailable');
      result = await this.agentPlugins.invokeGoogleWorkspace(request);
      if (request.method !== 'settings.googleWorkspace.read')
        this.invalidatePromptReferences(false);
      return result;
    case 'settings.plugins.publicTools':
      if (!this.agentPlugins) throw new ClientError('native_host_operation_unavailable');
      return this.agentPlugins.invoke(request);
    case 'settings.plugins.account':
      if (!this.agentPlugins) throw new ClientError('native_host_operation_unavailable');
      result = await this.agentPlugins.invoke(request);
      if (
        request.operation !== 'status' &&
        request.operation !== 'tools' &&
        (result?.kind !== 'settings.plugins.mcp.submission' ||
          result.submission.phase !== 'pending')
      )
        this.invalidatePromptReferences();
      return result;
    case 'settings.plugins.mcp.tools':
    case 'settings.plugins.mcp.skills':
    case 'settings.plugins.mcp.skill':
    case 'settings.plugins.mcp.read':
    case 'settings.plugins.mcp.submit':
    case 'settings.plugins.mcp.lookup':
    case 'settings.plugins.mcp.cancel':
    case 'settings.plugins.mcp.credential':
    case 'settings.plugins.mcp.packageConfiguration':
    case 'settings.plugins.mcp.python':
      if (!this.agentPlugins) throw new ClientError('native_host_operation_unavailable');
      result = await this.agentPlugins.invokeMcp(request, this.mcp);
      if (
        request.method === 'settings.plugins.mcp.read' &&
        result.kind === 'settings.plugins.mcp'
      ) {
        const ready = await readyPluginServers(this, request);
        if (ready) return { ...result, ready: result.admitted && ready.has(result.serverId) };
      }
      if (
        request.method === 'settings.plugins.mcp.submit' ||
        request.method === 'settings.plugins.mcp.cancel' ||
        request.method === 'settings.plugins.mcp.credential' ||
        request.method === 'settings.plugins.mcp.packageConfiguration' ||
        request.method === 'settings.plugins.mcp.python'
      )
        this.invalidatePromptReferences();
      return result;
    case 'settings.plugins.list':
    case 'settings.plugins.registration':
    case 'settings.plugins.marketplace.registration':
    case 'settings.plugins.marketplace.inspect':
    case 'settings.plugins.setEnabled':
    case 'settings.plugins.setComponentEnabled':
    case 'settings.plugins.rollback':
    case 'settings.plugins.close':
    case 'settings.plugins.inspect':
    case 'settings.plugins.install':
    case 'settings.plugins.checkUpdate':
    case 'settings.plugins.update':
    case 'settings.plugins.remove':
    case 'settings.plugins.skill.preview':
    case 'settings.plugins.skill.document':
    case 'settings.plugins.skill.register':
      if (!this.agentPlugins) throw new ClientError('native_host_operation_unavailable');
      if (request.method === 'settings.plugins.close') {
        await this.agentPlugins.invoke(request);
        this.mcp.release();
        return null;
      }
      result = await this.agentPlugins
        .invoke(
          request,
          'progressId' in request && request.progressId
            ? (progress) => {
                if (!this.closed)
                  this.emit({
                    kind: 'settings.plugins.progress',
                    generation: request.generation,
                    expectedStoreId: request.expectedStoreId,
                    workspaceId: request.workspaceId,
                    progressId: request.progressId!,
                    progress,
                  });
              }
            : undefined,
          { includeAccounts: true },
        )
        .catch((error: unknown) => {
          if (request.method === 'settings.plugins.remove') this.invalidatePromptReferences();
          throw error;
        });
      if (
        request.method === 'settings.plugins.install' ||
        request.method === 'settings.plugins.update' ||
        request.method === 'settings.plugins.remove' ||
        request.method === 'settings.plugins.rollback' ||
        request.method === 'settings.plugins.skill.register'
      )
        this.invalidatePromptReferences();
      else if (
        request.method === 'settings.plugins.setEnabled' ||
        request.method === 'settings.plugins.setComponentEnabled'
      )
        this.invalidatePromptReferences(false);
      if (
        request.workspaceId &&
        result?.kind === 'settings.plugins.list' &&
        result.plugins.some(
          (plugin) =>
            plugin.enabled && plugin.mcp.some((server) => server.available && server.serverId),
        )
      ) {
        const scope = {
          generation: request.generation,
          expectedStoreId: request.expectedStoreId,
          workspaceId: request.workspaceId,
        };
        const ready = await readyPluginServers(this, scope);
        if (ready)
          return {
            ...result,
            plugins: result.plugins.map((plugin: NativeInstalledPlugin) => {
              const mcp = plugin.mcp.map((server) => ({
                ...server,
                ready:
                  plugin.enabled &&
                  server.available &&
                  !plugin.disabledComponents?.mcp?.includes(server.name) &&
                  !!server.serverId &&
                  ready.has(server.serverId),
              }));
              // This list was projected before the authenticated live check could repair the receipt.
              const completedNow = plugin.installationComplete === false && mcp[0]?.ready;
              return { ...plugin, ...(completedNow && { installationComplete: true }), mcp };
            }),
          };
      }
      return result;
    case 'settings.skills.setEnabled': {
      const setEnabled = this.setUserSkillEnabled;
      if (!setEnabled) throw new ClientError('native_host_operation_unavailable');
      return this.serializeSettingsMutation(async () => {
        if (this.closed || this.generation !== request.generation)
          throw new ClientError('native_generation_changed');
        if (this.client.serverInfo?.storeId !== request.expectedStoreId)
          throw new ClientError('store_identity_mismatch');
        await setEnabled({
          expectedStoreId: request.expectedStoreId,
          skillId: request.skillId,
          revision: request.revision,
          enabled: request.enabled,
        });
        this.invalidatePromptReferences(false);
        return null;
      });
    }
    case 'settings.skills.project.document':
      return projectSkill(this, request);
    case 'settings.skills.project.change':
      return this.serializeSettingsMutation(() => projectSkill(this, request));
    case 'settings.skills.projects':
      return listProjectSkills(this, request);
    case 'settings.skills.open':
      result = await this.skills.open(request);
      break;
    case 'settings.skills.document':
      result = await this.skills.document(request);
      break;
    case 'settings.skills.document.close':
      this.skills.closeDocument(request.readId);
      result = null;
      break;
    case 'settings.skills.next':
      result = await this.skills.next(request.readId);
      break;
    case 'settings.skills.close':
      this.skills.close(request.readId);
      result = null;
      break;
    case 'settings.skills.openFile':
    case 'settings.skills.reveal':
      if (!this.skillMarketplace) throw new ClientError('skill_marketplace_unavailable');
      await this.skillMarketplace.showDocument(
        request.selection,
        request.method === 'settings.skills.reveal',
      );
      result = null;
      break;
    case 'settings.skills.uninstall': {
      if (!this.skillMarketplace) throw new ClientError('skill_marketplace_unavailable');
      if (this.skillMutation) throw new ClientError('skill_marketplace_mutation_busy');
      const promise = this.skillMarketplace.uninstall(request.selection).then((result) => ({
        kind: 'settings.skills.uninstall' as const,
        result,
      }));
      this.skillMutation = promise;
      try {
        result = await promise;
        this.invalidatePromptReferences();
      } finally {
        this.skillMutation = undefined;
      }
      break;
    }
    case 'settings.userMcp.read':
      return this.userMcp.read();
    case 'settings.userMcp.close':
      this.userMcp.release();
      return this.state();
    case 'settings.userMcp.submit':
      return this.userMcp.submit(request.observationId, request.operation);
    case 'settings.userMcp.lookup':
      return this.userMcp.lookup(request.commandId);
    case 'settings.userMcp.cancel':
      return this.userMcp.cancel(request.commandId);
    case 'settings.userMcp.clear':
      this.userMcp.clear(request.commandId);
      return this.state();
    case 'settings.userMcp.tools':
      return this.userMcp.tools(
        request.observationId,
        request.serverId,
        request.connectionGeneration,
        request.afterIndex,
      );
    case 'settings.workspaceMcp.read':
      return this.mcp.workspaceDirectory(request);
    case 'settings.workspaceMcp.review':
      return this.mcp.workspaceReview(request);
    case 'settings.mcp.read':
      result = await this.mcp.read();
      break;
    case 'settings.mcp.close':
      this.mcp.release();
      result = null;
      break;
    case 'settings.mcp.sources':
      result = await this.mcp.sources(request.observationId, request.afterId);
      break;
    case 'settings.mcp.snapshots':
      result = await this.mcp.snapshots(request.observationId, request.afterKey);
      break;
    case 'settings.mcp.auth':
      result = await this.mcp.auth(request.observationId, request.serverId);
      break;
    case 'settings.mcp.removePreview':
      result = await this.mcp.removePreview(request.observationId, request.serverId, request.scope);
      break;
    case 'settings.mcp.submit':
      result = await this.mcp.submit(request.observationId, request.operation);
      break;
    case 'settings.mcp.lookup':
      result = await this.mcp.lookup(request.commandId);
      break;
    case 'settings.mcp.cancel':
      result = await this.mcp.cancel(request.commandId);
      break;
    case 'settings.mcp.clear':
      this.mcp.clear(request.commandId);
      result = null;
      break;
    case 'settings.mcp.tools':
      result = await this.mcp.tools(request.observationId, request.recordKey, request.startIndex);
      break;
    case 'settings.mcp.descriptor':
      result = await this.mcp.descriptor(
        request.observationId,
        request.recordKey,
        request.index,
        request.readId,
      );
      break;
    case 'settings.mcp.descriptor.read':
      result = this.mcp.descriptorRead(request.readId, request.offset, request.limit);
      break;
    case 'settings.mcp.descriptor.close':
      this.mcp.descriptorClose(request.readId);
      result = null;
      break;
    case 'interactions.next': {
      this.selectScope(this.selected ?? '');
      await this.controller.nextInteractionPage(request.viewGeneration, request.afterId);
      result = this.state();
      break;
    }
    case 'interactions.close':
      this.controller.cancelInteractionRead(request.viewGeneration);
      result = null;
      break;
    case 'fileRecovery.list':
      result = await this.fileRecovery.list(request.readId, request.afterKey);
      break;
    case 'fileRecovery.detail':
      result = await this.fileRecovery.detail(
        request.pointId,
        request.readId,
        request.inputRevision,
      );
      break;
    case 'fileRecovery.status':
      result = await this.fileRecovery.status(request.pointId, request.restoreId, request.readId);
      break;
    case 'fileRecovery.begin':
      result = await this.fileRecovery.begin(
        request.observationId,
        request.scope,
        request.title,
        request.inputRevision,
      );
      break;
    case 'fileRecovery.continue':
      result = await this.fileRecovery.continue(request.intentId);
      break;
    case 'fileRecovery.lookup':
      result = await this.fileRecovery.lookup(request.intentId, request.readId);
      break;
    case 'fileRecovery.listSaved':
      result = await this.fileRecovery.saved();
      break;
    case 'fileRecovery.close':
      this.fileRecovery.close(request.readId);
      result = null;
      break;
    case 'session.observe':
      result = await this.sessions.observe(request.sessionId);
      break;
    case 'messageEdit.cancel':
      this.messageEdit.cancel(request);
      result = null;
      break;
    case 'messageEdit.lookup': {
      result = await this.messageEdit.lookup(request);
      if (result.phase === 'applied') this.refreshAcceptedEdit(request.sessionId);
      break;
    }
    case 'messageEdit.send': {
      const { view } = this.writableScope(request.sessionId);
      const selection = this.selection;
      const message = this.observedMessages.get(request.messageId);
      if (
        !editableUserMessage(message) ||
        message.sessionId !== view.session.id ||
        view.session.parentSessionId !== null
      )
        throw new ClientError('message_edit_source_changed');
      const verify = () => {
        this.assertGeneration(generation);
        const current = this.messageReadSnapshot()?.view;
        const observed = this.observedMessages.get(message.id);
        if (
          selection !== this.selection ||
          this.selected !== request.sessionId ||
          this.wasSelectionDeleted(request.sessionId) ||
          this.client.serverInfo?.storeId !== view.storeId ||
          (current && current.session.contextSelectionId !== view.session.contextSelectionId) ||
          (observed && observed.seq !== message.seq)
        )
          throw new ClientError('message_edit_source_changed');
        const observedView = current ?? view;
        if (nativeHasUnsettledWork(observedView.runs, observedView.executions))
          throw new ClientError('context_execution_unsettled');
      };
      result = await this.messageEdit.send(
        request,
        withReferenceSpans(this, [message])[0]!,
        view,
        verify,
      );
      if (result.phase === 'applied') this.refreshAcceptedEdit(request.sessionId);
      break;
    }
    case 'session.directory.observe':
      result = await this.sessions.observe(request.sessionId, 'directory');
      break;
    case 'session.directory.copyMarkdown':
      throw new ClientError('native_host_operation_unavailable');
    case 'session.message.fork': {
      const snapshot = this.messageReadSnapshot();
      const message = this.observedMessages.get(request.messageId);
      const source = forkReplySource(message);
      if (
        this.observationUnavailable ||
        this.permissionUnavailable ||
        request.viewSelection !== this.selection ||
        request.historyEpoch !== this.historyEpoch ||
        request.sessionId !== this.selected ||
        snapshot?.sessionId !== request.sessionId ||
        snapshot.view.session.parentSessionId !== null ||
        !source ||
        message?.sessionId !== request.sessionId
      )
        throw new ClientError('session_observation_changed');
      let model = request.modelSelection;
      if (!model) {
        const modelId = this.privateData?.modelRoute(snapshot.view.storeId, request.sessionId);
        const reasoningEffort = previousSessionEffort(snapshot.view, modelId);
        model = modelId
          ? { modelId, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) }
          : snapshot.view.forkModel;
      }
      const submission = await this.sessions.forkFromMessage(
        snapshot.view.session,
        { messageId: message.id, seq: message.seq },
        source,
        model,
      );
      result = { kind: 'session.message.fork.result', submission };
      break;
    }
    case 'session.directory.submit': {
      const mutation = request.mutation;
      const submission = await this.sessions.submitDirectory(
        request.observationId,
        mutation.kind,
        mutation.kind === 'rename' ? mutation.title : undefined,
      );
      this.assertGeneration(generation);
      this.acceptDirectorySessionMutation(submission);
      result = { kind: 'session.directory.result', submission };
      break;
    }
    case 'session.fork':
    case 'session.rename':
    case 'session.delete':
      if (this.permissionUnavailable || this.controller.snapshot?.sessionId !== this.selected)
        throw new ClientError('session_view_unavailable');
      result = await this.sessions.submit(
        request.observationId,
        request.method === 'session.fork'
          ? 'fork'
          : request.method === 'session.rename'
            ? 'rename'
            : 'delete',
        'title' in request ? request.title : undefined,
      );
      break;
    case 'lookupSessionMutation': {
      result = await this.sessions.lookup(request.commandId);
      this.assertGeneration(generation);
      const submission = this.sessions.directorySubmission(request.commandId);
      if (submission) {
        this.acceptDirectorySessionMutation(submission);
        result = { kind: 'session.directory.result', submission };
      } else {
        const fork = this.sessions.messageSubmission(request.commandId);
        if (fork) result = { kind: 'session.message.fork.result', submission: fork };
      }
      break;
    }
    case 'recovery.reports':
      result = await this.recovery.reports(request.readId);
      break;
    case 'recovery.prepare':
      result = await this.recovery.prepare(request.kind, request.targetId, request.readId);
      break;
    case 'recovery.submit':
      result = await this.recovery.submit(
        request.observationId,
        request.confirm,
        request.modelSelection,
      );
      break;
    case 'recovery.lookup':
      result = await this.recovery.lookup(request.commandId, request.readId);
      break;
    case 'recovery.close':
      this.recovery.close(request.readId);
      result = null;
      break;
    case 'context.read':
      result = await this.context.read(request.sessionId, false, request.readId);
      break;
    case 'context.next':
      result = await this.context.read(request.sessionId, true, request.readId);
      break;
    case 'context.close':
      this.context.close(request.readId);
      result = null;
      break;
    case 'context.results.next':
      result = await this.context.nextResults(request.observationId);
      break;
    case 'context.rewind':
      if (this.permissionUnavailable || this.controller.snapshot?.sessionId !== this.selected)
        throw new ClientError('context_view_unavailable');
      result = await this.context.rewind(request.observationId, request.boundary);
      break;
    case 'context.include':
      if (this.permissionUnavailable || this.controller.snapshot?.sessionId !== this.selected)
        throw new ClientError('context_view_unavailable');
      result = await this.context.include(
        request.observationId,
        request.executionId,
        request.resultRevision,
        request.scope,
      );
      break;
    case 'lookupContext':
      result = await this.context.lookup(request.commandId);
      break;
    case 'context.compress':
    case 'context.resetCompression':
      if (this.permissionUnavailable) throw new ClientError('context_view_unavailable');
      result = await this.context.maintainCompression(
        request.observationId,
        request.method === 'context.compress' ? 'compress' : 'reset',
        'focus' in request ? request.focus : undefined,
        request.method === 'context.compress'
          ? { modelId: request.modelId, reasoningEffort: request.reasoningEffort }
          : undefined,
      );
      break;
    case 'context.compressCurrent': {
      const snapshot = this.controller.snapshot;
      if (
        this.permissionUnavailable ||
        !snapshot ||
        snapshot.sessionId !== request.sessionId ||
        request.sessionId !== this.selected ||
        request.viewSelection !== this.selection
      )
        throw new ClientError('context_view_unavailable');
      result = await this.context.compressCurrent(
        request.sessionId,
        request.viewSelection,
        snapshot.view.session.contextSelectionId,
        request.commandId,
        { modelId: request.modelId, reasoningEffort: request.reasoningEffort },
      );
      break;
    }
    case 'lookupCompression':
      result = await this.context.lookupCompression(request.commandId);
      break;
    case 'state':
      result = this.state();
      break;
    case 'settings.storage.read': {
      const storeId = request.expectedStoreId;
      if (!this.readStorage || this.client.serverInfo?.storeId !== storeId)
        throw new ClientError('native_host_operation_unavailable');
      const usage = await this.readStorage();
      if (this.client.serverInfo?.storeId !== storeId)
        throw new ClientError('native_host_operation_unavailable');
      result = { kind: 'settings.storage', storeId, ...usage };
      break;
    }
    case 'settings.general.mcpTls.read':
    case 'settings.general.mcpTls.save':
      if (!this.agentPlugins) throw new ClientError('native_host_operation_unavailable');
      return this.agentPlugins.mcpTls(
        request.generation,
        request.expectedStoreId,
        request.method === 'settings.general.mcpTls.save' ? request.enabled : undefined,
      );
    case 'settings.general.sandbox.read':
    case 'settings.general.sandbox.enable':
    case 'settings.general.shell.read':
    case 'settings.general.shell.save':
      throw new ClientError('desktop_shell_settings_unavailable');
    case 'settings.general.fileApplications.read':
      throw new ClientError('file_applications_unavailable');
    case 'settings.general.worktree.read':
    case 'settings.general.worktree.pick':
    case 'settings.general.worktree.save':
      throw new ClientError('desktop_worktree_settings_unavailable');
    case 'settings.models.read':
      result = await this.configuration.read(request.afterCommandId);
      break;
    case 'input.models.read': {
      if (!this.selected) throw new ClientError('native_selection_changed');
      const sessionId = this.selected;
      const facts = await this.inputConfiguration.read();
      result = {
        ...facts,
        ...(this.privateData?.modelRoute(facts.storeId, sessionId)
          ? {
              selectedModelId: this.privateData.modelRoute(facts.storeId, sessionId),
            }
          : {}),
      };
      break;
    }
    case 'conversation.models.read':
      result = {
        ...(await this.preparationConfiguration.read()),
        canWrite: false,
      };
      break;
    case 'conversation.branch': {
      const branchSelection = ++this.pluginDraftSelection;
      const storeId = this.client.serverInfo?.storeId;
      const workspaceCheck = Promise.withResolvers<void>();
      this.pluginDraftWorkspaceId = undefined;
      this.pluginDraftWorkspaceCheck = workspaceCheck.promise;
      try {
        result = await this.conversation.branch(request.workspaceId, () => {
          if (
            branchSelection === this.pluginDraftSelection &&
            generation === this.generation &&
            storeId === this.client.serverInfo?.storeId
          )
            this.pluginDraftWorkspaceId = request.workspaceId;
          workspaceCheck.resolve();
        });
      } finally {
        workspaceCheck.resolve();
      }
      break;
    }
    case 'conversation.send':
      result = await this.conversation.send(request);
      break;
    case 'conversation.lookup':
      result = await this.conversation.lookup(request.commandId);
      break;
    case 'conversation.cancel':
      if (!this.conversation.worktrees) throw new ClientError('conversation_worktree_unavailable');
      result = this.conversation.worktrees.cancel(request.commandId, request.continueInWorkspace);
      break;
    case 'settings.providers.read':
      result = await this.providers.read();
      break;
    case 'settings.providers.discover':
      result = await this.providers.discover(
        request.observationId,
        request.readId,
        request.operation,
        request.secret,
      );
      break;
    case 'settings.providers.discover.cancel':
      this.providers.cancelDiscovery(request.readId);
      result = null;
      break;
    case 'settings.storage.trees':
    case 'settings.storage.inspect':
    case 'settings.storage.deleteTrees':
    case 'settings.storage.deleteChats':
    case 'settings.archive.delete':
    case 'settings.providers.remove.confirm':
      throw new ClientError('native_host_operation_unavailable');
    case 'settings.providers.save':
      result = await this.serializeSettingsMutation(async () => {
        this.assertGeneration(generation);
        return this.providers.submit(request.observationId, request.operation, request.secret);
      });
      break;
    case 'settings.providers.lookup':
      result = await this.providers.lookup(request.commandId);
      break;
    case 'settings.providers.close':
      this.providers.cancelRead();
      result = null;
      break;
    case 'settings.models.contextWindow':
      result = await this.configuration.submit(request.observationId, {
        kind: 'contextWindow',
        modelId: request.modelId,
        contextWindowTokens: request.contextWindowTokens,
      });
      break;
    case 'settings.models.providerEfforts':
      result = await this.configuration.submit(request.observationId, {
        kind: 'providerEfforts',
        connectionId: request.connectionId,
        choices: request.choices,
      });
      break;
    case 'settings.models.role':
      result = await this.configuration.submit(request.observationId, {
        kind: 'modelRole',
        role: request.role,
        value: request.value,
      });
      break;
    case 'settings.models.default':
      throw new ClientError('model_settings_default_removed');
    case 'settings.models.enabled':
      result = await this.configuration.submit(request.observationId, {
        kind: 'enabled',
        modelId: request.modelId,
        enabled: request.enabled,
      });
      break;
    case 'settings.models.lookup':
      result = await this.configuration.lookup(request.commandId);
      break;
    case 'settings.models.close':
      this.configuration.release();
      result = null;
      break;
    case 'workspace.rename': {
      const { expectedStoreId, workspaceId, name } = request;
      if (
        !this.workspaceNamePreferences ||
        this.client.serverInfo?.storeId !== expectedStoreId ||
        this.directory?.storeId !== expectedStoreId ||
        !this.directory?.workspaces.some((workspace) => workspace.id === workspaceId) ||
        !isWorkspaceDisplayName(name)
      )
        throw new ClientError('workspace_name_unavailable');
      this.workspaceNamePreferences.remember(JSON.stringify([expectedStoreId, workspaceId]), name);
      this.workspaceDisplayNames.set(workspaceId, name);
      result = this.directoryState()!;
      this.changed();
      break;
    }
    case 'workspace.removal.lookup':
      result = await this.workspaceRemoval.lookup(request.commandId);
      this.acceptWorkspaceRemoval(result);
      break;
    case 'workspace.remove':
    case 'workspace.pick':
    case 'workspace.openProjectFolder':
    case 'workspace.openFolder':
      throw new ClientError('native_host_operation_required');
    case 'detach':
      this.detach();
      return null;
    case 'directory.page': {
      const pages = sidebarPages(this);
      if (!pages) throw new ClientError('directory_unavailable');
      result = await pages.queue(async () => {
        this.assertGeneration(request.generation);
        if (sidebarPages(this) !== pages) throw new ClientError('native_generation_changed');
        const workspaceId =
          'workspaceId' in request.action ? request.action.workspaceId : undefined;
        if (workspaceId && !this.directory?.workspaces.some(({ id }) => id === workspaceId))
          throw new ClientError('directory_identity_conflict');
        if (request.action.kind !== 'sessions.more')
          await this.directoryRead?.promise.catch(() => {});
        this.assertGeneration(request.generation);
        pages.action(request.action);
        await this.readDirectory(
          request.action.kind === 'sessions.more' || request.action.kind === 'workspace.open',
        );
        return this.directoryState()!;
      });
      break;
    }
    case 'directory.search':
      result = await readSidebarSearchDirectory.call(this);
      break;
    case 'directory':
      await this.readDirectory();
      result = this.directoryState()!;
      break;
    case 'select': {
      const previous = this.activation;
      const retry = request.activationId !== undefined && previous?.id === request.activationId;
      if (
        request.activationId !== undefined &&
        previous &&
        (request.activationId < previous.id ||
          (retry &&
            (previous.sessionId !== request.sessionId ||
              previous.selection !== this.selection ||
              this.selected !== request.sessionId)))
      )
        throw new ClientError('native_selection_changed');
      const joining = request.sessionId === this.selected && this.resumingSelection();
      if (retry || joining) {
        if (!retry && request.activationId !== undefined)
          this.activation = {
            id: request.activationId,
            sessionId: request.sessionId,
            selection: this.selection,
          };
        const activation = this.activation;
        const selection = this.selection;
        // A lost IPC reply or failed read does not authorize replaying activation's POST.
        // A same-root request during reconnect joins the selection already being observed.
        const check = () => {
          this.assertGeneration(generation);
          if (
            this.activation !== activation ||
            this.selected !== request.sessionId ||
            this.selection !== selection
          )
            throw new ClientError('native_selection_changed');
        };
        check();
        let refreshed = false;
        while (this.refreshing) {
          await this.refreshing.catch(() => {});
          check();
          if (
            !this.permissionUnavailable &&
            this.controller.snapshot?.sessionId === request.sessionId
          ) {
            refreshed = true;
            break;
          }
        }
        if (!refreshed) {
          const reading = this.controller.refreshSession(request.sessionId);
          this.refreshing = reading;
          try {
            await reading;
          } finally {
            if (this.refreshing === reading) this.refreshing = undefined;
            if (this.refreshRequested && this.observer) this.scheduleRefresh(this.observer.signal);
          }
        }
        check();
        this.permissionUnavailable = false;
        await this.prepareWorkspaceBranch(generation, request.sessionId, this.selection);
        check();
        const snapshot = this.selectScope(request.sessionId);
        this.contextWorkspace = {
          sessionId: request.sessionId,
          selection: this.selection,
          workspaceId: snapshot.view.session.workspaceId,
        };
        result = this.state();
        break;
      }
      this.releaseReads(false, true);
      this.lastView = undefined;
      this.openingHistory = undefined;
      this.contextWorkspace = undefined;
      this.resetModelRetryHistory();
      this.selection++;
      this.selected = request.sessionId;
      this.activation =
        request.activationId === undefined
          ? undefined
          : {
              id: request.activationId,
              sessionId: request.sessionId,
              selection: this.selection,
            };
      const view = this.selection;
      let branchPreparation: Promise<void> | undefined;
      const reading = this.activateSelectedSession(request.sessionId)
        .then(() => {
          if (this.selected === request.sessionId && this.selection === view) {
            this.permissionUnavailable = false;
            const snapshot = this.controller.snapshot;
            // Search can open a root outside every loaded sidebar page.
            // Let the directory verify the selected row without delaying its history.
            if (this.directory?.paging && !this.directorySessionIndexes.has(request.sessionId))
              this.scheduleDirectoryRefresh();
            if (snapshot?.sessionId === request.sessionId)
              this.contextWorkspace = {
                sessionId: request.sessionId,
                selection: view,
                workspaceId: snapshot.view.session.workspaceId,
              };
            void this.conversation.worktrees?.readHistory(request.sessionId);
            // Keep the recent-history opening path responsive if Git is slow.
            branchPreparation = this.prepareWorkspaceBranch(
              generation,
              request.sessionId,
              view,
              snapshot && this.usesRecentHistory(snapshot.view) ? 250 : undefined,
            );
          }
        })
        .catch((error) => {
          if (this.selected === request.sessionId && this.selection === view)
            this.permissionUnavailable = true;
          throw error;
        });
      const complete = reading.finally(() => {
        if (this.refreshing === reading) this.refreshing = undefined;
        if (this.refreshRequested && this.observer) this.scheduleRefresh(this.observer.signal);
      });
      this.refreshing = reading;
      if (this.environmentChildScope()) this.changed();
      const opening = this.recentHistory?.opening;
      if (opening) {
        const first = await Promise.race([complete.then(() => undefined), opening.promise]);
        this.assertGeneration(generation);
        if (this.selected !== request.sessionId || view !== this.selection)
          throw new ClientError('native_selection_changed');
        if (first && this.openingSnapshot() === first) {
          const publishOpeningSettlement = () => {
            if (this.selected !== request.sessionId || this.selection !== view) return;
            this.openingHistory = undefined;
            this.changed();
          };
          void complete.then(publishOpeningSettlement, publishOpeningSettlement);
          result = this.state();
          break;
        }
      }
      await complete;
      const canPresent =
        this.client.serverInfo?.capabilities.includes('session_state') &&
        this.controller.snapshot?.sessionId === request.sessionId &&
        !this.permissionUnavailable &&
        !this.observationUnavailable;
      if (!canPresent) await this.drainRefresh(true);
      await branchPreparation;
      if (!this.controller.snapshot)
        await joinSelectionRefresh(this, generation, view, request.sessionId);
      this.assertGeneration(generation);
      if (this.selected !== request.sessionId || view !== this.selection)
        throw new ClientError('native_selection_changed');
      const snapshot = this.selectScope(request.sessionId);
      this.contextWorkspace = {
        sessionId: request.sessionId,
        selection: view,
        workspaceId: snapshot.view.session.workspaceId,
      };
      result = this.state();
      break;
    }
    case 'createSession':
      result = await this.create({
        expectedStoreId: request.expectedStoreId,
        workspaceId: request.workspaceId,
        commandId: request.commandId,
        sessionId: request.sessionId,
        title: request.title,
      });
      break;
    case 'lookupCreation':
      result = await this.lookupCreation(request.commandId);
      break;
    case 'modelInputs.close':
      if (this.inputDirectory?.readId === request.readId) this.inputDirectory.abort.abort();
      result = null;
      break;
    case 'modelInputs.list': {
      const snapshot = this.selectScope(request.sessionId);
      if (snapshot.view.storeId !== request.expectedStoreId)
        throw new ClientError('store_identity_mismatch');
      const view = this.selection,
        abort = new AbortController();
      this.inputDirectory?.abort.abort();
      this.inputDirectory = { readId: request.readId, abort };
      try {
        result = await this.client.listModelInputs(request.sessionId, {
          expectedStoreId: request.expectedStoreId,
          ...(request.afterSeq === undefined ? {} : { afterSeq: request.afterSeq }),
          ...(request.upperSeq === undefined ? {} : { upperSeq: request.upperSeq }),
          limit: request.limit ?? 200,
          signal: abort.signal,
        });
        abort.signal.throwIfAborted();
        if (this.selection !== view || this.selected !== request.sessionId)
          throw new ClientError('native_selection_changed');
      } finally {
        if (this.inputDirectory?.abort === abort) this.inputDirectory = undefined;
      }
      break;
    }
    case 'modelInput.open':
      this.outputReads.release();
      result = await this.inputReads.open(request);
      break;
    case 'modelInput.read':
      result = this.inputReads.read(request);
      break;
    case 'modelInput.close':
      this.inputReads.close(request.readId);
      result = null;
      break;
    case 'modelOutput.open': {
      this.inputReads.release();
      const message = request.messageId ? this.observedMessages.get(request.messageId) : undefined;
      const inline =
        message?.role === 'assistant' &&
        !message.outputBody &&
        !message.compression &&
        !message.agentMessage &&
        !message.agentResult &&
        message.firstOutput === 'reasoning' &&
        message.sourceIds?.length === 1 &&
        message.sourceIds[0] === request.executionId;
      if (
        request.messageId &&
        (!message ||
          message.sessionId !== this.selected ||
          message.contentFormat === 'unsupported' ||
          (!inline && message.outputBody?.executionId !== request.executionId) ||
          message.outputBody?.readAvailability === 'unsupported')
      )
        throw new ClientError('model_output_message_unavailable');
      const origin = message?.originMessage;
      if (origin && origin.runId === null) throw new ClientError('model_output_identity_mismatch');
      const runId = origin?.runId ?? message?.runId;
      if (message && !runId) throw new ClientError('model_output_identity_mismatch');
      result = await this.outputReads.open(
        request,
        message
          ? {
              sessionId: origin?.sessionId ?? message.sessionId,
              ...(origin ? { originStoreId: origin.storeId } : {}),
              runId: runId!,
              body: message.outputBody,
              ...(inline
                ? { inlineMessage: { status: message.status, content: message.content } }
                : {}),
              ...(!origin && message.status === 'incomplete' && !message.toolCalls?.length
                ? { livePreview: message.content }
                : {}),
            }
          : undefined,
      );
      break;
    }
    case 'modelOutput.read':
      result = this.outputReads.read(request);
      break;
    case 'modelOutput.close':
      this.outputReads.close(request.readId);
      result = null;
      break;
    case 'input.references.search':
      return this.readPromptReferences(request);
    case 'input.references.resolve':
      return this.readDraftReferences(request);
    default:
      return invokeMessages.call(this, request, context);
  }
  this.assertGeneration(generation);
  return result;
}

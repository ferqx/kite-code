import { ClientError, type Interaction } from '@kite-ai/client';
import { visualHistory, visualOwner } from '@kite-ai/client/visualize';
import type { StartupWorktreeChanges } from '@kite-ai/service/paired';
import type { DesktopSnapshot } from '../../src/controller';
import { inputMetadata } from '../../src/input';
import type { NativeRequest, NativeResult } from '../../src/native-bridge';
import { isNativeAsyncAskUserQuestion } from '../../src/native-input';
import { nativePlanProgress } from '../../src/native-plan-progress-bridge';
import { nativeReadDeadline } from '../../src/native-read-deadline';
import { sessionSidebarTerminalTurn } from '../../src/native-session-sidebar-bridge';
import { activeContextModel } from '../../src/tool-messages-bridge';
import { visualHistoryPage } from '../../src/visualize/bridge';
import type { NativeWorkspaceChangeRoot } from '../../src/workspace-changes-bridge';
import type { StoredPendingAttachment } from '../pending-attachments';
import { invokeNativeTrace } from '../trace-extensions';
import { readArchive, restoreArchivedChat } from './archive';
import type { PreviewRequestInputs } from './contracts';
import type { NativeCaller } from './core';
import { invokeSettings } from './settings';
import { sidebarPages } from './sidebar-pages';

export type RequestContext = {
  generation: number;
  localDraftRequest: boolean;
  openingDraft: DesktopSnapshot | undefined;
  localSourceCheck?: () => Promise<void>;
  previewInputs?: PreviewRequestInputs;
};

// Consecutive answers and follow-ups can race the refresh caused by the last
// steer. Only a fresh snapshot of the same selection can admit a new command.
async function waitForWritableSelection(
  caller: NativeCaller,
  sessionId: string,
  storeId: string,
  generation: number,
) {
  const { selection, historyEpoch } = caller;
  const subject = caller.client.serverInfo?.subjectId;
  const current = () =>
    !caller.closed &&
    caller.generation === generation &&
    caller.selection === selection &&
    caller.historyEpoch === historyEpoch &&
    caller.selected === sessionId &&
    !caller.observationUnavailable &&
    caller.client.serverInfo?.storeId === storeId &&
    caller.client.serverInfo.subjectId === subject;
  const until = Date.now() + 2500;
  try {
    if (caller.refreshing) await nativeReadDeadline(caller.drainRefresh(), 2500);
    while (
      current() &&
      !caller.controller.snapshot &&
      caller.observer &&
      !caller.observer.signal.aborted &&
      (caller.executionRefreshing || caller.refreshing || caller.refreshRequested)
    ) {
      const remaining = until - Date.now();
      if (remaining <= 0) break;
      await nativeReadDeadline(caller.finishQueueSelectionRefresh(current), remaining);
    }
  } catch {
    return false;
  }
  return current() && !!caller.controller.snapshot && !caller.permissionUnavailable;
}

async function waitForQuestionRefresh(
  caller: NativeCaller,
  question: Interaction,
  generation: number,
) {
  if (
    !(await waitForWritableSelection(
      caller,
      question.sessionId,
      question.originStoreId,
      generation,
    )) ||
    !caller.controller.snapshot?.interactions.some(
      (card) =>
        card.id === question.id &&
        card.revision === question.revision &&
        card.state === 'pending' &&
        card.inputDigest === question.inputDigest &&
        card.executionId === question.executionId &&
        isNativeAsyncAskUserQuestion(card),
    )
  )
    throw new ClientError('interaction_observation_changed');
}

export async function invoke(
  this: NativeCaller,
  request: NativeRequest,
  localSourceCheck?: () => Promise<void>,
  previewInputs?: PreviewRequestInputs,
): Promise<NativeResult> {
  if (request.method === 'attach') {
    if (this.closed) throw new ClientError('native_closed');
    const previousSelection =
      this.selected && this.client.serverInfo?.storeId
        ? {
            storeId: this.client.serverInfo.storeId,
            sessionId: this.selected,
          }
        : this.detachedSelection;
    this.images.reset();
    this.inputFiles.reset();
    this.inlineOfficeFiles.clear();
    this.releaseReads();
    this.background.release();
    this.invalidateDirectory(true);
    this.conversation.resetFirstRun();
    sidebarPages(this, request.sidebarPaging === true);
    this.directoryEnabled = !sidebarPages(this);
    this.selection++;
    const generation = this.nextGeneration();
    this.generation = generation;
    this.selected = undefined;
    this.removedSelection = undefined;
    this.activation = undefined;
    try {
      await this.startObservation();
      this.assertGeneration(generation);
      this.conversation.worktrees?.refresh();
      const initialSelectionHint = this.initialSelectionHint;
      this.initialSelectionHint = undefined;
      const selectionHint =
        previousSelection ?? initialSelectionHint ?? request.restoreSidebarSelection;
      const restoreSelection =
        selectionHint && selectionHint.storeId === this.client.serverInfo?.storeId
          ? selectionHint.sessionId
          : undefined;
      if (!restoreSelection) this.detachedSelection = undefined;
      if (restoreSelection && selectionHint) {
        const restoring = this.selection + 1;
        const subject = this.client.serverInfo?.subjectId;
        try {
          return await this.invoke({
            method: 'select',
            generation,
            sessionId: restoreSelection,
          });
        } catch (error) {
          this.assertGeneration(generation);
          // A same-session invalidation can retire the snapshot between activation and
          // presenting the first frame. Recover with a GET only, never a second activation.
          if (
            error instanceof ClientError &&
            error.code === 'native_selection_changed' &&
            !this.wasSelectionDeleted(restoreSelection)
          ) {
            const current = () =>
              this.selection === restoring &&
              this.selected === restoreSelection &&
              this.client.serverInfo?.storeId === selectionHint.storeId &&
              this.client.serverInfo?.subjectId === subject;
            if (current() && this.observer && !this.observationUnavailable) {
              if (!this.controller.snapshot) {
                this.scheduleSelectionRefresh(this.observer.signal);
                await waitForWritableSelection(
                  this,
                  restoreSelection,
                  selectionHint.storeId,
                  generation,
                );
              }
              this.assertGeneration(generation);
              if (!current()) throw error;
              return this.state();
            }
          }
          if (
            !this.wasSelectionDeleted(restoreSelection) &&
            (!(error instanceof ClientError) ||
              !['session_not_found', 'session_deleted'].includes(error.code))
          )
            throw error;
          this.selected = undefined;
          this.detachedSelection = undefined;
        }
      }
      return this.state();
    } finally {
      if (!this.closed && this.generation === generation) this.directoryEnabled = true;
    }
  }
  if (
    request.method.startsWith('settings.mcp.') &&
    !['settings.mcp.lookup', 'settings.mcp.clear', 'settings.mcp.close'].includes(request.method)
  )
    throw new ClientError('mcp_user_scope_required');
  const localDraftRequest =
    request.method === 'draft.read' ||
    (request.method === 'draft.write' && !request.outputFiles?.length);
  const openingDraft =
    request.method === 'draft.read' && request.sessionId === this.selected
      ? this.openingSnapshot()
      : undefined;
  if (request.method === 'draft.read' || request.method === 'draft.write')
    this.assertDraftAssociationLive(request.sessionId);
  const question =
    request.method === 'interaction.answer' &&
    request.commandId &&
    request.answer.kind === 'question' &&
    this.messageReadSnapshot()?.interactions.find(
      (card) =>
        isNativeAsyncAskUserQuestion(card) &&
        card.state === 'pending' &&
        card.id === request.interactionId &&
        card.revision === request.revision &&
        card.originStoreId === request.expectedStoreId &&
        card.sessionId === request.sessionId &&
        card.presentationSessionId === request.sessionId,
    );
  if (question) await waitForQuestionRefresh(this, question, request.generation);
  else if (
    request.method === 'submit' &&
    request.intent.kind === 'input.follow_up' &&
    request.intent.afterRunId &&
    !request.officeDocument &&
    !localSourceCheck
  ) {
    const { intent, sessionId, generation } = request;
    if (!(await waitForWritableSelection(this, sessionId, intent.expectedStoreId, generation))) {
      this.assertGeneration(generation);
      // This invocation has not prepared or posted anything. Never downgrade
      // an existing submission with a possibly unknown delivery.
      if (
        this.input.submissions.some((row) => row.intent.commandId === intent.commandId) ||
        this.requireCaller().record(intent.commandId)
      )
        throw new ClientError('native_selection_changed');
      return inputMetadata({
        sessionId,
        intent,
        phase: 'failed',
        error: 'session_view_unavailable',
      });
    }
  } else if (
    !openingDraft &&
    !(localDraftRequest && this.retainedLocalDraftView(request.sessionId)) &&
    !request.method.startsWith('background.') &&
    !request.method.startsWith('interactionHistory.') &&
    !request.method.startsWith('extensions.') &&
    !request.method.startsWith('trajectory.') &&
    request.method !== 'trace.manage' &&
    !request.method.startsWith('settings.userMcp.') &&
    !request.method.startsWith('settings.googleWorkspace.') &&
    ![
      // These reads use the exact retained selection and report unavailable
      // permissions while metadata refreshes; they must not wait for that GET.
      'state',
      'interaction.admission',
      'messages',
      'select',
      'detach',
      'messageEdit.cancel',
      'messageEdit.send',
      'messageEdit.lookup',
      'workspace.rename',
      'workspace.removal.lookup',
      'directory.page',
      'directory.search',
      'settings.archive.read',
      'settings.archive.restore',
      'session.directory.observe',
      'session.directory.submit',
      'session.sidebar.change',
      'session.sidebar.section.change',
      'session.message.fork',
      'lookupSessionMutation',
      'messages.close',
      'modelInputs.close',
      'modelOutput.close',
      'modelInput.close',
      'interactionAttachment.close',
      'recovery.close',
      'fileRecovery.close',
      'interactions.close',
      'settings.plugins.close',
      'settings.skills.close',
      'settings.skills.project.change',
      'settings.skills.project.document',
      'settings.skills.projects',
      'settings.skills.open',
      'settings.skills.next',
      'settings.skills.document',
      'settings.skills.document.close',
      'settings.skills.setEnabled',
      'settings.skills.openFile',
      'settings.skills.reveal',
      'settings.skills.uninstall',
      'reply.preview',
      'jobOutput.open',
      'jobOutput.next',
      'jobOutput.close',
      'workspaceChanges.list',
      'workspaceChanges.worktrees',
      'workspaceChanges.lineStats',
      'workspaceChanges.detail',
      'workspaceChanges.close',
      'fileChanges.list',
      'fileTargets.list',
      'toolMessages.list',
      'toolMessages.runs',
      'toolMessages.usage',
      'toolMessages.contextUsage',
      'toolMessages.close',
      'input.image.open',
      'input.image.read',
      'input.image.close',
      'input.images.begin',
      'input.images.append',
      'input.images.finish',
      'input.images.release',
      'input.files.begin',
      'input.files.append',
      'input.files.finish',
      'input.files.release',
      'fileChanges.detail',
      'fileChanges.close',
    ].includes(request.method)
  )
    await this.drainRefresh();
  this.assertGeneration(request.generation);
  const generation = request.generation;
  const background =
    'surface' in request && request.surface === 'environment' ? this.environment : this.background;
  let result: NativeResult;
  if (
    this.controller.snapshot?.workspaceUnavailable &&
    [
      'fileRecovery.begin',
      'fileRecovery.continue',
      'extensions.invoke',
      'fileChanges.open',
      'messageFile.open',
      'context.rewind',
      'context.include',
      'context.resetCompression',
    ].includes(request.method)
  )
    throw new ClientError('workspace_identity_unavailable');
  switch (request.method) {
    case 'webSearch.settings.read':
    case 'webSearch.settings.save':
    case 'webSearch.settings.test':
    case 'webSearch.evidence': {
      if (request.method === 'webSearch.evidence') {
        const snapshot = this.messageReadSnapshot();
        if (!snapshot || snapshot.sessionId !== request.sessionId || this.permissionUnavailable)
          throw new ClientError('native_selection_changed');
      }
      result = await this.webSearch.invoke(request);
      break;
    }
    case 'trace.manage':
      result = await invokeNativeTrace(this.client.traceExtensions, request.operation);
      break;
    case 'trajectory.open':
      result = {
        kind: 'trajectory.snapshot',
        trajectory: await this.trajectory.open(request.request),
      };
      break;
    case 'trajectory.events':
      result = {
        kind: 'trajectory.page',
        trajectory: await this.trajectory.readEvents(request.request),
      };
      break;
    case 'trajectory.evidence.open':
      result = {
        kind: 'trajectory.evidence.opened',
        trajectory: await this.trajectory.openEvidence(request.request),
      };
      break;
    case 'trajectory.evidence.read':
      result = {
        kind: 'trajectory.evidence.chunk',
        trajectory: await this.trajectory.readEvidence(request.request),
      };
      break;
    case 'trajectory.evidence.close':
      result = await this.trajectory.closeEvidence(request.request);
      break;
    case 'trajectory.cancel':
      this.trajectory.release();
      result = null;
      break;
    case 'session.markRead': {
      const snapshot = this.selectScope(request.sessionId);
      const run = snapshot.view.runs.find((run) => run.id === request.runId);
      const latest = this.directory?.sessions.find((session) => session.id === request.sessionId)
        ?.activity?.run;
      if (
        snapshot.view.storeId !== request.expectedStoreId ||
        this.directory?.storeId !== request.expectedStoreId ||
        this.directoryUnavailable ||
        this.observationUnavailable ||
        !run ||
        run.isActive ||
        run.status !== request.status ||
        !latest ||
        latest.isActive ||
        latest.id !== run.id ||
        latest.status !== run.status
      )
        throw new ClientError('turn_read_observation_changed');
      this.requirePrivateData().markTurnRead(request);
      result = this.state();
      if (this.sessionSidebar) this.sessionSidebar.notify(request.expectedStoreId);
      else this.changed();
      break;
    }
    case 'settings.archive.read':
      result = await readArchive.call(this, request);
      break;
    case 'settings.archive.restore':
      result = await restoreArchivedChat(this, request);
      break;
    case 'session.sidebar.change': {
      if (!this.sessionSidebar) throw new ClientError('session_sidebar_unavailable');
      if (request.change.kind === 'batch') {
        const { change, expectedStoreId, sessionId } = request;
        const ids = [sessionId, ...change.additionalIds];
        this.requireSidebarDirectory(request);
        const turns = new Map<string, string | undefined>();
        const signal = AbortSignal.timeout(15_000);
        // A batch can include roots outside the visible sidebar pages. Check the
        // exact targets against Service before publishing the single layout write.
        for (let i = 0; i < ids.length; i += 50) {
          const scope = ids.slice(i, i + 50);
          const page = await this.client.listSessionDirectory(
            { storeId: expectedStoreId, sessionIds: scope.join(','), limit: scope.length },
            { signal },
          );
          const directory = this.requireSidebarDirectory(request);
          if (
            page.storeId !== expectedStoreId ||
            page.nextAfterSeq ||
            page.items.length !== scope.length
          )
            throw new ClientError('session_scope_unavailable');
          for (const { session, activity } of page.items) {
            if (
              !scope.includes(session.id) ||
              turns.has(session.id) ||
              session.deletedAt !== null ||
              session.parentSessionId !== null ||
              !directory.workspaces.some(({ id }) => id === session.workspaceId)
            )
              throw new ClientError('session_scope_unavailable');
            turns.set(session.id, sessionSidebarTerminalTurn(activity?.run));
          }
        }
        signal.throwIfAborted();
        this.sessionSidebar.change(expectedStoreId, sessionId, change, undefined, turns);
        result = this.directoryState()!;
        break;
      }
      const session = this.requireSidebarSession(request);
      this.sessionSidebar.change(
        request.expectedStoreId,
        session.id,
        request.change,
        sessionSidebarTerminalTurn(session.activity?.run),
      );
      result = this.directoryState()!;
      break;
    }
    case 'session.sidebar.section.change': {
      const directory = this.requireSidebarDirectory(request);
      const sidebar = this.sessionSidebar;
      if (!sidebar) throw new ClientError('session_sidebar_unavailable');
      const { change } = request;
      const readTurns = new Map<string, string | undefined>();
      if (change.kind === 'read') {
        const members = sidebar.read(directory.storeId).entries;
        for (const entry of members) {
          if (entry.sectionId !== change.sectionId) continue;
          const session =
            directory.sessions[this.directorySessionIndexes.get(entry.sessionId) ?? -1];
          if (
            session?.id === entry.sessionId &&
            session.deletedAt === null &&
            session.parentSessionId === null
          )
            readTurns.set(session.id, sessionSidebarTerminalTurn(session.activity?.run));
        }
      }
      sidebar.changeSection(directory.storeId, change, readTurns);
      result = this.directoryState()!;
      break;
    }
    case 'session.window.open':
      throw new ClientError('session_window_unavailable');
    case 'input.queue.read':
      result = await this.inputQueue.read(request);
      break;
    case 'input.queue.close':
      this.inputQueue.closeRead(request.readId);
      result = null;
      break;
    case 'input.queue.withdraw':
    case 'input.queue.reorder':
      result = await this.inputQueue.mutate(request);
      break;
    case 'input.queue.steer': {
      if (
        this.requireCaller()
          .records()
          .some(
            (row) =>
              row.intent.request.kind === 'input.steer' &&
              row.intent.request.queuedInputCommandId === request.targetCommandId &&
              ['submitting', 'unknown'].includes(row.phase),
          )
      )
        throw new ClientError('input_queue_observation_unavailable');
      const prepared = await this.inputQueue.prepareSteer(request);
      const deferred = {
        kind: 'input.queue.deferred' as const,
        targetCommandId: request.targetCommandId,
      };
      if ('deferred' in prepared) {
        result = deferred;
        break;
      }
      const continuing = { ...deferred, kind: 'input.queue.continuing' as const };
      if ('continuing' in prepared) {
        result = continuing;
        break;
      }
      const { scope, intent } = prepared;
      const { sessionId } = scope;
      const stillSelected = () =>
        !this.closed &&
        this.generation === scope.generation &&
        this.selection === scope.viewSelection &&
        this.historyEpoch === scope.historyEpoch &&
        this.selected === sessionId &&
        this.client.serverInfo?.storeId === scope.storeId &&
        this.client.serverInfo.subjectId === scope.subjectId &&
        !this.observationUnavailable &&
        !this.permissionUnavailable;
      if (
        stillSelected() &&
        !this.controller.snapshot &&
        (this.executionRefreshing || this.refreshing || this.refreshRequested)
      )
        await nativeReadDeadline(this.finishQueueSelectionRefresh(stillSelected), 2500);
      if (!stillSelected()) throw new ClientError('input_queue_observation_unavailable');
      const snapshot = this.writableScope(sessionId);
      if (
        snapshot.view.storeId !== scope.storeId ||
        snapshot.view.session.workspaceId !== scope.workspaceId ||
        snapshot.view.session.deletedAt !== null
      )
        throw new ClientError('input_queue_observation_unavailable');
      const journal = this.requireCaller();
      await journal.prepare(
        sessionId,
        intent,
        undefined,
        async () => {
          if (!stillSelected()) throw new ClientError('input_queue_observation_unavailable');
        },
        undefined,
        prepared.referenceSpan,
      );
      this.changed();
      try {
        await journal.submit(intent.commandId);
      } catch (error) {
        if (error instanceof ClientError && error.code === 'input_queue_steer_compression_active') {
          result = deferred;
          break;
        }
        if (
          error instanceof ClientError &&
          ['input_target_stopped', 'input_already_consumed'].includes(error.code) &&
          journal.record(intent.commandId)?.phase === 'rejected' &&
          stillSelected() &&
          (await this.inputQueue.continuingFollowUp(scope, intent).catch(() => false))
        ) {
          result = continuing;
          break;
        }
        /* Durable original lookup only. */
      } finally {
        this.changed();
      }
      const row = journal.record(intent.commandId)!;
      result = this.callerMetadata(row);
      break;
    }
    case 'input.queue.lookup':
      result = await this.inputQueue.lookup(request.commandId);
      break;
    case 'input.queue.ack':
      this.inputQueue.ack(request.commandId);
      result = null;
      break;
    case 'input.images.begin':
      this.images.begin(request);
      result = null;
      break;
    case 'outputs.library': {
      const { storeId, search, category, before } = request;
      if (this.observationUnavailable || this.client.serverInfo?.storeId !== storeId)
        throw new ClientError('output_library_unavailable');
      const revision = this.outputLibraryRevision;
      const thumbnails = this.outputLibraryThumbnails.beginPage(
        JSON.stringify([storeId, search, category]),
        before,
      );
      const page = await this.client.listOutputLibrary({ storeId, search, category, before });
      this.assertGeneration(generation);
      if (this.observationUnavailable || this.client.serverInfo?.storeId !== page.storeId)
        throw new ClientError('output_library_unavailable');
      if (revision === this.outputLibraryRevision)
        this.outputLibraryThumbnails.remember(thumbnails, page);
      result = { kind: 'outputs.library', page };
      break;
    }
    case 'outputs.library.thumbnail': {
      const src = await this.outputLibraryThumbnails.read(this.client, request.target, () => {
        this.assertGeneration(generation);
        if (
          this.observationUnavailable ||
          this.client.serverInfo?.storeId !== request.target.storeId
        )
          throw new ClientError('output_library_unavailable');
      });
      result = src ? { kind: 'outputs.library.thumbnail', src } : null;
      break;
    }
    case 'outputs.sources':
      result = await this.outputSources.read(generation, request.scope);
      if (this.outputDisplayVersions.sources(request.scope.sessionId, result.sources))
        this.changed();
      break;
    case 'outputs.retry': {
      await this.outputSources.retry(generation, {
        scope: request.scope,
        collectionId: request.collectionId,
        expectedRevision: request.expectedRevision,
      });
      result = null;
      break;
    }
    case 'outputs.query': {
      const page = await this.outputSources.query(generation, {
        scope: request.scope,
        runId: request.runId,
        beforeKey: request.beforeKey,
        collectionBeforeKey: request.collectionBeforeKey,
        limit: request.limit,
      });
      result = { kind: 'outputs.page', page };
      break;
    }
    case 'outputs.pdf.page': {
      await this.admitOutputTarget(generation, request.target);
      const check = this.outputTargetCheck(generation, request.target);
      check();
      const page = await this.client.renderOutputPdfPage(request.target, {
        page: request.page,
      });
      check();
      result = { kind: 'outputs.pdf.page', pdf: page };
      break;
    }
    case 'outputs.info': {
      const resolved = await this.admitOutputTarget(generation, request.target);
      result = { kind: 'outputs.info', file: resolved.summary };
      break;
    }
    case 'outputs.office.preview':
    case 'outputs.office.save':
    case 'outputs.preview.interaction':
    case 'outputs.preview.control':
    case 'outputs.save':
    case 'outputs.library.save':
    case 'outputs.library.remove':
    case 'outputs.reveal':
    case 'outputs.openInApp':
    case 'outputs.openWith':
    case 'outputs.openApplications':
    case 'localPreview.open':
    case 'localPreview.release':
    case 'localPreview.check':
    case 'localPreview.openApplications':
    case 'localPreview.action':
    case 'localPreview.interaction':
    case 'localPreview.request.result':
    case 'localPreview.submit':
    case 'outputs.preview.open':
    case 'outputs.preview.frame.ready':
    case 'outputs.preview.close':
    case 'outputs.preview.request.result':
    case 'outputs.preview.bounds':
      throw new ClientError('native_host_operation_unavailable');
    case 'input.files.fromOutput': {
      const originalSelection = this.selection;
      if (this.pendingInlineOfficeFiles.has(request.id))
        throw new ClientError('native_file_invalid');
      const preparation = { released: false };
      this.pendingInlineOfficeFiles.set(request.id, preparation);
      try {
        const resolved = await this.admitOutputTarget(generation, request.target);
        if (this.selection !== originalSelection) throw new ClientError('output_scope_unavailable');
        await this.prepareOfficeDraft(
          {
            id: request.id,
            name: resolved.summary.name,
            target: request.target,
            context: request.context,
          },
          generation,
        );
        try {
          this.checkOutputScope(generation, request.target);
          if (this.selection !== originalSelection)
            throw new ClientError('output_scope_unavailable');
          if (preparation.released) throw new ClientError('native_file_missing');
        } catch (error) {
          this.inputFiles.release(request.id);
          this.inlineOfficeFiles.delete(request.id);
          throw error;
        }
        if (this.inlineOfficeFiles.size >= 128)
          this.inlineOfficeFiles.delete(this.inlineOfficeFiles.keys().next().value!);
        this.inlineOfficeFiles.set(request.id, {
          generation,
          file: structuredClone({
            id: request.id,
            name: resolved.summary.name,
            ownerRunId: resolved.summary.ownerRunId,
            target: request.target,
            ...(request.context ? { context: request.context } : {}),
          }),
        });
        result = null;
      } finally {
        this.pendingInlineOfficeFiles.delete(request.id);
        if (preparation.released) {
          this.inputFiles.release(request.id);
          this.inlineOfficeFiles.delete(request.id);
        }
      }
      break;
    }
    case 'input.attachments.move': {
      const target = await this.attachmentScope(generation, request.sessionId, request.workspaceId);
      const source = await this.attachmentScope(
        generation,
        'new-conversation',
        request.workspaceId,
      );
      this.assertGeneration(generation);
      result = this.requireAttachments().move(
        source,
        request.revision,
        target,
        request.targetRevision,
        request.worktreeCommandId,
      );
      break;
    }
    case 'input.attachments.read':
    case 'input.attachments.write':
    case 'input.attachments.preview': {
      const scope = await this.attachmentScope(generation, request.sessionId, request.workspaceId);
      const data = this.requireAttachments();
      if (request.method === 'input.attachments.write') {
        const entries: StoredPendingAttachment[] = request.attachments.map((item) => {
          if (item.kind === 'reference') {
            if (!this.localFileReferences) throw new ClientError('attachment_scope_unavailable');
            return { ...item, state: item.state ?? 'ready' };
          }
          if (item.state === 'error') return { ...item, state: 'error' };
          try {
            const prepared =
              item.kind === 'image'
                ? this.images.snapshot(item.id)
                : this.inputFiles.snapshot(item.id);
            if (prepared.name !== item.name) throw new ClientError('attachment_metadata_invalid');
            return prepared;
          } catch (error) {
            if (
              !(error instanceof ClientError) ||
              !['native_image_missing', 'native_file_missing'].includes(error.code)
            )
              throw error;
            const previous = data
              .read(scope, false)
              .attachments.find(
                (saved) =>
                  saved.id === item.id &&
                  saved.kind === item.kind &&
                  saved.name === item.name &&
                  saved.state === 'ready',
              );
            if (!previous) throw error;
            return { ...previous, chunks: data.readBytes(scope, item.id) };
          }
        });
        result = data.save(scope, request.revision, entries);
        break;
      }
      const saved = data.read(scope, request.method !== 'input.attachments.preview');
      if (request.method === 'input.attachments.preview') {
        const item = saved.attachments.find(
          (item) => item.id === request.id && item.kind === 'image' && item.state === 'ready',
        );
        if (!item) throw new ClientError('attachment_bytes_unavailable');
        const prepared = this.images.snapshot(item.id);
        if (prepared.hash !== item.hash || prepared.size !== item.size)
          throw new ClientError('attachment_bytes_unavailable');
        const bytes = this.images.preview(item.id, request.offset);
        result = {
          kind: 'input.image.chunk',
          readId: item.id,
          offset: request.offset,
          nextOffset: request.offset + bytes.length,
          data: bytes.toString('base64'),
          done: request.offset + bytes.length === item.size,
        };
        break;
      }
      const restored: { id: string; kind: 'image' | 'file' }[] = [];
      try {
        result = {
          ...saved,
          attachments: saved.attachments.map((item) => {
            if (item.state !== 'ready' || item.kind === 'reference') return item;
            const owner = item.kind === 'image' ? this.images : this.inputFiles;
            let existing = false;
            try {
              owner.snapshot(item.id);
              existing = true;
            } catch {}
            try {
              owner.restore(
                {
                  id: item.id,
                  name: item.name,
                  size: item.size!,
                  hash: item.hash!,
                  mediaType: item.mediaType!,
                },
                data.readBytes(scope, item.id),
              );
              if (!existing) restored.push({ id: item.id, kind: item.kind });
              return item;
            } catch (error) {
              // Owner capacity/identity failures are transient preparation failures,
              // never evidence that the durable original bytes are damaged.
              if (error instanceof ClientError) throw error;
              return { ...item, state: 'error' as const, error: 'attachment_bytes_unavailable' };
            }
          }),
        };
      } catch (error) {
        for (const item of restored)
          (item.kind === 'image' ? this.images : this.inputFiles).release(item.id);
        throw error;
      }
      break;
    }
    case 'input.files.begin':
      this.inputFiles.begin(request);
      result = null;
      break;
    case 'input.files.append':
      this.inputFiles.append(request.id, request.offset, request.data);
      result = null;
      break;
    case 'input.files.finish':
      this.inputFiles.finish(request.id);
      result = null;
      break;
    case 'input.files.release':
      if (this.pendingInlineOfficeFiles.has(request.id))
        this.pendingInlineOfficeFiles.get(request.id)!.released = true;
      this.inlineOfficeFiles.delete(request.id);
      this.inputFiles.release(request.id);
      result = null;
      break;
    case 'input.images.append':
      this.images.append(request.id, request.offset, request.data);
      result = null;
      break;
    case 'input.images.finish':
      this.images.finish(request.id);
      result = null;
      break;
    case 'input.images.release':
      this.images.release(request.id);
      result = null;
      break;
    case 'input.image.open':
      result = await this.imageReads.open(request);
      break;
    case 'input.image.read':
      result = this.imageReads.read(request.readId, request.offset);
      break;
    case 'input.image.close':
      this.imageReads.close(request.readId);
      result = null;
      break;
    case 'scheduled.branch':
      // Reading a schedule's project must not select it for the new conversation draft.
      if (!this.scheduledTasks) throw new ClientError('scheduled_tasks_unavailable');
      result = await this.conversation.branch(request.workspaceId, 'scheduled');
      break;
    case 'scheduled.list':
    case 'scheduled.save':
    case 'scheduled.toggle':
    case 'scheduled.delete':
    case 'scheduled.runNow': {
      const tasks = this.scheduledTasks;
      if (!tasks) throw new ClientError('scheduled_tasks_unavailable');
      if (request.method === 'scheduled.save')
        await this.serializeSettingsMutation(async () => {
          this.assertGeneration(generation);
          this.providers.assertSchedulingAllowed();
          const { independentWorktree, workspaceId, worktreeBranch } = request.input;
          if (independentWorktree && workspaceId) {
            const branch = await this.conversation.branch(workspaceId, 'scheduled');
            this.assertGeneration(generation);
            if (!branch.worktreeAvailable) throw new ClientError('scheduled_worktree_unavailable');
            if (worktreeBranch && !branch.branches.includes(worktreeBranch))
              throw new ClientError('scheduled_worktree_branch_unavailable');
          }
          return tasks.save(request.input, request.operation);
        });
      else if (request.method === 'scheduled.toggle')
        await this.serializeSettingsMutation(async () => {
          this.assertGeneration(generation);
          if (request.enabled) this.providers.assertSchedulingAllowed();
          return tasks.toggle(request.id, request.enabled);
        });
      else if (request.method === 'scheduled.delete')
        await this.serializeSettingsMutation(async () => {
          this.assertGeneration(generation);
          return tasks.delete(request.id);
        });
      else if (request.method === 'scheduled.runNow') await tasks.runNow(request.id);
      result = tasks.list();
      break;
    }
    case 'extensions.open':
      result = await this.extensions.open(request);
      break;
    case 'visualize.history': {
      const scope = this.messagePreviewScope(generation, request, 'session');
      const subjectId = this.client.serverInfo?.subjectId;
      const views = await this.client.queryExtension(
        scope.sessionId,
        visualOwner,
        visualHistory,
        request.afterKey ? { afterKey: request.afterKey } : {},
      );
      const current = this.messagePreviewScope(generation, request, 'session');
      if (
        current.storeId !== scope.storeId ||
        current.sessionId !== scope.sessionId ||
        this.client.serverInfo?.subjectId !== subjectId
      )
        throw new ClientError('native_selection_changed');
      result = visualHistoryPage(views, scope);
      break;
    }
    case 'planning.progress': {
      const scope = this.messagePreviewScope(generation, request);
      const subjectId = this.client.serverInfo?.subjectId;
      const views = await this.client
        .queryExtension(scope.sessionId, 'builtin.planning', 'planning.progress.display', {
          runId: request.runId,
          history: request.history,
        })
        .catch((error: unknown) => {
          if (
            error instanceof ClientError &&
            ['permission_denied', 'session_not_found'].includes(error.code)
          )
            return undefined;
          throw error;
        });
      const current = this.messagePreviewScope(generation, request);
      if (
        current.storeId !== scope.storeId ||
        current.sessionId !== scope.sessionId ||
        this.client.serverInfo?.subjectId !== subjectId
      )
        throw new ClientError('native_selection_changed');
      result = views
        ? nativePlanProgress(views, { ...scope, runId: request.runId, history: request.history })
        : { kind: 'planning.progress', ...scope, runId: request.runId, plans: [] };
      break;
    }
    case 'extensions.query':
      result = await this.extensions.query(request);
      break;
    case 'extensions.read':
      result = this.extensions.read(request);
      break;
    case 'extensions.close':
      this.extensions.close(request.readId);
      result = null;
      break;
    case 'extensions.release':
      this.extensions.release();
      result = null;
      break;
    case 'extensions.invoke':
      result = await this.extensions.invoke(request);
      this.changed();
      break;
    case 'extensions.lookup':
      result = await this.extensions.lookup(request.commandId);
      this.changed();
      break;
    case 'interactionHistory.open':
      result = await this.interactionHistory.open(request);
      break;
    case 'interactionHistory.next':
      result = await this.interactionHistory.next(request.readId);
      break;
    case 'interactionHistory.close':
      this.interactionHistory.close(request.readId);
      result = null;
      break;
    case 'interactionHistory.attachment.open':
      result = await this.interactionHistory.attachments.open(request);
      break;
    case 'interactionHistory.attachment.read':
      result = this.interactionHistory.attachments.read(request);
      break;
    case 'interactionHistory.attachment.close':
      this.interactionHistory.attachments.close(request.readId);
      result = null;
      break;
    case 'toolMessages.list':
      result = await this.toolMessages.list(request);
      break;
    case 'toolMessages.runs':
      result = await this.toolMessages.runs(request);
      break;
    case 'toolMessages.contextUsage': {
      const observation = this.executionObservation;
      const active =
        request.activeExecutionId &&
        observation?.phase !== 'unavailable' &&
        observation?.generation === this.generation &&
        observation.sessionId === this.selected &&
        observation.storeId === this.client.serverInfo?.storeId &&
        observation.viewSelection === this.selection &&
        observation.historyEpoch === this.historyEpoch
          ? activeContextModel(observation)
          : undefined;
      result = await this.toolMessages.contextUsage(request, active);
      break;
    }
    case 'toolMessages.usage':
      result = await this.toolMessages.usage(request);
      break;
    case 'toolMessages.close':
      this.toolMessages.close(request.readId);
      result = null;
      break;
    case 'workspaceChanges.list':
      result = await this.workspaceChanges.list(request);
      break;
    case 'workspaceChanges.worktrees': {
      const view = this.messageReadSnapshot()?.view;
      if (!view || request.viewSelection !== this.selection) throw Error('workspace_changes_stale');
      const related = await this.worktreeChanges({
        generation,
        viewSelection: request.viewSelection,
        storeId: view.storeId,
        sessionId: view.session.id,
        workspaceId: view.session.workspaceId,
      });
      const root = (root: StartupWorktreeChanges['source']): NativeWorkspaceChangeRoot => ({
        state: root.state,
        executionRootUri: root.rootUri,
        executionRootRevision: root.revision,
      });
      result = {
        kind: 'workspaceChanges.worktrees',
        ...(related && {
          pair: {
            current: related.current,
            source: root(related.source),
            worktree: root(related.worktree),
          },
        }),
      };
      break;
    }
    case 'workspaceChanges.lineStats':
      result = await this.workspaceChanges.lineStats(generation, request.readId, request.side);
      break;
    case 'workspaceChanges.detail':
      result = await this.workspaceChanges.detail(
        generation,
        request.readId,
        request.changeId,
        request.listReadId,
        request.side,
      );
      break;
    case 'workspaceChanges.close':
      this.workspaceChanges.closeRead(generation, request.readId, request.side);
      result = null;
      break;
    case 'fileChanges.list':
      result = await this.fileChanges.list(request);
      break;
    case 'fileTargets.list':
      result = await this.fileChanges.list(request, true);
      break;
    case 'fileChanges.detail':
      result = await this.fileChanges.detail(
        request.changeId,
        request.readId,
        request.offset,
        request.view,
      );
      break;
    case 'fileChanges.close':
      this.fileChanges.close(request.readId);
      result = null;
      break;
    case 'fileChanges.open':
    case 'messageFile.open':
    case 'input.file.preview':
      throw new ClientError('native_host_operation_unavailable');
    case 'background.open':
      result = await background.open(request.readId);
      break;
    case 'background.next':
      result = background.next(request.readId);
      break;
    case 'background.close':
      background.close(request.readId);
      result = null;
      break;
    case 'background.stop':
      result = await background.stop(
        request.observationId,
        request.executionId,
        request.commandId,
        background === this.environment ? this.environmentStopAuthorization() : undefined,
      );
      this.changed();
      break;
    case 'background.output.open':
      result = await background.outputOpen(request);
      break;
    case 'background.shellCommand':
      result = await background.shellCommand(request);
      break;
    case 'background.shellCommand.close':
      background.closeShellCommand(request.readId);
      result = null;
      break;
    case 'background.output.next':
      result = await background.outputNext(request.readId);
      break;
    case 'background.output.close':
      background.outputClose(request.readId);
      result = null;
      break;
    case 'background.child.open':
      result = await background.childOpen(request);
      break;
    case 'background.child.read':
      result = background.childRead(request);
      break;
    case 'background.child.close':
      background.childClose(request.readId);
      result = null;
      break;
    case 'background.child.file':
      result = await background.childFile(
        request.changeId,
        request.readId,
        request.offset,
        request.view,
      );
      break;
    case 'background.child.file.close':
      background.childFileClose(request.readId);
      result = null;
      break;
    case 'background.child.text':
      result = await background.childText(request.handle, request.offset);
      break;
    case 'background.child.model.open':
      result = await background.childModelOpen(request.handle, request.readId);
      break;
    case 'background.child.model.read':
      result = background.childModelRead(request);
      break;
    case 'background.child.model.close':
      background.childModelClose(request.readId);
      result = null;
      break;
    case 'background.child.image.open':
      result = await background.childImageOpen(request.handle, request.readId, request.index);
      break;
    case 'background.child.image.read':
      result = background.childImageRead(request.readId, request.offset);
      break;
    case 'background.child.image.close':
      background.childImageClose(request.readId);
      result = null;
      break;
    case 'reply.preview': {
      const admitted = () => {
        if (this.selected !== request.sessionId)
          return (
            !this.permissionUnavailable &&
            this.environment.childPreviews.admits(this.environmentChildScope(), request) &&
            'incomplete'
          );
        const snapshot = this.messageReadSnapshot();
        const message = this.observedMessages.get(request.messageId);
        return (
          !this.closed &&
          !this.permissionUnavailable &&
          !this.observationUnavailable &&
          this.generation === request.generation &&
          this.selection === request.viewSelection &&
          this.historyEpoch === request.historyEpoch &&
          this.selected === request.sessionId &&
          this.client.serverInfo?.capabilities.includes('model_outputs') &&
          snapshot?.sessionId === request.sessionId &&
          !snapshot.workspaceUnavailable &&
          snapshot.view.storeId === request.expectedStoreId &&
          message?.role === 'assistant' &&
          (message.content.length > 0 ||
            !!(message.outputBody && message.outputBody.contentBytes !== '0')) &&
          !message.originMessage &&
          !message.compression &&
          !message.agentMessage &&
          !message.agentResult &&
          message.contentFormat !== 'unsupported' &&
          message.outputBody?.readAvailability !== 'unsupported' &&
          message.sessionId === request.sessionId &&
          message.runId === request.runId &&
          message.sourceIds?.length === 1 &&
          message.sourceIds[0] === request.executionId &&
          (!message.outputBody || message.outputBody.executionId === request.executionId) &&
          message.status
        );
      };
      const end = { kind: 'reply.preview', text: '', done: true } as const;
      const status = admitted();
      if (!this.readReplyPreview || !status) return null;
      if (status !== 'incomplete') return end;
      const preview = await this.readReplyPreview({
        expectedStoreId: request.expectedStoreId,
        sessionId: request.sessionId,
        runId: request.runId,
        executionId: request.executionId,
        offset: request.offset,
      });
      const current = admitted();
      if (!current) return null;
      // A saved response can reach Main before its matching renderer commit.
      return current === 'incomplete' ? preview : end;
    }
    case 'jobOutput.open':
      result = await this.jobOutput.open(request);
      break;
    case 'jobOutput.next':
      result = await this.jobOutput.next(request.readId);
      break;
    case 'jobOutput.close':
      this.jobOutput.close(request.readId);
      result = null;
      break;
    default:
      return invokeSettings.call(this, request, {
        generation,
        localDraftRequest,
        openingDraft,
        localSourceCheck,
        previewInputs,
      });
  }
  this.assertGeneration(generation);
  return result;
}

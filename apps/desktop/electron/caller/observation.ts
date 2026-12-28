import { type AppliedCursor, ClientError } from '@kite-ai/client';
import { type DesktopSnapshot, permissionChangeAffectsView } from '../../src/controller';
import type { NativeCreation, NativeState } from '../../src/native-bridge';
import type { NativeBrowserRestoreScope } from '../../src/native-browser-bridge';
import { nativeOutputRecord } from '../output-display-versions';
import { directoryNeutralChanges } from './contracts';
import type { NativeCaller } from './core';
import { sidebarPages } from './sidebar-pages';

export async function startObservation(this: NativeCaller) {
  if (this.stream) return;
  // Main may hand off its just-completed paired admission. Consume it once;
  // serverInfo alone is insufficient after network disposal or a later attach.
  const initialAdmission = this.initialAdmission;
  this.initialAdmission = undefined;
  if (!initialAdmission?.()) await this.client.connect();
  const signal = new AbortController();
  this.observer = signal;
  const originalStore = this.client.serverInfo!.storeId!;
  const startWatching = () => {
    const roots = new Set<string>();
    const invalidate = (sessionId: string) => {
      if (roots.delete(sessionId))
        this.emit({
          kind: 'history.invalidated',
          generation: this.generation,
          storeId: originalStore,
          sessionId,
        });
    };
    this.historyWatch = {
      depart(sessionId) {
        roots.delete(sessionId);
        if (roots.size >= 12) invalidate(roots.values().next().value!);
        roots.add(sessionId);
      },
      invalidate,
      stop: () => {
        this.historyWatch = undefined;
        for (const id of roots) invalidate(id);
        if (this.selected)
          this.emit({
            kind: 'history.invalidated',
            generation: this.generation,
            storeId: originalStore,
            sessionId: this.selected,
          });
      },
    };
  };
  const invalidate = () => {
    if (this.observationUnavailable) return;
    this.historyWatch?.stop();
    this.invalidateDirectory();
    this.background.release();
    this.environment.release();
    this.outputSources.reset();
    this.outputDisplayVersions.reset();
    this.observationUnavailable = true;
    this.conversation.suspendFirstRun();
    this.controller.resetObservation();
    this.permissionUnavailable = true;
    this.historyEpoch++;
    this.historyResume.clear();
    this.closeRecentHistory();
    this.modelRetryHistory?.abort.abort();
    this.executionObservation = undefined;
    this.executionTarget = undefined;
    this.admissionRevision++;
    this.admissionView = undefined;
    this.historyHead = undefined;
    this.skills.release();
    this.extensions.release();
    this.jobOutput.release();
    this.fileChanges.release();
    this.workspaceChanges.releaseSelection();
    this.toolMessages.release();
    this.interactionHistory.release();
    this.attachmentReads.release();
    this.previewRead?.abort.abort();
    this.messageRead?.abort.abort();
    this.context.release();
    this.recovery.release();
    this.fileRecovery.release();
    this.sessions.release();
    this.changed();
  };
  const readBaseline = async (): Promise<AppliedCursor> => {
    const page = await this.client.listWorkspaceDirectory(
      { storeId: originalStore, limit: 1 },
      { signal: signal.signal },
    );
    signal.signal.throwIfAborted();
    return { storeId: originalStore, sequence: page.snapshotCursor };
  };
  // A cold sidebar rebuilds the directory and selected View. Scan from just
  // before those reads instead of replaying the entire Store into a bounded stream.
  const initial = sidebarPages(this) && !this.client.lastAppliedCursor ? readBaseline() : undefined;
  this.stream = (async () => {
    let reset = false,
      readySeen = false,
      resynchronize = false,
      resumeCommitted = false,
      startAfter: AppliedCursor | undefined;
    const canResumeCommitted = () =>
      readySeen &&
      !reset &&
      this.client.hasCommittedEventHost &&
      this.client.lastAppliedCursor?.storeId === originalStore &&
      !!this.environmentChildScope();
    while (!signal.signal.aborted && !this.closed) {
      try {
        if (reset) {
          readySeen = false;
          const info = await this.client.verifyConnection({
            signal: signal.signal,
          });
          if (info.dataAvailability !== 'available') throw new ClientError('data_unavailable');
          if (this.client.serverInfo!.storeId !== originalStore)
            throw new ClientError('store_identity_mismatch');
          startAfter = await readBaseline();
          // Rebuild membership against the replacement baseline. Its ready frame
          // must not discard the pages we just published to the sidebar.
          sidebarPages(this)?.resetMembership();
          if (this.directoryEnabled) await this.readDirectory();
          // The replacement history depends on admitted Main reads. Establish
          // it after ready; awaiting it here would prevent the stream opening.
          resynchronize = true;
          reset = false;
        } else if (!readySeen && initial) {
          startAfter = await initial;
        }
        const acknowledged = this.client.lastAppliedCursor;
        if (
          startAfter &&
          acknowledged &&
          acknowledged.storeId === startAfter.storeId &&
          BigInt(acknowledged.sequence) >= BigInt(startAfter.sequence)
        )
          startAfter = undefined;
        await this.client.observe({
          signal: signal.signal,
          // Main owns the observation epoch. SDK-internal transport retries
          // would leave the old execution/admission fresh until the next ready.
          reconnect: false,
          ...(startAfter ? { startAfter } : acknowledged ? { cursor: acknowledged } : {}),
          onReady: async (ready) => {
            if (
              !this.historyWatch &&
              this.client.serverInfo?.capabilities.includes('message_changes')
            )
              startWatching();
            if (resumeCommitted || readySeen) sidebarPages(this)?.resetMembership();
            if (resumeCommitted) {
              resumeCommitted = false;
              // The admitted sidecar validated the original Store and last applied cursor.
              // Keep cached histories and let replay advance the child in its existing view.
              this.scheduleDirectoryRefresh();
              return;
            }
            const replacement = readySeen || resynchronize;
            // Every replacement transport needs a fresh history baseline even
            // when replay did not expire; ready's head is not an ACK.
            // A reset has already invalidated the preceding history epoch.
            if (readySeen) {
              this.conversation.suspendFirstRun();
              this.controller.resetObservation();
              this.historyEpoch++;
              this.historyResume.clear();
              this.closeRecentHistory();
              this.modelRetryHistory?.abort.abort();
              this.executionObservation = undefined;
              this.executionTarget = undefined;
              this.admissionView = undefined;
              this.admissionRevision++;
              this.historyHead = undefined;
              this.previewRead?.abort.abort();
              this.messageRead?.abort.abort();
            }
            readySeen = true;
            this.environmentRevision++;
            this.selectedEnvironmentRevision++;
            this.outputFilesRevision++;
            this.outputLibraryRevision++;
            this.clearOutputLibraryRefresh();
            this.outputLibraryThumbnails.reset();
            this.outputSources.reset();
            this.outputDisplayVersions.reset();
            this.observationUnavailable = false;
            if (resynchronize && this.directory && !this.directoryUnavailable)
              this.conversation.refreshFirstRun(this.directory);
            const reconcile =
              this.selected &&
              (resynchronize ||
                this.client.serverInfo?.capabilities.includes('session_reconciliation'));
            const resumeEvents = !!(replacement && reconcile && this.environmentChildScope());
            this.permissionUnavailable = resumeEvents;
            if (!resumeEvents) this.changed();
            if (reconcile && this.selected) {
              const { selected: sessionId, selection, historyEpoch } = this;
              const isCurrent = () =>
                !signal.signal.aborted &&
                !this.closed &&
                !this.observationUnavailable &&
                this.selected === sessionId &&
                this.selection === selection &&
                this.historyEpoch === historyEpoch;
              // Explicit selection, first input and initial ready share one
              // activation within the exact admission/selection epoch.
              const pending = this.refreshing;
              const reading = (async () => {
                await pending?.catch(() => {});
                if (!isCurrent()) return;
                this.permissionUnavailable = true;
                const activated = await this.activateSelectedSession(sessionId);
                if (!isCurrent()) return;
                const snapshot = this.controller.snapshot;
                if (
                  !snapshot ||
                  BigInt(snapshot.view.snapshotCursor) < BigInt(ready.highWaterCursor)
                ) {
                  const fresh = await this.controller.refreshSession(sessionId);
                  if (fresh && BigInt(fresh.view.snapshotCursor) < BigInt(ready.highWaterCursor))
                    throw new ClientError('observation_cursor_unavailable');
                  return fresh;
                }
                return activated;
              })();
              this.refreshing = reading;
              const resumed = resumeEvents ? { selection, historyEpoch } : undefined;
              if (resumed) {
                this.resumedSelection = resumed;
                this.changed();
              }
              const settled = reading
                .then(
                  () => {
                    if (isCurrent()) this.permissionUnavailable = false;
                  },
                  () => {
                    if (!isCurrent()) return;
                    this.permissionUnavailable = true;
                    if (this.executionObservation?.viewSelection === selection)
                      this.executionObservation = {
                        ...this.executionObservation,
                        phase: 'unavailable',
                      };
                    if (!resumeEvents) this.changed();
                  },
                )
                .finally(() => {
                  if (resumed && this.resumedSelection === resumed)
                    this.resumedSelection = undefined;
                  if (this.refreshing !== reading) return;
                  this.refreshing = undefined;
                  if (!resumeEvents || !isCurrent()) return;
                  this.changed();
                  if (this.refreshRequested) this.scheduleSelectionRefresh(signal.signal);
                });
              // The replacement stream can start replay while the root View
              // checks permissions. Its child readers bind each read separately.
              if (!resumeEvents) await settled;
            }
            // History is a separately scoped renderer read. Hidden pages may
            // never open it, and a failed read must not stall global changes.
            // The new historyEpoch already retires the preceding baseline.
            resynchronize = false;
            // A ready-only stream at the reloaded baseline adds no new facts.
            if (!startAfter || ready.highWaterCursor !== startAfter.sequence) {
              this.scheduleDirectoryRefresh();
              const snapshot = this.controller.snapshot;
              if (
                this.selected &&
                !this.permissionUnavailable &&
                (!snapshot ||
                  snapshot.sessionId !== this.selected ||
                  BigInt(snapshot.view.snapshotCursor) < BigInt(ready.highWaterCursor))
              )
                this.scheduleSelectionRefresh(signal.signal);
            }
          },
          onChange: async (change) => {
            sidebarPages(this)?.observeCursor(change.cursor);
            if (
              change.sessionId &&
              (change.type === 'message.updated' ||
                change.type.startsWith('run.') ||
                change.type.startsWith('session.') ||
                change.type.endsWith('.history_collected'))
            )
              this.historyWatch?.invalidate(change.sessionId);
            if (change.type === 'context.estimate_ready') {
              if (
                change.sessionId &&
                change.sessionId === this.selected &&
                !this.observationUnavailable
              )
                this.emit({
                  kind: 'context.estimateReady',
                  generation: this.generation,
                  storeId: originalStore,
                  sessionId: change.sessionId,
                });
              return;
            }
            if (change.type === 'command.rejected' && change.sessionId) {
              this.answerJournal?.observeDeliveryRejection(
                originalStore,
                change.sessionId,
                change.objectId,
              );
              void this.context
                .observeCompressionRejection(originalStore, change.sessionId, change.objectId)
                .catch(() => {});
            }
            if (
              change.sessionId &&
              (change.type === 'run.started' ||
                change.type === 'run.finished' ||
                change.type === 'run.interrupted') &&
              this.executionObservation?.sessionId !== change.sessionId
            )
              void this.conversation
                .observeFirstRun(originalStore, change.sessionId, change.objectId)
                .catch(() => {}); // Normal receipt and selection reads remain independent.
            if (change.type === 'run.finished' && change.sessionId)
              void this.context
                .observeCompressionRunFinished(originalStore, change.sessionId, change.objectId)
                .catch(() => {});
            if (
              change.type === 'session.created' &&
              change.sessionId &&
              this.directorySnapshotCursor !== undefined &&
              BigInt(change.cursor) > this.directorySnapshotCursor
            )
              this.directoryNewSessions.set(change.sessionId, BigInt(change.cursor));
            if (
              change.sessionId &&
              (change.type === 'session.created' ||
                change.type === 'session.forked' ||
                change.type === 'run.started')
            )
              sidebarPages(this)?.observeSession(change.sessionId);
            const messageUpdate = change.type === 'message.updated' && !!change.sessionId;
            const hasMessageChanges =
              this.client.serverInfo?.capabilities.includes('message_changes');
            const messageHistory =
              messageUpdate && change.sessionId === this.selected && hasMessageChanges;
            const childHistory =
              messageUpdate &&
              hasMessageChanges &&
              !!this.selected &&
              change.sessionId !== this.selected &&
              this.environment.includesSession(change.sessionId!);
            if (messageHistory) {
              this.historyHead = {
                sessionId: change.sessionId!,
                selection: this.selection,
                cursor: change.cursor,
              };
            }
            if ((messageHistory || childHistory) && !this.observationUnavailable)
              this.emit({
                kind: 'messages.changed',
                generation: this.generation,
                storeId: originalStore,
                sessionId: change.sessionId!,
                viewSelection: this.selection,
                historyEpoch: this.historyEpoch,
                cursor: change.cursor,
              });
            const activity = change.payload;
            if (
              change.type === 'host_control.changed' &&
              activity &&
              typeof activity === 'object' &&
              !Array.isArray(activity) &&
              activity.kind === 'permission.mode' &&
              !this.workspaceAccessPreparations.size
            ) {
              const snapshot = this.controller.snapshot;
              const facts = snapshot?.permissions ?? snapshot?.permissionModeFacts;
              const affectsSelection = permissionChangeAffectsView(
                change,
                this.controller.permissionView,
                originalStore,
              );
              if (facts && !this.observationUnavailable && !this.permissionUnavailable) {
                if (
                  affectsSelection &&
                  !(
                    change.sessionId === facts.mode.scopeSessionId &&
                    this.controller.ownsPermissionModeChange(change)
                  )
                )
                  this.refreshSelectedPermissionMode();
                return;
              }
              if (!affectsSelection && change.sessionId !== this.selected) return;
            }
            if (
              messageUpdate &&
              this.directorySnapshotCursor !== undefined &&
              !this.directoryUnavailable &&
              this.client.serverInfo?.capabilities.includes('message_changes') &&
              activity &&
              typeof activity === 'object' &&
              !Array.isArray(activity) &&
              Object.keys(activity).length === 1 &&
              typeof activity.updatedAt === 'number' &&
              Number.isSafeInteger(activity.updatedAt) &&
              !Number.isNaN(new Date(activity.updatedAt).getTime())
            ) {
              const sessionId = change.sessionId!,
                cursor = BigInt(change.cursor);
              const previous = this.directoryMessageActivity.get(sessionId);
              const knownSession = this.directorySessionIndexes.has(sessionId);
              if (
                (knownSession || this.directoryNewSessions.has(sessionId)) &&
                cursor > (previous?.cursor ?? this.directorySnapshotCursor)
              ) {
                this.directoryMessageActivity.set(sessionId, {
                  cursor,
                  updatedAt: activity.updatedAt,
                });
                if (knownSession) this.scheduleMessageActivity();
              }
              return;
            }
            const changedSession = change.sessionId;
            if (
              change.type === 'extension.record_updated' &&
              change.objectId.startsWith('builtin.output-library/')
            ) {
              this.invalidateOutputLibrary();
              return;
            }
            if (change.type === 'execution.output' || change.type === 'execution.finished') {
              if (
                this.selected &&
                changedSession === this.selected &&
                !this.observationUnavailable &&
                !this.permissionUnavailable
              ) {
                const scope = {
                  generation: this.generation,
                  storeId: originalStore,
                  sessionId: this.selected,
                  viewSelection: this.selection,
                  historyEpoch: this.historyEpoch,
                };
                if (this.toolMessages.watchesShellJob(scope, change.objectId))
                  this.emit({
                    kind: 'shellOutput.changed',
                    ...scope,
                    executionId: change.objectId,
                    cursor: change.cursor,
                  });
              }
              if (change.type === 'execution.output' && activity === null) return;
            }
            // References surface through their owning message or file receipt.
            // A Job's saved output is read at its own requested high water.
            if (changedSession && activity === null && change.type === 'artifact.published') return;
            const affectsEnvironment =
              !changedSession ||
              changedSession === this.selected ||
              change.type === 'session.created' ||
              this.environment.includesSession(changedSession);
            const outputRecord = nativeOutputRecord(change);
            if (outputRecord?.kind === 'delivery') {
              this.scheduleOutputLibraryRefresh();
            } else if (
              outputRecord?.kind === 'output' ||
              change.type === 'session.forked' ||
              change.type === 'session.renamed' ||
              change.type === 'session.delete_requested'
            ) {
              this.invalidateOutputLibrary();
            }
            const outputOnly =
              !!changedSession &&
              outputRecord?.hasRecordId === true &&
              (activity === null ||
                (typeof activity === 'object' &&
                  !Array.isArray(activity) &&
                  Object.keys(activity).length === 1 &&
                  typeof activity.outputRunId === 'string' &&
                  !!activity.outputRunId));
            if (!outputOnly) this.environmentRevision++;
            if (
              change.sessionId === this.selected &&
              change.type === 'session.execution_root.changed'
            ) {
              const invalidate = this.workspaceChanges.invalidateExecutionRoot();
              if (this.localFileReferences) this.changed();
              await invalidate.catch(() => {});
            }
            const outputDisplayChanged = this.outputDisplayVersions.changed(change, outputRecord);
            const outputSourceChanged =
              (change.sessionId === this.selected ||
                (!!change.sessionId &&
                  (this.outputSources.includesSession(change.sessionId) ||
                    this.environment.includesSession(change.sessionId)))) &&
              ((outputRecord && outputRecord.kind !== 'output-index') ||
                change.type === 'run.finished' ||
                change.type === 'run.started');
            if (outputSourceChanged) this.outputFilesRevision++;
            if (change.type === 'run.finished') this.invalidatePromptReferences();
            if (outputDisplayChanged || (outputOnly && outputSourceChanged)) this.changed();
            if (outputOnly) return;
            if (
              change.type === 'session.created' ||
              (change.type === 'run.started' &&
                change.sessionId !== this.selected &&
                !!change.sessionId &&
                !this.outputSources.includesSession(change.sessionId) &&
                !this.environment.includesSession(change.sessionId))
            )
              this.outputFilesRevision++;
            if (change.type === 'session.delete_requested') {
              this.outputSources.reset();
              this.outputFilesRevision++;
              if (changedSession) this.acceptSessionDeletion(originalStore, changedSession);
            }
            const historyOnly =
              !!this.selected &&
              this.client.serverInfo?.capabilities.includes('message_changes') &&
              (messageHistory ||
                (change.type === 'session.renamed' && change.sessionId !== this.selected) ||
                (change.type.endsWith('.history_collected') && change.sessionId !== this.selected));
            if (historyOnly && !messageHistory) {
              this.historyHead = {
                sessionId: this.selected!,
                selection: this.selection,
                cursor: change.cursor,
              };
              this.changed();
            }
            const detailOnly =
              changedSession &&
              change.payload === null &&
              (directoryNeutralChanges.has(change.type) ||
                (change.type === 'extension.record_updated' &&
                  !change.objectId.startsWith('builtin.shell/')));
            if (!detailOnly) this.scheduleDirectoryRefresh();
            const executionChange =
              change.sessionId === this.selected &&
              (change.type.startsWith('run.') || change.type.startsWith('execution.'));
            if (change.type === 'execution.finished')
              this.reconcilePlanModeExit(change.objectId, true);
            const permissionChange = permissionChangeAffectsView(
              change,
              this.controller.permissionView,
              this.client.serverInfo?.storeId,
            );
            const selectionChange =
              (!change.sessionId && change.type !== 'host_control.changed') ||
              change.sessionId === this.selected ||
              permissionChange;
            if (selectionChange && !historyOnly) this.admissionRevision++;
            if (executionChange) {
              if (change.type === 'execution.finished' && this.selected)
                this.toolMessages.observeShellJobFinished(
                  {
                    generation: this.generation,
                    storeId: originalStore,
                    sessionId: this.selected,
                    viewSelection: this.selection,
                    historyEpoch: this.historyEpoch,
                  },
                  change.objectId,
                  change.cursor,
                );
              this.controller.invalidateSelection();
              this.scheduleExecutionRefresh(signal.signal, change.cursor);
            }
            const ownWorkspacePreparation =
              change.type === 'host_control.changed' &&
              this.workspaceAccessPreparations.has(change.objectId);
            const removesSelectedWorkspace =
              change.type === 'workspace.removed' &&
              change.objectId === this.controller.permissionView?.session.workspaceId;
            if ((!ownWorkspacePreparation && permissionChange) || removesSelectedWorkspace) {
              this.permissionUnavailable = true;
              this.environment.release();
              this.jobOutput.release();
              this.changed();
            }
            if (
              !ownWorkspacePreparation &&
              ((change.sessionId === this.selected && change.type.startsWith('interaction.')) ||
                permissionChange ||
                removesSelectedWorkspace)
            )
              this.controller.invalidateSelection();
            // The global cursor is still acknowledged for every change. Only
            // selected facts and their observed root/Workspace controls invalidate metadata.
            if (selectionChange) {
              // Preparation itself re-reads the applied grant. Its own durable event
              // must not invalidate that read; foreign changes still refresh immediately.
              if (ownWorkspacePreparation) this.workspaceAccessRefreshRequested = true;
              else if (!historyOnly) this.scheduleSelectionRefresh(signal.signal);
            }
            // Creation is conservative: the next exact root directory establishes
            // a new descendant's membership. Known descendants need no foreign View GET.
            if (affectsEnvironment && !messageHistory && !childHistory) {
              this.selectedEnvironmentRevision++;
              // A descendant's detail event schedules neither a root
              // View read nor a directory refresh. Publish its revision now.
              if (detailOnly && changedSession !== this.selected && !this.closed)
                this.emit({
                  kind: 'environment.changed',
                  generation: this.generation,
                  revision: this.selectedEnvironmentRevision,
                });
            }
          },
          onReset: () => {
            resumeCommitted = false;
            reset = true;
            invalidate();
          },
        });
        if (!signal.signal.aborted && !this.closed && !reset) {
          this.historyWatch?.stop();
          resumeCommitted = canResumeCommitted();
          if (!resumeCommitted) {
            invalidate();
            reset = true;
          }
        }
      } catch (error) {
        if (signal.signal.aborted || this.closed) break;
        this.historyWatch?.stop();
        const code = (error as { code?: string }).code;
        resumeCommitted =
          canResumeCommitted() && (error instanceof TypeError || code === 'events_unavailable');
        if (!resumeCommitted) {
          invalidate();
          if (
            [
              'store_identity_mismatch',
              'bootstrap_identity_mismatch',
              'profile_identity_mismatch',
              'connection_identity_mismatch',
            ].includes(code ?? '')
          )
            break;
          reset = true;
        }
      }
      if (!signal.signal.aborted && !this.closed)
        await new Promise<void>((resolve) => {
          const abort = () => {
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(() => {
            signal.signal.removeEventListener('abort', abort);
            resolve();
          }, 250);
          signal.signal.addEventListener('abort', abort, { once: true });
        });
    }
  })().finally(() => {
    if (this.observer === signal) {
      this.historyWatch?.stop();
      this.observer = undefined;
      this.stream = undefined;
    }
  });
  // The observation loop owns invalidation and verified recovery on failure.
  // Attach only needs the scan boundary, never a ready frame or a new change.
  if (initial) await initial.catch(() => signal.signal.throwIfAborted());
}

export function callerState(this: NativeCaller) {
  try {
    return {
      callerSubmissions: this.requireCaller()
        .records()
        .map((row) => this.callerMetadata(row)),
    };
  } catch {
    return { callerSubmissions: [], callerUnavailable: true };
  }
}

export function observedSelection(this: NativeCaller) {
  const fresh = this.controller.snapshot;
  if (fresh && fresh.sessionId === this.selected)
    this.lastView = {
      selection: this.selection,
      historyEpoch: this.historyEpoch,
      snapshot: fresh,
    };
  const snapshot =
    fresh?.sessionId === this.selected
      ? fresh
      : this.lastView?.selection === this.selection &&
          this.lastView.snapshot.sessionId === this.selected
        ? this.lastView.snapshot
        : undefined;
  const unavailable =
    this.observationUnavailable ||
    this.permissionUnavailable ||
    !fresh ||
    fresh.sessionId !== this.selected;
  return {
    snapshot,
    unavailable,
    viewLoading: !fresh && (!this.permissionUnavailable || this.resumingSelection()),
  };
}

export function browserScope(
  this: NativeCaller,
  kind: 'presentation' | 'input',
): NativeBrowserRestoreScope | undefined {
  const { snapshot, unavailable, viewLoading } = this.observedSelection();
  if (
    !snapshot ||
    snapshot.sessionId !== this.selected ||
    snapshot.view.session.parentSessionId ||
    (kind === 'presentation'
      ? this.observationUnavailable ||
        snapshot.view.session.deletedAt !== null ||
        (unavailable && !viewLoading)
      : unavailable || viewLoading || snapshot.workspaceUnavailable)
  )
    return undefined;
  return {
    storeId: snapshot.view.storeId,
    sessionId: snapshot.view.session.id,
    generation: this.generation,
    viewSelection: this.selection,
  };
}

export function state(this: NativeCaller): NativeState {
  const observedSelection = this.observedSelection();
  const childReading = this.environmentChildScope();
  const opening = !observedSelection.snapshot ? this.openingSnapshot() : undefined;
  const snapshot = observedSelection.snapshot ?? opening;
  const unavailable = observedSelection.unavailable || !!opening;
  const viewLoading = observedSelection.viewLoading || !!opening;
  const workspaceGit = this.workspaceChanges.selectedOverview();
  const workspaceChangePairSupported =
    this.startupWorktree &&
    snapshot?.view.session.deletedAt === null &&
    this.conversation.worktrees?.hasAcceptedAttempt({
      storeId: snapshot.view.storeId,
      sessionId: snapshot.view.session.id,
      workspaceId: snapshot.view.session.workspaceId,
    });
  const selection =
    snapshot && this.selected === snapshot.sessionId
      ? {
          canReadSkills: this.client.serverInfo!.capabilities.includes('skill_catalogue'),
          canReadExtensions: this.client.serverInfo!.capabilities.includes('extension_queries'),
          canInvokeExtensions:
            this.client.serverInfo!.capabilities.includes('extensions_actions') &&
            this.client.serverInfo!.capabilities.includes('commands') &&
            !snapshot.workspaceUnavailable,
          canReadWebSearchEvidence:
            this.client.serverInfo!.capabilities.includes('web_search_evidence'),
          canReadModelOutput: this.client.serverInfo!.capabilities.includes('model_outputs'),
          ...(this.historyWatch && !unavailable && { historyTracked: true }),
          canReadHistoryPreviews:
            this.client.serverInfo!.capabilities.includes('session_state') &&
            this.client.serverInfo!.capabilities.includes('message_changes'),
          canReadConversationWindow:
            this.client.serverInfo!.capabilities.includes('conversation_window'),
          canReadModelInput: this.client.serverInfo!.capabilities.includes('model_inputs'),
          canReadTrajectory: this.client.serverInfo!.capabilities.includes('trajectory'),
          canReadContext: this.client.serverInfo!.capabilities.includes('context'),
          canReadInputQueue:
            !!this.privateData &&
            this.client.serverInfo!.capabilities.includes('pending_input_queue'),
          viewGeneration: snapshot.generation,
          viewSelection: this.selection,
          workspaceGit,
          ...(workspaceChangePairSupported && { workspaceChangePairSupported: true as const }),
          historyCursor: this.client.serverInfo!.capabilities.includes('message_changes')
            ? snapshot.view.snapshotCursor
            : undefined,
          historyTargetCursor:
            this.historyHead?.sessionId === this.selected &&
            this.historyHead.selection === this.selection &&
            BigInt(this.historyHead.cursor) > BigInt(snapshot.view.snapshotCursor)
              ? this.historyHead.cursor
              : undefined,
          storeId: snapshot.view.storeId,
          session: snapshot.view.session,
          forkOrigin: snapshot.view.forkOrigin,
          forkModel: snapshot.view.forkModel,
          runs: snapshot.view.runs,
          // Same-selection refresh keeps readonly display facts, while all
          // actions still wait for fresh permissions. Real observation or
          // permission loss revokes the hot indicator immediately.
          compressionProgress:
            this.observationUnavailable || this.permissionUnavailable
              ? undefined
              : snapshot.view.compressionProgress,
          compressionContextUsage:
            this.observationUnavailable || this.permissionUnavailable
              ? undefined
              : snapshot.view.compressionContextUsage,
          sessionUsage:
            this.observationUnavailable || this.permissionUnavailable
              ? undefined
              : snapshot.view.sessionUsage,
          compressionMessages: snapshot.view.messages
            .filter((message) => message.compression && !message.originMessage)
            .map((message) => ({
              id: message.id,
              sessionId: message.sessionId,
              runId: message.runId,
              seq: message.seq,
              sourceIds: message.sourceIds,
              status: message.status,
              compression: message.compression,
              originCommandId: message.originCommandId,
              role: message.role,
              content: '',
            })),
          activeCommand: snapshot.activeCommand && {
            ...snapshot.activeCommand,
            receipt: null,
          },
          executions: snapshot.view.executions,
          interactions: snapshot.interactions,
          interactionsAfterId: snapshot.interactionsAfterId,
          permissions: unavailable ? undefined : snapshot.permissions,
          permissionModeFacts: unavailable ? undefined : snapshot.permissionModeFacts,
          permissionModeRefreshing: this.controller.permissionModeRefreshing,
          ...(snapshot.workspaceUnavailable ? { workspaceUnavailable: true } : {}),
          permissionUnavailable: unavailable,
          viewLoading,
        }
      : undefined;
  const observed = this.executionObservation;
  const executionObservation =
    observed?.viewSelection === this.selection &&
    observed.generation === this.generation &&
    observed.sessionId === this.selected &&
    observed.historyEpoch === this.historyEpoch
      ? observed
      : undefined;
  // A later refresh keeps already covered hints; it cannot expose a newer
  // event before the corresponding Store cursor has actually been observed.
  const finishedShellJobs =
    executionObservation &&
    executionObservation.phase !== 'unavailable' &&
    !unavailable &&
    !viewLoading
      ? this.toolMessages.shellJobCompletions(
          executionObservation,
          executionObservation.observedCursor,
        )
      : undefined;
  return {
    generation: this.generation,
    ...this.conversation.worktrees?.state(),
    localFileReferences: this.localFileReferences,
    pendingAttachmentDrafts: !!this.privateData?.attachments,
    environmentRevision: this.environmentRevision,
    promptReferenceRevision: this.promptReferenceRevision,
    pluginCatalogueRevision: this.pluginCatalogueRevision,
    selectedEnvironmentRevision: this.selectedEnvironmentRevision,
    outputFilesRevision: this.outputFilesRevision,
    outputLibraryRevision: this.outputLibraryRevision,
    outputFilesDisplay:
      !this.closed &&
      !this.observationUnavailable &&
      !this.permissionUnavailable &&
      this.client.serverInfo?.storeId &&
      this.client.serverInfo.subjectId
        ? this.outputDisplayVersions.snapshot(
            this.client.serverInfo.storeId,
            this.client.serverInfo.subjectId,
            this.selected,
          )
        : undefined,
    environmentReadUnavailable:
      this.observationUnavailable || this.permissionUnavailable || !this.environmentSnapshot(),
    ...(childReading
      ? {
          environmentChildReading: {
            storeId: childReading.storeId,
            rootSessionId: childReading.rootSessionId,
            viewSelection: childReading.viewSelection,
          },
        }
      : {}),
    directory: this.directoryState(),
    backgroundUnavailable: this.observationUnavailable,
    selection,
    removedSelection: this.removedSelection,
    executionObservation:
      executionObservation && finishedShellJobs?.length
        ? { ...executionObservation, finishedShellJobs }
        : executionObservation,
    historyEpoch: this.historyEpoch,
    creationSubmissions: [...this.creations.values()],
    firstRun: this.conversation.observedFirstRun,
    contextSubmissions: this.context.submissions,
    fileRecoverySubmissions: this.fileRecovery.observedSubmissions,
    recoverySubmissions: this.recovery.submissions,
    compressionSubmissions: this.context.compressionSubmissions,
    sessionSubmissions: this.sessions.submissions,
    workspaceRemovalSubmissions: this.workspaceRemoval.submissions,
    workspaceRemovalUnavailable: this.workspaceRemoval.storageUnavailable,
    modelSettingsSubmissions: this.configuration.submissions,
    providerSettingsSubmissions: this.providers.submissions,
    mcpSubmissions: this.mcp.observedSubmissions,
    userMcpSubmissions: this.userMcp.observedSubmissions,
    mcpUnavailable: this.mcp.storageUnavailable,
    inputSubmissions: this.input.submissions.map((row) => this.inputMetadata(row)),
    ...this.callerState(),
    permissionSubmissions: [
      ...this.controller.observedPermissionSubmissions(snapshot?.view),
      ...this.conversation.observedPermissionSubmissions(snapshot?.view),
    ],
    interactionSubmissions: this.controller.observedInteractionSubmissions(snapshot?.view),
    ...this.answerState(snapshot?.view, snapshot?.interactions),
  };
}

export function answerState(
  this: NativeCaller,
  view?: DesktopSnapshot['view'],
  interactions?: DesktopSnapshot['interactions'],
) {
  try {
    return { answerSubmissions: this.requireAnswers().metadata(view, interactions) };
  } catch {
    return { answerSubmissions: [], answerUnavailable: true };
  }
}

export function create(
  this: NativeCaller,
  input: NativeCreation['input'],
  onFirst?: () => void,
): Promise<NativeCreation> {
  if (input.expectedStoreId !== this.client.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const saved = this.requirePrivateData().begin(structuredClone(input));
  const pending = this.creating.get(input.commandId);
  if (pending) return pending;
  for (const [id, creation] of this.creations)
    if (
      id !== input.commandId &&
      !this.creating.has(id) &&
      (creation.phase === 'created' || creation.phase === 'rejected')
    )
      this.creations.delete(id);
  if (!saved.created) {
    this.creations.set(input.commandId, saved.value);
    return Promise.resolve(saved.value);
  }
  onFirst?.();
  this.creations.set(input.commandId, saved.value);
  this.changed();
  const work = (async () => {
    let value: NativeCreation;
    try {
      const session = await this.client.createSession(saved.value.input);
      if (
        session.id !== input.sessionId ||
        session.workspaceId !== input.workspaceId ||
        session.parentSessionId !== null
      )
        throw new ClientError('creation_identity_mismatch');
      value = this.requirePrivateData().finish(input.commandId, 'created');
    } catch (error) {
      const known =
        error instanceof ClientError &&
        error.problem &&
        error.status !== undefined &&
        error.status >= 400 &&
        error.status < 500 &&
        ![408, 425, 429].includes(error.status);
      value = this.requirePrivateData().finish(
        input.commandId,
        known ? 'rejected' : 'unknown',
        error instanceof ClientError ? error.code : 'network_outcome_unknown',
      );
    }
    this.creations.set(input.commandId, value);
    this.changed();
    return value;
  })().finally(() => {
    this.creating.delete(input.commandId);
    this.changed();
  });
  this.creating.set(input.commandId, work);
  return work;
}

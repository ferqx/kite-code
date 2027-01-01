import {
  ClientError,
  type InputFileReference,
  interactionAttachment,
  requiresInteractionAttachment,
} from '@kite-ai/client';
import {
  browserDraftMatches,
  composeDirectOffice,
  referenceSpan,
} from '../../src/browser-annotation-content';
import { inputMetadata } from '../../src/input';
import { isOrdinaryNativeApproval } from '../../src/native-approval-priority';
import type { NativeRequest, NativeResult } from '../../src/native-bridge';
import { isNativeAskUserQuestion } from '../../src/native-input';
import { projectlessDraftWorkspace } from '../../src/native-projectless';
import { pendingPermissionFor } from '../../src/operation-status';
import { callerCanonical, nativeDraftProof } from '../caller-journal';
import { verifyNativeMcpSourceAnswer } from '../mcp-source-answer';
import type { NativeCaller } from './core';
import { publishReferenceInputs } from './reference-inputs';
import type { RequestContext } from './request';

export async function invokeSubmission(
  this: NativeCaller,
  request: Exclude<NativeRequest, { method: 'attach' }>,
  context: RequestContext,
): Promise<NativeResult> {
  const { generation, localDraftRequest, openingDraft, localSourceCheck, previewInputs } = context;
  let result: NativeResult;
  switch (request.method) {
    case 'submit': {
      if (
        (request.officeDocument || localSourceCheck) &&
        this.requireCaller()
          .records()
          .some(
            (row) =>
              row.intent.scope.sessionId === request.sessionId &&
              ['submitting', 'unknown'].includes(row.phase),
          )
      )
        throw new ClientError('caller_clear_unconfirmed');
      const originalSelection = this.selection;
      const snapshot = request.officeDocument
        ? this.availableWorkspaceScope(request.sessionId)
        : this.writableScope(request.sessionId);
      if (
        this.controller.permissionModeRefreshing ||
        this.controller.permissionSubmissions.some(
          (row) =>
            row.kind === 'permission.mode' &&
            row.sessionId === request.sessionId &&
            ['saved', 'submitting', 'unknown'].includes(row.phase),
        )
      )
        throw new ClientError('permission_intent_pending');
      if (request.intent.expectedStoreId !== snapshot.view.storeId)
        throw new ClientError('store_identity_mismatch');
      const bindAttachments =
        request.attachmentRevision === undefined
          ? undefined
          : this.requireAttachments().capture(
              {
                storeId: snapshot.view.storeId,
                workspaceId: snapshot.view.session.workspaceId,
                rootSessionId: request.sessionId,
              },
              request.attachmentRevision,
              request.imageIds ?? [],
              request.fileIds ?? [],
              request.intent.files ?? [],
            );
      if (snapshot.permissions) {
        const observation = snapshot.permissions.observationId;
        const preparation = this.controller.prepareWorkspaceAccess(
          snapshot.permissions.observationId,
        );
        const grant = this.controller.permissionSubmissionForObservation(
          observation,
          'workspace.trust',
        );
        if (grant) this.workspaceAccessPreparations.add(grant.intent.commandId);
        try {
          await preparation;
        } finally {
          if (grant) this.workspaceAccessPreparations.delete(grant.intent.commandId);
          if (!this.workspaceAccessPreparations.size && this.workspaceAccessRefreshRequested) {
            this.workspaceAccessRefreshRequested = false;
            if (this.observer) this.scheduleSelectionRefresh(this.observer.signal);
          }
        }
        this.assertGeneration(generation);
        if (originalSelection !== this.selection || this.selected !== request.sessionId)
          throw new ClientError('native_selection_changed');
      }
      if (request.officeDocument) {
        const document = request.officeDocument;
        const file = document.outputFiles?.[0];
        const registered = file && this.inlineOfficeFiles.get(file.id);
        if (
          !file ||
          document.outputFiles?.length !== 1 ||
          !file.context ||
          file.context.editor ||
          document.browserAnnotations?.length ||
          request.imageIds?.length ||
          request.intent.images?.length ||
          request.intent.files?.length ||
          request.draft ||
          request.fileIds?.length !== 1 ||
          request.fileIds[0] !== file.id ||
          !registered ||
          registered.generation !== generation ||
          callerCanonical(registered.file) !== callerCanonical(file) ||
          composeDirectOffice(document) !== request.intent.content
        )
          throw new ClientError('output_draft_mismatch');
      }
      if (localSourceCheck) await localSourceCheck();
      const savedReferences =
        request.draftDocument ??
        (!request.officeDocument && !localSourceCheck
          ? this.requirePrivateData().read({
              storeId: snapshot.view.storeId,
              workspaceId: snapshot.view.session.workspaceId,
              rootSessionId: request.sessionId,
            })
          : undefined);
      let intent = request.intent;
      try {
        if (request.draftDocument) {
          if (
            request.draft ||
            request.officeDocument ||
            localSourceCheck ||
            !browserDraftMatches(request.draftDocument, intent.content)
          )
            throw Error('draft_content_mismatch');
          for (const file of request.draftDocument.outputFiles ?? []) {
            if (!request.fileIds?.includes(file.id)) throw Error('output_draft_mismatch');
            await this.prepareOfficeDraft(file, generation);
          }
        }
        if (
          savedReferences?.references?.length &&
          !browserDraftMatches(savedReferences, request.intent.content)
        )
          throw Error('output_draft_mismatch');
        const extra = await publishReferenceInputs(
          this,
          generation,
          snapshot.view.storeId,
          request.sessionId,
          intent.commandId,
          savedReferences?.references,
          request.imageIds?.length ?? 0,
          previewInputs,
        );
        if (extra.images.length)
          intent = { ...intent, images: [...(intent.images ?? []), ...extra.images] };
        if (request.imageIds?.length) {
          const images = await this.images.publish(
            this.client,
            snapshot.view.storeId,
            request.sessionId,
            request.imageIds,
          );
          this.assertGeneration(generation);
          if (originalSelection !== this.selection || this.selected !== request.sessionId)
            throw new ClientError('native_selection_changed');
          intent = { ...intent, images: [...(intent.images ?? []), ...images] };
        }
        let files: InputFileReference[] | undefined;
        if (request.fileIds?.length) {
          files = await this.inputFiles.publish(
            this.client,
            snapshot.view.storeId,
            request.sessionId,
            request.fileIds,
            (target) => this.admitOutputTarget(generation, target),
          );
        }
        if (extra.files.length) files = [...(files ?? []), ...extra.files];
        if (files?.length) {
          this.assertGeneration(generation);
          if (originalSelection !== this.selection || this.selected !== request.sessionId)
            throw new ClientError('native_selection_changed');
          await this.client.prepareWorkingInputs({
            expectedStoreId: snapshot.view.storeId,
            targetSessionId: request.sessionId,
            commandId: request.intent.commandId,
            files,
          });
          this.assertGeneration(generation);
          if (originalSelection !== this.selection || this.selected !== request.sessionId)
            throw new ClientError('native_selection_changed');
          intent = { ...intent, files: [...(intent.files ?? []), ...files] };
        }
      } catch (error) {
        // Attachment preparation has not reached caller.prepare or input.start.
        // A prior identity can nevertheless own an earlier dispatch: preserve its
        // unknown outcome instead of turning a retry's local failure into rejection.
        if (
          this.input.submissions.some((row) => row.intent.commandId === request.intent.commandId) ||
          this.requireCaller().record(request.intent.commandId)
        )
          throw error;
        const code = (error as { code?: string })?.code ?? (error as Error)?.message;
        result = inputMetadata({
          sessionId: request.sessionId,
          intent: request.intent,
          phase: 'failed',
          error: /^[a-z][a-z0-9_]{0,80}$/.test(code ?? '') ? code : 'input_preparation_failed',
        });
        break;
      }
      let draftProof = request.draft;
      if (!request.draftDocument && !request.officeDocument && !localSourceCheck) {
        const savedOutputDraft = this.requirePrivateData().read({
          storeId: snapshot.view.storeId,
          workspaceId: snapshot.view.session.workspaceId,
          rootSessionId: snapshot.view.session.rootSessionId ?? snapshot.view.session.id,
        });
        if (
          savedReferences?.references?.length &&
          'revision' in savedReferences &&
          savedOutputDraft.revision !== savedReferences.revision
        )
          throw Error('output_draft_mismatch');
        if (savedOutputDraft.outputFiles?.some((file) => !request.fileIds?.includes(file.id)))
          throw new ClientError('output_draft_mismatch');
        if (!draftProof) {
          const saved = this.requirePrivateData().read({
            storeId: snapshot.view.storeId,
            workspaceId: snapshot.view.session.workspaceId,
            rootSessionId: request.sessionId,
          });
          if (
            (saved.references?.length || saved.browserAnnotations?.length) &&
            !browserDraftMatches(saved, request.intent.content)
          )
            throw new ClientError('caller_draft_unavailable');
          if (browserDraftMatches(saved, request.intent.content))
            draftProof = nativeDraftProof(saved);
        }
      }
      const journal = this.requireCaller();
      const prepared = await journal.prepare(
        request.sessionId,
        intent,
        draftProof,
        localSourceCheck,
        undefined,
        request.officeDocument || localSourceCheck
          ? [0, intent.content.length]
          : savedReferences && (draftProof || request.draftDocument)
            ? referenceSpan(savedReferences)
            : undefined,
        request.draftDocument,
      );
      try {
        this.assertGeneration(generation);
        if (originalSelection !== this.selection || this.selected !== request.sessionId)
          throw new ClientError('native_selection_changed');
        bindAttachments?.(intent.commandId);
        if (intent.kind !== 'input.steer' && intent.modelId)
          this.requirePrivateData().rememberModelRoute(
            intent.expectedStoreId,
            request.sessionId,
            intent.modelId,
          );
      } catch (cause) {
        if (!journal.rejectUndispatched(intent.commandId)) throw cause;
        const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
        result = inputMetadata({
          sessionId: request.sessionId,
          intent,
          phase: 'failed',
          error: /^[a-z][a-z0-9_]{0,80}$/.test(code ?? '') ? code : 'input_preparation_failed',
        });
        break;
      }
      result = this.inputMetadata(
        intent.kind === 'run.start'
          ? await this.input.start(request.sessionId, intent)
          : intent.kind === 'input.steer'
            ? await this.input.steer(request.sessionId, intent)
            : await this.input.followUp(request.sessionId, intent),
      );
      if (prepared.intent.draft && result) {
        const draft = prepared.intent.draft;
        const consumedDraftRevision =
          intent.kind === 'input.follow_up' &&
          !request.officeDocument &&
          !localSourceCheck &&
          !intent.images?.length &&
          !intent.files?.length &&
          !request.imageIds?.length &&
          !request.fileIds?.length &&
          !draft.browserAnnotations?.length &&
          generation === this.generation &&
          originalSelection === this.selection &&
          this.selected === request.sessionId &&
          (result.phase === 'accepted' || result.phase === 'applied' || result.withdrawn)
            ? this.privateData?.confirmedDraftConsumption?.(
                {
                  storeId: prepared.intent.scope.storeId,
                  workspaceId: prepared.intent.scope.workspaceId,
                  rootSessionId: prepared.intent.scope.sessionId,
                },
                draft.id,
                intent.commandId,
                draft.revision,
              )
            : undefined;
        result = {
          ...result,
          draft,
          ...(consumedDraftRevision === undefined ? {} : { consumedDraftRevision }),
        };
      }
      break;
    }
    case 'cancelInput': {
      const journal = this.requireCaller(),
        original = journal.record(request.commandId);
      if (
        !original ||
        ['command.cancel', 'execution.cancel'].includes(original.intent.request.kind)
      )
        throw new ClientError('input_intent_missing');
      const previous = journal
        .records()
        .find(
          (r) =>
            r.intent.request.kind === 'command.cancel' &&
            r.intent.request.targetCommandId === request.commandId &&
            r.intent.scope.storeId === original.intent.scope.storeId &&
            r.intent.scope.sessionId === original.intent.scope.sessionId,
        );
      const id =
        previous?.intent.request.commandId ??
        this.cancellations.get(request.commandId) ??
        crypto.randomUUID();
      this.cancellations.set(request.commandId, id);
      if (!previous)
        await journal.prepare(original.intent.scope.sessionId, {
          kind: 'command.cancel',
          commandId: id,
          expectedStoreId: original.intent.scope.storeId,
          targetCommandId: request.commandId,
        });
      try {
        await journal.submit(id);
      } catch {}
      const row = journal.record(id);
      if (!row) throw new ClientError('caller_intent_missing');
      result = this.callerMetadata(row);
      break;
    }
    case 'lookupInput':
      result = this.inputMetadata(await this.input.lookup(request.commandId));
      break;
    case 'lookupInteraction': {
      const saved = this.controller.interactionSubmissionByCommand(request.commandId);
      result = saved
        ? await this.controller.lookupInteractionAnswer(saved.interaction)
        : await this.requireAnswers().lookup(request.commandId);
      if (!saved && this.closePlanMode) {
        const record = this.requireAnswers().byCommand(request.commandId);
        if (record?.planModeExit === 'pending')
          this.reconcilePlanModeExit(record.intent.interaction.executionId);
      }
      break;
    }
    case 'lookupPermission':
      result = this.conversation.permissionSubmissions.some(
        (row) => row.intent.commandId === request.commandId,
      )
        ? await this.conversation.lookupPermission(request.commandId)
        : await this.controller.lookupPermissionMutation(request.commandId);
      break;
    case 'permission.mode':
    case 'permission.trust': {
      const snapshot =
        request.method === 'permission.trust'
          ? this.availableWorkspaceScope(this.selected ?? '')
          : this.writableScope(this.selected ?? '');
      if (this.permissionUnavailable || this.controller.permissionModeRefreshing)
        throw new ClientError('permission_facts_unavailable');
      if (
        this.conversation.permissionSubmissions.some((row) =>
          pendingPermissionFor(row, snapshot.view),
        )
      )
        throw new ClientError('permission_intent_pending');
      result =
        request.method === 'permission.mode'
          ? await this.controller.setPermissionMode(
              request.mode,
              request.makeDefault,
              request.observationId,
            )
          : await this.controller.setWorkspaceTrust(request.trusted, request.observationId);
      break;
    }
    case 'permission.refresh': {
      const selected = this.selected,
        view = this.selection;
      try {
        await this.controller.refreshPermissions();
        await this.refreshing;
        if (selected === this.selected && view === this.selection)
          this.permissionUnavailable = false;
      } catch (error) {
        if (selected === this.selected && view === this.selection) {
          this.permissionUnavailable = true;
          this.environment.release();
          this.jobOutput.release();
        }
        this.changed();
        throw error;
      }
      result = this.state();
      break;
    }
    case 'interactionAttachment.open':
      this.selectScope(this.selected ?? '');
      result = await this.attachmentReads.open(request);
      break;
    case 'interactionAttachment.read':
      result = this.attachmentReads.read(request);
      break;
    case 'interactionAttachment.close':
      this.attachmentReads.close(request.readId);
      result = null;
      break;
    case 'interaction.admission': {
      const reply = (status: 'not_admitted' | 'inflight' | 'saved' | 'unavailable') => ({
        kind: 'interaction.admission' as const,
        commandId: request.commandId,
        interactionId: request.interactionId,
        revision: request.revision,
        status,
      });
      try {
        const snapshot = this.selectScope(request.sessionId);
        const selection = this.selection;
        const currentCard = snapshot.interactions.find(
          (card) =>
            card.id === request.interactionId &&
            card.revision === request.revision &&
            card.state === 'pending',
        );
        const storeId = this.client.serverInfo?.storeId,
          subjectId = this.client.serverInfo?.subjectId;
        if (
          this.selected !== request.sessionId ||
          snapshot.view.storeId !== request.expectedStoreId ||
          storeId !== request.expectedStoreId ||
          !subjectId ||
          !currentCard ||
          !(isOrdinaryNativeApproval(currentCard) || isNativeAskUserQuestion(currentCard))
        )
          return reply('unavailable');
        // Do not unlock merely because the cached view or command lookup is missing.
        const fresh = await this.client.getInteraction(request.sessionId, request.interactionId, {
          storeId: request.expectedStoreId,
          origin: 'current',
        });
        this.assertGeneration(generation);
        if (
          this.selected !== request.sessionId ||
          this.selection !== selection ||
          this.client.serverInfo?.storeId !== storeId ||
          this.client.serverInfo.subjectId !== subjectId ||
          fresh.state !== 'pending' ||
          callerCanonical(fresh) !== callerCanonical(currentCard)
        )
          return reply('unavailable');
        // Critical section: no awaits until the exact UUID is fenced. An older
        // IPC still waiting in drainRefresh/caller() must check this fence before
        // ever creating its controller intent or durable journal row.
        const target = JSON.stringify([
          request.expectedStoreId,
          request.sessionId,
          request.interactionId,
          request.revision,
        ]);
        const priorFence = this.approvalAdmissionFences.get(request.commandId);
        if (priorFence?.generation === generation && priorFence.target !== target)
          return reply('unavailable');
        const admitted = this.controller.interactionSubmission(currentCard);
        const journal = this.requireAnswers();
        if (journal.saved(currentCard)) return reply('saved');
        // A different original target with the same UUID is not absence proof.
        const other = this.controller.interactionSubmissionByCommand(request.commandId);
        if (
          journal.byCommand(request.commandId) ||
          (other &&
            (other.interaction.originStoreId !== request.expectedStoreId ||
              other.interaction.presentationSessionId !== request.sessionId ||
              other.interaction.id !== request.interactionId ||
              other.interaction.revision !== request.revision))
        )
          return reply('unavailable');
        if (admitted && !this.controller.releaseUnadmittedAnswer(currentCard, request.commandId))
          return reply(['saved', 'submitting'].includes(admitted.phase) ? 'inflight' : 'saved');
        for (const [id, old] of this.approvalAdmissionFences)
          if (old.generation !== generation) this.approvalAdmissionFences.delete(id);
        this.approvalAdmissionFences.set(request.commandId, { generation, target });
        if (admitted) this.changed();
        return reply('not_admitted');
      } catch {
        return reply('unavailable');
      }
    }
    case 'interaction.answer': {
      const snapshot = this.selectScope(this.selected ?? '');
      const card = snapshot.interactions.find(
        (card) => card.id === request.interactionId && card.revision === request.revision,
      );
      if (!card) throw new ClientError('interaction_observation_changed');
      if (request.commandId) {
        if (
          !(isOrdinaryNativeApproval(card) || isNativeAskUserQuestion(card)) ||
          request.answer.kind !== card.kind ||
          request.expectedStoreId !== card.originStoreId ||
          request.sessionId !== card.presentationSessionId ||
          this.selected !== request.sessionId
        )
          throw new ClientError('interaction_scope_mismatch');
        if (this.approvalAdmissionFences.get(request.commandId)?.generation === generation)
          throw new ClientError('interaction_answer_not_admitted');
      }
      verifyNativeMcpSourceAnswer(card, request.answer, this.client.serverInfo!.storeId!);
      if (requiresInteractionAttachment(card)) {
        const attachment = interactionAttachment(card);
        if (!attachment || !this.attachmentReads.hasLoaded(attachment.key))
          throw new ClientError('attachment_not_loaded');
      }
      if (!this.controller.interactionSubmission(card) && this.requireAnswers().saved(card))
        throw new ClientError('interaction_answer_already_saved');
      result = await this.controller.answerInteraction(card, request.answer, request.commandId);
      break;
    }
    case 'draft.list':
      result = this.requirePrivateData().list(request.afterId);
      break;
    case 'draft.original': {
      const original = this.requirePrivateData().readId(request.draftId);
      let association: 'current' | 'unavailable' = 'unavailable';
      if (original.storeId === this.client.serverInfo!.storeId) {
        try {
          const view = await this.client.getView(original.rootSessionId);
          if (
            view.storeId === original.storeId &&
            view.session.workspaceId === original.workspaceId &&
            (view.session.rootSessionId ?? view.session.id) === original.rootSessionId &&
            view.session.deletedAt === null
          )
            association = 'current';
        } catch {}
      }
      result = { ...original, association };
      break;
    }
    case 'draft.read':
    case 'draft.write': {
      if (request.sessionId === 'new-conversation') {
        const observed = this.workspaceObservation;
        const storeId = this.client.serverInfo?.storeId;
        if (
          !storeId ||
          this.observationUnavailable ||
          observed?.generation !== generation ||
          observed.storeId !== storeId ||
          (request.workspaceId !== undefined &&
            !observed.workspaces.some((workspace) => workspace.id === request.workspaceId) &&
            !(this.projectlessRoot && request.workspaceId === projectlessDraftWorkspace))
        )
          throw new ClientError('draft_association_unavailable');
        // Preparation text follows the composer across workspace choices; attachments
        // retain their separate per-workspace owner and never share this draft scope.
        const scope = {
          storeId,
          workspaceId: 'new-conversation',
          rootSessionId: 'new-conversation',
        };
        if (
          request.method === 'draft.write' &&
          (request.browserAnnotations?.length ||
            request.references?.length ||
            request.outputFiles?.length ||
            request.annotationImageOffset)
        )
          throw new ClientError('draft_association_unavailable');
        result =
          request.method === 'draft.read'
            ? this.requirePrivateData().read(scope)
            : this.requirePrivateData().save(scope, request.revision, request.content);
        break;
      }
      this.assertDraftAssociationLive(request.sessionId);
      const originalSelection = this.selection;
      const retained =
        openingDraft ??
        (localDraftRequest ? this.retainedLocalDraftView(request.sessionId) : undefined);
      const snapshot = retained ?? this.writableScope(request.sessionId);
      if (
        request.workspaceId !== undefined &&
        request.workspaceId !== snapshot.view.session.workspaceId
      )
        throw new ClientError('draft_association_unavailable');
      if (snapshot.view.session.deletedAt !== null)
        throw new ClientError('draft_association_unavailable');
      const scope = {
        storeId: snapshot.view.storeId,
        workspaceId: snapshot.view.session.workspaceId,
        rootSessionId: snapshot.view.session.rootSessionId ?? snapshot.view.session.id,
      };
      if (request.method === 'draft.write') {
        for (const file of request.outputFiles ?? []) {
          const resolved = await this.admitOutputTarget(generation, file.target);
          if (
            resolved.summary.name !== file.name ||
            (file.ownerRunId !== undefined && file.ownerRunId !== resolved.summary.ownerRunId)
          )
            throw new ClientError('output_draft_mismatch');
          await this.prepareOfficeDraft(file, generation);
        }
      }
      if (this.selection !== originalSelection) throw new ClientError('output_scope_unavailable');
      this.assertDraftAssociationLive(request.sessionId);
      result =
        request.method === 'draft.read'
          ? this.requirePrivateData().read(scope)
          : this.requirePrivateData().save(
              scope,
              request.revision,
              request.content,
              request.browserAnnotations,
              request.annotationImageOffset,
              request.outputFiles,
              request.references,
            );
      if (retained && request.method === 'draft.read' && result.outputFiles?.length) {
        // Output attachments still depend on a fresh business View. Read the
        // draft again after waiting so a concurrent edit retains its version.
        await this.drainRefresh();
        this.assertGeneration(generation);
        this.assertDraftAssociationLive(request.sessionId);
        const fresh = this.writableScope(request.sessionId);
        if (
          this.selection !== originalSelection ||
          fresh.view.storeId !== scope.storeId ||
          fresh.view.session.workspaceId !== scope.workspaceId ||
          fresh.view.session.deletedAt !== null
        )
          throw new ClientError('output_scope_unavailable');
        result = this.requirePrivateData().read(scope);
      }
      if (result.outputFiles?.length) {
        const unavailable: string[] = [];
        const savedRefs = result.references;
        for (const file of result.outputFiles) {
          if (file.target.storeId !== snapshot.view.storeId)
            throw new ClientError('output_scope_unavailable');
          this.assertGeneration(generation);
          if (this.selected !== request.sessionId || this.selection !== originalSelection)
            throw new ClientError('output_scope_unavailable');
          try {
            await this.prepareOfficeDraft(file, generation);
          } catch (error) {
            if (
              request.method !== 'draft.read' ||
              !savedRefs?.some((r) => r.source.kind === 'output' && r.source.fileId === file.id)
            )
              throw error;
            this.assertGeneration(generation);
            if (this.selection !== originalSelection) throw error;
            this.inputFiles.release(file.id);
            unavailable.push(file.id);
          }
          if (this.selection !== originalSelection)
            throw new ClientError('output_scope_unavailable');
          this.assertDraftAssociationLive(request.sessionId);
        }
        if (unavailable.length) result = { ...result, unavailableReferenceIds: unavailable };
      }
      break;
    }
    default:
      throw new ClientError('invalid_native_request');
  }
  this.assertGeneration(generation);
  return result;
}

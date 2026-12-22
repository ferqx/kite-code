import { assertContextSource, type ContextSource, isSystemContextSource } from '../../../context';
import type { Store } from '../../port';
import { AgentError, type Json } from '../../types';
import { acceptAgentInput, applyAgentCommand, interruptAgent } from '../agent-input-operations';
import {
  getAgentMessage,
  listAgentMessages,
  queueAgentMessage,
  readAgentMessageTarget,
  receiveAgentMessages,
} from '../agent-mail-operations';
import { callArtifact } from '../artifact-operations';
import {
  dispatchAuthorizationCheck,
  ensureAuthorizationCheck,
  finishAuthorizationCheck,
  getAuthorizationCheck,
  invalidateAuthorizationCheck,
  persistAuthorizationCheckPartial,
  prepareAuthorizationCheck,
} from '../authorization-check';
import {
  resolveAutoAuthorization,
  resolveMcpConnectionAuthorization,
  resolveShellAuthorization,
  resolveWorktreeAuthorization,
} from '../authorization-policy-evidence';
import { readBackgroundExecutions } from '../background-directory';
import {
  activateChildRun,
  ensureAgent,
  inspectChildSettlement,
  readCompletedChildReply,
} from '../child-operations';
import {
  confirmCancelledAgentStart,
  getAgentSummary,
  listAgentEvents,
  listAgentSummaries,
  listRunAgentWaitRefs,
  listStableAgents,
  readAgentTargets,
} from '../child-query-operations';
import {
  readDesktopShellPreference,
  readSessionDesktopShell,
  saveDesktopShellPreference,
} from '../desktop-shell';
import {
  readDesktopWorktreeDirectory,
  saveDesktopWorktreeDirectory,
} from '../desktop-worktree-settings';
import { publishedSessionCreation, readDirectory } from '../directory';
import { readExecutionEvidence } from '../execution-evidence';
import { readExecutionGroupSafetySnapshot } from '../execution-group-safety';
import { callExtension } from '../extension-operations';
import { readForkNamespacePage } from '../fork-namespaces';
import { callHostMutation } from '../host-mutation-operations';
import {
  getInputFileImport,
  registerInputFileImport,
  releaseInputFileImport,
} from '../input-file-imports';
import { assertFirstInputAdmission, validateInputAdmission } from '../input-operations';
import { getWorkingInput, getWorkingInputRoot, registerWorkingInput } from '../input-working-files';
import {
  dispatchInternalModel,
  ensureInternalModel,
  finishInternalModel,
  persistInternalModelPartial,
} from '../internal-model';
import { callJob } from '../job-operations';
import { prepareMessageEditAttachments } from '../message-edit-attachments';
import { getModelInputSnapshot, listModelInputs } from '../model-input-operations';
import { getModelOutputSnapshot, readModelOutputIndex } from '../model-output';
import { listOutputLibrary, outputCollectionOperation } from '../output-collection';
import { ordinaryOwnerInput, outputCollectionCandidate } from '../owner-dispatch';
import { recoverSession } from '../recovery-operations';
import { initializeRunRecord } from '../requirement-initialization';
import { registerRunRequirements } from '../requirement-operations';
import { readRunExecutionSafetySnapshot } from '../run-execution-safety';
import { callRunResume } from '../run-resume-operations';
import {
  assertNoExecutionRootRemoval,
  getSessionExecutionRoot,
  getSessionExecutionRootPreparation,
  listSessionExecutionRoots,
  prepareSessionExecutionRoot,
} from '../session-execution-root';
import { callSessionExport } from '../session-export';
import { reconcileSession } from '../session-reconciliation';
import {
  admitStartupWorktree,
  advanceStartupWorktree,
  cancelStartupWorktree,
  commitStartupWorktree,
  getStartupWorktree,
  getStartupWorktreeWorkingInputs,
  listStartupWorktrees,
  recordStartupWorkingInputStaging,
  reserveStartupWorktree,
} from '../startup-worktree';
import { readWorkspaceRemoval, removeWorkspace, workspaceRemoval } from '../workspace-removal';
import { hasWorktreeCreation } from '../worktree-ownership';
import { callCommands } from './commands';
import { hash, type Input, limit } from './contracts';
import type { SqliteOperations } from './core';

export function call(this: SqliteOperations, method: string, args: unknown[]): unknown {
  const input = args[0] as Input;
  switch (method) {
    case 'getModelOutputSnapshot':
      return getModelOutputSnapshot(
        this,
        args[0] as Parameters<Store['getModelOutputSnapshot']>[0],
      );
    case 'readModelOutputIndex':
      return readModelOutputIndex(this, args[0] as Parameters<Store['readModelOutputIndex']>[0]);
    case 'getModelInputSnapshot':
      return getModelInputSnapshot(this, args[0] as Parameters<Store['getModelInputSnapshot']>[0]);
    case 'readForkNamespacePage':
      return readForkNamespacePage(this, args[0] as Parameters<Store['readForkNamespacePage']>[0]);
    case 'readSessionExportText':
    case 'beginSessionExport':
    case 'readSessionExportPage':
    case 'verifySessionExport':
      return callSessionExport(
        this,
        method,
        args[0] as Parameters<Store['readSessionExportPage']>[0],
      );
    case 'listModelInputs':
      return listModelInputs(this, args[0] as Parameters<Store['listModelInputs']>[0]);
    case 'initializeRunRecord':
      return initializeRunRecord(this, args[0] as Parameters<Store['initializeRunRecord']>[0]);
    case 'verifyRunResume':
    case 'readRunResumeExecutionPage':
    case 'beginRunResume':
    case 'commitRunResume':
    case 'releaseRunResumeLease':
    case 'retireUnsentModelForContextRefresh':
    case 'beginRunRequirementsInitialization':
      return callRunResume(this, method, args[0]);
    case 'registerRunRequirements':
      return registerRunRequirements(
        this,
        args[0] as Parameters<Store['registerRunRequirements']>[0],
      );
    case 'beginHostMutation':
    case 'finishHostMutation':
    case 'readHostControl':
    case 'getHostMutation':
      return callHostMutation(this, method, args);
    case 'ensureInternalModel':
      return ensureInternalModel(this, args[0] as Parameters<Store['ensureInternalModel']>[0]);
    case 'dispatchInternalModel':
      return dispatchInternalModel(this, args[0] as Parameters<Store['dispatchInternalModel']>[0]);
    case 'persistInternalModelPartial':
      return persistInternalModelPartial(
        this,
        args[0] as Parameters<Store['persistInternalModelPartial']>[0],
      );
    case 'finishInternalModel':
      return finishInternalModel(this, args[0] as Parameters<Store['finishInternalModel']>[0]);
    case 'ensureAuthorizationCheck':
      return ensureAuthorizationCheck(
        this,
        args[0] as Parameters<Store['ensureAuthorizationCheck']>[0],
      );
    case 'resolveAutoAuthorization':
      return resolveAutoAuthorization(
        this,
        args[0] as Parameters<Store['resolveAutoAuthorization']>[0],
      );
    case 'resolveWorktreeAuthorization':
      return resolveWorktreeAuthorization(
        this,
        args[0] as Parameters<Store['resolveWorktreeAuthorization']>[0],
      );
    case 'resolveShellAuthorization':
      return resolveShellAuthorization(
        this,
        args[0] as Parameters<Store['resolveShellAuthorization']>[0],
      );
    case 'resolveMcpConnectionAuthorization':
      return resolveMcpConnectionAuthorization(
        this,
        args[0] as Parameters<Store['resolveMcpConnectionAuthorization']>[0],
      );
    case 'readExecutionEvidence':
      return readExecutionEvidence(this, args[0] as Parameters<Store['readExecutionEvidence']>[0]);
    case 'prepareAuthorizationCheck':
      return prepareAuthorizationCheck(
        this,
        args[0] as Parameters<Store['prepareAuthorizationCheck']>[0],
      );
    case 'dispatchAuthorizationCheck':
      return dispatchAuthorizationCheck(
        this,
        args[0] as Parameters<Store['dispatchAuthorizationCheck']>[0],
      );
    case 'persistAuthorizationCheckPartial':
      return persistAuthorizationCheckPartial(
        this,
        args[0] as Parameters<Store['persistAuthorizationCheckPartial']>[0],
      );
    case 'finishAuthorizationCheck':
      return finishAuthorizationCheck(
        this,
        args[0] as Parameters<Store['finishAuthorizationCheck']>[0],
      );
    case 'getAuthorizationCheck':
      return getAuthorizationCheck(this, args[0] as Parameters<Store['getAuthorizationCheck']>[0]);
    case 'invalidateAuthorizationCheck':
      return invalidateAuthorizationCheck(
        this,
        args[0] as Parameters<Store['invalidateAuthorizationCheck']>[0],
      );
    case 'inspectChildSettlement':
      return inspectChildSettlement(
        this,
        args[0] as Parameters<Store['inspectChildSettlement']>[0],
      );
    case 'readCompletedChildReply':
      return readCompletedChildReply(
        this,
        args[0] as Parameters<Store['readCompletedChildReply']>[0],
      );
    case 'activateChildRun':
      return activateChildRun(this, args[0] as Parameters<Store['activateChildRun']>[0]);
    case 'registerArtifact':
    case 'getArtifactReference':
    case 'getModelBodyParts':
    case 'listWebSearchEvidenceReferences':
    case 'getLegacyReviewArtifactReference':
      return callArtifact(this, method, args, this.requestId);
    case 'registerInputFileImport':
      return registerInputFileImport(
        this,
        args[0] as Parameters<Store['registerInputFileImport']>[0],
      );
    case 'getInputFileImport':
      return getInputFileImport(this, args[0] as Parameters<Store['getInputFileImport']>[0]);
    case 'releaseInputFileImport':
      return releaseInputFileImport(
        this,
        args[0] as Parameters<Store['releaseInputFileImport']>[0],
      );
    case 'getExtensionRecord':
    case 'listExtensionRecords':
    case 'writeExtensionRecord':
    case 'ensureOperation':
    case 'getOperation':
    case 'planAction':
    case 'acceptNestedAction':
    case 'applyExtensionAction':
    case 'stopActionPreparation':
      return callExtension(this, method, args);
    case 'reconcileSession':
      return reconcileSession(this, args[0] as Parameters<Store['reconcileSession']>[0]);
    case 'recoverSession':
      return recoverSession(this, args[0] as Parameters<Store['recoverSession']>[0]);
    case 'markRunning':
    case 'appendExecutionOutput':
    case 'listExecutionOutput':
      return callJob(this, method, args);
    case 'readRunExecutionSafety':
      return readRunExecutionSafetySnapshot(
        this,
        args[0] as Parameters<Store['readRunExecutionSafety']>[0],
      );
    case 'readExecutionGroupSafety':
      return readExecutionGroupSafetySnapshot(
        this,
        args[0] as Parameters<Store['readExecutionGroupSafety']>[0],
      );
    case 'getWorkingInput':
      return getWorkingInput(this, args[0] as Parameters<Store['getWorkingInput']>[0]);
    case 'getWorkingInputRoot':
      return getWorkingInputRoot(this, input);
    case 'registerWorkingInput':
      return registerWorkingInput(this, args[0] as Parameters<Store['registerWorkingInput']>[0]);
    case 'allocateOutputCollection':
    case 'mutateOutputCollection':
    case 'getOutputCollection':
    case 'getOutputCollectorAuthorization':
    case 'queryOutputFiles':
    case 'resolveOutputFile':
    case 'removeOutputLibraryFile':
    case 'retryOutputCollection':
      return outputCollectionOperation(this, method, input);
    case 'listOutputLibrary':
      return listOutputLibrary(this, input as Parameters<Store['listOutputLibrary']>[0]);
    case 'getMetadata':
      return this.metadata();
    case 'getWorkspace': {
      const row = this.row('SELECT * FROM workspace WHERE id=?', String(args[0]));
      return !row || workspaceRemoval(row.metadata_json)
        ? null
        : { id: String(row.id), rootUri: String(row.root_uri), name: String(row.name) };
    }
    case 'removeWorkspace':
      return removeWorkspace(this, args[0] as Parameters<Store['removeWorkspace']>[0]);
    case 'getWorkspaceRemoval':
      return readWorkspaceRemoval(this, args[0] as Parameters<Store['getWorkspaceRemoval']>[0]);
    case 'listWorkspaceDirectory':
      return readDirectory(
        this,
        'workspace',
        args[0] as Parameters<Store['listWorkspaceDirectory']>[0],
      );
    case 'listBackgroundExecutions':
      return readBackgroundExecutions(
        this,
        args[0] as Parameters<Store['listBackgroundExecutions']>[0],
      );
    case 'listSessionDirectory':
      return readDirectory(
        this,
        'session',
        args[0] as Parameters<Store['listSessionDirectory']>[0],
      );
    case 'listWorkspaces':
      return this.rows(
        "SELECT id,root_uri,name FROM workspace WHERE id>? AND json_type(metadata_json,'$.removal') IS NULL ORDER BY id LIMIT ?",
        input?.afterId ?? '',
        limit(input?.limit),
      ).map((row) => ({
        id: String(row.id),
        rootUri: String(row.root_uri),
        name: String(row.name),
      }));
    case 'createWorkspace':
      return this.tx(() => {
        this.identity(input.expectedStoreId);
        const prior = this.row('SELECT * FROM workspace WHERE id=?', input.id);
        if (prior && workspaceRemoval(prior.metadata_json))
          throw new AgentError('workspace_removed');
        const { reuseRoot } = args[0] as Parameters<Store['createWorkspace']>[0];
        if (reuseRoot) {
          if (prior && prior.root_uri !== input.rootUri) throw new AgentError('identity_conflict');
          const project = this.row(
            "SELECT id,root_uri,name FROM workspace WHERE root_uri=? AND json_type(metadata_json,'$.removal') IS NULL LIMIT 1",
            input.rootUri,
          );
          if (project) return { id: project.id, rootUri: project.root_uri, name: project.name };
        }
        if (prior && (prior.root_uri !== input.rootUri || prior.name !== input.name))
          throw new AgentError('identity_conflict');
        if (!prior) {
          assertNoExecutionRootRemoval(this, input.rootUri);
          this.run(
            'INSERT INTO workspace(id,root_uri,name) VALUES(?,?,?)',
            input.id,
            input.rootUri,
            input.name,
          );
          this.event(null, input.id, 'workspace.created');
        }
        return { id: input.id, rootUri: input.rootUri, name: input.name };
      });
    case 'createSession':
      return this.tx(() =>
        this.createSessionInTransaction(input, args[1] as Parameters<Store['createSession']>[1]),
      );
    case 'readSessionModelAnchors':
    case 'sessionProjectInstructions': {
      const scope = args[0] as Parameters<Store['sessionProjectInstructions']>[0];
      this.identity(scope.expectedStoreId);
      const checkSession = () => {
        if (
          !this.row(
            'SELECT 1 FROM session WHERE id=? AND workspace_id=? AND deleted_at IS NULL AND delete_requested=0',
            scope.sessionId,
            scope.workspaceId,
          )
        )
          throw new AgentError('session_not_found');
      };
      // A root can disappear after Run selection but before a Model is dispatched.
      const unavailable = `COALESCE(json_type(decision_source_json,'$.capabilitySnapshot.workspaceUnavailable'),
        (SELECT json_type(r.config_json,'$.snapshot.workspaceUnavailable') FROM run r WHERE r.id=execution.run_id))`;
      const firstModelSources = (latest = false, workspaceOnly = false, toolRunId?: string) => {
        return this.row(
          `SELECT id, ${unavailable} AS unavailable,
                  json_type(decision_source_json,'$.nativeWebSearch') AS native_search,
                  json_type(decision_source_json,'$.sourceBody') AS archived,
                  CASE WHEN ?=0 THEN json_extract(decision_source_json,'$.sources') END AS sources
           FROM execution
           WHERE session_id=? AND kind='model' AND dispatched=1
             AND json_extract(decision_source_json,'$.kind')='model_request'
             AND json_extract(decision_source_json,'$.compressionId') IS NULL
             AND json_extract(decision_source_json,'$.imageWindow.kind') IS NOT 'observation'
             AND json_type(decision_source_json,'$.sources')='array'
           ${workspaceOnly ? `AND ${unavailable} IS NOT 'true'` : ''}
           ${toolRunId ? 'AND run_id=?' : ''}
           ${latest ? 'AND EXISTS (SELECT 1 FROM run r JOIN session s ON s.id=r.session_id WHERE r.id=execution.run_id AND r.context_selection_id=s.context_selection_id)' : ''}
           ORDER BY rowid ${latest ? 'DESC' : 'ASC'} LIMIT 1`,
          latest ? 1 : 0,
          scope.sessionId,
          ...(toolRunId ? [toolRunId] : []),
        );
      };
      if (method === 'readSessionModelAnchors') {
        checkSession();
        const { toolRunId } = args[0] as Parameters<Store['readSessionModelAnchors']>[0];
        if (
          toolRunId &&
          !this.row(
            'SELECT 1 FROM run r JOIN session s ON s.id=r.session_id WHERE r.id=? AND r.session_id=? AND s.parent_id IS NOT NULL',
            toolRunId,
            scope.sessionId,
          )
        )
          throw new AgentError('session_not_found');
        const first = firstModelSources();
        if (!first) return null;
        const sources = JSON.parse(String(first.sources)) as ContextSource[];
        if (!first.archived) for (const source of sources) assertContextSource(source);
        const latest = firstModelSources(true);
        const workspaceModel =
          toolRunId || first.unavailable === 'true'
            ? firstModelSources(false, true, toolRunId)
            : undefined;
        return {
          system: first.archived ? null : sources.filter(isSystemContextSource),
          firstId: String(first.id),
          ...(toolRunId || first.unavailable === 'true'
            ? { firstWorkspaceModelId: workspaceModel ? String(workspaceModel.id) : null }
            : {}),
          ...(toolRunId
            ? workspaceModel
              ? { nativeSearch: workspaceModel.native_search === 'object' }
              : {}
            : { nativeSearch: first.native_search === 'object' }),
          ...(latest ? { latestId: String(latest.id) } : {}),
        };
      }
      const read = (): ContextSource[] | null => {
        checkSession();
        const row = this.row(
          'SELECT sources_json FROM session_project_instructions WHERE session_id=?',
          scope.sessionId,
        );
        return row
          ? (JSON.parse(String(row.sources_json)) as import('../../../context').ContextSource[])
          : null;
      };
      const saved = read();
      if (saved) return saved;
      return this.tx(() => {
        const initialized = read();
        if (initialized) return initialized;
        // Only a physical capture at the registered project root initializes
        // this snapshot. A session's first request may belong to another checkout.
        const sources = scope.initialize;
        if (!sources) return null;
        this.run(
          'INSERT INTO session_project_instructions(session_id,sources_json) VALUES(?,?)',
          scope.sessionId,
          JSON.stringify(sources),
        );
        return sources;
      });
    }
    case 'reserveStartupWorktree':
      return reserveStartupWorktree(this, ...(args as Parameters<Store['reserveStartupWorktree']>));
    case 'getStartupWorktree':
      return getStartupWorktree(this, input);
    case 'listStartupWorktrees':
      return listStartupWorktrees(this, input);
    case 'hasWorktreeCreation':
      return hasWorktreeCreation(this, args[0] as Parameters<Store['hasWorktreeCreation']>[0]);
    case 'admitStartupWorktree':
      return admitStartupWorktree(this, args[0] as Parameters<Store['admitStartupWorktree']>[0]);
    case 'advanceStartupWorktree':
      return advanceStartupWorktree(
        this,
        args[0] as Parameters<Store['advanceStartupWorktree']>[0],
      );
    case 'commitStartupWorktree':
      return commitStartupWorktree(this, args[0] as Parameters<Store['commitStartupWorktree']>[0]);
    case 'cancelStartupWorktree':
      return cancelStartupWorktree(this, args[0] as Parameters<Store['cancelStartupWorktree']>[0]);
    case 'getStartupWorktreeWorkingInputs':
      return getStartupWorktreeWorkingInputs(
        this,
        args[0] as Parameters<Store['getStartupWorktreeWorkingInputs']>[0],
      );
    case 'recordStartupWorkingInputStaging':
      return recordStartupWorkingInputStaging(
        this,
        args[0] as Parameters<Store['recordStartupWorkingInputStaging']>[0],
      );
    case 'readDesktopShellPreference':
      return readDesktopShellPreference(this, String(args[0]));
    case 'readDesktopWorktreeDirectory':
      return readDesktopWorktreeDirectory(this, String(args[0]));
    case 'saveDesktopWorktreeDirectory':
      return saveDesktopWorktreeDirectory(
        this,
        ...(args as Parameters<Store['saveDesktopWorktreeDirectory']>),
      );
    case 'getSessionExecutionRoot':
    case 'listSessionExecutionRoots':
    case 'getSessionExecutionRootPreparation': {
      this.db.run('BEGIN');
      try {
        const result =
          method === 'listSessionExecutionRoots'
            ? listSessionExecutionRoots(
                this,
                args[0] as Parameters<Store['listSessionExecutionRoots']>[0],
              )
            : method === 'getSessionExecutionRoot'
              ? getSessionExecutionRoot(
                  this,
                  args[0] as Parameters<Store['getSessionExecutionRoot']>[0],
                )
              : getSessionExecutionRootPreparation(
                  this,
                  args[0] as Parameters<Store['getSessionExecutionRootPreparation']>[0],
                );
        this.db.run('COMMIT');
        return result;
      } catch (error) {
        return this.rollback(error);
      }
    }
    case 'prepareSessionExecutionRoot':
      return prepareSessionExecutionRoot(
        this,
        args[0] as Parameters<Store['prepareSessionExecutionRoot']>[0],
      );
    case 'saveDesktopShellPreference':
      return saveDesktopShellPreference(
        this,
        ...(args as Parameters<Store['saveDesktopShellPreference']>),
      );
    case 'readSessionDesktopShell':
      return readSessionDesktopShell(this, String(args[0]));
    case 'getSession': {
      const row = this.row('SELECT * FROM session WHERE id=?', String(args[0]));
      return row ? this.session(row) : null;
    }
    case 'listSessions':
      return this.rows(
        `SELECT s.* FROM session s WHERE s.id>? AND s.delete_requested=0 AND s.parent_id IS NULL
            AND NOT EXISTS(SELECT 1 FROM command c
              WHERE c.session_id=s.id AND c.kind='session.create' AND NOT ${publishedSessionCreation(this)})
            ORDER BY s.id LIMIT ?`,
        input?.afterId ?? '',
        limit(input?.limit),
      ).map((row) => this.session(row));
    case 'listStartupRecoveryTargets': {
      const {
        expectedStoreId,
        subjectId,
        afterId,
        limit: pageSize,
      } = args[0] as Parameters<Store['listStartupRecoveryTargets']>[0];
      this.identity(expectedStoreId);
      // Keep recovery lookups on the existing per-session command indexes.
      // SQLite can otherwise lead with command_work_authority (Store prefix
      // only) and visit settled history even when there is nothing to recover.
      return this.rows(
        `WITH recoverable AS (
             SELECT r.session_id, r.id AS run_id FROM run r
             WHERE r.is_active=1 AND r.origin_store_id=?
             UNION ALL
             SELECT p.root_session_id, r.id FROM session_reconciliation p
             JOIN json_each(CASE WHEN json_valid(p.checkpoint_json) THEN p.checkpoint_json END, '$.runs') b
             JOIN run r ON r.id=json_extract(CASE WHEN b.type='object' THEN b.value END,'$.id')
               AND r.session_id=p.root_session_id
             WHERE p.store_id=? AND r.origin_store_id=p.store_id AND r.status='interrupted'
           ), queued AS (
             SELECT DISTINCT c.session_id FROM session queued_session
             CROSS JOIN command c ON c.session_id=queued_session.id WHERE c.status='accepted'
               AND c.subject_id=? AND ${ordinaryOwnerInput}
           ), archives AS (
             SELECT DISTINCT child.root_id AS session_id FROM session child
             CROSS JOIN command c ON c.session_id=child.id
             WHERE c.status='accepted' AND c.cancelled=0 AND c.cancel_requested_at IS NULL
               AND c.origin_store_id=? AND c.subject_id=? AND child.delete_requested=0
               AND ${outputCollectionCandidate}
           ), targets AS (
             SELECT session_id FROM recoverable UNION SELECT session_id FROM queued
             UNION SELECT session_id FROM archives
           )
           SELECT s.id,s.owner_generation,
             (SELECT min(run_id) FROM recoverable WHERE session_id=s.id HAVING count(DISTINCT run_id)=1) AS run_id
           FROM targets t CROSS JOIN session s ON s.id=t.session_id
           CROSS JOIN command c ON c.session_id=s.id AND c.kind='session.create'
           WHERE s.id>? AND s.parent_id IS NULL AND s.root_id=s.id AND s.delete_requested=0
             AND c.subject_id=? AND c.origin_store_id=? AND (${publishedSessionCreation(this)}
               ${
                 this.hasStartupWorktrees
                   ? `OR EXISTS (
                 SELECT 1 FROM startup_worktree a JOIN command queued_input ON queued_input.session_id=a.session_id
                 WHERE a.session_id=s.id AND a.creation_command_id=c.id AND a.state='accepted'
                   AND a.origin_store_id=c.origin_store_id AND a.subject_id=c.subject_id
                   AND queued_input.origin_store_id=a.origin_store_id AND queued_input.subject_id=a.subject_id
                   AND queued_input.kind='run.start' AND queued_input.status='accepted'
               )`
                   : ''
})
           ORDER BY s.id LIMIT ?`,
        expectedStoreId,
        expectedStoreId,
        subjectId,
        expectedStoreId,
        subjectId,
        afterId,
        subjectId,
        expectedStoreId,
        limit(pageSize),
      ).map((row) => ({
        sessionId: String(row.id),
        ownerGeneration: String(row.owner_generation),
        runId: row.run_id === null ? null : String(row.run_id),
      }));
    }
    case 'ensureAgentFollowUp':
      return ensureAgent(
        this,
        args[0] as Parameters<Store['ensureAgentFollowUp']>[0],
        args[0] as Parameters<Store['ensureAgentFollowUp']>[0],
      );
    case 'getAgentSummary':
      return getAgentSummary(this, args[0] as Parameters<Store['getAgentSummary']>[0]);
    case 'confirmCancelledAgentStart':
      return confirmCancelledAgentStart(
        this,
        args[0] as Parameters<Store['confirmCancelledAgentStart']>[0],
      );
    case 'listAgentSummaries':
      return listAgentSummaries(this, args[0] as Parameters<Store['listAgentSummaries']>[0]);
    case 'listRunAgentWaitRefs':
      return listRunAgentWaitRefs(this, args[0] as Parameters<Store['listRunAgentWaitRefs']>[0]);
    case 'interruptAgent':
      return interruptAgent(this, args[0] as Parameters<Store['interruptAgent']>[0]);
    case 'acceptAgentInput':
      return acceptAgentInput(this, args[0] as Parameters<Store['acceptAgentInput']>[0]);
    case 'applyAgentCommand':
      return applyAgentCommand(this, args[0] as Parameters<Store['applyAgentCommand']>[0]);
    case 'listStableAgents':
      return listStableAgents(this, args[0] as Parameters<Store['listStableAgents']>[0]);
    case 'readAgentTargets':
      return readAgentTargets(this, args[0] as Parameters<Store['readAgentTargets']>[0]);
    case 'listAgentEvents':
      return listAgentEvents(this, args[0] as Parameters<Store['listAgentEvents']>[0]);
    case 'queueAgentMessage':
      return queueAgentMessage(this, args[0] as Parameters<Store['queueAgentMessage']>[0]);
    case 'readAgentMessageTarget':
      return readAgentMessageTarget(
        this,
        args[0] as Parameters<Store['readAgentMessageTarget']>[0],
      );
    case 'receiveAgentMessages':
      return receiveAgentMessages(this, args[0] as Parameters<Store['receiveAgentMessages']>[0]);
    case 'getAgentMessage':
      return getAgentMessage(this, args[0] as Parameters<Store['getAgentMessage']>[0]);
    case 'listAgentMessages':
      return listAgentMessages(this, args[0] as Parameters<Store['listAgentMessages']>[0]);
    case 'prepareMessageEditAttachments':
      return prepareMessageEditAttachments(this, input);
    case 'validateCommandAdmission': {
      this.db.run('BEGIN');
      try {
        this.identity(input.expectedStoreId);
        const prior = this.row('SELECT * FROM command WHERE id=?', input.commandId);
        if (prior) {
          assertFirstInputAdmission(this, input);
          if (
            prior.request_digest !== hash(input.request as unknown as Json) ||
            prior.session_id !== input.sessionId ||
            prior.subject_id !== input.subjectId
          )
            throw new AgentError('command_conflict');
        } else validateInputAdmission(this, input);
        this.db.run('COMMIT');
        return null;
      } catch (error) {
        return this.rollback(error);
      }
    }
    default:
      return callCommands.call(this, method, args);
  }
}

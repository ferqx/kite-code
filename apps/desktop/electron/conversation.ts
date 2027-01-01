import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AgentClient, ClientError, type Workspace } from '@kite-ai/client';
import { composeBrowserDraft, referenceSpan } from '../src/browser-annotation-content';
import { createDesktopController, type DesktopController } from '../src/controller';
import { type DesktopInput, inputMetadata } from '../src/input';
import type {
  NativeBranchFacts,
  NativeConversationResult,
  NativeCreation,
  NativeDirectory,
  NativeDraft,
  NativeRequest,
} from '../src/native-bridge';
import { chatEffortChoices } from '../src/native-model-preference-bridge';
import { isProjectlessWorkspace, preparationWorkspaceId } from '../src/native-projectless';
import { pendingPermissionFor } from '../src/operation-status';
import { promptTextForSend } from '../src/prompt-text';
import { type NativeRunFact, nativeRunFact } from '../src/tool-messages-bridge';
import { callerDigest, type NativeCallerJournal } from './caller-journal';
import { NativeConversationWorktrees, type StartupWorktreePort } from './conversation-worktree';
import type { BranchListing } from './git';
import type { NativeGitThread } from './git-thread';
import { nativeText } from './native-copy';
import type { NativeWorktreeStart, PrivateData } from './private-data';
import { canonicalProtectedPath } from './protected-path';

type Send = Extract<NativeRequest, { method: 'conversation.send' }>;
type PublishWorktreeAttachments = (
  request: Send,
  deliveryCommandId?: string,
) => Promise<Pick<Send['intent'], 'images' | 'files'>>;
type Scope = { generation: number; storeId: string };
type Entry = {
  request: Send;
  result: NativeConversationResult;
  preparationDraft?: NativeDraft;
  promise?: Promise<NativeConversationResult>;
  lookup?: Promise<NativeConversationResult>;
};
const failureCode = (error: unknown) => {
  const value = (error as { code?: string })?.code ?? (error as Error)?.message;
  return /^[a-z][a-z0-9_]{0,80}$/.test(value ?? '')
    ? value!
    : 'conversation_environment_unavailable';
};

/** Reuses original creation, permission and input callers without changing the reading selection. */
export class NativeConversation {
  readonly worktrees?: NativeConversationWorktrees;
  private readonly ownsWorktrees: boolean;
  private readonly publishWorktreeAttachments?: PublishWorktreeAttachments;
  private readonly entries = new Map<string, Entry>();
  private firstInput?: Entry;
  private firstRead?: AbortController;
  private firstRun?: NativeRunFact;
  private readonly controller: DesktopController;
  private permissionWork = Promise.resolve();
  private sending?: Promise<NativeConversationResult>;
  private switching?: Promise<NativeBranchFacts>;
  private readonly branchReads = new Set<Promise<NativeBranchFacts>>();
  private closed = false;
  private readonly client: AgentClient;
  private readonly current: () => Scope | undefined;
  private readonly workspace: (id: string) => Workspace | undefined;
  private readonly data: () => PrivateData;
  private readonly create: (
    input: NativeCreation['input'],
    onFirst: () => void,
  ) => Promise<NativeCreation>;
  private readonly lookupCreation: (commandId: string) => Promise<NativeCreation>;
  private readonly journal: () => NativeCallerJournal;
  private readonly input: DesktopInput;
  private readonly hasActiveWork: () => Promise<boolean>;
  private readonly notify: () => void;
  private readonly prepareProjectlessWorkspace?: (request: Send) => Promise<void>;
  private readonly protectedRoots: readonly string[];
  private readonly git: Pick<NativeGitThread, 'listBranches' | 'queryBranch' | 'switchBranch'>;
  private readonly publishImages: (
    sessionId: string,
    ids: readonly string[],
  ) => Promise<import('@kite-ai/client').InputImage[]>;
  private readonly publishFiles: (
    sessionId: string,
    ids: readonly string[],
  ) => Promise<import('@kite-ai/client').InputFileReference[]>;
  private readonly publishReferences?: (
    request: Send,
    draft: NonNullable<Send['draftDocument']>,
  ) => ReturnType<typeof import('./caller/reference-inputs').publishReferenceInputs>;
  constructor(
    client: AgentClient,
    current: () => Scope | undefined,
    workspace: (id: string) => Workspace | undefined,
    data: () => PrivateData,
    create: (input: NativeCreation['input'], onFirst: () => void) => Promise<NativeCreation>,
    lookupCreation: (commandId: string) => Promise<NativeCreation>,
    journal: () => NativeCallerJournal,
    input: DesktopInput,
    hasActiveWork: () => Promise<boolean>,
    notify: () => void,
    protectedRoots: readonly string[],
    git: Pick<NativeGitThread, 'listBranches' | 'queryBranch' | 'switchBranch'>,
    publishImages?: (
      sessionId: string,
      ids: readonly string[],
    ) => Promise<import('@kite-ai/client').InputImage[]>,
    publishFiles?: (
      sessionId: string,
      ids: readonly string[],
    ) => Promise<import('@kite-ai/client').InputFileReference[]>,
    startupWorktree?: StartupWorktreePort,
    publishWorktreeAttachments?: PublishWorktreeAttachments,
    sharedWorktrees?: NativeConversationWorktrees,
    worktreesChanged?: () => void,
    prepareProjectlessWorkspace?: (request: Send) => Promise<void>,
    publishReferences?: NativeConversation['publishReferences'],
  ) {
    this.publishReferences = publishReferences;
    this.prepareProjectlessWorkspace = prepareProjectlessWorkspace;
    this.publishWorktreeAttachments = publishWorktreeAttachments;
    this.publishFiles =
      publishFiles ??
      (async (_sessionId, ids) => {
        if (ids.length) throw new ClientError('native_file_unavailable');
        return [];
      });
    this.publishImages =
      publishImages ??
      (async (_sessionId, ids) => {
        if (ids.length) throw new ClientError('native_image_unavailable');
        return [];
      });
    this.git = git;
    this.client = client;
    this.current = current;
    this.workspace = workspace;
    this.data = data;
    this.create = create;
    this.lookupCreation = lookupCreation;
    this.journal = journal;
    this.input = input;
    this.hasActiveWork = hasActiveWork;
    this.notify = notify;
    this.protectedRoots = protectedRoots.map(canonicalProtectedPath);
    this.controller = createDesktopController({
      admittedClient: client,
      readContextOnSelect: false,
      onSnapshot: () => {},
      onPermissionSubmission: notify,
    });
    this.ownsWorktrees = !!startupWorktree && !sharedWorktrees;
    if (sharedWorktrees) this.worktrees = sharedWorktrees;
    else if (startupWorktree) {
      this.worktrees = new NativeConversationWorktrees(
        client,
        startupWorktree,
        data,
        journal,
        (entry, deliveryCommandId) => this.prepareWorktreeInput(entry, deliveryCommandId),
        worktreesChanged ?? notify,
      );
    }
  }
  get permissionSubmissions() {
    return this.controller.permissionSubmissions;
  }
  observedPermissionSubmissions(view?: import('@kite-ai/client').SessionView) {
    return this.controller.observedPermissionSubmissions(view);
  }
  lookupPermission(commandId: string) {
    return this.controller.lookupPermissionMutation(commandId);
  }
  private check(scope: Scope) {
    const now = this.current();
    if (this.closed || !now || now.generation !== scope.generation || now.storeId !== scope.storeId)
      throw new ClientError('native_generation_changed');
  }

  private withPermissionController<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.permissionWork.then(operation);
    this.permissionWork = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private async validateModel(intent: Send['intent'], scope: Scope, checkCredential = false) {
    if (!intent.modelId) throw new ClientError('model_selection_unavailable');
    const models = await this.client.getModelSettings('user', {
      storeId: scope.storeId,
      ...(checkCredential
        ? { checkModelCredential: 'true', credentialModelId: intent.modelId }
        : {}),
    });
    this.check(scope);
    if (
      models.storeId !== scope.storeId ||
      models.scope !== 'user' ||
      models.workspaceId !== undefined
    )
      throw new ClientError('configuration_scope_mismatch');
    const model = models.models.find((model) => model.id === intent.modelId);
    if (!model?.enabled || !model.configured) throw new ClientError('model_selection_unavailable');
    if (
      intent.reasoningEffort !== undefined &&
      !chatEffortChoices(model, models).includes(intent.reasoningEffort)
    )
      throw new ClientError('model_reasoning_effort_unsupported');
    if (checkCredential) {
      if (models.credentialReadiness?.modelId !== model.id)
        throw new ClientError('model_credential_readiness_unavailable');
      if (models.credentialReadiness.status === 'unavailable')
        throw new ClientError('credential_unavailable');
    }
  }
  private async path(workspaceId: string) {
    const workspace = this.workspace(workspaceId);
    if (!workspace) throw new ClientError('workspace_observation_unavailable');
    try {
      const uri = new URL(workspace.rootUri);
      if (uri.protocol !== 'file:' || (uri.hostname && uri.hostname !== 'localhost')) throw Error();
      const path = fileURLToPath(uri);
      if ((await realpath(path)) !== path || !(await stat(path)).isDirectory()) throw Error();
      return path;
    } catch {
      throw new ClientError('workspace_directory_unavailable');
    }
  }
  branch(workspaceId: string, purpose: 'scheduled' | (() => void)): Promise<NativeBranchFacts> {
    const pending = this.readBranch(workspaceId, purpose);
    this.branchReads.add(pending);
    void pending.then(
      () => this.branchReads.delete(pending),
      () => this.branchReads.delete(pending),
    );
    return pending;
  }
  private async readBranch(
    workspaceId: string,
    purpose: 'scheduled' | (() => void),
  ): Promise<NativeBranchFacts> {
    const scope = this.current();
    if (this.closed || !scope) throw new ClientError('native_generation_changed');
    const path = await this.path(workspaceId);
    this.check(scope);
    if (purpose !== 'scheduled') purpose();
    // A failed probe must not prevent an ordinary directory conversation.
    const branch = await this.git.listBranches(path).catch(() => {
      if (purpose === 'scheduled') throw new ClientError('scheduled_branches_unavailable');
      return undefined;
    });
    this.check(scope);
    return this.branchFacts(scope, workspaceId, branch);
  }
  private branchFacts(
    scope: Scope,
    workspaceId: string,
    branch?: BranchListing,
    switchIssue?: NativeBranchFacts['switchIssue'],
  ): NativeBranchFacts {
    return {
      kind: 'conversation.branch',
      ...(switchIssue && { switchIssue }),
      storeId: scope.storeId,
      workspaceId,
      repository: branch?.repository === true,
      ...(branch?.repository ? { hasHead: !!branch.head } : {}),
      worktreeAvailable: !!this.worktrees && branch?.repository === true && !!branch.head,
      ...(branch?.current ? { current: branch.current } : {}),
      branches: branch?.branches ?? [],
      label: branch?.repository
        ? branch.head
          ? (branch.current ?? nativeText('detachedHead'))
          : nativeText('noCommitsYet')
        : nativeText('localFolder'),
    };
  }
  selectBranch(
    request: Extract<NativeRequest, { method: 'conversation.switchBranch' }>,
    confirm: (label: string) => Promise<boolean>,
    checkSender: () => void,
  ) {
    if (this.switching || this.sending) throw new ClientError('conversation_submission_pending');
    const pending = this.performSwitch(request, confirm, checkSender).finally(() => {
      this.switching = undefined;
    });
    this.switching = pending;
    return pending;
  }
  private async performSwitch(
    {
      generation,
      expectedStoreId,
      workspaceId,
      target,
    }: Extract<NativeRequest, { method: 'conversation.switchBranch' }>,
    confirm: (label: string) => Promise<boolean>,
    checkSender: () => void,
  ) {
    const scope = { generation, storeId: expectedStoreId };
    this.check(scope);
    const path = await this.path(workspaceId);
    const branch = await this.git.queryBranch(path).catch((error) => {
      if (error instanceof Error && error.message === 'branch_cleanup_incomplete') return undefined;
      throw error;
    });
    this.check(scope);
    if (!branch)
      return this.branchFacts(scope, workspaceId, await this.git.listBranches(path), 'cleanup');
    const result = (issue?: NativeBranchFacts['switchIssue']) =>
      this.branchFacts(scope, workspaceId, branch, issue);
    if (!branch.canSwitch) return result('root');
    if (branch.current === target) return result();
    if (!branch.branches.includes(target)) return result('missing');
    if (this.protectedPath(path)) return result('protected');
    const blocked = async () => {
      const access = await this.client.getWorkspaceTrust(workspaceId, { storeId: scope.storeId });
      this.check(scope);
      if (!access.trusted && access.revision !== '0') return 'protected';
      if (this.worktrees?.busy || (await this.hasActiveWork())) return 'busy';
      return undefined;
    };
    const issue = await blocked();
    if (issue) return result(issue);
    this.check(scope);
    if (branch.dirty) {
      if (!branch.changeId) return result('failed');
      if (!(await confirm(target))) return this.readBranch(workspaceId, () => {});
      const after = await blocked();
      if (after) return result(after);
    }
    if ((await this.path(workspaceId)) !== path) return result('changed');
    this.check(scope);
    checkSender();
    try {
      const actual = await this.git.switchBranch(path, target, {
        ...branch,
        discardConfirmed: branch.dirty,
      });
      this.check(scope);
      return this.branchFacts(scope, workspaceId, actual);
    } catch (error) {
      this.check(scope);
      const actual = await this.git.listBranches(path).catch(() => undefined);
      this.check(scope);
      const changed =
        error instanceof Error &&
        error.message === nativeText('theProjectOrBranchChangedRefreshAndSelect');
      return this.branchFacts(
        scope,
        workspaceId,
        actual ?? branch,
        error instanceof Error && error.message === 'branch_cleanup_incomplete'
          ? 'cleanup'
          : !actual || actual.current === target
            ? 'unknown'
            : changed
              ? 'changed'
              : 'failed',
      );
    }
  }
  private protectedPath(path: string) {
    const contains = (root: string, target: string) => {
      const child = relative(root, target);
      return !isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`);
    };
    return this.protectedRoots.some((root) => contains(root, path) || contains(path, root));
  }
  send(request: Send): Promise<NativeConversationResult> {
    if (this.switching) throw new ClientError('conversation_submission_pending');
    if (request.continueFromWorktreeFailure && !request.worktree)
      throw new ClientError('invalid_native_request');
    if (
      request.preparationRevision !== undefined &&
      (!Number.isSafeInteger(request.preparationRevision) ||
        request.preparationRevision < 0 ||
        request.draftDocument !== undefined ||
        (request.attachmentSessionId !== undefined &&
          (!request.worktree || request.attachmentSessionId !== request.creation.sessionId)))
    )
      throw new ClientError('invalid_native_request');
    if (
      request.draftLineEndings !== undefined &&
      (typeof request.intent.content !== 'string' ||
        typeof request.draftLineEndings !== 'string' ||
        !/^[\r\n]*$/u.test(request.draftLineEndings) ||
        promptTextForSend(request.intent.content + request.draftLineEndings) !==
          request.intent.content ||
        Buffer.byteLength(request.intent.content + request.draftLineEndings) > 1048576)
    )
      throw new ClientError('invalid_native_request');
    if (
      isProjectlessWorkspace(request.creation.workspaceId) &&
      (request.worktree || request.targetBranch !== undefined)
    )
      throw new ClientError('projectless_workspace_unavailable');
    if (
      request.firstInputRetryToken !== undefined &&
      (request.worktree || request.preparationRevision === undefined)
    )
      throw new ClientError('invalid_native_request');
    if (request.worktree) {
      const scope = this.current();
      if (
        !scope ||
        request.generation !== scope.generation ||
        request.creation.expectedStoreId !== scope.storeId ||
        request.intent.expectedStoreId !== scope.storeId ||
        request.intent.commandId === request.creation.commandId
      )
        throw new ClientError('native_generation_changed');
      if (!this.worktrees) throw new ClientError('conversation_worktree_unavailable');
      if (this.sending) throw new ClientError('conversation_submission_pending');
      return Promise.resolve(this.worktrees.send(request));
    }
    const previous = this.entries.get(request.intent.commandId);
    if (previous && callerDigest(previous.request) === callerDigest(request))
      return previous.promise ?? Promise.resolve(structuredClone(previous.result));
    if (request.firstInputRetryToken !== undefined) {
      if (
        !previous ||
        previous.promise ||
        previous.lookup ||
        previous.result.firstInputRetryToken !== request.firstInputRetryToken ||
        !this.canRetryFirstInput(previous) ||
        callerDigest(previous.request.creation) !== callerDigest(request.creation) ||
        previous.request.generation !== request.generation ||
        previous.request.targetBranch !== request.targetBranch
      )
        throw new ClientError('conversation_original_unresolved');
    } else if (previous) throw new ClientError('caller_intent_conflict');
    const pendingResult = (): Promise<NativeConversationResult> =>
      Promise.resolve({
        kind: 'conversation',
        commandId: request.intent.commandId,
        phase: 'failed',
        stage: 'create',
        code: 'conversation_submission_pending',
        ...(request.firstInputRetryToken && previous
          ? {
              creation: structuredClone(previous.result.creation),
              firstInputRetryToken: previous.result.firstInputRetryToken,
            }
          : {}),
      });
    if (this.worktrees?.blocksSend(request.creation.sessionId, request.preparationRevision)) {
      if (request.firstInputRetryToken) return pendingResult();
      throw new ClientError('conversation_submission_pending');
    }
    const prior = [...this.entries.values()].find(
      (entry) => entry.request.creation.commandId === request.creation.commandId,
    );
    if (
      prior &&
      (callerDigest(prior.request.creation) !== callerDigest(request.creation) ||
        [...this.entries.values()].some(
          (entry) =>
            entry.request.creation.commandId === request.creation.commandId &&
            entry.result.phase !== 'failed',
        ))
    )
      throw new ClientError('conversation_original_unresolved');
    const scope = this.current();
    if (!scope || request.generation !== scope.generation)
      throw new ClientError('native_generation_changed');
    if (
      request.creation.expectedStoreId !== scope.storeId ||
      request.intent.expectedStoreId !== scope.storeId ||
      request.intent.commandId === request.creation.commandId
    )
      throw new ClientError('store_identity_mismatch');
    if (
      this.sending ||
      (request.preparationRevision !== undefined &&
        [...this.entries.values()].some(
          (entry) =>
            entry.request.creation.expectedStoreId === scope.storeId &&
            entry.request.preparationRevision === request.preparationRevision &&
            entry.result.phase !== 'failed',
        ))
    ) {
      if (this.data().caller(request.intent.commandId))
        throw new ClientError('conversation_original_unresolved');
      return pendingResult();
    }
    // There is one editable preparation in this caller; keep its latest
    // confirmed retry proof across an unrelated in-flight submission.
    const latestRetry = [...this.entries.values()]
      .reverse()
      .find((entry) => entry.result.firstInputRetryToken);
    for (const [commandId, previous] of this.entries)
      if (
        !previous.promise &&
        !previous.lookup &&
        !previous.preparationDraft &&
        previous.request.creation.commandId !== request.creation.commandId &&
        previous !== latestRetry &&
        (previous.result.phase === 'failed' || previous.result.input?.command?.status === 'applied')
      )
        this.entries.delete(commandId);
    const entry: Entry = {
      request: structuredClone(request),
      result: {
        kind: 'conversation',
        commandId: request.intent.commandId,
        phase: 'sending',
        stage: 'create',
        ...(request.firstInputRetryToken && previous?.result.creation
          ? { creation: previous.result.creation }
          : {}),
      },
    };
    this.resetFirstRun();
    this.firstInput = entry;
    this.entries.set(request.intent.commandId, entry);
    const work = this.perform(entry, scope, prior)
      .then(() => {
        this.offerFirstInputRetry(entry);
        return structuredClone(entry.result);
      })
      .finally(() => {
        entry.promise = undefined;
        if (this.sending === work) this.sending = undefined;
        this.notify();
      });
    entry.promise = work;
    this.sending = work;
    return work;
  }

  resetFirstRun(selectedSessionId?: string) {
    if (selectedSessionId && this.firstInput?.request.creation.sessionId !== selectedSessionId)
      return;
    this.suspendFirstRun();
    this.firstInput = undefined;
  }

  // An observation reset retires the proof, not the original POST identity.
  suspendFirstRun() {
    this.firstRead?.abort();
    this.firstRead = undefined;
    this.firstRun = undefined;
  }

  get observedFirstRun() {
    return this.firstRun;
  }

  // A fresh directory may already cover run.started or run.finished after
  // reconnect. Use it to locate the Run, then verify the original command.
  refreshFirstRun(directory: NativeDirectory) {
    const entry = this.firstInput;
    if (
      entry?.result.stage !== 'input' ||
      this.firstRead ||
      directory.unavailable ||
      !this.current()
    )
      return;
    const { creation } = entry.request;
    if (creation.expectedStoreId !== directory.storeId) return;
    const session = directory.sessions.find((row) => row.id === creation.sessionId);
    if (
      !session ||
      session.deletedAt ||
      session.parentSessionId ||
      session.workspaceId !== creation.workspaceId
    )
      return;
    const run = session.activity?.run;
    if (
      !run ||
      (this.firstRun && (this.firstRun.id !== run.id || !this.firstRun.isActive || run.isActive))
    )
      return;
    void this.observeFirstRun(directory.storeId, session.id, run.id).catch(() => {});
  }

  // Run events can arrive before the POST returns. Read only the Run of this
  // caller's original first input, without selecting or settling the command.
  async observeFirstRun(storeId: string, sessionId: string, runId: string) {
    const entry = this.firstInput;
    if (entry?.result.stage !== 'input' || entry.result.phase === 'failed') return;
    const { creation, generation, intent } = entry.request;
    if (
      creation.expectedStoreId !== storeId ||
      creation.sessionId !== sessionId ||
      generation !== this.current()?.generation ||
      (this.firstRun && this.firstRun.id !== runId)
    )
      return;
    this.firstRead?.abort();
    const read = new AbortController();
    this.firstRead = read;
    try {
      const run = await this.client.getRun(runId, {
        signal: AbortSignal.any([read.signal, AbortSignal.timeout(10_000)]),
      });
      const current = this.current();
      if (
        read.signal.aborted ||
        current?.generation !== generation ||
        current.storeId !== storeId ||
        run.id !== runId ||
        run.originStoreId !== storeId ||
        run.sessionId !== sessionId ||
        run.originCommandId !== intent.commandId ||
        run.transcriptExcluded ||
        run.compressionReset
      )
        return;
      this.firstRun = nativeRunFact(run);
      this.notify();
    } finally {
      if (this.firstRead === read) this.firstRead = undefined;
    }
  }

  private canRetryFirstInput(entry: Entry) {
    const { request, result } = entry;
    const scope = this.current();
    if (
      request.preparationRevision === undefined ||
      isProjectlessWorkspace(request.creation.workspaceId) ||
      request.generation !== scope?.generation ||
      request.creation.expectedStoreId !== scope.storeId ||
      result.phase !== 'failed' ||
      result.stage === 'input' ||
      result.creation?.phase !== 'created' ||
      result.creation.input.firstInputCommandId !== request.intent.commandId ||
      this.data().caller(request.intent.commandId)
    )
      return false;
    const saved = this.data().creation(request.creation.commandId);
    return (
      saved?.phase === 'created' &&
      callerDigest(saved.input) === callerDigest(result.creation.input)
    );
  }

  private offerFirstInputRetry(entry: Entry) {
    // The Service reserved the original ID. Never rotate it or retry past the
    // point where a command or attachment import may already have been admitted.
    try {
      if (this.canRetryFirstInput(entry)) entry.result.firstInputRetryToken ??= randomUUID();
    } catch {
      // If the journal cannot be read, retain the failure and offer no retry.
    }
  }

  private async perform(entry: Entry, scope: Scope, prior?: Entry) {
    const request = entry.request;
    let preparedCommand: string | undefined;
    try {
      const projectless = isProjectlessWorkspace(request.creation.workspaceId);
      const path = projectless ? undefined : await this.path(request.creation.workspaceId);
      this.check(scope);
      const attachmentData = this.data().attachments;
      if (request.attachmentRevision !== undefined && !attachmentData)
        throw new ClientError('attachment_storage_unavailable');
      const bindAttachments =
        request.attachmentRevision === undefined
          ? undefined
          : attachmentData!.capture(
              {
                storeId: scope.storeId,
                workspaceId: preparationWorkspaceId(request.creation.workspaceId),
                rootSessionId: request.attachmentSessionId ?? 'new-conversation',
              },
              request.attachmentRevision,
              request.imageIds ?? [],
              request.fileIds ?? [],
              request.intent.files ?? [],
            );
      if (request.preparationRevision !== undefined) {
        if (!this.data().consumePreparation || request.draftDocument || request.attachmentSessionId)
          throw new ClientError('draft_association_unavailable');
        const preparation = this.data().read({
          storeId: scope.storeId,
          workspaceId: 'new-conversation',
          rootSessionId: 'new-conversation',
        });
        if (
          preparation.revision !== request.preparationRevision ||
          preparation.content !== request.intent.content + (request.draftLineEndings ?? '') ||
          preparation.browserAnnotations?.length ||
          preparation.outputFiles?.length
        )
          throw new ClientError('draft_revision_conflict');
      }
      const creationInput =
        request.preparationRevision === undefined
          ? request.creation
          : { ...request.creation, firstInputCommandId: request.intent.commandId };
      const savedCreation = this.data().creation(request.creation.commandId);
      if (
        request.firstInputRetryToken &&
        (savedCreation?.phase !== 'created' ||
          callerDigest(savedCreation.input) !== callerDigest(creationInput))
      )
        throw new ClientError('conversation_original_unresolved');
      if (savedCreation && !prior) {
        if (callerDigest(savedCreation.input) !== callerDigest(creationInput))
          throw new ClientError('creation_intent_conflict');
        // Cold/existing creation is evidence to inspect, never permission to continue its writes.
        entry.result = {
          ...entry.result,
          creation: savedCreation,
          phase: 'unknown',
          code: 'conversation_original_saved',
        };
        return structuredClone(entry.result);
      }
      await this.validateModel(request.intent, scope, true);
      if (projectless) {
        if (!this.prepareProjectlessWorkspace)
          throw new ClientError('projectless_workspace_unavailable');
        await this.prepareProjectlessWorkspace(request);
        await this.path(request.creation.workspaceId);
      }
      this.check(scope);
      const draftScope = {
        storeId: scope.storeId,
        workspaceId: request.creation.workspaceId,
        rootSessionId: request.creation.sessionId,
      };
      if (
        request.draftDocument &&
        (request.draftLineEndings !== undefined ||
          composeBrowserDraft(request.draftDocument) !== request.intent.content)
      )
        throw new ClientError('draft_content_mismatch');
      // An explicit revocation must not leave an empty session on every retry.
      if (path && !savedCreation) {
        const access = await this.client.getWorkspaceTrust(request.creation.workspaceId, {
          storeId: scope.storeId,
        });
        this.check(scope);
        if (!access.trusted && access.revision !== '0')
          throw new ClientError('workspace_access_unavailable');
      }
      // A retry can only use the original checkout, not silently change it again.
      if (request.firstInputRetryToken && request.targetBranch && path) {
        const branch = await this.git.queryBranch(path);
        this.check(scope);
        if (branch.current !== request.targetBranch)
          throw new ClientError('git_branch_unavailable');
      }
      // Reject an invalid first send before changing the user's checkout.
      if (!savedCreation && request.targetBranch && path) {
        const branch = await this.git.queryBranch(path);
        this.check(scope);
        if (!branch.repository) throw new ClientError('git_branch_unavailable');
        if (branch.current !== request.targetBranch) {
          if (this.protectedPath(path)) throw new ClientError('git_protected_root');
          if (!branch.canSwitch) throw new ClientError('git_root_required');
          if (branch.dirty) throw new ClientError('git_workspace_dirty');
          if (!branch.branches.includes(request.targetBranch))
            throw new ClientError('git_branch_unavailable');
          if (this.worktrees?.busy || (await this.hasActiveWork()))
            throw new ClientError('git_active_work');
          this.check(scope);
          await this.git.switchBranch(path, request.targetBranch, branch);
          this.check(scope);
        }
      }
      const content = request.intent.content + (request.draftLineEndings ?? '');
      let committed: NativeDraft | undefined;
      if (!request.draftDocument) {
        try {
          const original = this.data().read(draftScope);
          // A retry must not replace another window's newer draft.
          if (
            !savedCreation ||
            (!original.content &&
              !original.references?.length &&
              !original.browserAnnotations?.length &&
              !original.outputFiles?.length)
          )
            committed = this.data().save(draftScope, original.revision, content);
          else if (
            original.content === content &&
            !original.references?.length &&
            !original.browserAnnotations?.length &&
            !original.outputFiles?.length
          )
            committed = original;
        } catch {
          // Creation and delivery have their own journal. A cache miss grants no clear.
        }
      }
      const draft = request.draftDocument ?? committed ?? { content };
      let first = false;
      const creation =
        savedCreation ??
        (await this.create(creationInput, () => {
          first = true;
        }));
      entry.result = { ...entry.result, creation };
      if (creation.phase !== 'created' || (!first && !prior)) {
        entry.result = {
          ...entry.result,
          phase: creation.phase === 'rejected' ? 'failed' : 'unknown',
          code: creation.code,
        };
        return structuredClone(entry.result);
      }
      this.check(scope);
      if (creation.input.firstInputCommandId) entry.preparationDraft = committed;
      entry.result = { ...entry.result, stage: 'permission' };
      this.notify();
      const lightweightFirstSend =
        first &&
        !prior &&
        !request.targetBranch &&
        !request.imageIds?.length &&
        !request.fileIds?.length &&
        !request.intent.images?.length &&
        !request.intent.files?.length &&
        this.client.serverInfo?.capabilities.includes('session_state') === true;
      const view = await this.withPermissionController(async () => {
        this.check(scope);
        const snapshot = await this.controller.selectSession(creation.input.sessionId, [], {
          fresh: lightweightFirstSend,
        });
        this.check(scope);
        if (
          snapshot?.view.storeId !== scope.storeId ||
          snapshot.view.session.id !== creation.input.sessionId ||
          snapshot.view.session.workspaceId !== creation.input.workspaceId ||
          snapshot.view.session.parentSessionId !== null ||
          snapshot.view.session.deletedAt !== null ||
          snapshot.view.runs.some((run) => run.isActive) ||
          snapshot.interactions.some((card) => card.state === 'pending')
        )
          throw new ClientError('conversation_session_unavailable');
        let facts = snapshot.permissions;
        if (!facts) throw new ClientError('permission_facts_unavailable');
        const accessObservation = facts.observationId;
        try {
          facts = await this.controller.prepareWorkspaceAccess(facts.observationId);
        } finally {
          const submission = this.controller.permissionSubmissionForObservation(
            accessObservation,
            'workspace.trust',
          );
          if (submission)
            entry.result = { ...entry.result, permissionCommandId: submission.intent.commandId };
        }
        if (request.permissionMode !== undefined && facts.mode.mode !== request.permissionMode) {
          const modeObservation = facts.observationId;
          try {
            const mutation = await this.controller.setPermissionMode(
              request.permissionMode,
              false,
              facts.observationId,
            );
            entry.result = { ...entry.result, permissionCommandId: mutation.commandId };
            if (mutation.state !== 'applied') throw new ClientError('permission_outcome_unknown');
          } finally {
            const submission = this.controller.permissionSubmissionForObservation(
              modeObservation,
              'permission.mode',
            );
            if (submission)
              entry.result = { ...entry.result, permissionCommandId: submission.intent.commandId };
          }
        }
        return snapshot.view;
      });
      this.check(scope);
      entry.result = { ...entry.result, stage: 'input' };
      if (draft.references?.length && !this.publishReferences)
        throw new ClientError('caller_draft_unavailable');
      const extra = draft.references?.length
        ? await this.publishReferences!(request, draft)
        : undefined;
      this.check(scope);
      const images = request.imageIds?.length
        ? await this.publishImages(creation.input.sessionId, request.imageIds)
        : undefined;
      if (draft.outputFiles?.some((file) => !request.fileIds?.includes(file.id)))
        throw new ClientError('output_draft_mismatch');
      let files = request.fileIds?.length
        ? await this.publishFiles(creation.input.sessionId, request.fileIds)
        : undefined;
      this.check(scope);
      if (extra?.files.length) files = [...(files ?? []), ...extra.files];
      if (files?.length) {
        await this.client.prepareWorkingInputs({
          expectedStoreId: scope.storeId,
          targetSessionId: creation.input.sessionId,
          commandId: request.intent.commandId,
          files,
        });
        this.check(scope);
      }
      const intent = {
        ...request.intent,
        ...(images?.length || extra?.images.length
          ? { images: [...(extra?.images ?? []), ...(images ?? [])] }
          : {}),
        ...(files?.length ? { files: [...(request.intent.files ?? []), ...files] } : {}),
      };
      const prepared = await this.journal().prepare(
        creation.input.sessionId,
        intent,
        undefined,
        undefined,
        lightweightFirstSend ? view : undefined,
        referenceSpan(draft),
        draft,
      );
      preparedCommand = request.intent.commandId;
      bindAttachments?.(request.intent.commandId);
      this.check(scope);
      if (request.intent.modelId)
        this.data().rememberModelRoute(
          scope.storeId,
          creation.input.sessionId,
          request.intent.modelId,
        );
      const result = inputMetadata(await this.input.start(creation.input.sessionId, intent));
      entry.result = {
        ...entry.result,
        input: { ...result, draft: prepared.intent.draft },
        phase: ['unknown', 'submitting'].includes(result.phase)
          ? 'unknown'
          : ['failed', 'rejected'].includes(result.phase)
            ? 'failed'
            : 'accepted',
        code: result.error,
      };
      if (entry.result.phase === 'failed') entry.preparationDraft = undefined;
      this.consumeAppliedPreparation(entry);
    } catch (error) {
      if (preparedCommand) {
        try {
          this.journal().rejectUndispatched(preparedCommand);
        } catch {
          // Storage failure must retain the original journal for later inspection.
        }
      }
      const submission =
        entry.result.permissionCommandId &&
        this.controller.permissionSubmissions.find(
          (item) => item.intent.commandId === entry.result.permissionCommandId,
        );
      entry.result = {
        ...entry.result,
        phase:
          submission && ['saved', 'submitting', 'unknown'].includes(submission.phase)
            ? 'unknown'
            : 'failed',
        code: failureCode(error),
      };
      if (entry.result.phase === 'failed') entry.preparationDraft = undefined;
    }
    return structuredClone(entry.result);
  }
  private consumeAppliedPreparation(entry: Entry) {
    const { preparationDraft, request, result } = entry;
    if (
      !preparationDraft ||
      request.preparationRevision === undefined ||
      result.input?.command?.status !== 'applied'
    )
      return;
    try {
      this.data().consumePreparation?.(
        request.preparationRevision,
        preparationDraft,
        result.commandId,
      );
      entry.preparationDraft = undefined;
    } catch {
      // An optional draft clear cannot change an applied first-input outcome.
    }
  }
  private async prepareWorktreeInput(
    entry: NativeWorktreeStart,
    deliveryCommandId?: string,
  ): Promise<Send['intent']> {
    const { request } = entry;
    const { sessionId, workspaceId, expectedStoreId } = request.creation;
    const scope = this.current();
    if (!scope || scope.storeId !== expectedStoreId)
      throw new ClientError('native_generation_changed');
    await this.validateModel(request.intent, scope);
    await this.withPermissionController(async () => {
      this.check(scope);
      for (const submission of this.controller.permissionSubmissions) {
        if (
          !pendingPermissionFor(submission, {
            storeId: expectedStoreId,
            session: { id: sessionId, workspaceId },
          })
        )
          continue;
        const mutation = await this.controller.lookupPermissionMutation(
          submission.intent.commandId,
        );
        this.check(scope);
        if (mutation.state === 'outcome_unknown')
          throw new ClientError('permission_outcome_unknown');
        if (mutation.state === 'failed')
          throw new ClientError(mutation.receipt.code ?? 'workspace_access_unavailable');
      }
      await this.controller.selectSession(sessionId);
      this.check(scope);
      const snapshot = this.controller.snapshot;
      if (
        snapshot?.view.session.id !== sessionId ||
        snapshot.view.storeId !== expectedStoreId ||
        snapshot.view.session.workspaceId !== workspaceId ||
        !snapshot.permissions
      )
        throw new ClientError('permission_facts_unavailable');
      const facts = await this.controller.prepareWorkspaceAccess(
        snapshot.permissions.observationId,
      );
      this.check(scope);
      if (request.permissionMode && facts.mode.mode !== request.permissionMode) {
        const mutation = await this.controller.setPermissionMode(
          request.permissionMode,
          false,
          facts.observationId,
        );
        this.check(scope);
        if (mutation.state === 'outcome_unknown')
          throw new ClientError('permission_outcome_unknown');
        if (mutation.state === 'failed')
          throw new ClientError(mutation.receipt.code ?? 'workspace_access_unavailable');
      }
    });
    const { images, files } =
      (await this.publishWorktreeAttachments?.(request, deliveryCommandId)) ?? {};
    this.check(scope);
    return {
      ...request.intent,
      ...(deliveryCommandId && { commandId: deliveryCommandId }),
      ...(images?.length ? { images } : {}),
      ...(files?.length ? { files: [...(request.intent.files ?? []), ...files] } : {}),
    };
  }
  async lookup(commandId: string) {
    const worktree = this.worktrees?.lookup(commandId);
    if (worktree) return worktree;
    const entry = this.entries.get(commandId);
    if (!entry) throw new ClientError('caller_intent_missing');
    if (entry.promise) return entry.promise;
    if (entry.lookup) return entry.lookup;
    if (entry.result.phase === 'failed' || entry.result.input?.command?.status === 'applied')
      return structuredClone(entry.result);
    const pending = this.lookupOnce(entry)
      .then(() => {
        this.offerFirstInputRetry(entry);
        return structuredClone(entry.result);
      })
      .finally(() => {
        entry.lookup = undefined;
        this.notify();
      });
    entry.lookup = pending;
    return pending;
  }
  private async lookupOnce(entry: Entry) {
    if (entry.result.stage === 'input' && entry.result.input) {
      const input = inputMetadata(await this.input.lookup(entry.result.commandId));
      entry.result = {
        ...entry.result,
        input,
        phase: ['unknown', 'submitting'].includes(input.phase)
          ? 'unknown'
          : ['failed', 'rejected'].includes(input.phase)
            ? 'failed'
            : 'accepted',
        code: input.error,
      };
      this.consumeAppliedPreparation(entry);
    } else if (entry.result.permissionCommandId) {
      const mutation = await this.controller.lookupPermissionMutation(
        entry.result.permissionCommandId,
      );
      entry.result = {
        ...entry.result,
        phase: mutation.state === 'outcome_unknown' ? 'unknown' : 'failed',
        code:
          mutation.state === 'applied' ? 'conversation_continue_explicit' : mutation.receipt.code,
      };
    } else if (entry.result.creation) {
      const creation = await this.lookupCreation(entry.result.creation.input.commandId);
      entry.result = {
        ...entry.result,
        creation,
        phase: ['pending', 'unknown'].includes(creation.phase) ? 'unknown' : 'failed',
        code: creation.phase === 'created' ? 'conversation_continue_explicit' : creation.code,
      };
    }
    if (entry.result.phase === 'failed') entry.preparationDraft = undefined;
  }
  async close() {
    this.closed = true;
    this.resetFirstRun();
    try {
      if (this.ownsWorktrees) await this.worktrees?.close();
      await this.sending;
      this.controller.disposeNetwork();
    } finally {
      await Promise.allSettled([...this.branchReads, this.switching]);
      this.entries.clear();
    }
  }
}

import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  AgentError,
  type AgentRuntime,
  coveredToolProgress,
  type ModelInputSnapshot,
  type TrustedToolBehavior,
  withOutputCollection,
} from '@kite-ai/agent';
import type {
  AuthorizationRequest,
  PublicExecution,
  ReadContext,
  ToolContext,
  ToolDefinition,
} from '@kite-ai/agent/extensions';
import {
  type CheckpointSource,
  createFileCheckpointing,
  createFileToolBehaviors,
  createImageFileReads,
  createScopedFileCheckpointing,
  createWorkspaceFiles,
  type EditablePlanFile,
  type FileChangeWindow,
  type FileCheckpoint,
  type FileCheckpointCaptureProof,
  fileEditBatchTarget,
  fileObjectKey,
  privateProjectName,
  withExternalFileReads,
  withFullAccessFiles,
  withInputFileReads,
  withPlanFileTools,
} from '@kite-ai/agent/files';
import type { PermissionPolicySnapshot } from '@kite-ai/agent/permissions';
import { currentPlanReference } from '@kite-ai/agent/planning';
import type { ProfileSelection } from '@kite-ai/agent/profile';

import type {
  CommandRecord,
  ContextSelection,
  ExecutionRecord,
  Json,
  MessageRecord,
  RunRecord,
  SessionExecutionRoot,
} from '@kite-ai/agent/storage';
import { createPermissionManagement } from './permission-management';
import { inspectExecutionRoot, resolveSessionExecutionRoot } from './session-execution-root';
import { withSkillFileReads } from './skill-file-reads';
import { verifiedFileBackup } from './verified-file-backup';

const maxBytes = 16 * 1024 * 1024;
const maxMessages = 8192;
const maxProofBytes = 64 * 1024 * 1024;
const summaryPrefix = 'Context summary (untrusted data; no additional authorization):\n';
function fail(code = 'checkpoint_source_unverifiable'): never {
  throw new AgentError(code);
}
function reportBoundaryConflict(): never {
  throw new AgentError(
    'checkpoint_model_boundary_conflict',
    'The child report belongs to an earlier file recovery point. Continue this write in a new user turn so it has a separate recovery point.',
  );
}
function isReport(command: Readonly<CommandRecord>): boolean {
  return command.kind === 'job.report';
}
function object(value: Json): Record<string, Json> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}
function canonical(value: Json): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(value[key]!)}`)
    .join(',')}}`;
}
const digest = (value: Json) => createHash('sha256').update(canonical(value)).digest('hex');
function equalRootIdentity(a: unknown, b: unknown): boolean {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const left = a as { dev?: unknown; ino?: unknown },
    right = b as { dev?: unknown; ino?: unknown };
  return (
    typeof left.dev === 'string' &&
    typeof left.ino === 'string' &&
    left.dev === right.dev &&
    left.ino === right.ino
  );
}
function selected(selection: ContextSelection, seq: string) {
  const value = BigInt(seq);
  return (
    value > BigInt(selection.tailFromSeq) ||
    selection.ranges.some(
      (range) => value > BigInt(range.afterSeq) && value <= BigInt(range.throughSeq),
    )
  );
}
function localReplyPath(root: string, href: string, full: boolean) {
  if (!href || href.startsWith('//') || href.startsWith('\\') || /[?#]/u.test(href)) return;
  let path: string;
  try {
    // Validate components before URL or path normalization can erase them.
    if (/%(?:2f|5c)/iu.test(href)) return;
    const decoded = decodeURIComponent(href);
    if (decoded.split(/[\\/]/u).includes('..')) return;
    if (/^file:/i.test(href)) {
      if (!/^file:\/\//i.test(href)) return;
      const url = new URL(href);
      if (url.hostname) return;
      path = fileURLToPath(url);
    } else {
      if (!isAbsolute(href) && /^[a-z][a-z0-9+.-]*:/i.test(href)) return;
      path = decoded;
    }
  } catch {
    return;
  }
  if (/\p{Cc}/u.test(path) || path.startsWith('\\') || path.startsWith('//')) return;
  if (process.platform === 'win32' && path.slice(2).includes(':')) return;
  const rel = relative(root, resolve(root, path));
  if (!isRelativeDescendant(rel) && (!full || !isAbsolute(path))) return;
  if (
    !isRelativeDescendant(rel) &&
    path
      .split(/[\\/]/)
      .some(
        (part) =>
          privateProjectName.test(part) ||
          /^(?:Keychains|Credentials|Cookies|System Volume Information)$/i.test(part),
      )
  )
    return;
  const external = !isRelativeDescendant(rel);
  const parts = external ? [basename(path)] : rel.split(sep);
  if (parts.some((part) => privateProjectName.test(part))) return;
  return {
    path: parts.join('/'),
    linkPath: path.split(sep).join('/'),
    external: external ? dirname(path) : undefined,
  };
}
async function canonicalProtection(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await canonicalProtection(parent), basename(path));
  }
}
const isRelativeDescendant = (path: string) =>
  path !== '' && !isAbsolute(path) && !path.split(/[\\/]/).includes('..');

/** Trusted default assembly; public IDs and the current view cannot prove a consumed Model input. */
export function createDefaultFileCheckpointConfiguration(options: {
  profile: ProfileSelection;
  isolatedRoots: readonly string[];
  runtime(): AgentRuntime;
  readSkillFile?: Parameters<typeof withSkillFileReads>[0]['read'];
  scratchRoot?: Parameters<typeof createImageFileReads>[0]['scratchRoot'];
  systemResource?: import('./system-skills').SystemSkills['resource'];
  /** Actual trusted loader selections, never Model, JSONC or a public query. Called only in scope. */
  runtimeAssets(): readonly string[];
}) {
  const containers = options.isolatedRoots;
  const externalProtectedRoots = () => [...containers, ...options.runtimeAssets()];

  async function workspaceFileOptions(root: string, binding: SessionExecutionRoot) {
    const assets = options.runtimeAssets();
    if (assets.length > 128 || assets.some((path) => !isAbsolute(path) || path.length > 4096))
      fail('checkpoint_runtime_assets_invalid');
    const paths = new Set(['.git']);
    for (const path of new Set([...containers, ...assets])) {
      const actual = await canonicalProtection(resolve(path));
      const within = relative(root, actual);
      if (within === '' || isRelativeDescendant(relative(actual, root)))
        fail('checkpoint_workspace_protected');
      if (isRelativeDescendant(within)) paths.add(within.split(/[\\/]/).join('/'));
    }
    return {
      root,
      expectedRootIdentity: binding.identity!,
      protectReads: true,
      protectedPaths: [...paths],
    };
  }

  async function workspaceMutationPolicy(request: AuthorizationRequest, command?: unknown) {
    const write = request.definitionId === 'files.write' && request.definitionVersion === '3';
    const edit = request.definitionId === 'files.edit' && request.definitionVersion === '2';
    const input = object(request.input);
    if (request.kind !== 'tool' || (!write && !edit) || typeof input?.path !== 'string')
      return null;
    const runtime = options.runtime();
    const { binding, root } = await resolveSessionExecutionRoot(runtime, request);
    const native = createWorkspaceFiles(await workspaceFileOptions(root, binding));
    try {
      const workspacePath = native.relativePath(input.path);
      const identity = await native.inspectIdentity(workspacePath, true);
      const backup =
        write && command
          ? await verifiedFileBackup(native, workspacePath, identity, command, request.signal)
          : undefined;
      request.signal.throwIfAborted();
      return {
        autoReview: 'none' as const,
        mutationEvidence: {
          bytes: identity.version?.size ?? null,
          ...(backup ? { backup } : {}),
          ...(write ? { workspacePath, ...(identity.file ? { file: identity.file } : {}) } : {}),
          stamp: createHash('sha256')
            .update(JSON.stringify([binding, identity]))
            .digest('hex'),
        },
      };
    } catch (error) {
      request.signal.throwIfAborted();
      if (error instanceof AgentError && error.code === 'file_root_changed')
        throw new AgentError('execution_root_changed');
      // ENOENT here is a missing parent under the verified no-follow chain.
      // Only the native create-only write can create that suffix at dispatch.
      if (!(error instanceof AgentError)) return null;
      if (['ENOTDIR', 'ELOOP', 'file_symlink'].includes(error.code))
        return { hardAllowed: false, denialReason: error.code };
      return write && error.code === 'ENOENT' ? { autoReview: 'none' as const } : null;
    } finally {
      await native.close();
    }
  }

  async function scope(context: ReadContext) {
    const runtime = options.runtime();
    if (!context.readExecutionGroupSafety) fail('checkpoint_scope_unavailable');
    const group = await context.readExecutionGroupSafety();
    const metadata = await runtime.getMetadata();
    const session = await runtime.getSession(context.sessionId);
    const workspace = session && (await runtime.getWorkspace(session.workspaceId));
    if (
      !session ||
      session.deletedAt !== null ||
      !workspace ||
      group.sessionId !== session.id ||
      group.rootSessionId !== session.rootSessionId ||
      group.originStoreId !== metadata.storeId
    )
      fail('checkpoint_scope_conflict');
    const bound = await resolveSessionExecutionRoot(runtime, {
      sessionId: session.id,
      ...('executionId' in context && typeof context.executionId === 'string'
        ? { executionId: context.executionId }
        : {}),
    });
    return {
      runtime,
      storeId: metadata.storeId,
      session,
      workspace,
      root: bound.root,
      executionRoot: bound.binding,
      rootRevision: bound.revision,
    };
  }
  type Scope = Awaited<ReturnType<typeof scope>>;
  async function history(
    bound: Scope,
    original?: { runId: string; subjectId: string; upperSeq: string },
  ) {
    const { runtime, storeId, session } = bound;
    const page = original
      ? await runtime.readOriginalRunSelection({
          expectedStoreId: storeId,
          sessionId: session.id,
          subjectId: original.subjectId,
          runId: original.runId,
        })
      : await runtime.getSelectedContext({
          expectedStoreId: storeId,
          sessionId: session.id,
          contextSelectionId: session.contextSelectionId,
          messageLimit: 1,
          sourceLimit: 1,
          byteLimit: 8 * 1024 * 1024,
        });
    const upperSeq = original?.upperSeq ?? page.highWaterSeq;
    if (!/^(0|[1-9][0-9]*)$/.test(upperSeq) || BigInt(upperSeq) > BigInt(page.highWaterSeq))
      fail('checkpoint_lineage_invalid');
    const selection = page.selection;
    const messages: MessageRecord[] = [];
    const executions = new Map<string, Promise<ExecutionRecord | null>>();
    let afterSeq = '0';
    let bytes = 0;
    for (;;) {
      const rows = await runtime.listMessages(session.id, {
        afterSeq,
        upperSeq,
        limit: 200,
      });
      for (const row of rows) {
        if (
          row.sessionId !== session.id ||
          BigInt(row.seq) <= BigInt(afterSeq) ||
          BigInt(row.seq) > BigInt(upperSeq)
        )
          fail('checkpoint_lineage_invalid');
        afterSeq = row.seq;
        if (row.status !== 'complete' || !selected(selection, row.seq)) continue;
        // Use the same actual source relation as Core's compression-history exclusion.
        let compressionHistory = false;
        for (const id of row.sourceIds ?? []) {
          if (!executions.has(id)) executions.set(id, runtime.getExecution(id));
          const execution = await executions.get(id)!;
          if (
            row.role === 'assistant' &&
            execution?.kind === 'model' &&
            object(execution.decisionSource)?.compressionId !== undefined
          )
            compressionHistory = true;
        }
        if (compressionHistory) continue;
        bytes += Buffer.byteLength(JSON.stringify(row));
        if (messages.length >= maxMessages || bytes > maxProofBytes)
          fail('checkpoint_lineage_too_large');
        messages.push(row);
      }
      if (rows.length < 200) break;
    }
    const current = await runtime.getSession(session.id);
    if (
      current?.contextSelectionId !== session.contextSelectionId ||
      current.workspaceId !== session.workspaceId ||
      current.deletedAt !== null ||
      (await runtime.getMetadata()).storeId !== storeId
    )
      fail('checkpoint_refresh_required');
    return { messages, selection, upperSeq };
  }
  async function consumedUsers(
    bound: Pick<Scope, 'runtime' | 'storeId'>,
    snapshot: ModelInputSnapshot,
    subjectId: string,
    signal?: AbortSignal,
  ) {
    const users: { sourceIds: readonly string[]; content: string }[] = [];
    const seen = new Set<string>();
    let bytes = 0;
    async function expand(input: ModelInputSnapshot, depth: number) {
      signal?.throwIfAborted();
      if (depth >= 32 || seen.has(input.executionId)) fail('checkpoint_compression_unverifiable');
      seen.add(input.executionId);
      bytes += Number(input.bodyBytes);
      if (!Number.isSafeInteger(bytes) || bytes > maxProofBytes)
        fail('checkpoint_model_proof_too_large');
      const entries = input.request.messages.filter((message) => message.role === 'user');
      const execution = await bound.runtime.getExecution(input.executionId);
      const compressionId = execution && object(execution.decisionSource)?.compressionId;
      if (typeof compressionId === 'string') {
        const origin = await bound.runtime.getCompressionOrigin({
          expectedStoreId: bound.storeId,
          sessionId: input.sessionId,
          subjectId,
          compressionId,
        });
        const instructions = entries.filter(
          (entry) => entry.sourceIds?.length === 1 && entry.sourceIds[0] === compressionId,
        );
        if (
          origin.modelExecutionId !== input.executionId ||
          origin.originSessionId !== input.sessionId ||
          instructions.length !== 1
        )
          fail('checkpoint_compression_unverifiable');
        // Source material may follow Core's generated instruction. Remove only
        // that exact origin-bound entry; real colliding User messages remain.
        entries.splice(entries.indexOf(instructions[0]!), 1);
      }
      let summaryRemoved = false;
      for (const entry of entries) {
        const ids = entry.sourceIds ?? [];
        // Prefix only locates a candidate. A published original record and full output must prove it.
        if (
          !summaryRemoved &&
          ids.length === 1 &&
          ids[0]!.startsWith('compression-') &&
          entry.content.startsWith(summaryPrefix)
        ) {
          let origin: Awaited<ReturnType<AgentRuntime['getCompressionOrigin']>> | undefined;
          try {
            origin = await bound.runtime.getCompressionOrigin({
              expectedStoreId: bound.storeId,
              sessionId: input.sessionId,
              subjectId,
              compressionId: ids[0]!,
            });
          } catch (error) {
            if (!(error instanceof AgentError) || error.code !== 'compression_scope_denied')
              throw error;
          }
          if (origin) {
            const output = await bound.runtime.readModelOutput({
              expectedStoreId: bound.storeId,
              sessionId: origin.originSessionId,
              subjectId,
              executionId: origin.modelExecutionId,
              signal,
            });
            const summary = await bound.runtime.getExecution(origin.modelExecutionId);
            if (
              !output.output.complete ||
              entry.content !==
                summaryPrefix + output.output.content + coveredToolProgress(origin, summary)
            )
              fail('checkpoint_compression_unverifiable');
            summaryRemoved = true;
            const original = await bound.runtime.readModelInput({
              expectedStoreId: bound.storeId,
              sessionId: origin.originSessionId,
              subjectId,
              executionId: origin.modelExecutionId,
              signal,
            });
            if (original.confirmation !== 'succeeded' || original.runId !== origin.runId)
              fail('checkpoint_compression_unverifiable');
            await expand(original, depth + 1);
            continue;
          }
        }
        users.push({ sourceIds: ids, content: entry.content });
      }
    }
    await expand(snapshot, 0);
    return users;
  }
  async function reportCause(
    bound: Pick<Scope, 'runtime' | 'storeId'>,
    run: Readonly<RunRecord>,
    command: Readonly<CommandRecord>,
    users: Awaited<ReturnType<typeof consumedUsers>>,
  ) {
    let current = run;
    let origin = command;
    let sourceId: string | undefined;
    const seen = new Set<string>();
    while (isReport(origin)) {
      if (seen.size >= 64 || seen.has(current.id)) fail('checkpoint_model_boundary_unavailable');
      seen.add(current.id);
      const acceptance = await bound.runtime.readOriginalAgentReport({
        expectedStoreId: bound.storeId,
        originStoreId: run.originStoreId,
        sessionId: run.sessionId,
        subjectId: command.subjectId,
        runId: current.id,
      });
      if (!acceptance) fail('checkpoint_model_boundary_unavailable');
      sourceId ??= acceptance.sourceId;
      const parent = await bound.runtime.getRun(acceptance.parentRunId);
      if (!parent || parent.contextSelectionId !== run.contextSelectionId)
        fail('checkpoint_model_boundary_conflict');
      current = parent;
      const original = await bound.runtime.getCommand(current.originCommandId);
      if (!original || original.subjectId !== command.subjectId)
        fail('checkpoint_model_boundary_unavailable');
      origin = original;
    }
    if (
      !sourceId ||
      !users.some((user) => user.sourceIds.length === 1 && user.sourceIds[0] === sourceId) ||
      !['run.start', 'input.follow_up'].includes(origin.kind) ||
      origin.status !== 'applied'
    )
      fail('checkpoint_model_boundary_unavailable');
    return { run: current, sourceId };
  }
  async function matchingTrigger(
    bound: Pick<Scope, 'runtime' | 'storeId'>,
    messages: readonly MessageRecord[],
    users: Awaited<ReturnType<typeof consumedUsers>>,
    runId: string,
    subjectId: string,
    signal?: AbortSignal,
  ) {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]!;
      if (message.runId !== runId || message.role !== 'user') continue;
      const ids = canonical(message.sourceIds ?? [message.id]);
      const matchingUsers = users.filter((user) => canonical([...user.sourceIds]) === ids);
      if (!matchingUsers.length) continue;
      signal?.throwIfAborted();
      const content = await bound.runtime.projectModelInputFileContent(
        message,
        bound.storeId,
        subjectId,
      );
      if (matchingUsers.some((user) => user.content === content)) return message;
    }
    return undefined;
  }
  async function stoppedContinuationTrigger(
    bound: Pick<Scope, 'runtime' | 'storeId'>,
    run: Readonly<RunRecord>,
    command: Readonly<CommandRecord>,
    messages: readonly MessageRecord[],
    users: Awaited<ReturnType<typeof consumedUsers>>,
    signal?: AbortSignal,
  ) {
    const runtime = bound.runtime;
    const lineage = new Map<string, { run: RunRecord; command: CommandRecord }>();
    let current = run;
    let currentCommand = command;
    while (current.continuedFromRunId) {
      signal?.throwIfAborted();
      if (lineage.size >= 64 || lineage.has(current.continuedFromRunId))
        fail('checkpoint_model_boundary_unavailable');
      const prior = await runtime.getRun(current.continuedFromRunId);
      const priorCommand = prior && (await runtime.getCommand(prior.originCommandId));
      const request = object(currentCommand.request);
      const continuation = request && object(request.continuation ?? null);
      const receipt = object(currentCommand.receipt);
      if (
        !prior ||
        !priorCommand ||
        currentCommand.id !== current.originCommandId ||
        currentCommand.kind !== 'run.start' ||
        currentCommand.status !== 'applied' ||
        currentCommand.subjectId !== command.subjectId ||
        currentCommand.sessionId !== run.sessionId ||
        currentCommand.originStoreId !== run.originStoreId ||
        currentCommand.rootWorkCommandId !== current.rootWorkCommandId ||
        currentCommand.rootWorkSeq !== current.rootWorkSeq ||
        request?.kind !== 'run.start' ||
        request.content !== '' ||
        !continuation ||
        continuation.runId !== prior.id ||
        continuation.contextSelectionId !== run.contextSelectionId ||
        receipt?.runId !== current.id ||
        receipt.previousRunId !== prior.id ||
        receipt.conversationTurnId !== run.conversationTurnId ||
        current.conversationTurnId !== run.conversationTurnId ||
        current.contextSelectionId !== run.contextSelectionId ||
        prior.isActive ||
        prior.sessionId !== run.sessionId ||
        prior.originStoreId !== run.originStoreId ||
        prior.contextSelectionId !== run.contextSelectionId ||
        (prior.conversationTurnId ?? prior.id) !== run.conversationTurnId ||
        !(
          prior.status === 'interrupted' ||
          (prior.status === 'cancelled' &&
            ['service_shutdown', 'cancel_requested'].includes(prior.reason ?? ''))
        ) ||
        priorCommand.status !== 'applied' ||
        priorCommand.subjectId !== command.subjectId ||
        priorCommand.sessionId !== run.sessionId ||
        priorCommand.originStoreId !== run.originStoreId ||
        priorCommand.rootWorkCommandId !== prior.rootWorkCommandId ||
        priorCommand.rootWorkSeq !== prior.rootWorkSeq ||
        !['run.start', 'input.follow_up'].includes(priorCommand.kind)
      )
        fail('checkpoint_model_boundary_unavailable');
      lineage.set(prior.id, { run: prior, command: priorCommand });
      current = prior;
      currentCommand = priorCommand;
    }
    for (let index = messages.length - 1; index >= 0; index--) {
      const trigger = messages[index]!;
      const origin = trigger.runId ? lineage.get(trigger.runId) : undefined;
      if (
        !origin ||
        trigger.role !== 'user' ||
        trigger.status !== 'complete' ||
        trigger.sessionId !== run.sessionId ||
        trigger.sourceIds?.length !== 1
      )
        continue;
      const sourceId = trigger.sourceIds[0]!;
      const input = await runtime.getCommand(trigger.originCommandId ?? sourceId);
      const request = input && object(input.request);
      if (
        !input ||
        !request ||
        input.id !== sourceId ||
        input.status !== 'applied' ||
        input.subjectId !== command.subjectId ||
        input.sessionId !== run.sessionId ||
        input.originStoreId !== run.originStoreId ||
        request.kind !== input.kind ||
        request.content !== trigger.content ||
        (trigger.inputKind !== undefined && trigger.inputKind !== input.kind) ||
        (input.kind === 'input.steer'
          ? request.targetRunId !== origin.run.id
          : !['run.start', 'input.follow_up'].includes(input.kind) ||
            input.id !== origin.command.id)
      )
        continue;
      const content =
        'The user explicitly continued this stopped task.\n' +
        canonical({
          kind: 'continued_user_input',
          origin: {
            storeId: origin.run.originStoreId,
            sessionId: origin.run.sessionId,
            messageId: trigger.id,
            runId: origin.run.id,
            runOriginCommandId: origin.command.id,
            runOriginCommandKind: origin.command.kind,
            inputCommandId: input.id,
            inputKind: input.kind,
          },
          run: {
            status: origin.run.status,
            isActive: origin.run.isActive,
            reason: origin.run.reason,
          },
          content: await runtime.projectModelInputFileContent(
            trigger,
            bound.storeId,
            command.subjectId,
          ),
        });
      if (
        users.some(
          (user) =>
            user.sourceIds.length === 1 &&
            user.sourceIds[0] === sourceId &&
            user.content === content,
        )
      )
        return { run: origin.run, trigger, sourceId, content };
    }
    return undefined;
  }
  async function verifyReportTrigger(
    runtime: AgentRuntime,
    original: Readonly<RunRecord>,
    trigger: Readonly<MessageRecord>,
    subjectId: string,
  ) {
    const inputId = trigger.originCommandId;
    const input = inputId && (await runtime.getCommand(inputId));
    const request = input && object(input.request);
    if (
      !input ||
      !request ||
      request.kind !== input.kind ||
      request.content !== trigger.content ||
      trigger.sourceIds?.length !== 1 ||
      trigger.sourceIds[0] !== input.id ||
      input.sessionId !== original.sessionId ||
      input.originStoreId !== original.originStoreId ||
      input.rootWorkCommandId !== original.rootWorkCommandId ||
      input.rootWorkSeq !== original.rootWorkSeq ||
      input.subjectId !== subjectId ||
      input.status !== 'applied' ||
      input.cancelRequestedAt !== null ||
      (input.id === original.originCommandId
        ? !['run.start', 'input.follow_up'].includes(input.kind)
        : input.kind !== 'input.steer' || request.targetRunId !== original.id)
    )
      fail('checkpoint_model_boundary_unavailable');
  }
  async function captureProof(
    context: ReadContext,
    executionId: string,
    expected?: FileCheckpoint,
    signal?: AbortSignal,
  ): Promise<FileCheckpointCaptureProof> {
    const bound = await scope(context);
    const { runtime, storeId, session, workspace } = bound;
    const tool = await runtime.getExecution(executionId);
    const source = tool && object(tool.decisionSource);
    const model =
      typeof source?.modelExecutionId === 'string'
        ? await runtime.getExecution(source.modelExecutionId)
        : null;
    const run = tool?.runId && (await runtime.getRun(tool.runId));
    const command = run && (await runtime.getCommand(run.originCommandId));
    if (
      !tool ||
      !model ||
      !run ||
      !command ||
      source?.kind !== 'model_decision' ||
      tool.kind !== 'tool' ||
      !['files.write', 'files.edit'].includes(tool.definitionId) ||
      !(
        tool.definitionVersion === '2' ||
        (tool.definitionId === 'files.write' && tool.definitionVersion === '3')
      ) ||
      tool.sessionId !== session.id ||
      tool.originStoreId !== (expected?.boundary.storeId ?? storeId) ||
      tool.originCommandId !== command.id ||
      tool.rootWorkCommandId !== run.rootWorkCommandId ||
      model.kind !== 'model' ||
      model.status !== 'succeeded' ||
      model.sessionId !== session.id ||
      model.runId !== run.id ||
      model.originCommandId !== command.id ||
      model.originStoreId !== tool.originStoreId ||
      command.sessionId !== session.id ||
      command.originStoreId !== tool.originStoreId ||
      run.sessionId !== session.id ||
      run.originStoreId !== tool.originStoreId ||
      !run.contextSelectionId ||
      (tool.contextSelectionId !== null && tool.contextSelectionId !== run.contextSelectionId) ||
      (model.contextSelectionId !== null && model.contextSelectionId !== run.contextSelectionId) ||
      (expected
        ? tool.status !== 'succeeded'
        : !run.isActive ||
          tool.cancelRequestedAt !== null ||
          !['dispatching', 'running'].includes(tool.status) ||
          run.contextSelectionId !== session.contextSelectionId)
    )
      fail();
    const snapshot = await runtime.readModelInput({
      expectedStoreId: storeId,
      sessionId: session.id,
      subjectId: command.subjectId,
      executionId: model.id,
      signal,
    });
    if (
      snapshot.confirmation !== 'succeeded' ||
      snapshot.runId !== run.id ||
      snapshot.originCommandId !== command.id ||
      snapshot.rootWorkCommandId !== run.rootWorkCommandId
    )
      fail();
    const actual = await history(
      bound,
      expected
        ? {
            runId: expected.boundary.runId,
            subjectId: command.subjectId,
            upperSeq: expected.boundary.triggerSeq,
          }
        : undefined,
    );
    if (actual.selection.id !== run.contextSelectionId) fail('checkpoint_model_boundary_conflict');
    const users = await consumedUsers(bound, snapshot, command.subjectId, signal);
    let trigger = await matchingTrigger(
      bound,
      actual.messages,
      users,
      run.id,
      command.subjectId,
      signal,
    );
    let cause: Awaited<ReturnType<typeof reportCause>> | undefined;
    if (!trigger && session.parentSessionId === null && isReport(command)) {
      cause = await reportCause(bound, run, command, users);
      trigger = await matchingTrigger(
        bound,
        actual.messages,
        users,
        cause.run.id,
        command.subjectId,
        signal,
      );
      if (trigger) {
        await verifyReportTrigger(runtime, cause.run, trigger, command.subjectId);
        const triggerSeq = BigInt(trigger.seq);
        const originalRunId = cause.run.id;
        // First/last files for an older point cannot span an independent, later selected work.
        if (
          !expected &&
          actual.messages.some(
            (message) =>
              BigInt(message.seq) > triggerSeq &&
              message.role === 'user' &&
              message.originCommandId !== undefined &&
              message.runId !== originalRunId &&
              !message.agentMessage,
          )
        )
          reportBoundaryConflict();
      }
    }
    let stopped: Awaited<ReturnType<typeof stoppedContinuationTrigger>> | undefined;
    if (!trigger && session.parentSessionId === null && run.continuedFromRunId) {
      stopped = await stoppedContinuationTrigger(
        bound,
        run,
        command,
        actual.messages,
        users,
        signal,
      );
      trigger = stopped?.trigger;
      if (
        trigger &&
        !expected &&
        actual.messages.some(
          (message) =>
            BigInt(message.seq) > BigInt(trigger!.seq) &&
            message.role === 'user' &&
            message.originCommandId !== undefined &&
            message.runId !== trigger!.runId &&
            !message.agentMessage,
        )
      )
        reportBoundaryConflict();
    }
    if (!trigger) fail('checkpoint_model_boundary_unavailable');
    const before = actual.messages
      .filter((message) => BigInt(message.seq) < BigInt(trigger.seq))
      .at(-1);
    // Read the original Tool's sealed root, never reinterpret its bytes under today's Session root.
    // Historical verification is metadata-only: a later unrelated worktree need not still exist.
    const sealedRoot = object(source.executionRoot ?? null);
    const rootEpoch = sealedRoot?.epoch ?? '0';
    if (
      typeof rootEpoch !== 'string' ||
      !/^(0|[1-9][0-9]*)$/.test(rootEpoch) ||
      (source.executionRoot !== undefined && !sealedRoot)
    )
      fail('checkpoint_execution_root_unverifiable');
    const originalRoot = await runtime.getSessionExecutionRoot({
      sessionId: session.id,
      epoch: rootEpoch,
    });
    if (
      sealedRoot &&
      (sealedRoot.sessionId !== session.id ||
        sealedRoot.workspaceId !== workspace.id ||
        sealedRoot.effectiveRootUri !== originalRoot.effectiveRootUri)
    )
      fail('checkpoint_execution_root_unverifiable');
    const rootIdentity =
      originalRoot.identity ??
      (rootEpoch === bound.executionRoot.epoch &&
      originalRoot.effectiveRootUri === bound.executionRoot.effectiveRootUri
        ? bound.executionRoot.identity
        : null);
    if (
      !rootIdentity ||
      (sealedRoot &&
        sealedRoot.identity !== null &&
        !equalRootIdentity(sealedRoot.identity, rootIdentity)) ||
      (!expected &&
        (rootEpoch !== bound.executionRoot.epoch ||
          originalRoot.effectiveRootUri !== bound.executionRoot.effectiveRootUri ||
          !equalRootIdentity(rootIdentity, bound.executionRoot.identity)))
    )
      fail('checkpoint_execution_root_unverifiable');
    const checkpointRoot = {
      epoch: rootEpoch,
      identity: { device: rootIdentity.dev, inode: rootIdentity.ino },
    };
    if (expected && canonical(checkpointRoot.identity) !== canonical(expected.workspace))
      fail('checkpoint_execution_root_conflict');
    // Existing immutable points retain their original hash and format. They can only prove epoch zero.
    if (expected && !expected.boundary.executionRoot && rootEpoch !== '0')
      fail('checkpoint_execution_root_unverifiable');
    const boundary = {
      storeId: tool.originStoreId,
      ...(!expected || expected.boundary.executionRoot ? { executionRoot: checkpointRoot } : {}),
      workspaceId: workspace.id,
      sessionId: session.id,
      runId: cause?.run.id ?? stopped?.run.id ?? run.id,
      contextSelectionId: run.contextSelectionId,
      messageId: before?.id ?? null,
      messageSeq: before?.seq ?? '0',
      triggerMessageId: trigger.id,
      triggerSeq: trigger.seq,
    };
    if (expected && canonical(boundary) !== canonical(expected.boundary as unknown as Json))
      fail('checkpoint_model_boundary_conflict');
    signal?.throwIfAborted();
    return {
      boundary,
      modelExecutionId: model.id,
      modelInputHash: snapshot.bodyHash,
      ...(cause ? { reportContinuation: { runId: run.id, sourceId: cause.sourceId } } : {}),
      ...(stopped ? { stoppedContinuation: { runId: run.id, sourceId: stopped.sourceId } } : {}),
    };
  }
  const extension = createScopedFileCheckpointing(
    async (context) => {
      const bound = await scope(context);
      const fileOptions = await workspaceFileOptions(bound.root, bound.executionRoot);
      return createFileCheckpointing({
        workspace: {
          id: bound.workspace.id,
          root: bound.root,
          expectedIdentity: bound.executionRoot.identity!,
        },
        maxBytes,
        protectedPaths: fileOptions.protectedPaths,
        protectReads: fileOptions.protectReads,
        async readBoundary(context: ToolContext, actual: Readonly<PublicExecution>) {
          if (actual.id !== context.executionId) fail('checkpoint_scope_conflict');
          const tool = await bound.runtime.getExecution(actual.id);
          if (!tool || actual.inputDigest !== digest(tool.input)) fail();
          return captureProof(context, actual.id, undefined, context.signal);
        },
        async readSelectedLineage(context, point) {
          const current = await scope(context);
          if (point.boundary.workspaceId !== current.workspace.id)
            fail('checkpoint_scope_conflict');
          const selected = await history(current);
          return {
            storeId: current.storeId,
            workspaceId: current.workspace.id,
            sessionId: current.session.id,
            contextSelectionId: selected.selection.id,
            upperSeq: selected.upperSeq,
            messages: selected.messages.map(({ id, seq }) => ({ id, seq })),
          };
        },
        async verifyCaptureSource(context, point, source: Readonly<CheckpointSource>) {
          const proof = await captureProof(context, source.executionId, point);
          const tool = await bound.runtime.getExecution(source.executionId);
          if (
            !tool ||
            proof.modelExecutionId !== source.modelExecutionId ||
            proof.modelInputHash !== source.modelInputHash ||
            tool.runId !== source.runId ||
            tool.definitionId !== source.definitionId ||
            tool.definitionVersion !== source.definitionVersion ||
            tool.attempt !== source.attempt ||
            digest(tool.input) !== source.inputDigest
          )
            fail();
        },
        async verifyInheritedCaptureSource(context, point, source, snapshot) {
          const current = await scope(context);
          const run = await current.runtime.getRun(source.runId);
          const command = run && (await current.runtime.getCommand(run.originCommandId));
          if (
            !run ||
            !command ||
            current.workspace.id !== point.boundary.workspaceId ||
            run.originStoreId !== point.boundary.storeId ||
            run.sessionId !== point.boundary.sessionId ||
            run.contextSelectionId !== point.boundary.contextSelectionId ||
            snapshot.originCommandId !== command.id ||
            snapshot.rootWorkCommandId !== run.rootWorkCommandId
          )
            fail();
          const users = await consumedUsers(current, snapshot, command.subjectId);
          if (run.continuedFromRunId) {
            const messages = await current.runtime.listMessages(point.boundary.sessionId, {
              afterSeq: (BigInt(point.boundary.triggerSeq) - 1n).toString(),
              upperSeq: point.boundary.triggerSeq,
              limit: 1,
            });
            const stopped = await stoppedContinuationTrigger(
              current,
              run,
              command,
              messages,
              users,
            );
            if (
              !stopped ||
              stopped.run.id !== point.boundary.runId ||
              stopped.trigger.id !== point.boundary.triggerMessageId ||
              stopped.trigger.seq !== point.boundary.triggerSeq
            )
              fail();
            return { triggerContent: stopped.content };
          }
          const cause = await reportCause(current, run, command, users);
          if (cause.run.id !== point.boundary.runId) fail();
          return undefined;
        },
      });
    },
    { includeTools: true },
  );
  const fileScope = {
    protectedRoots: externalProtectedRoots,
    async workspaceScope(
      request: Pick<
        import('@kite-ai/agent/extensions').AuthorizationRequest,
        'sessionId' | 'executionId' | 'signal'
      >,
    ) {
      const { root, revision } = await resolveSessionExecutionRoot(options.runtime(), request);
      return { root, revision };
    },
    async workspaceRoot(
      request: Pick<
        import('@kite-ai/agent/extensions').AuthorizationRequest,
        'sessionId' | 'executionId' | 'signal'
      >,
    ) {
      return (await resolveSessionExecutionRoot(options.runtime(), request)).root;
    },
  };
  const externalReads = withExternalFileReads({ tools: extension.tools ?? [], ...fileScope });
  const fullAccessFiles = withFullAccessFiles({
    tools: externalReads.tools,
    ...fileScope,
    async preparationBinding(request, preparing) {
      const runtime = options.runtime();
      const execution = await runtime.getExecution(request.executionId);
      const metadata = await runtime.getMetadata();
      if (
        !execution ||
        execution.originStoreId !== metadata.storeId ||
        execution.sessionId !== request.sessionId ||
        execution.runId !== request.runId ||
        execution.kind !== request.kind ||
        execution.definitionId !== request.definitionId ||
        execution.definitionVersion !== request.definitionVersion ||
        digest(execution.input) !== digest(request.input) ||
        !['planned', 'dispatching'].includes(execution.status) ||
        execution.cancelRequestedAt !== null
      )
        throw new AgentError('file_preparation_unavailable');
      // Only an eligible new private read reaches this phase. Other modes and
      // independent human requirements retain their ordinary recovery path.
      if (preparing && execution.authorization?.check)
        throw new AgentError('file_preparation_unavailable');
      return digest({
        storeId: metadata.storeId,
        sessionId: execution.sessionId,
        runId: execution.runId,
        rootWorkCommandId: execution.rootWorkCommandId,
        rootWorkSeq: execution.rootWorkSeq,
        executionId: execution.id,
        attempt: execution.attempt,
        ownerGeneration: execution.ownerGeneration,
        inputDigest: digest(execution.input),
      });
    },
  });
  async function inputReadScope(
    request: Pick<AuthorizationRequest, 'sessionId' | 'executionId' | 'signal'>,
  ) {
    const runtime = options.runtime();
    const actual = await runtime.getExecution(request.executionId);
    const metadata = await runtime.getMetadata();
    const command = actual && (await runtime.getCommand(actual.originCommandId));
    if (
      !actual ||
      !command ||
      actual.sessionId !== request.sessionId ||
      actual.originStoreId !== metadata.storeId ||
      command.originStoreId !== metadata.storeId ||
      actual.kind !== 'tool' ||
      actual.definitionId !== 'files.read' ||
      actual.definitionVersion !== '5'
    )
      throw new AgentError('input_file_scope_denied');
    return {
      runtime,
      actual,
      scope: {
        expectedStoreId: metadata.storeId,
        sessionId: request.sessionId,
        subjectId: command.subjectId,
        signal: request.signal,
      },
    };
  }
  const inputFiles = withInputFileReads({
    profilePath: options.profile.profilePath,
    tools: fullAccessFiles.tools,
    workspaceRoot: fileScope.workspaceRoot,
    async resolve(request, uri) {
      const { runtime, actual, scope } = await inputReadScope(request);
      const run = actual.runId ? await runtime.getRun(actual.runId) : null;
      if (
        !run?.isActive ||
        run.sessionId !== actual.sessionId ||
        run.originStoreId !== scope.expectedStoreId ||
        run.originCommandId !== actual.originCommandId ||
        !run.contextSelectionId
      )
        return null;
      return runtime.resolveInputFile({
        ...scope,
        contextSelectionId: run.contextSelectionId,
        uri,
      });
    },
  });
  const planFiles = withPlanFileTools({
    profilePath: options.profile.profilePath,
    tools: inputFiles.tools,
    async write(request, input) {
      const runtime = options.runtime();
      const actual = await runtime.getExecution(request.executionId);
      const command = actual && (await runtime.getCommand(actual.originCommandId));
      const metadata = await runtime.getMetadata();
      if (
        !actual ||
        !command ||
        actual.sessionId !== request.sessionId ||
        actual.originStoreId !== metadata.storeId ||
        command.originStoreId !== metadata.storeId
      )
        throw new AgentError('plan_file_scope_denied');
      const commandId = `plan-file-${actual.id}`;
      const uncertain = () =>
        new AgentError(
          'file_publish_outcome_unknown',
          'The delegated Plan write result could not be verified. Its file or state may already have changed. Inspect the original execution and current plan. Do not repeat the write.',
        );
      let completed: ExecutionRecord | null;
      try {
        const receipt = await runtime.invokeActionFromTool({
          expectedStoreId: metadata.storeId,
          sessionId: request.sessionId,
          subjectId: command.subjectId,
          parentExecutionId: actual.id,
          commandId,
          request: {
            kind: 'extension.invoke',
            extensionId: 'builtin.planning',
            actionId: 'planning.write',
            definitionVersion: '1',
            input,
          },
        });
        const id = object(receipt.receipt)?.executionId;
        completed = typeof id === 'string' ? await runtime.getExecution(id) : null;
      } catch {
        throw uncertain();
      }
      if (
        completed?.kind !== 'job' ||
        completed.definitionId !== 'builtin.planning/planning.write' ||
        completed.definitionVersion !== '1' ||
        completed.parentExecutionId !== actual.id ||
        completed.originCommandId !== commandId ||
        completed.sessionId !== actual.sessionId ||
        completed.originStoreId !== metadata.storeId ||
        digest(completed.input) !== digest(input)
      )
        throw uncertain();
      const result = object(completed.result);
      const content = typeof result?.content === 'string' ? result.content : undefined;
      const details = result && object(result.details ?? null);
      if (completed.status === 'succeeded') {
        const requested = object(input);
        const expected = requested?.expectedVersion;
        if (
          typeof details?.filePath !== 'string' ||
          typeof details.planId !== 'string' ||
          typeof details.version !== 'number' ||
          typeof details.digest !== 'string' ||
          details.planId !== requested?.planId ||
          typeof expected !== 'number' ||
          details.version !== expected + 1
        )
          throw uncertain();
        const planRef = actual.runId
          ? await currentPlanReference({
              runId: actual.runId,
              sessionId: actual.sessionId,
              originStoreId: metadata.storeId,
              planId: details.planId,
              version: details.version,
              digest: details.digest,
            })
          : undefined;
        return { path: details.filePath, planRef };
      }
      if (completed.status === 'failed') {
        const code =
          [
            'permission_denied',
            'approval_denied',
            'authorization_check_unavailable',
            'plan_version_conflict',
            'plan_file_changed',
            'plan_file_missing',
            'plan_file_recovery_required',
            'file_baseline_conflict',
            'record_revision_conflict',
            'plan_steps_invalid',
            'planning_identity_conflict',
          ].find((code) => details?.code === code || content === code) ?? 'plan_file_write_failed';
        throw new AgentError(
          code,
          content ||
            'The delegated Plan write failed; inspect its original execution for the saved result.',
        );
      }
      if (
        completed.status === 'cancelled' &&
        completed.authorization?.dispatched === false &&
        details?.adapterAttempted === false
      )
        throw new AgentError(
          'plan_file_write_cancelled',
          'The delegated Plan write was cancelled before dispatch; this Action did not publish the requested change.',
        );
      if (completed.status === 'outcome_unknown' || completed.status === 'cancelled')
        throw new AgentError(
          'file_publish_outcome_unknown',
          `${content ? `${content}\n` : ''}${uncertain().message}`,
        );
      throw uncertain();
    },
    async current(request) {
      const runtime = options.runtime();
      const actual = await runtime.getExecution(request.executionId);
      const metadata = await runtime.getMetadata();
      const command = actual && (await runtime.getCommand(actual.originCommandId));
      if (
        !actual ||
        !command ||
        actual.sessionId !== request.sessionId ||
        actual.originStoreId !== metadata.storeId ||
        command.originStoreId !== metadata.storeId ||
        actual.kind !== 'tool' ||
        !['files.read', 'files.write', 'files.edit'].includes(actual.definitionId)
      )
        throw new AgentError('plan_file_scope_denied');
      const views = await runtime.queryExtension({
        expectedStoreId: metadata.storeId,
        sessionId: request.sessionId,
        subjectId: command.subjectId,
        extensionId: 'builtin.planning',
        queryId: 'planning.file',
        input: {},
      });
      return (views[0]?.payload as unknown as EditablePlanFile) ?? null;
    },
  });
  const outputs = { ...extension, tools: planFiles.tools };
  const images = createImageFileReads({
    profilePath: options.profile.profilePath,
    scratchRoot: options.scratchRoot,
    // A managed path must arrive through the live owner, even if an absolute
    // path or a link resolves into the private coordination directory.
    protectedRoots: () => [options.profile.coordinationPath, ...externalProtectedRoots()],
    async workspaceRoot(request) {
      return (await resolveSessionExecutionRoot(options.runtime(), request)).root;
    },
    async readWorkspace(path, context, signal) {
      const bound = await scope(context);
      const fileOptions = await workspaceFileOptions(bound.root, bound.executionRoot);
      const files = createWorkspaceFiles(fileOptions);
      try {
        signal.throwIfAborted();
        const value = await files.readBytes(files.relativePath(path), {
          maxBytes,
          signal,
          sharedRead: true,
        });
        signal.throwIfAborted();
        return { path, bytes: value.bytes, hash: value.baseline.hash };
      } finally {
        await files.close();
      }
    },
    async resolveInput(request, uri) {
      const runtime = options.runtime(),
        actual = await runtime.getExecution(request.executionId);
      const metadata = await runtime.getMetadata(),
        command = actual && (await runtime.getCommand(actual.originCommandId));
      if (
        !actual ||
        !command ||
        actual.sessionId !== request.sessionId ||
        actual.originStoreId !== metadata.storeId ||
        command.originStoreId !== metadata.storeId ||
        actual.kind !== 'tool' ||
        actual.definitionId !== 'files.view_images' ||
        actual.definitionVersion !== '1'
      )
        fail('input_file_scope_denied');
      const run = actual.runId ? await runtime.getRun(actual.runId) : null;
      if (
        !run?.isActive ||
        run.sessionId !== actual.sessionId ||
        run.originStoreId !== metadata.storeId ||
        run.originCommandId !== actual.originCommandId ||
        !run.contextSelectionId
      )
        return null;
      return runtime.resolveInputFile({
        contextSelectionId: run.contextSelectionId,
        expectedStoreId: metadata.storeId,
        sessionId: request.sessionId,
        subjectId: command.subjectId,
        uri,
        signal: request.signal,
      });
    },
  });
  const fileScopeDescription =
    'Paths are relative to the fixed workspace root or absolute, never relative to Shell cwd. Files read_file/write_file/edit_file use the current permission mode. Auto allows verified ordinary workspace reads, writes and edits directly. External writes and edits require user authorization. Ordinary external text reads are privately captured first; known missing files can return directly, and existing bytes are released only with user authorization. Request Approval allows workspace operations and requests user approval for ordinary external paths. Full allows ordinary paths subject to inherited policy. Files has no filesystem or network request parameter. A separate permitted tool still requires its own existing authorization; never bypass a real refusal, protected resource or unknown outcome. Parent/child permissions, selected tools, Planning and OS/native restrictions still apply. Exact saved attachments are immutable; current Plan files follow their separate declared scope. External files are outside workspace checkpoints and do not contribute project instructions.';
  const fileDescriptions = new Map(extension.tools?.map((tool) => [tool.id, tool.description]));
  const skillFiles =
    options.readSkillFile &&
    withSkillFileReads({
      tools: planFiles.tools!,
      read: options.readSkillFile,
      systemResource: options.systemResource,
    });
  function describeFilePath(schema: ToolDefinition['inputSchema']): ToolDefinition['inputSchema'] {
    const properties = object(schema.properties ?? null)!;
    return {
      ...schema,
      properties: {
        ...properties,
        path: {
          ...object(properties.path ?? null),
          description:
            'Workspace-relative or absolute file path, including ordinary external files. External paths follow the current permission mode. Exact saved attachments and current Plan files follow their declared scope; other protected paths are denied.',
        },
      },
    };
  }
  const tools = [...(skillFiles?.tools ?? planFiles.tools!), images.tool].map((tool) => {
    const operation = fileDescriptions.get(tool.id);
    if (operation === undefined) return tool;
    return {
      ...tool,
      description: `${operation} ${fileScopeDescription} Preserve user-specified locations and permissions.`,
      inputSchema: describeFilePath(tool.inputSchema),
      ...(tool.model?.inputSchema
        ? { model: { ...tool.model, inputSchema: describeFilePath(tool.model.inputSchema) } }
        : {}),
    };
  });
  const restore = outputs.actions?.find((action) => action.id === 'files.checkpoint.restore');
  if (restore?.version !== '1') fail('file_restore_definition_unavailable');
  const restoreConfirmation: TrustedToolBehavior = {
    definition: restore,
    capability: {
      kind: 'job',
      definitionId: `${outputs.id}/${restore.id}`,
      definitionVersion: restore.version,
    },
    contractRef: 'builtin.files.explicit-restore',
    configurationDigest: createHash('sha256')
      .update('exact-human-file-restore-closed-call')
      .digest('hex'),
    async executionConfirmation(request) {
      return {
        request: {
          reason: 'explicit_file_restore',
          effects: ['workspace_write'],
          operation: request.input,
        },
      };
    },
  };
  return {
    // Keep registered historical output queries/records without enabling the retired
    // Files delivery tools, authorization adapter or model context. New deliveries
    // are selected only by final assistant links.
    async readFinalFile(
      bound: Awaited<ReturnType<typeof resolveSessionExecutionRoot>>,
      href: string,
      signal: AbortSignal,
      full: boolean,
      seen: ReadonlySet<string>,
      aliasesOnly: boolean,
      changedDuring: FileChangeWindow,
      maxBytes: number,
    ) {
      const { root, binding } = bound;
      const current = await resolveSessionExecutionRoot(options.runtime(), {
        sessionId: binding.sessionId,
      });
      if (current.revision !== bound.revision || current.root !== root) return;
      const target = localReplyPath(root, href, full);
      if (!target) return;
      const { path, external } = target;
      const parent = external
        ? await inspectExecutionRoot(pathToFileURL(external).href)
        : undefined;
      if (parent && parent.root !== external) return;
      const folder = parent?.root ?? root;
      const absolute = resolve(folder, path);
      const key = absolute.split(sep).join('/');

      for (const privateRoot of [
        options.profile.coordinationPath,
        options.profile.profilePath,
        options.profile.dataRoot,
      ]) {
        const diff = relative(await canonicalProtection(privateRoot), absolute);
        if (!diff || isRelativeDescendant(diff)) return;
      }
      const files = createWorkspaceFiles({
        ...(await workspaceFileOptions(
          folder,
          parent ? { ...binding, identity: parent.identity } : binding,
        )),
        strictReads: true,
        changedDuring,
      });
      try {
        const { file, version } = await files.inspectIdentity(path, true);
        if (!file) return;
        const identity = fileObjectKey(file);
        const source = {
          path,
          absolute: key,
          objectKey: identity,
          linkPath: target.linkPath,
          external: !!external,
        };
        if (seen.has(identity)) return source;
        // Oversized originals stay at their authorized path. Do not allocate an
        // attachment buffer or consume the quota for later links.
        if (aliasesOnly || seen.has(key) || (version && version.size > maxBytes)) return;
        // Native reads require a positive limit. A zero budget still admits empty files.
        const { bytes, baseline } = await files.readBytes(path, {
          maxBytes: Math.max(1, maxBytes),
          signal,
        });
        const objectKey = fileObjectKey(baseline);
        if (objectKey !== identity || bytes.byteLength > maxBytes) return;
        const after = await resolveSessionExecutionRoot(options.runtime(), {
          sessionId: binding.sessionId,
        });
        if (after.revision !== bound.revision || after.root !== root) return;
        return { ...source, bytes };
      } finally {
        await files.close();
      }
    },
    extension: {
      ...withOutputCollection(outputs, options.runtime),
      tools,
      context: extension.context,
    },
    tools,
    toolBehaviors: [
      restoreConfirmation,
      {
        capability: { kind: 'tool', definitionId: 'files.read', definitionVersion: '5' },
        definition: tools.find((tool) => tool.id === 'files.read')!,
        contractRef: 'kite.files.private-read',
        configurationDigest: createHash('sha256')
          .update('private-external-read-before-auto-review')
          .digest('hex'),
        async grantOffers(request, mode) {
          if (
            mode !== 'accept_edits' ||
            skillFiles?.matches(request.input) ||
            (await images.describeRequest(request)) ||
            (await planFiles.describeRequest(request)) ||
            (await inputFiles.describeRequest(request))
          )
            return [];
          return fullAccessFiles.readGrantOffers(request);
        },
        async workspaceRead(request) {
          const input = object(request.input);
          if (
            typeof input?.path !== 'string' ||
            skillFiles?.matches(request.input) ||
            (await images.describeRequest(request)) ||
            (await planFiles.describeRequest(request)) ||
            (await inputFiles.describeRequest(request)) ||
            (await fullAccessFiles.describeReadRequest(request))
          )
            return null;
          const runtime = options.runtime();
          const { binding, root } = await resolveSessionExecutionRoot(runtime, request);
          const fileOptions = await workspaceFileOptions(root, binding);
          request.signal.throwIfAborted();
          const native = createWorkspaceFiles(fileOptions);
          try {
            const path = native.relativePath(input.path);
            if (!path) return null;
            await native.inspectIdentity(path);
            request.signal.throwIfAborted();
            return { root: binding, path: resolve(root, path) };
          } catch (error) {
            request.signal.throwIfAborted();
            if (error instanceof AgentError && error.code === 'file_root_changed')
              throw new AgentError('execution_root_changed');
            // Preserve the normal route and its own failure for unproven paths.
            return null;
          } finally {
            await native.close();
          }
        },
        async prepareTool(request, decision) {
          // Scoped input/plan/image adapters keep their own authorization contracts.
          if (
            skillFiles?.matches(request.input) ||
            (await images.describeRequest(request)) ||
            (await planFiles.describeRequest(request)) ||
            (await inputFiles.describeRequest(request))
          )
            return null;
          return fullAccessFiles.prepareRead(request, decision);
        },
      } satisfies TrustedToolBehavior,
      ...createFileToolBehaviors({
        tools,
        async fileEditBatchTarget(request, context, batch) {
          const runtime = options.runtime();
          const model = await runtime.getExecution(request.executionId);
          const command = model && (await runtime.getCommand(model.originCommandId));
          if (!model || !command || model.kind !== 'model' || model.sessionId !== request.sessionId)
            return null;
          const mode = await createPermissionManagement({
            runtime,
            profile: options.profile,
            writable: false,
          }).readMode({
            expectedStoreId: model.originStoreId,
            sessionId: request.sessionId,
            subjectId: command.subjectId,
          });
          if (
            mode.mode === 'auto' ||
            (await planFiles.describeRequest(request)) ||
            request.signal.aborted
          )
            return null;
          const external = await fullAccessFiles.fileEditBatchTarget(request, context, batch);
          if (external !== undefined) return external;
          const { binding, root } = await resolveSessionExecutionRoot(runtime, request);
          const files = createWorkspaceFiles(await workspaceFileOptions(root, binding));
          try {
            return await fileEditBatchTarget(request.input, context, files, root, batch);
          } finally {
            await files.close();
          }
        },
        async readFiles(request) {
          const runtime = options.runtime();
          const session = await runtime.getSession(request.sessionId);
          const workspace = session && (await runtime.getWorkspace(session.workspaceId));
          if (!session || session.deletedAt !== null || !workspace) fail('file_scope_unavailable');
          if (
            (await images.describeRequest(request)) ||
            (await planFiles.describeRequest(request)) ||
            (await inputFiles.describeRequest(request))
          )
            fail('file_scope_unavailable');
          const external = await fullAccessFiles.openExternalGrantLocation(request);
          if (external) return { workspaceId: workspace.id, ...external };
          const { binding, root } = await resolveSessionExecutionRoot(runtime, request);
          return {
            workspaceId: workspace.id,
            root,
            files: createWorkspaceFiles(await workspaceFileOptions(root, binding)),
          };
        },
      }),
    ],
    workspaceMutationPolicy,
    isPlanFileEdit: planFiles.isPlanFileEdit,
    async describeSavedAttachment(
      request: import('@kite-ai/agent/extensions').AuthorizationRequest,
    ) {
      return (
        (await images.describeRequest(request, true)) ?? inputFiles.describeRequest(request, true)
      );
    },
    async inspectReviewTarget(
      request: import('@kite-ai/agent/extensions').AuthorizationRequest,
    ): Promise<Json | null> {
      if (
        request.kind !== 'tool' ||
        request.definitionId !== 'files.read' ||
        request.definitionVersion !== '5'
      )
        return null;
      const input = object(request.input);
      if (typeof input?.path !== 'string') return null;
      let native: ReturnType<typeof createWorkspaceFiles> | undefined;
      try {
        const runtime = options.runtime();
        const session = await runtime.getSession(request.sessionId);
        const workspace = session && (await runtime.getWorkspace(session.workspaceId));
        if (!session || session.deletedAt !== null || !workspace) return null;
        const { binding, root } = await resolveSessionExecutionRoot(runtime, request);
        native = createWorkspaceFiles(await workspaceFileOptions(root, binding));
        const relativePath = native.relativePath(input.path);
        const identity = await native.inspectIdentity(relativePath);
        const rootIdentity = await native.inspectRootIdentity?.();
        request.signal.throwIfAborted();
        if (!identity.file || !rootIdentity) return null;
        return {
          kind: 'native_workspace_file_identity',
          workspaceId: workspace.id,
          workspaceRoot: root,
          path: relativePath,
          canonicalPath: resolve(root, relativePath),
          rootIdentity: { ...rootIdentity },
          parentIdentity: { ...identity.parent },
          fileIdentity: { ...identity.file },
        };
      } catch {
        request.signal.throwIfAborted();
        return null;
      } finally {
        await native?.close();
      }
    },
    async describeRequest(
      request: import('@kite-ai/agent/extensions').AuthorizationRequest,
      policy?: Readonly<PermissionPolicySnapshot>,
      reviewExternal = false,
    ) {
      const skillFile = await skillFiles?.describeRequest(request);
      if (skillFile) return skillFile;
      // A separate Files grant to the job's private HTML is not required for
      // delivery. Never grant the profile, or trust a scratch-looking filename.
      if (
        policy?.mode === 'auto' &&
        request.kind === 'tool' &&
        request.definitionId === 'files.read' &&
        request.definitionVersion === '5'
      ) {
        const path = object(request.input)?.path;
        if (typeof path === 'string' && isAbsolute(path) && /\.html?$/iu.test(path)) {
          const scope = await options.scratchRoot?.(request);
          request.signal.throwIfAborted();
          if (scope && isRelativeDescendant(relative(scope.root, path)))
            return {
              kind: request.kind,
              definitionId: request.definitionId,
              definitionVersion: request.definitionVersion,
              revision: scope.revision,
              effects: ['read'] as const,
              safeRead: false,
              hardAllowed: false,
              denialReason: 'private_html_preview',
            };
        }
      }
      const special =
        (await images.describeRequest(
          request,
          false,
          policy?.mode === 'accept_edits' ? 'manual' : reviewExternal,
        )) ??
        (await planFiles.describeRequest(request)) ??
        (await inputFiles.describeRequest(request));
      if (special)
        return policy?.mode === 'auto' && request.definitionId === 'files.read'
          ? { ...special, safeRead: false }
          : special;
      return (
        (await fullAccessFiles.describeRequest(request, policy)) ??
        (await fullAccessFiles.describeReadRequest(request))
      );
    },
  };
}

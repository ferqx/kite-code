import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { ArtifactReadInput } from '../artifact-port';
import { CONTEXT_ESTIMATE_VERSION } from '../context-estimate';
import { inputFileContent, inputFileReferences } from '../input-files';
import { decodeInputImage, inputImages } from '../input-images';
import {
  type PrepareWorkingInputsRequest,
  type WorkingInputAttachment,
  workingInputPath,
  workingInputUri,
} from '../input-working-files';
import { canonicalJson } from '../json';
import { semanticDigestBytes } from '../model-body/digest';
import type { SelectedImageRead, SourceListing } from '../model-body/selected-image-source';
import {
  listSelectedImageSources as listStoredImageSources,
  readSelectedImageMembers as readStoredSelectedImageMembers,
} from '../model-body/selected-image-source';
import { assertModelOutputScope, readModelOutput as readStoredModelOutput } from '../model-output';
import type { InputFileImport } from '../storage/input-file-imports';
import type { Store, TurnContextEstimate } from '../storage/port';
import { AgentError, type Json, type MessageRecord } from '../storage/types';
import { observeTurnContext } from '../turn-context-work';
import {
  type WebSearchEvidenceBlock,
  type WebSearchEvidenceScope,
  WebSearchEvidenceWriter,
} from '../web-search-evidence';
import type { ModelOutputSnapshot } from './contracts';
import type { AgentRuntime } from './core';

export function publishWebSearchEvidence(
  this: AgentRuntime,
  scope: WebSearchEvidenceScope,
  block: WebSearchEvidenceBlock,
) {
  if (!this.options.artifacts) throw new AgentError('artifact_content_unavailable');
  return new WebSearchEvidenceWriter(this.options.store, this.options.artifacts, scope).append(
    block,
  );
}

export async function readModelOutput(
  this: AgentRuntime,
  input: Parameters<Store['getModelOutputSnapshot']>[0] & { signal?: AbortSignal },
): Promise<ModelOutputSnapshot> {
  const { signal, ...scope } = input;
  signal?.throwIfAborted();
  const snapshot = await this.options.store.getModelOutputSnapshot(scope);
  return this.readSealedModelOutput(snapshot, signal);
}

export async function readSealedModelOutput(
  this: AgentRuntime,
  snapshot: import('../storage/types').StoredModelOutput,
  signal?: AbortSignal,
): Promise<ModelOutputSnapshot> {
  signal?.throwIfAborted();
  if (snapshot.output && snapshot.output.complete !== snapshot.complete)
    throw new AgentError('model_output_invalid');
  const scope = {
    storeId: snapshot.originStoreId,
    sessionId: snapshot.identity.sessionId,
    subjectId: snapshot.subjectId,
    executionId: snapshot.identity.executionId,
  };
  // The index verifies the chain against its head. Bind that head to the
  // caller's snapshot before handing it to the optional batch reader.
  if (snapshot.output && !snapshot.complete) assertModelOutputScope(snapshot.output.head, scope);
  const prefix =
    snapshot.output && !snapshot.complete
      ? await this.options.artifacts?.readModelOutputChain?.({
          expectedStoreId: snapshot.storeId,
          output: snapshot.output,
          signal,
        })
      : null;
  const fullOutput =
    prefix ??
    (snapshot.output
      ? await readStoredModelOutput(
          snapshot.output,
          scope,
          (reference) => this.readBody(reference, signal, snapshot.storeId),
          signal,
        )
      : {
          content: snapshot.content,
          reasoning: snapshot.reasoning,
          toolCalls: snapshot.toolCalls,
          complete: snapshot.complete,
        });
  signal?.throwIfAborted();
  // Hash the public projection itself; private replay metadata must not make
  // the HTTP schema change the body after its digest has been computed.
  const output = {
    content: fullOutput.content,
    reasoning: fullOutput.reasoning,
    toolCalls: fullOutput.toolCalls.map(({ id, name, arguments: args }) => ({
      id,
      name,
      arguments: args,
    })),
    complete: fullOutput.complete,
  };
  const bytes = Buffer.from(canonicalJson(output as unknown as Json));
  const { modelId: _modelId, confirmation: _confirmation, ...identity } = snapshot.identity;
  return {
    ...identity,
    storeId: snapshot.storeId,
    snapshotCursor: snapshot.snapshotCursor,
    bodyHash: await semanticDigestBytes(bytes, signal),
    bodyBytes: String(bytes.byteLength),
    contentBytes: String(Buffer.byteLength(output.content)),
    reasoningBytes: String(Buffer.byteLength(output.reasoning)),
    output,
  };
}

export async function uploadInputFile(
  this: AgentRuntime,
  input: import('../storage/input-file-imports').InputFileImportScope & {
    name: string;
    mediaType: string;
    content: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
    expectedContent?: { size: string; hash: string };
    signal?: AbortSignal;
  },
): Promise<import('../storage/types').InputFileReference> {
  if (this.closing) throw new AgentError('service_draining');
  const artifacts = this.options.artifacts;
  if (!artifacts?.publishStream) throw new AgentError('artifact_stream_unavailable');
  input.signal?.throwIfAborted();
  if (
    !/^[A-Za-z0-9_-]{1,100}$/.test(input.id) ||
    !input.name ||
    input.name.length > 512 ||
    !input.mediaType ||
    input.mediaType.length > 256
  )
    throw new AgentError('input_file_invalid');
  const scope = {
    expectedStoreId: input.expectedStoreId,
    sessionId: input.sessionId,
    subjectId: input.subjectId,
    id: input.id,
  };
  const prior = await this.options.store.getInputFileImport(scope);
  if (prior?.state === 'released') throw new AgentError('input_file_released');
  // The initial transport ceiling is explicit, independent of image limits. Enforce it
  // while consuming the producer; no full Base64 or request-body allocation is needed.
  async function* limited() {
    let size = 0;
    const hash = createHash('sha256');
    for await (const chunk of input.content) {
      input.signal?.throwIfAborted();
      if (!(chunk instanceof Uint8Array)) throw new AgentError('input_file_invalid');
      size += chunk.byteLength;
      if (size > 256 * 1024 * 1024) throw new AgentError('input_file_too_large');
      hash.update(chunk);
      yield chunk;
    }
    input.signal?.throwIfAborted();
    if (
      input.expectedContent &&
      (String(size) !== input.expectedContent.size ||
        hash.digest('hex') !== input.expectedContent.hash)
    )
      throw new AgentError('input_file_content_mismatch');
  }
  const reference = await artifacts.publishStream({
    ...scope,
    refId: `input-file-${input.id}`,
    scope: { kind: 'session', id: input.sessionId },
    mediaType: input.mediaType,
    content: limited(),
    signal: input.signal,
  });
  const imported = await this.options.store.registerInputFileImport({
    ...scope,
    name: input.name,
    reference,
  });
  return {
    name: imported.name,
    uri: imported.uri,
    reference: { ...imported.reference, scope: { kind: 'session', id: imported.sessionId } },
  };
}

export async function prepareInputFromOutput(
  this: AgentRuntime,
  input: {
    expectedStoreId: string;
    targetSessionId: string;
    subjectId: string;
    importId: string;
    source: import('../output-files').OutputFileTarget;
    preparationId: string;
    signal?: AbortSignal;
  },
): Promise<import('../storage/types').InputFileReference> {
  if (
    input.source.storeId !== input.expectedStoreId ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(input.preparationId)
  )
    throw new AgentError('input_file_scope_denied');
  const resolved = await this.resolveOutputFile({
    expectedStoreId: input.expectedStoreId,
    sessionId: input.source.sessionId,
    subjectId: input.subjectId,
    target: input.source,
  });
  const stream = await this.readArtifactStream({
    expectedStoreId: input.expectedStoreId,
    sessionId: resolved.reference.sessionId,
    subjectId: input.subjectId,
    refId: resolved.reference.id,
    scope: resolved.reference.scope,
    signal: input.signal,
  });
  return this.uploadInputFile({
    expectedStoreId: input.expectedStoreId,
    sessionId: input.targetSessionId,
    subjectId: input.subjectId,
    id: input.importId,
    name: resolved.name,
    mediaType: resolved.reference.mediaType,
    content: stream.content,
    expectedContent: { hash: resolved.reference.hash, size: resolved.reference.size },
    signal: input.signal,
  });
}

export async function prepareWorkingInputs(
  this: AgentRuntime,
  input: PrepareWorkingInputsRequest,
  startup?: { startupWorktreeCommandId: string; ownerId: string },
) {
  if (!this.options.workingInputFiles) throw new AgentError('input_preparation_unavailable');
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(input.commandId))
    throw new AgentError('input_preparation_invalid');
  const command = {
    expectedStoreId: input.expectedStoreId,
    sessionId: input.targetSessionId,
    subjectId: input.subjectId,
    commandId: input.commandId,
    ...(startup && { startupWorktreeOwnerId: startup.ownerId }),
  };
  if (startup) {
    const attempt = await this.options.store.getStartupWorktree(command);
    if (
      !attempt ||
      attempt.commandId !== startup.startupWorktreeCommandId ||
      canonicalJson((attempt.request?.files ?? []) as unknown as Json) !==
        canonicalJson(input.files as unknown as Json)
    )
      throw new AgentError('input_preparation_scope_denied');
  }
  const root = await this.options.store.getWorkingInputRoot(command);
  for (const file of inputFileReferences(input.files)) {
    if (!file.reference) throw new AgentError('input_file_invalid');
    const scope = {
      expectedStoreId: input.expectedStoreId,
      sessionId: input.targetSessionId,
      subjectId: input.subjectId,
      id: file.reference.id.slice('input-file-'.length),
    };
    const imported = await this.options.store.getInputFileImport(scope);
    if (
      !imported ||
      imported.state === 'released' ||
      imported.name !== file.name ||
      canonicalJson(imported.reference as unknown as Json) !==
        canonicalJson(file.reference as unknown as Json)
    )
      throw new AgentError('input_file_scope_denied');
    const preparation = {
      ...command,
      importId: imported.id,
    };
    const existing = await this.options.store.getWorkingInput(preparation);
    const relativePath = workingInputPath(preparation, imported.name);
    const runtime = this;
    const identities = await this.options.workingInputFiles.materialize({
      rootUri: root.rootUri,
      relativePath,
      reference: imported.reference,
      existing,
      ...(root.identity && { expectedRootIdentity: root.identity }),
      ...(startup && {
        stageStartupTemporary: (staged) =>
          this.options.store.recordStartupWorkingInputStaging({
            ...preparation,
            startupWorktreeOwnerId: startup.ownerId,
            staged,
          }),
      }),
      signal: input.signal,
      async *content() {
        const stream = await runtime.readArtifactStream({
          expectedStoreId: input.expectedStoreId,
          sessionId: input.targetSessionId,
          subjectId: input.subjectId,
          refId: imported.reference.id,
          scope: imported.reference.scope,
          signal: input.signal,
        });
        yield* stream.content;
      },
    });
    await this.options.store.registerWorkingInput({
      ...preparation,
      ...(root.identity && { executionRootIdentity: root.identity }),
      record: {
        commandId: input.commandId,
        importId: imported.id,
        inputRefId: imported.reference.id,
        workingRelativePath: relativePath,
        workspaceRootUri: root.rootUri,
        state: 'ready',
        ...identities,
      },
    });
  }
  return { files: structuredClone(input.files) };
}

export function getInputFileImport(
  this: AgentRuntime,
  input: import('../storage/input-file-imports').InputFileImportScope,
) {
  return this.options.store.getInputFileImport(input);
}

export async function projectModelInputFileContent(
  this: AgentRuntime,
  message: Pick<MessageRecord, 'role' | 'sessionId' | 'content' | 'files'>,
  expectedStoreId: string,
  subjectId?: string,
): Promise<string> {
  if (message.files === undefined) return message.content;
  if (message.role !== 'user') throw new AgentError('input_file_invalid');
  const files = [];
  for (const file of inputFileReferences(message.files)) {
    if (!file.reference) {
      files.push(file);
      continue;
    }
    if (
      !subjectId ||
      file.reference.subjectId !== subjectId ||
      file.reference.sessionId !== message.sessionId
    )
      throw new AgentError('input_file_scope_denied');
    const imported = await this.options.store.getInputFileImport({
      expectedStoreId,
      sessionId: message.sessionId,
      subjectId,
      id: file.reference.id.slice('input-file-'.length),
    });
    if (
      imported?.state !== 'bound' ||
      imported.name !== file.name ||
      canonicalJson(imported.reference as unknown as Json) !==
        canonicalJson(file.reference as unknown as Json)
    )
      throw new AgentError('input_file_scope_denied');
    const working = imported.boundCommandId
      ? await this.options.store.getWorkingInput({
          expectedStoreId,
          sessionId: message.sessionId,
          subjectId,
          commandId: imported.boundCommandId,
          importId: imported.id,
        })
      : null;
    if (working && working.state !== 'bound') throw new AgentError('input_preparation_conflict');
    // Keep the private immutable reference internal; only the selected working path is projected.
    const uri = working ? workingInputUri(working) : imported.uri;
    files.push({ name: file.name, uri });
  }
  return inputFileContent(message.content, files);
}

export async function resolveInputFile(
  this: AgentRuntime,
  input: {
    expectedStoreId: string;
    sessionId: string;
    subjectId: string;
    uri: string;
    signal?: AbortSignal;
  },
): Promise<InputFileImport | null> {
  return this.findSelectedInputFile(input, (imported) =>
    imported.uri === input.uri ? imported : null,
  );
}

export async function resolveWorkingInputFile(
  this: AgentRuntime,
  input: {
    expectedStoreId: string;
    sessionId: string;
    subjectId: string;
    contextSelectionId: string;
    uri: string;
    signal?: AbortSignal;
  },
): Promise<WorkingInputAttachment | null> {
  const requestedPath = fileURLToPath(input.uri);
  return visitWorkingInputs(this, input, (item) =>
    fileURLToPath(workingInputUri(item.working)) === requestedPath ? item : null,
  );
}

/** Only explicitly attached working files on complete user messages of this live Run. */
export async function selectedWorkingInputs(
  this: AgentRuntime,
  input: Omit<Parameters<typeof resolveWorkingInputFile>[0], 'uri'> & { runId: string },
) {
  const selected = new Map<string, WorkingInputAttachment['working']>();
  await visitWorkingInputs(this, { ...input, workingInputRunId: input.runId }, (item) => {
    if (
      item.imported.sessionId === input.sessionId &&
      item.imported.originStoreId === input.expectedStoreId
    )
      selected.set(item.working.workingRelativePath, item.working);
    return null;
  });
  return [...selected.values()];
}

function visitWorkingInputs(
  runtime: AgentRuntime,
  input: Omit<Parameters<typeof resolveWorkingInputFile>[0], 'uri'> & {
    workingInputRunId?: string;
  },
  match: (item: WorkingInputAttachment) => WorkingInputAttachment | null,
) {
  return runtime.findSelectedInputFile(input, async (imported, inheritedWorking) => {
    if (
      !imported.boundCommandId ||
      (inheritedWorking === undefined && imported.originStoreId !== input.expectedStoreId)
    )
      return null;
    const preparation = {
      expectedStoreId: inheritedWorking ? imported.originStoreId : input.expectedStoreId,
      sessionId: imported.sessionId,
      subjectId: input.subjectId,
      commandId: imported.boundCommandId,
      importId: imported.id,
    };
    const working =
      inheritedWorking === undefined
        ? await runtime.options.store.getWorkingInput(preparation)
        : inheritedWorking;
    if (
      working?.state !== 'bound' ||
      working.commandId !== preparation.commandId ||
      working.importId !== preparation.importId ||
      working.inputRefId !== imported.reference.id ||
      working.workingRelativePath !== workingInputPath(preparation, imported.name)
    )
      return null;
    return match({ imported, working, contextSelectionId: input.contextSelectionId });
  });
}

export function releaseInputFileImport(
  this: AgentRuntime,
  input: import('../storage/input-file-imports').InputFileImportScope,
) {
  if (this.closing) throw new AgentError('service_draining');
  return this.options.store.releaseInputFileImport(input);
}

export async function uploadInputImage(
  this: AgentRuntime,
  input: {
    expectedStoreId: string;
    sessionId: string;
    subjectId: string;
    id: string;
    name: string;
    mediaType: string;
    data: string;
  },
): Promise<import('../storage/types').InputImage> {
  if (this.closing) throw new AgentError('service_draining');
  if (!this.options.artifacts) throw new AgentError('artifact_content_unavailable');
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(input.id) || !input.name || input.name.length > 512)
    throw new AgentError('input_image_invalid');
  await this.options.store.getArtifactReference({
    expectedStoreId: input.expectedStoreId,
    sessionId: input.sessionId,
    subjectId: input.subjectId,
    refId: `input-image-${input.id}`,
    scope: { kind: 'session', id: input.sessionId },
  });
  const content = decodeInputImage(input.data, input.mediaType);
  const reference = await this.options.artifacts.publish({
    expectedStoreId: input.expectedStoreId,
    sessionId: input.sessionId,
    subjectId: input.subjectId,
    refId: `input-image-${input.id}`,
    scope: { kind: 'session', id: input.sessionId },
    content,
    mediaType: input.mediaType,
  });
  return inputImages([{ name: input.name, reference }])[0]!;
}

export function listSelectedImageSources(
  this: AgentRuntime,
  input: SourceListing,
  signal?: AbortSignal,
) {
  return listStoredImageSources(this.options.store, input, signal);
}

export function readSelectedImageMembers(
  this: AgentRuntime,
  input: SelectedImageRead,
  signal?: AbortSignal,
) {
  return readStoredSelectedImageMembers(
    this.options.store,
    (r) => this.readArtifact(r),
    input,
    signal,
  );
}

export async function readArtifact(this: AgentRuntime, input: ArtifactReadInput) {
  const { signal, ...referenceInput } = input;
  signal?.throwIfAborted();
  if (input.refId.startsWith('model-output-')) throw new AgentError('artifact_scope_denied');
  if (!this.options.artifacts) throw new AgentError('artifact_content_unavailable');
  const legacyBody = input.refId.startsWith('model-body-');
  const reference = legacyBody
    ? await this.options.store.getLegacyReviewArtifactReference(referenceInput)
    : await this.options.store.getArtifactReference(referenceInput);
  signal?.throwIfAborted();
  if (!reference)
    throw new AgentError(legacyBody ? 'artifact_scope_denied' : 'artifact_reference_not_found');
  // Model transport bodies are private even when their immutable IDs can be inferred.
  // Internal replay uses readBody, never this public download entry point.
  if (reference.mediaType === 'application/vnd.kite.model-output+json')
    throw new AgentError('artifact_scope_denied');
  return { reference, content: await this.options.artifacts.read(input) };
}

export async function readArtifactStream(this: AgentRuntime, input: ArtifactReadInput) {
  if (this.resourceAdmissionClosed) throw new AgentError('runtime_draining');
  input = { ...input, scope: { ...input.scope } };
  input.signal?.throwIfAborted();
  if (input.refId.startsWith('model-output-')) throw new AgentError('artifact_scope_denied');
  const artifacts = this.options.artifacts;
  if (!artifacts?.readStream) throw new AgentError('artifact_stream_unavailable');
  const { signal, ...referenceInput } = input;
  const legacyBody = input.refId.startsWith('model-body-');
  const reference = legacyBody
    ? await this.options.store.getLegacyReviewArtifactReference(referenceInput)
    : await this.options.store.getArtifactReference(referenceInput);
  if (!reference)
    throw new AgentError(legacyBody ? 'artifact_scope_denied' : 'artifact_reference_not_found');
  if (reference.mediaType === 'application/vnd.kite.model-output+json')
    throw new AgentError('artifact_scope_denied');
  const runtime = this;
  let consumed = false;
  return {
    reference,
    content: {
      async *[Symbol.asyncIterator]() {
        if (consumed) throw new AgentError('artifact_stream_consumed');
        consumed = true;
        if (runtime.resourceAdmissionClosed) throw new AgentError('runtime_draining');
        runtime.resourceUsers++;
        try {
          yield* artifacts.readStream!(input);
        } finally {
          if (--runtime.resourceUsers === 0) {
            for (const wake of runtime.resourceWaiters) wake();
            runtime.resourceWaiters.clear();
          }
        }
      },
    },
  };
}

export function beginHostMutation(
  this: AgentRuntime,
  input: Parameters<Store['beginHostMutation']>[0],
) {
  return this.options.store.beginHostMutation(input);
}

export function finishHostMutation(
  this: AgentRuntime,
  input: Parameters<Store['finishHostMutation']>[0],
) {
  return this.options.store.finishHostMutation(input);
}

export function readHostControl(
  this: AgentRuntime,
  input: Parameters<Store['readHostControl']>[0],
) {
  return this.options.store.readHostControl(input);
}

export function listPermissionGrants(
  this: AgentRuntime,
  input: Parameters<Store['listPermissionGrants']>[0],
) {
  return this.options.store.listPermissionGrants(input);
}

export function clearPermissionGrants(
  this: AgentRuntime,
  input: Parameters<Store['clearPermissionGrants']>[0],
) {
  if (this.closing) throw new AgentError('service_draining');
  return this.options.store.clearPermissionGrants(input);
}

export function getHostMutation(
  this: AgentRuntime,
  input: Parameters<Store['getHostMutation']>[0],
) {
  return this.options.store.getHostMutation(input);
}

export function getInteraction(this: AgentRuntime, input: Parameters<Store['getInteraction']>[0]) {
  return this.options.store.getInteraction(input);
}

export function listInteractions(
  this: AgentRuntime,
  input: Parameters<Store['listInteractions']>[0],
) {
  return this.options.store.listInteractions(input);
}

export async function listPendingInputs(
  this: AgentRuntime,
  input: Parameters<Store['listPendingInputs']>[0],
) {
  if ((await this.options.store.getMetadata()).storeId !== input.expectedStoreId)
    throw new AgentError('store_identity_mismatch');
  const session = await this.options.store.getSession(input.sessionId);
  if (!session) throw new AgentError('session_not_found');
  if (session.parentSessionId !== null) throw new AgentError('group_root_required');
  return this.options.store.listPendingInputs(input);
}

export async function getPendingInputQueue(
  this: AgentRuntime,
  input: Parameters<Store['getPendingInputQueue']>[0],
) {
  if ((await this.options.store.getMetadata()).storeId !== input.expectedStoreId)
    throw new AgentError('store_identity_mismatch');
  const session = await this.options.store.getSession(input.sessionId);
  if (!session) throw new AgentError('session_not_found');
  if (session.parentSessionId !== null) throw new AgentError('group_root_required');
  return this.options.store.getPendingInputQueue(input);
}

export function withdrawPendingInput(
  this: AgentRuntime,
  input: Parameters<Store['withdrawPendingInput']>[0],
) {
  if (this.closing) throw new AgentError('service_draining');
  return this.options.store.withdrawPendingInput(input);
}

export function reorderPendingInputs(
  this: AgentRuntime,
  input: Parameters<Store['reorderPendingInputs']>[0],
) {
  if (this.closing) throw new AgentError('service_draining');
  return this.options.store.reorderPendingInputs(input);
}

export function readOriginalRunSelection(
  this: AgentRuntime,
  input: Parameters<Store['readOriginalRunSelection']>[0],
) {
  return this.options.store.readOriginalRunSelection(input);
}

export function readOriginalAgentReport(
  this: AgentRuntime,
  input: Parameters<Store['readOriginalAgentReport']>[0],
) {
  return this.options.store.readOriginalAgentReport(input);
}

export function getSelectedContext(
  this: AgentRuntime,
  input: Parameters<Store['getSelectedContext']>[0],
) {
  return this.options.store.getSelectedContext(input);
}

export async function readContextEstimate(
  this: AgentRuntime,
  input: Parameters<Store['readSavedTurnContext']>[0] & {
    includeBreakdown?: boolean;
    signal?: AbortSignal;
  },
): Promise<TurnContextEstimate> {
  const { signal, includeBreakdown, atTurnEnd, ...scope } = input;
  const present = ({
    breakdown,
    accountingVersion: _derivedVersion,
    ...estimate
  }: TurnContextEstimate) =>
    includeBreakdown && breakdown ? { ...estimate, breakdown } : estimate;
  signal?.throwIfAborted();
  const store = (await this.options.conversationReads?.estimates()) ?? this.options.store;
  const saved = await store.readSavedTurnContext({ ...scope, atTurnEnd });
  signal?.throwIfAborted();
  const stale =
    saved && !saved.origin && saved.accountingVersion !== CONTEXT_ESTIMATE_VERSION
      ? saved
      : undefined;
  if (saved && !stale) return present(saved);
  if (stale) {
    // Legacy numbers are only lazily replaced while the original selection
    // remains validated as current by the Store. Historical immutable receipts
    // with later edits/selections cannot be recomputed from today's history.
    const current = atTurnEnd
      ? await store.readSavedTurnContext({ ...scope, atTurnEnd: false })
      : stale;
    if (!current || current.contextSelectionId !== stale.contextSelectionId) return present(stale);
    try {
      const key = canonicalJson([
        CONTEXT_ESTIMATE_VERSION,
        scope.expectedStoreId,
        scope.sessionId,
        scope.subjectId,
        scope.executionId,
      ]);
      const refreshed = await observeTurnContext(
        this.contextWork.run(`estimate-upgrade:${key}`, async (workSignal) => {
          const before = await store.getContextObservationRevision(scope);
          const cached = this.contextForecasts.get(key);
          if (cached?.revision === before.revision) return cached.estimate;
          const projected = await this.forecastContextEstimate(scope, true, workSignal);
          const after = await store.getContextObservationRevision(scope);
          const stillCurrent = await store.readSavedTurnContext({ ...scope, atTurnEnd: false });
          if (
            before.revision !== after.revision ||
            !stillCurrent ||
            projected.contextSelectionId !== stale.contextSelectionId ||
            projected.runId !== stale.runId ||
            projected.modelInputExecutionId !== stale.modelInputExecutionId ||
            projected.modelId !== stale.modelId ||
            projected.origin
          )
            throw new AgentError('context_estimate_changed');
          this.contextForecasts.set(key, { revision: after.revision, estimate: projected });
          if (this.contextForecasts.size > 64)
            this.contextForecasts.delete(this.contextForecasts.keys().next().value!);
          return projected;
        }),
        signal,
      );
      return present(
        atTurnEnd
          ? {
              ...refreshed,
              highWaterSeq: stale.highWaterSeq,
              snapshotCursor: stale.snapshotCursor,
              cumulativeUsage: stale.cumulativeUsage,
            }
          : refreshed,
      );
    } catch (error) {
      signal?.throwIfAborted();
      // A transient missing artifact/old formatter is not grounds to invent a number.
      if (!(error instanceof AgentError)) throw error;
      return present(stale);
    }
  }
  if (!this.options.deferTurnContext) {
    if (atTurnEnd) throw new AgentError('context_estimate_unavailable');
    return present(await this.forecastContextEstimate(scope, includeBreakdown, signal));
  }
  const pending = await store.readPendingTurnContext(scope);
  signal?.throwIfAborted();
  if (pending) {
    await observeTurnContext(this.materializeTurnContext(pending), signal);
    signal?.throwIfAborted();
    const estimate = await store.readSavedTurnContext({ ...scope, atTurnEnd });
    if (estimate) return present(estimate);
  }
  if (atTurnEnd) throw new AgentError('context_estimate_unavailable');
  const key = canonicalJson([
    scope.expectedStoreId,
    scope.sessionId,
    scope.subjectId,
    scope.executionId,
  ]);
  const result = await observeTurnContext(
    this.contextWork.run(`forecast:${key}`, async (workSignal) => {
      const before = await store.getContextObservationRevision(scope);
      const cached = this.contextForecasts.get(key);
      if (cached?.revision === before.revision) {
        return {
          ...cached.estimate,
          highWaterSeq: before.highWaterSeq,
          snapshotCursor: before.snapshotCursor,
        };
      }
      const projection = await this.forecastContextEstimate(scope, true, workSignal);
      const after = await store.getContextObservationRevision(scope);
      if (before.revision !== after.revision) throw new AgentError('context_estimate_changed');
      if (projection.origin) return projection;
      const estimate = {
        ...projection,
        highWaterSeq: after.highWaterSeq,
        snapshotCursor: after.snapshotCursor,
      };
      this.contextForecasts.delete(key);
      this.contextForecasts.set(key, { revision: after.revision, estimate });
      if (this.contextForecasts.size > 64)
        this.contextForecasts.delete(this.contextForecasts.keys().next().value!);
      return estimate;
    }),
    signal,
  );
  return present(result);
}

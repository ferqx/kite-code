import type { ModelRequest } from '@kite-ai/ai';
import { trajectoryAttributesSchemas } from '@kite-ai/trajectory';
import { semanticReviewContent, semanticReviewContext } from '../authorization-review-context';
import { canonicalJson } from '../json';
import { bodyReference, jsonBody, persistedModelRequest } from '../model-body';
import { semanticDigestBytes } from '../model-body/digest';
import { modelOutputReference } from '../model-output';
import { modelInputMetadata } from '../model-snapshot';
import { modelToolMessages } from '../model-tools';
import type { Store } from '../storage/port';
import { AgentError, type ExecutionRecord, type Json } from '../storage/types';
import { sealedModelTrajectoryDisplay } from '../trajectory/display';
import {
  contextEvidence,
  evidenceObject,
  fileChangeEvidence,
  interactionEvidence,
  toolResultEvidence,
} from '../trajectory/evidence-projection';
import type { WebSearchEvidenceScope } from '../web-search-evidence';
import { readWebSearchEvidence as readStoredWebSearchEvidence } from '../web-search-evidence';
import type { ModelInputSnapshot } from './contracts';
import type { AgentRuntime } from './core';

export async function readModelInput(
  this: AgentRuntime,
  input: Parameters<Store['getModelInputSnapshot']>[0] & { signal?: AbortSignal },
): Promise<ModelInputSnapshot> {
  return this.publicModelInput(await this.readOriginalModelInput(input), input.signal);
}

export async function publicModelInput(
  this: AgentRuntime,
  original: ModelInputSnapshot & { authorizationCheck: { sourceIds: [string, string] } | null },
  signal?: AbortSignal,
): Promise<ModelInputSnapshot> {
  const { authorizationCheck: check, ...snapshot } = original;
  let changed = false;
  const request = {
    ...snapshot.request,
    ...('toolSurface' in (snapshot.metadata.context ?? {})
      ? { tools: snapshot.metadata.context!.toolSurface! }
      : {}),
    messages: modelToolMessages(snapshot.request.messages).map(({ continuation, ...message }) => {
      changed ||= continuation !== undefined;
      // Only this saved internal check identifies its private input projection.
      if (
        check &&
        message.role === 'user' &&
        canonicalJson(message.sourceIds as unknown as Json) === canonicalJson(check.sourceIds)
      ) {
        let content = semanticReviewContent(message.content);
        if (content.startsWith('{')) {
          const payload = JSON.parse(content) as Record<string, Json>;
          if (Object.hasOwn(payload, 'decisionContext'))
            content = canonicalJson({
              ...payload,
              decisionContext: semanticReviewContext(payload.decisionContext!),
            });
        }
        changed ||= content !== message.content;
        message.content = content;
      }
      return message;
    }),
  };
  signal?.throwIfAborted();
  changed ||=
    request.tools !== snapshot.request.tools ||
    canonicalJson(request.messages as unknown as Json) !==
      canonicalJson(snapshot.request.messages as unknown as Json);
  if (!changed) return snapshot;
  let metadata = snapshot.metadata;
  if (metadata.context && 'toolSurface' in metadata.context) {
    const {
      toolSurface: _privateSurface,
      toolBindingIds: _privateBindings,
      ...context
    } = metadata.context;
    metadata = { ...metadata, context };
  }
  // Public digest describes the public body; original receipt verification stays private above.
  const bytes = Buffer.from(canonicalJson(request as unknown as Json));
  const bodyHash = await semanticDigestBytes(bytes, signal);
  signal?.throwIfAborted();
  return { ...snapshot, request, metadata, bodyHash, bodyBytes: String(bytes.byteLength) };
}

/** Internal replay retains opaque transport state; the public Inspector omits it. */
export async function readOriginalModelInput(
  this: AgentRuntime,
  input: Parameters<Store['getModelInputSnapshot']>[0] & { signal?: AbortSignal },
): Promise<
  ModelInputSnapshot & {
    authorizationCheck: { sourceIds: [string, string] } | null;
  }
> {
  const { signal, ...scope } = input;
  signal?.throwIfAborted();
  const snapshot = await this.options.store.getModelInputSnapshot(scope);
  return this.readSealedModelInput(snapshot, signal);
}

export async function readSealedModelInput(
  this: AgentRuntime,
  snapshot: import('../storage/types').StoredModelInput,
  signal?: AbortSignal,
): Promise<ModelInputSnapshot & { authorizationCheck: { sourceIds: [string, string] } | null }> {
  signal?.throwIfAborted();
  const stored = snapshot.input;
  if (!stored || typeof stored !== 'object' || Array.isArray(stored))
    throw new AgentError('model_input_unavailable');
  const body = bodyReference(stored.body);
  let request: ModelRequest;
  let hash: string;
  let size: string;
  if (body) {
    const ref = body.reference;
    if (
      ref.storeId !== snapshot.originStoreId ||
      ref.sessionId !== snapshot.identity.sessionId ||
      ref.subjectId !== snapshot.subjectId ||
      ref.scope.kind !== 'session' ||
      ref.scope.id !== snapshot.identity.sessionId ||
      ref.mediaType !== 'application/json'
    )
      throw new AgentError('model_body_invalid');
    request = persistedModelRequest(jsonBody(await this.readBody(ref, signal, snapshot.storeId)));
    if (
      request.modelId !== stored.modelId ||
      request.requestId !== stored.requestId ||
      canonicalJson(
        request.tools.map((tool) => ({ id: tool.id, definitionVersion: tool.definitionVersion })),
      ) !== canonicalJson(stored.tools!)
    )
      throw new AgentError('model_body_invalid');
    hash = ref.hash;
    size = ref.size;
    if (snapshot.identity.confirmation === 'succeeded' && snapshot.receiptInputHash !== hash)
      throw new AgentError('model_body_receipt_invalid');
  } else {
    const {
      authorizationCheckBindingDigest: _binding,
      internalModelBindingDigest: _internalBinding,
      ...raw
    } = stored;
    const actual = snapshot.identity.runId === null ? raw : stored;
    request = persistedModelRequest(actual);
    const bytes = Buffer.from(canonicalJson(actual));
    hash = await semanticDigestBytes(bytes, signal);
    size = String(bytes.byteLength);
  }
  if (
    request.requestId !== snapshot.identity.executionId ||
    request.modelId !== snapshot.identity.modelId
  )
    throw new AgentError('model_body_invalid');
  let metadata = snapshot.metadata;
  if (
    metadata &&
    typeof metadata === 'object' &&
    !Array.isArray(metadata) &&
    metadata.version === 1 &&
    'body' in metadata
  ) {
    const sealed = bodyReference(metadata.body);
    if (
      Object.keys(metadata).some((key) => !['version', 'body', 'display'].includes(key)) ||
      (metadata.display !== undefined && !sealedModelTrajectoryDisplay(metadata.display)) ||
      !sealed ||
      sealed.reference.storeId !== snapshot.originStoreId ||
      sealed.reference.sessionId !== snapshot.identity.sessionId ||
      sealed.reference.subjectId !== snapshot.subjectId ||
      sealed.reference.scope.kind !== 'session' ||
      sealed.reference.scope.id !== snapshot.identity.sessionId ||
      sealed.reference.mediaType !== 'application/json'
    )
      throw new AgentError('model_snapshot_invalid');
    metadata = jsonBody(await this.readBody(sealed.reference, signal, snapshot.storeId));
  }
  signal?.throwIfAborted();
  const { modelId: _modelId, ...identity } = snapshot.identity;
  return {
    ...identity,
    authorizationCheck: snapshot.authorizationCheck,
    storeId: snapshot.storeId,
    bodyHash: hash,
    bodyBytes: size,
    snapshotCursor: snapshot.snapshotCursor,
    request,
    metadata: modelInputMetadata(metadata, snapshot.dispatchAuthorization),
  };
}

export async function readTrajectoryEvidence(
  this: AgentRuntime,
  input: import('@kite-ai/trajectory').TrajectoryEvidenceOpen & {
    subjectId: string;
    signal?: AbortSignal;
  },
): Promise<{
  content: Uint8Array;
  mediaType: string;
  availability: import('@kite-ai/trajectory').TrajectoryEvidenceRef['availability'];
  transformation: string;
}> {
  const { signal, ...scope } = input;
  signal?.throwIfAborted();
  const sealed = await this.options.store.readTrajectoryBinding(scope);
  signal?.throwIfAborted();
  const { event, binding } = sealed;
  let availability = event.evidenceRefs.find(
    (ref) => ref.evidenceId === binding.evidenceId,
  )!.availability;
  let view: Json, transformation: string;
  switch (binding.kind) {
    case 'tool_input': {
      const saved = evidenceObject(binding.value);
      if (
        event.kind !== 'tool' ||
        saved.subjectId !== scope.subjectId ||
        saved.sessionId !== event.sessionId ||
        saved.executionId !== event.executionId ||
        saved.originStoreId !== event.executionOriginStoreId ||
        saved.definitionId !== event.attributes.definitionId ||
        saved.definitionVersion !== event.attributes.definitionVersion ||
        !Object.hasOwn(saved, 'input')
      )
        throw new AgentError('trajectory_scope_denied');
      view = saved.input!;
      transformation = 'kite.tool-input-public@1';
      break;
    }
    case 'message': {
      const saved = evidenceObject(binding.value);
      if (saved.subjectId !== scope.subjectId) throw new AgentError('trajectory_scope_denied');
      const body = evidenceObject(saved.body!);
      let content = typeof body.content === 'string' ? body.content : '';
      if (saved.checkpoint !== null && saved.checkpoint !== undefined) {
        const checkpoint = evidenceObject(saved.checkpoint),
          output = evidenceObject(checkpoint.output!);
        if (checkpoint.subjectId !== scope.subjectId)
          throw new AgentError('trajectory_scope_denied');
        const identity =
          checkpoint.identity as unknown as import('../storage/types').ModelInputIdentity;
        const projected = await this.readSealedModelOutput(
          {
            storeId: scope.storeId,
            originStoreId: String(checkpoint.originStoreId),
            subjectId: scope.subjectId,
            identity,
            snapshotCursor: event.sequence,
            output: modelOutputReference(output.modelOutput),
            content,
            reasoning: '',
            toolCalls: [],
            complete: identity.status === 'succeeded',
          },
          signal,
        );
        content = projected.output.content;
      }
      const attachments = (value: Json | undefined) =>
        Array.isArray(value)
          ? value.flatMap((item) => {
              const description = evidenceObject(item);
              if (typeof description.name !== 'string') return [];
              return [
                {
                  name: description.name,
                  ...(typeof description.mediaType === 'string'
                    ? { mediaType: description.mediaType }
                    : {}),
                  ...(typeof description.size === 'string' ? { size: description.size } : {}),
                },
              ];
            })
          : [];
      if (event.kind !== 'message') throw new AgentError('trajectory_evidence_unavailable');
      view = {
        role: event.attributes.role,
        status: event.attributes.status,
        content,
        attachments: [...attachments(body.images), ...attachments(body.files)],
      };
      transformation = 'kite.message-public@1';
      break;
    }
    case 'model_input': {
      const saved = evidenceObject(binding.value);
      if (saved.subjectId !== scope.subjectId) throw new AgentError('trajectory_scope_denied');
      const original = await this.readSealedModelInput(
        {
          ...saved,
          storeId: scope.storeId,
          snapshotCursor: event.sequence,
        } as unknown as import('../storage/types').StoredModelInput,
        signal,
      );
      const projected = await this.publicModelInput(original, signal);
      view = {
        request: projected.request as unknown as Json,
        metadata: projected.metadata as unknown as Json,
      };
      transformation = 'kite.model-input-public@1';
      break;
    }
    case 'model_output': {
      const saved = evidenceObject(binding.value),
        output = evidenceObject(saved.output!);
      if (saved.subjectId !== scope.subjectId) throw new AgentError('trajectory_scope_denied');
      const identity = saved.identity as unknown as import('../storage/types').ModelInputIdentity;
      const complete = identity.status === 'succeeded';
      const projected = await this.readSealedModelOutput(
        {
          storeId: scope.storeId,
          originStoreId: String(saved.originStoreId),
          subjectId: scope.subjectId,
          identity,
          snapshotCursor: event.sequence,
          output: modelOutputReference(output.modelOutput),
          content: typeof output.content === 'string' ? output.content : '',
          reasoning: typeof output.reasoning === 'string' ? output.reasoning : '',
          toolCalls:
            complete && Array.isArray(output.toolCalls)
              ? (output.toolCalls as unknown as import('../storage/types').ToolCall[])
              : [],
          complete,
        },
        signal,
      );
      view =
        event.kind === 'context' || (event.kind === 'model' && event.attributes.compressionId)
          ? { content: projected.output.content, complete: projected.output.complete }
          : (projected.output as unknown as Json);
      transformation = 'kite.model-output-public@1';
      break;
    }
    case 'tool_result': {
      const sealed = evidenceObject(binding.value);
      if (
        sealed.format === 'kite.tool-result' &&
        !Object.hasOwn(sealed, 'outcome') &&
        sealed.version !== 1
      )
        throw new AgentError('trajectory_evidence_unavailable');
      const wrapper =
        sealed.format === 'kite.tool-result' &&
        sealed.version === 1 &&
        !Object.hasOwn(sealed, 'outcome');
      if (
        wrapper &&
        (sealed.subjectId !== scope.subjectId ||
          sealed.sessionId !== event.sessionId ||
          sealed.executionId !== event.executionId ||
          sealed.originStoreId !== event.executionOriginStoreId)
      )
        throw new AgentError('trajectory_scope_denied');
      const saved = wrapper ? evidenceObject(sealed.result!) : sealed;
      view = toolResultEvidence(saved, wrapper ? sealed.presentation : undefined);
      if (saved.modelContent !== undefined) {
        const execution = wrapper
          ? ({
              id: sealed.executionId,
              originStoreId: sealed.originStoreId,
              sessionId: sealed.sessionId,
              originCommandId: sealed.originCommandId,
            } as unknown as ExecutionRecord)
          : event.executionId
            ? await this.options.store.getExecution(event.executionId)
            : null;
        if (!execution || execution.sessionId !== event.sessionId)
          throw new AgentError('trajectory_scope_denied');
        (view as Record<string, Json>).content = await this.resultModelBody(
          execution,
          saved,
          scope.storeId,
          signal,
        );
      }
      transformation = 'kite.tool-result-public@1';
      break;
    }
    case 'job_output': {
      if (!event.executionId) throw new AgentError('trajectory_evidence_unavailable');
      const decoded = trajectoryAttributesSchemas.job
        .pick({ upperOutputSeq: true, gaps: true, truncated: true })
        .required()
        .safeParse(binding.value);
      if (!decoded.success) throw new AgentError('trajectory_evidence_unavailable');
      const checkpoint = decoded.data;
      const upper = checkpoint.upperOutputSeq,
        items: Json[] = [];
      let after = '0';
      while (BigInt(after) < BigInt(upper)) {
        signal?.throwIfAborted();
        const page = await this.options.store.listExecutionOutput({
          executionId: event.executionId,
          afterSeq: after,
          upperSeq: upper,
          limit: 200,
        });
        // Coalesced live gap counters may advance. Only normal immutable rows are used here;
        // every historical gap/count comes from the original checkpoint below.
        for (const item of page.items)
          if (item.droppedBytes === '0')
            items.push({ seq: item.seq, stream: item.stream, content: item.content });
        const next = page.items.reduce(
          (cursor, item) => (BigInt(item.throughSeq) > BigInt(cursor) ? item.throughSeq : cursor),
          after,
        );
        if (next === after) break;
        after = next;
      }
      view = {
        upperOutputSeq: upper,
        items,
        gaps: checkpoint.gaps,
        truncated: checkpoint.truncated === true,
        contentMode: 'retained_preview',
      };
      transformation = 'kite.execution-output-checkpoint@1';
      break;
    }
    case 'artifact': {
      const saved = evidenceObject(binding.value);
      if (
        typeof saved.id !== 'string' ||
        typeof saved.ownerId !== 'string' ||
        !['session', 'execution'].includes(String(saved.ownerKind))
      )
        throw new AgentError('trajectory_evidence_unavailable');
      const artifact = await this.readArtifact({
        expectedStoreId: scope.storeId,
        sessionId: event.sessionId,
        subjectId: scope.subjectId,
        refId: saved.id,
        scope: { kind: saved.ownerKind as 'session' | 'execution', id: saved.ownerId },
        signal,
      });
      if (
        artifact.reference.hash !== saved.hash ||
        artifact.reference.size !== saved.size ||
        artifact.reference.storeId !== saved.storeId
      )
        throw new AgentError('trajectory_evidence_unavailable');
      await this.options.store.readTrajectoryBinding(scope);
      signal?.throwIfAborted();
      return {
        content: artifact.content,
        mediaType: artifact.reference.mediaType,
        availability,
        transformation: 'kite.artifact-bytes@1',
      };
    }
    case 'file_change': {
      view = fileChangeEvidence(binding.value)!;
      if (!view) throw new AgentError('trajectory_evidence_unavailable');
      transformation = 'kite.file-change-receipt@1';
      break;
    }
    case 'interaction':
      view = interactionEvidence(binding.value);
      availability = 'partial';
      transformation = 'kite.interaction-public-preview@1';
      break;
    case 'verification': {
      const saved = evidenceObject(binding.value);
      view = Object.fromEntries(
        [
          'verificationId',
          'revision',
          'outcome',
          'checkerExecutionId',
          'targetExecutionId',
        ].flatMap((key) => (typeof saved[key] === 'string' ? [[key, saved[key]!]] : [])),
      );
      availability = 'partial';
      transformation = 'kite.verification-public-preview@1';
      break;
    }
    case 'context':
      view = contextEvidence(binding.value);
      availability = 'partial';
      transformation = 'kite.context-selection-public-preview@1';
      break;
    default:
      throw new AgentError('trajectory_evidence_unavailable');
  }
  // Long material reads cannot return after the original source/observer became invalid.
  await this.options.store.readTrajectoryBinding(scope);
  signal?.throwIfAborted();
  return {
    content: Buffer.from(canonicalJson(view)),
    mediaType: 'application/json',
    availability,
    transformation,
  };
}

export async function readExecutionEvidence(
  this: AgentRuntime,
  input: import('../business/execution-evidence').ExecutionEvidenceReadRequest,
) {
  input.signal.throwIfAborted();
  const expectedStoreId = (await this.options.store.getMetadata()).storeId;
  const { signal, ...scope } = input;
  const page = await this.options.store.readExecutionEvidence({ expectedStoreId, ...scope });
  signal.throwIfAborted();
  return page;
}

export function readWebSearchEvidence(this: AgentRuntime, scope: WebSearchEvidenceScope) {
  return readStoredWebSearchEvidence(this.options.store, this.options.artifacts, scope);
}

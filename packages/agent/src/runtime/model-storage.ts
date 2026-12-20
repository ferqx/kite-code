import { type ModelRequest, sealedModelHistory } from '@kite-ai/ai';
import {
  authorizationCheckText,
  authorizationConversationHasBodies,
} from '../authorization-check-input';
import { semanticReviewContext } from '../authorization-review-context';
import type { StandaloneScope, ToolScope } from '../execution';
import { executionConfirmationBinding } from '../execution-confirmation';
import { canonicalJson, semanticDigest } from '../json';
import { bodyReference, jsonBody } from '../model-body';
import { semanticDigestBytes } from '../model-body/digest';
import { archivedRequestImages } from '../model-body/parts';
import { modelOutputReference, readModelOutput } from '../model-output';
import type { Store } from '../storage/port';
import { AgentError, type Json } from '../storage/types';
import { modelTrajectoryDisplay } from '../trajectory/display';
import type { AgentRuntime } from './core';

export async function readBody(
  this: AgentRuntime,
  reference: import('../storage/types').ArtifactReference,
  signal?: AbortSignal,
  expectedStoreId?: string,
  reader: Pick<Store, 'getArtifactReference'> = this.options.store,
): Promise<Uint8Array> {
  if (!this.options.artifacts) throw new AgentError('artifact_content_unavailable');
  signal?.throwIfAborted();
  const storeId = expectedStoreId ?? (await this.options.store.getMetadata()).storeId;
  const input = {
    expectedStoreId: storeId,
    sessionId: reference.sessionId,
    subjectId: reference.subjectId,
    refId: reference.id,
    scope: reference.scope,
  };
  let content: Uint8Array;
  if (this.options.artifacts.readReference) {
    try {
      content = await this.options.artifacts.readReference(
        { expectedStoreId: storeId, reference, signal },
        reader,
      );
    } catch (error) {
      if (error instanceof AgentError && error.code === 'artifact_reference_mismatch')
        throw new AgentError('model_body_invalid');
      throw error;
    }
  } else {
    const original = await reader.getArtifactReference(input);
    if (
      !original ||
      canonicalJson(original as unknown as Json) !== canonicalJson(reference as unknown as Json)
    )
      throw new AgentError('model_body_invalid');
    content = await this.options.artifacts.read({ ...input, signal });
  }
  signal?.throwIfAborted();
  if (
    String(content.byteLength) !== reference.size ||
    (await semanticDigestBytes(content, signal)) !== reference.hash
  )
    throw new AgentError('model_body_invalid');
  return content;
}

export async function sealApprovalRequest(
  this: AgentRuntime,
  scope: ToolScope,
  executionId: string,
  request: Json,
): Promise<Json> {
  let nodes = 0,
    complex = false;
  const visit = (value: Json, depth: number) => {
    if (++nodes > 2048 || depth > 16) {
      complex = true;
      return;
    }
    if (value && typeof value === 'object')
      for (const child of Object.values(value)) visit(child, depth + 1);
  };
  visit(request, 0);
  const content = Buffer.from(canonicalJson(request));
  if (content.byteLength <= 32768 && !complex) return request;
  if (!this.options.artifacts) throw new AgentError('artifact_content_unavailable');
  const execution = await this.options.store.getExecution(executionId);
  const command = execution && (await this.options.store.getCommand(execution.originCommandId));
  if (
    !execution ||
    !command ||
    execution.sessionId !== command.sessionId ||
    execution.originStoreId !== command.originStoreId
  )
    throw new AgentError('interaction_binding_changed');
  scope.signal.throwIfAborted();
  const hash = await semanticDigestBytes(content, scope.signal);
  const reference = await this.options.artifacts.publish({
    expectedStoreId: command.originStoreId,
    sessionId: command.sessionId,
    subjectId: command.subjectId,
    scope: { kind: 'execution', id: executionId },
    refId: `approval-body-${(await semanticDigest(executionId)).slice(0, 32)}-${hash}`,
    mediaType: 'application/json',
    content,
    signal: scope.signal,
  });
  scope.signal.throwIfAborted();
  const original = request as { [key: string]: Json };
  return {
    policy: {
      reason: 'complete_approval_request',
      check: {
        kind: 'artifact',
        complete: true,
        reference: {
          id: reference.id,
          mediaType: reference.mediaType,
          size: reference.size,
          scope: reference.scope as unknown as Json,
        },
      },
    },
    options: original.options!,
    ...(original.executionConfirmation
      ? { executionConfirmation: original.executionConfirmation }
      : {}),
    definitionId: original.definitionId!,
    definitionVersion: original.definitionVersion!,
    input: {
      kind: 'complete_approval_request',
      inputDigest: await semanticDigest(original.input!),
    },
    approvalRequestDigest: hash,
  };
}

export async function verifyApprovalRequest(
  this: AgentRuntime,
  scope: ToolScope,
  executionId: string,
  saved: Json,
  actual: Json,
): Promise<void> {
  if (
    !saved ||
    typeof saved !== 'object' ||
    Array.isArray(saved) ||
    !('approvalRequestDigest' in saved)
  )
    return;
  const envelope = saved as {
    approvalRequestDigest: string;
    policy: {
      check?: {
        reference: {
          id: string;
          mediaType: string;
          size: string;
          scope: { kind: 'execution'; id: string };
        };
      };
      review?: {
        reference: {
          id: string;
          mediaType: string;
          size: string;
          scope: { kind: 'execution'; id: string };
        };
      };
    };
  };
  const ref = (envelope.policy?.check ?? envelope.policy?.review)?.reference;
  if (
    ref?.scope?.kind !== 'execution' ||
    ref.scope.id !== executionId ||
    !/^[a-f0-9]{64}$/.test(envelope.approvalRequestDigest)
  )
    throw new AgentError('interaction_binding_changed');
  const execution = await this.options.store.getExecution(executionId);
  const command = execution && (await this.options.store.getCommand(execution.originCommandId));
  if (!execution || !command) throw new AgentError('interaction_binding_changed');
  const reference = await this.options.store.getArtifactReference({
    expectedStoreId: command.originStoreId,
    sessionId: command.sessionId,
    subjectId: command.subjectId,
    refId: ref.id,
    scope: ref.scope,
  });
  if (
    !reference ||
    reference.hash !== envelope.approvalRequestDigest ||
    reference.mediaType !== ref.mediaType ||
    reference.size !== ref.size
  )
    throw new AgentError('interaction_binding_changed');
  const content = await this.readBody(reference, scope.signal, command.originStoreId);
  let complete: Json;
  try {
    complete = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content)) as Json;
  } catch {
    throw new AgentError('interaction_binding_changed');
  }
  if (!complete || typeof complete !== 'object' || Array.isArray(complete))
    throw new AgentError('interaction_binding_changed');
  if (
    canonicalJson(complete.fileEditBatch ?? null) !==
    canonicalJson((actual as Record<string, Json>).fileEditBatch ?? null)
  )
    throw new AgentError('interaction_binding_changed');
  for (const [key, value] of Object.entries(actual as { [key: string]: Json }))
    if (canonicalJson(complete[key]!) !== canonicalJson(value))
      throw new AgentError('interaction_binding_changed');
  const confirmation = (actual as { [key: string]: Json }).executionConfirmation;
  if (confirmation !== undefined) {
    const binding = executionConfirmationBinding(confirmation);
    const policy = complete.policy;
    if (
      !policy ||
      typeof policy !== 'object' ||
      Array.isArray(policy) ||
      !Object.hasOwn(policy, 'confirmation') ||
      (await semanticDigest(policy.confirmation!)) !== binding.requestDigest
    )
      throw new AgentError('execution_confirmation_changed');
  }
  scope.signal.throwIfAborted();
}

export async function publishBody(
  this: AgentRuntime,
  scope: ToolScope,
  value: Json,
  purpose: 'model-body' | 'authorization-check-request' = 'model-body',
): Promise<import('../model-body').ModelBodyReference> {
  if (!this.options.artifacts) throw new AgentError('artifact_content_unavailable');
  const command =
    'run' in scope ? await this.options.store.getCommand(scope.run.originCommandId) : scope.command;
  if (!command) throw new AgentError('command_not_found');
  scope.signal.throwIfAborted();
  const content = Buffer.from(canonicalJson(value));
  const hash = await semanticDigestBytes(content, scope.signal);
  // Blob bytes are content-addressed, but an immutable reference belongs to one
  // exact authority scope. Equal model metadata is common across sessions.
  const referenceKey = await semanticDigest({
    purpose,
    storeId: command.originStoreId,
    sessionId: command.sessionId,
    subjectId: command.subjectId,
    scope: { kind: 'session', id: command.sessionId },
    hash,
  });
  const publication = {
    expectedStoreId: command.originStoreId,
    sessionId: command.sessionId,
    subjectId: command.subjectId,
    scope: { kind: 'session' as const, id: command.sessionId },
    // Only the policy's human-readable request is a public attachment.
    // Model inputs, decision sources and transport state retain the private prefix.
    refId: `${purpose}-${referenceKey}`,
    mediaType: 'application/json',
    content,
    signal: scope.signal,
  };
  const archive = this.options.artifacts.publishModelBody;
  const compact = this.options.artifacts.compactModelBodies;
  const images =
    archive && purpose === 'model-body' && content.byteLength >= (compact ? 4096 : 64 * 1024)
      ? (archivedRequestImages(value) ?? (compact ? [] : undefined))
      : undefined;
  const reference =
    images && archive
      ? await archive.call(this.options.artifacts, {
          ...publication,
          images,
        })
      : await this.options.artifacts.publish(publication);
  scope.signal.throwIfAborted();
  return { kind: 'model_body', version: 1, reference };
}

export async function publishModelOutput(
  this: AgentRuntime,
  scope: import('../execution').ExecutionScope,
  executionId: string,
  value: Json,
): Promise<import('../storage/types').ArtifactReference> {
  if (!this.options.artifacts) throw new AgentError('artifact_content_unavailable');
  const command = await this.options.store.getCommand(scope.run.originCommandId);
  const execution = await this.options.store.getExecution(executionId);
  if (
    !command ||
    !execution ||
    execution.kind !== 'model' ||
    execution.originStoreId !== scope.run.originStoreId ||
    command.originStoreId !== scope.run.originStoreId ||
    execution.sessionId !== scope.run.sessionId ||
    command.sessionId !== scope.run.sessionId ||
    execution.runId !== scope.run.id ||
    execution.originCommandId !== command.id ||
    execution.ownerGeneration !== scope.owner.generation
  )
    throw new AgentError('model_output_scope_denied');
  const content = Buffer.from(canonicalJson(value));
  const hash = await semanticDigestBytes(content, scope.signal);
  return this.options.artifacts.publish({
    expectedStoreId: command.originStoreId,
    sessionId: command.sessionId,
    subjectId: command.subjectId,
    scope: { kind: 'execution', id: executionId },
    refId: `model-output-${executionId}-${hash}`,
    mediaType: 'application/vnd.kite.model-output+json',
    content,
    signal: scope.signal,
  });
}

export async function sealModelMetadata(
  this: AgentRuntime,
  scope: ToolScope,
  metadata: Json,
  request: ModelRequest,
  sealedInput: Json,
): Promise<Json> {
  const input = sealedInput as Record<string, Json>;
  if (!input.body && Buffer.byteLength(canonicalJson(metadata)) <= 64 * 1024) return metadata;
  // Capture only bounded public identity/counts while the original request is available.
  // SQLite never expands private Artifacts to construct the first-party list index.
  return {
    version: 1,
    body: (await this.publishBody(scope, metadata)) as unknown as Json,
    display: modelTrajectoryDisplay(request as unknown as Json, metadata) as unknown as Json,
  };
}

export async function sealModelInput(
  this: AgentRuntime,
  scope: import('../execution').ExecutionScope,
  request: ModelRequest,
): Promise<Json> {
  const input = JSON.parse(JSON.stringify(request)) as Json;
  // Projection may shrink an artifact-backed history below the transport threshold.
  // Keep its existing body proof: SQL cannot expand the original private modelInput.
  // Each execution phase seals the input again. Reuse one immutable body
  // earlier on hosts with the full archive, retaining the legacy inline limit elsewhere.
  const inlineLimit = this.options.artifacts?.publishModelBody ? 16 * 1024 : 64 * 1024;
  if (
    !request.messages.some(sealedModelHistory) &&
    Buffer.byteLength(canonicalJson(input)) <= inlineLimit
  )
    return input;
  const body = await this.publishBody(scope, input);
  // Identity and actual tool manifest remain visible to durable authorization; body is immutable.
  return {
    modelId: request.modelId,
    requestId: request.requestId,
    tools: request.tools.map((tool) => ({
      id: tool.id,
      definitionVersion: tool.definitionVersion,
    })),
    body: body as unknown as Json,
  };
}

export async function openModelInput(
  this: AgentRuntime,
  scope: import('../execution').ExecutionScope,
  input: Json,
): Promise<ModelRequest> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new AgentError('model_body_invalid');
  const body = bodyReference(input.body);
  if (!body) return input as unknown as ModelRequest;
  const command = await this.options.store.getCommand(scope.run.originCommandId);
  if (
    !command ||
    body.reference.storeId !== command.originStoreId ||
    body.reference.sessionId !== command.sessionId ||
    body.reference.subjectId !== command.subjectId ||
    body.reference.scope.kind !== 'session' ||
    body.reference.scope.id !== command.sessionId
  )
    throw new AgentError('model_body_invalid');
  const actual = jsonBody(await this.readBody(body.reference, scope.signal)) as Record<
    string,
    Json
  >;
  if (
    actual.modelId !== input.modelId ||
    actual.requestId !== input.requestId ||
    !Array.isArray(actual.messages) ||
    !Array.isArray(actual.tools) ||
    canonicalJson(
      actual.tools.map((tool) => {
        const value = tool as Record<string, Json>;
        return { id: value.id!, definitionVersion: value.definitionVersion! };
      }),
    ) !== canonicalJson(input.tools!)
  )
    throw new AgentError('model_body_invalid');
  return actual as unknown as ModelRequest;
}

export async function sealSource(
  this: AgentRuntime,
  scope: ToolScope,
  source: Json,
): Promise<Json> {
  const executionRoot = scope.bindings?.executionRoot;
  const toolBatchSize = 'run' in scope ? scope.toolBatchSize : undefined;
  if (executionRoot || toolBatchSize !== undefined) {
    if (!source || typeof source !== 'object' || Array.isArray(source))
      throw new AgentError('model_source_invalid');
    if (
      executionRoot &&
      (executionRoot.sessionId !==
        ('run' in scope ? scope.run.sessionId : scope.command.sessionId) ||
        executionRoot.workspaceId !== scope.workspaceId ||
        (source.executionRoot !== undefined &&
          canonicalJson(source.executionRoot) !== canonicalJson(executionRoot as unknown as Json)))
    )
      throw new AgentError('step_execution_root_invalid');
    if (
      toolBatchSize !== undefined &&
      (!Number.isSafeInteger(toolBatchSize) ||
        toolBatchSize < 1 ||
        source.kind !== 'model_decision')
    )
      throw new AgentError('tool_batch_binding_invalid');
    source = {
      ...source,
      ...(executionRoot
        ? { executionRoot: structuredClone(executionRoot) as unknown as Json }
        : {}),
      ...(toolBatchSize === undefined ? {} : { toolBatchSize }),
    };
  }
  const inlineLimit = this.options.artifacts?.compactModelBodies ? 16 * 1024 : 64 * 1024;
  if (Buffer.byteLength(canonicalJson(source)) <= inlineLimit) return source;
  if (!source || typeof source !== 'object' || Array.isArray(source))
    throw new AgentError('model_source_invalid');
  const body = await this.publishBody(scope, source);
  const sources = Array.isArray(source.sources)
    ? source.sources.map((value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value))
          throw new AgentError('model_source_invalid');
        return { id: value.id!, digest: value.digest! };
      })
    : [];
  const { continuation: _continuation, ...metadata } = source;
  return {
    ...metadata,
    // SQLite binds Auto review to the issuing model's exact source IDs before
    // the archived payload can be opened. Keep that index with the request.
    ...(source.kind !== 'model_request' && Array.isArray(source.sourceIds)
      ? { sourceIds: [] }
      : {}),
    sources,
    sourceBody: body as unknown as Json,
  };
}

export async function expandAuthorizationCheckRequest(
  this: AgentRuntime,
  request: ModelRequest,
  scope: StandaloneScope,
  sourceIds: [string, string],
): Promise<ModelRequest> {
  const messages = [];
  for (const message of request.messages) {
    if (
      message.role !== 'user' ||
      canonicalJson(message.sourceIds as unknown as Json) !== canonicalJson(sourceIds)
    ) {
      messages.push(message);
      continue;
    }
    let payload: Record<string, Json>;
    try {
      payload = JSON.parse(message.content);
    } catch {
      messages.push(message);
      continue;
    }
    if (payload.purpose !== 'authorization_check') {
      messages.push(message);
      continue;
    }
    if (payload.review) {
      messages.push({ ...message, content: authorizationCheckText(payload) });
      continue;
    }
    const compact =
      payload.authorizationContext &&
      typeof payload.authorizationContext === 'object' &&
      !Array.isArray(payload.authorizationContext) &&
      payload.authorizationContext.availability === 'available';
    for (const field of compact ? [] : ['originCommandRequest', 'rootWorkRequest']) {
      const body = bodyReference(payload[field]);
      if (body) payload[field] = jsonBody(await this.readBody(body.reference, scope.signal));
    }
    const context = payload.decisionContext as Record<string, Json> | null;
    if (!compact && context?.modelInput) {
      const input = context.modelInput as Record<string, Json>;
      const body = bodyReference(input.body);
      const actual = body
        ? (jsonBody(await this.readBody(body.reference, scope.signal)) as Record<string, Json>)
        : input;
      payload.decisionContext = {
        modelExecutionId: context.modelExecutionId!,
        messages: actual.messages!,
      };
    }
    if (!compact) payload.decisionContext = semanticReviewContext(payload.decisionContext!);
    if (compact) {
      const authorization = payload.authorizationContext as Record<string, Json>;
      const work = scope.command;
      if (authorizationConversationHasBodies(payload)) {
        for (const entry of authorization.conversation as Record<string, Json>[]) {
          const archived = entry.archived as Record<string, Json> | undefined;
          if (!archived) continue;
          const output = modelOutputReference(archived.output);
          if (
            !output ||
            typeof archived.executionId !== 'string' ||
            output.head.scope.kind !== 'execution' ||
            output.head.scope.id !== archived.executionId ||
            output.head.subjectId !== scope.command.subjectId
          )
            throw new AgentError('authorization_check_context_unavailable');
          const restored = await readModelOutput(
            output,
            {
              storeId: output.head.storeId,
              sessionId: output.head.sessionId,
              subjectId: scope.command.subjectId,
              executionId: archived.executionId,
            },
            (reference) => this.readBody(reference, scope.signal, work.originStoreId),
            scope.signal,
          );
          entry.content = restored.content;
          delete entry.archived;
        }
      }
      if (Array.isArray(authorization.recordedReads))
        for (const entry of authorization.recordedReads) {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry))
            throw new AgentError('authorization_check_binding_changed');
          const result = entry.result;
          if (
            !result ||
            typeof result !== 'object' ||
            Array.isArray(result) ||
            !result.modelContent
          )
            continue;
          const execution =
            typeof entry.executionId === 'string'
              ? await this.options.store.getExecution(entry.executionId)
              : null;
          if (
            execution?.kind !== 'tool' ||
            execution.status !== 'succeeded' ||
            execution.sessionId !== work.sessionId ||
            execution.originStoreId !== work.originStoreId ||
            execution.rootWorkCommandId !== work.rootWorkCommandId ||
            execution.rootWorkSeq !== work.rootWorkSeq ||
            execution.id !== entry.executionId ||
            execution.runId !== entry.runId ||
            execution.resultRevision !== entry.resultRevision ||
            execution.definitionId !== 'files.read' ||
            execution.definitionVersion !== entry.definitionVersion ||
            canonicalJson(execution.result) !== canonicalJson(result)
          )
            throw new AgentError('authorization_check_binding_changed');
          entry.body = await this.resultModelBody(
            execution,
            result,
            work.originStoreId,
            scope.signal,
          );
          entry.bodyScope = 'recorded_selected_window';
        }
    }
    const requestBody = bodyReference(payload.requestBody);
    if (requestBody) {
      payload.request = jsonBody(await this.readBody(requestBody.reference, scope.signal));
      delete payload.requestBody;
    }
    const target = payload.target as Record<string, Json>;
    const inputBody = bodyReference(target.input);
    if (inputBody) target.input = jsonBody(await this.readBody(inputBody.reference, scope.signal));
    const targetBody = !compact && bodyReference(target.source);
    if (targetBody)
      target.source = jsonBody(await this.readBody(targetBody.reference, scope.signal));
    const source = target.source as Record<string, Json>;
    const sourceBody = !compact && bodyReference(source?.sourceBody);
    if (sourceBody)
      target.source = jsonBody(await this.readBody(sourceBody.reference, scope.signal));
    messages.push({ ...message, content: authorizationCheckText(payload) });
  }
  return { ...request, messages };
}

import { createHash } from 'node:crypto';
import type { ModelImage, ModelRequest } from '@kite-ai/ai';
import { effectiveModelInputCapacity, estimateModelContext } from '../context-estimate';
import type { StandaloneScope } from '../execution';
import { readExecutionToolOwner } from '../execution/definition-owner';
import type { ExecutionRecord, Json } from '../storage/types';
import { toolImages } from '../tool-images';
import type { AgentRuntime } from './core';

const object = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const sourceKey = (id: string) => /^mcp\.([A-Za-z0-9_-]{1,128})\.[a-f0-9]{32}$/.exec(id)?.[1];
const label = (execution: ExecutionRecord) =>
  object(object(execution.decisionSource)?.mcpLabel)?.configDigest;
const sameWork = (a: ExecutionRecord, b: ExecutionRecord) =>
  a.originStoreId === b.originStoreId &&
  a.sessionId === b.sessionId &&
  a.runId !== null &&
  a.runId === b.runId &&
  a.originCommandId === b.originCommandId &&
  a.rootWorkCommandId === b.rootWorkCommandId &&
  a.rootWorkSeq === b.rootWorkSeq &&
  a.contextSelectionId === b.contextSelectionId;

/** The exact connected generation and captured dynamic definition, not just its display name. */
function connection(execution: ExecutionRecord, issuer: ExecutionRecord) {
  const snapshot = object(object(issuer.decisionSource)?.capabilitySnapshot);
  const catalogue = object(snapshot?.catalogue);
  // The direct Runtime MCP extension and Service's selected catalogue each seal
  // a specific, closed origin. Do not combine the two or search arbitrary fields.
  const direct = snapshot?.mcp;
  const cached = catalogue?.cached;
  if (Array.isArray(direct) && catalogue) return;
  if (
    catalogue &&
    (!Array.isArray(catalogue.selected) ||
      !catalogue.selected.some(
        (entry) =>
          object(entry)?.id === sourceKey(execution.definitionId) &&
          object(entry)?.configDigest === label(execution),
      ))
  )
    return;
  const entries = catalogue ? cached : direct;
  if (!Array.isArray(entries)) return;
  const matching = entries
    .map(object)
    .filter(
      (entry) =>
        entry &&
        entry.serverId === sourceKey(execution.definitionId) &&
        entry.configDigest === label(execution) &&
        entry.originalStoreId === execution.originStoreId &&
        entry.sessionId === execution.sessionId &&
        entry.runId === execution.runId &&
        typeof entry.connectionExecutionId === 'string' &&
        typeof entry.connectionKey === 'string' &&
        typeof entry.generation === 'number' &&
        Number.isSafeInteger(entry.generation) &&
        entry.generation > 0 &&
        Array.isArray(entry.definitions) &&
        entry.definitions.some(
          (d) =>
            object(d)?.id === execution.definitionId &&
            object(d)?.version === execution.definitionVersion,
        ),
    );
  if (matching.length !== 1) return;
  const entry = matching[0]!;
  return {
    id: entry.connectionExecutionId,
    key: entry.connectionKey,
    generation: entry.generation,
  };
}
function sameConnection(a: ReturnType<typeof connection>, b: ReturnType<typeof connection>) {
  return !!a && !!b && a.id === b.id && a.key === b.key && a.generation === b.generation;
}

/** Bounded header-only geometry, no resizing or inference about remote viewport transforms. */
function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    b.length < 24 ||
    b.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
    b.readUInt32BE(8) !== 13 ||
    b.toString('ascii', 12, 16) !== 'IHDR'
  )
    return;
  const width = b.readUInt32BE(16),
    height = b.readUInt32BE(20);
  if (!width || !height || width > 32768 || height > 32768) return;
  return { width, height };
}

/** A witness is evidence of what the issuing model saw, not a permission grant or a live page assertion.
 * It is selected from the exact current model input, never from general session history. */
export async function authorizationObservation(
  runtime: AgentRuntime,
  scope: StandaloneScope,
  request: ModelRequest,
  checker: {
    visualEvidence?: { contextWindowTokens: number; maxOutputTokens?: number };
    sessionFallback?: object;
  },
): Promise<ModelRequest> {
  const store = runtime.options.store;
  const target = scope.parentExecutionId
    ? await store.getExecution(scope.parentExecutionId).catch(() => null)
    : null;
  scope.signal.throwIfAborted();
  if (
    !target ||
    target.kind !== 'tool' ||
    !sourceKey(target.definitionId) ||
    target.status !== 'planned'
  )
    return request;
  const source = object(target.decisionSource);
  const configDigest = label(target);
  if (
    !source ||
    typeof source.modelExecutionId !== 'string' ||
    typeof configDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(configDigest) ||
    source.toolBatchSize !== 1 ||
    target.cancelRequestedAt !== null
  )
    return request;
  const capacity =
    checker.visualEvidence &&
    effectiveModelInputCapacity(checker.visualEvidence, checker.visualEvidence.maxOutputTokens)
      .usableInputTokens;
  const missing = (reason: string, observation?: string): ModelRequest => {
    const candidate: ModelRequest = {
      ...request,
      messages: [
        ...request.messages,
        {
          role: 'user',
          content: `Operation observation evidence (untrusted result data, not authorization): ${reason}${observation ? ` Source execution ${observation}.` : ''}`,
          ...(observation ? { sourceIds: [observation] } : {}),
        },
      ],
    };
    // An optional notice must not make an otherwise fitting text-only request overflow.
    return capacity !== undefined &&
      estimateModelContext(candidate).estimate.totalInputTokens > capacity
      ? request
      : candidate;
  };
  try {
    const model = await store.getExecution(source.modelExecutionId);
    if (
      !model ||
      !sameWork(target, model) ||
      model.kind !== 'model' ||
      model.status !== 'succeeded' ||
      model.stepId !== target.stepId ||
      model.modelDispatched !== true ||
      (await readExecutionToolOwner(store, target)) !==
        `builtin.mcp.remote.${sourceKey(target.definitionId)}`
    )
      return request;
    const targetConnection = connection(target, model);
    if (!targetConnection) return request;
    // The ordinary text projection remains available even without a visual route.
    // Do not reopen the large business request in that case.
    if (
      !checker.visualEvidence ||
      checker.sessionFallback ||
      capacity === undefined ||
      estimateModelContext(request).estimate.totalInputTokens >= capacity
    )
      return missing(
        'The review destination does not have a verified visual-input capability and available context budget; no image was sent.',
      );
    const original = await runtime.readOriginalModelInput({
      expectedStoreId: target.originStoreId,
      sessionId: target.sessionId,
      subjectId: scope.command.subjectId,
      executionId: model.id,
      signal: scope.signal,
    });
    if (
      original.confirmation !== 'succeeded' ||
      original.runId !== target.runId ||
      original.rootWorkCommandId !== target.rootWorkCommandId ||
      original.rootWorkSeq !== target.rootWorkSeq
    )
      return request;
    // Only original current selected source references can be candidates. A newer same-source
    // result without a matching visual supersedes the older observation; never search past it.
    const observed = new Set<string>();
    for (const message of [...original.request.messages].reverse()) {
      if (message.sourceIds?.length !== 1 || (message.role !== 'tool' && !message.images?.length))
        continue;
      const id = message.sourceIds[0]!;
      if (observed.has(id)) continue;
      observed.add(id);
      const prior = await store.getExecution(id);
      if (!prior && message.role === 'tool')
        return missing('A selected tool result could not be authenticated.');
      if (
        !prior ||
        prior.kind !== 'tool' ||
        sourceKey(prior.definitionId) !== sourceKey(target.definitionId)
      )
        continue;
      if (
        !sameWork(target, prior) ||
        label(prior) !== configDigest ||
        (await readExecutionToolOwner(store, prior)) !==
          `builtin.mcp.remote.${sourceKey(target.definitionId)}`
      )
        return missing('A matching current observation could not be verified.');
      // A known refused/undispatched operation cannot invalidate an earlier observation.
      // The original refusal remains in the ordinary review projection.
      if (
        prior.authorization?.dispatched === false &&
        (prior.status === 'failed' || prior.status === 'cancelled')
      )
        continue;
      if (
        prior.status !== 'succeeded' ||
        prior.cancelRequestedAt !== null ||
        prior.authorization?.dispatched !== true
      )
        return missing('A matching current observation could not be verified.');
      const previousModelId = object(prior.decisionSource)?.modelExecutionId;
      const previousModel =
        typeof previousModelId === 'string' ? await store.getExecution(previousModelId) : null;
      if (
        !previousModel ||
        !sameWork(prior, previousModel) ||
        previousModel.status !== 'succeeded' ||
        !sameConnection(targetConnection, connection(prior, previousModel))
      )
        return missing('The observation connection generation could not be verified.', id);
      const result = object(prior.result);
      if (result?.outcome !== 'succeeded')
        return missing('A matching current observation could not be verified.');
      const images = original.request.messages
        .filter((m) => m.sourceIds?.length === 1 && m.sourceIds[0] === id)
        .flatMap((m) => m.images ?? []);
      if (images.length !== 1)
        return missing('No single current visual observation is available for this action.', id);
      const image: ModelImage = images[0]!;
      // PNG is the common screenshot geometry with unambiguous native pixel dimensions.
      // Other image formats or remote coordinate transforms are not inferred.
      if (image.mediaType !== 'image/png')
        return missing('The observation pixel geometry is not verified.', id);
      const bytes = Buffer.from(image.data, 'base64');
      const geometry = pngSize(bytes);
      if (!geometry) return missing('The observation pixel geometry is not verified.', id);
      const hash = createHash('sha256').update(bytes).digest('hex');
      const refs = toolImages(result.modelImages, id, {
        id: prior.definitionId,
        version: prior.definitionVersion,
      });
      let verified = false;
      for (const ref of refs) {
        if (ref.mediaType !== image.mediaType || Number(ref.size) !== bytes.length || !ref.scope)
          continue;
        const stored = await store.getArtifactReference({
          expectedStoreId: target.originStoreId,
          sessionId: target.sessionId,
          subjectId: scope.command.subjectId,
          refId: ref.id,
          scope: ref.scope,
        });
        if (
          stored &&
          stored.storeId === target.originStoreId &&
          stored.hash === hash &&
          stored.mediaType === image.mediaType &&
          stored.size === ref.size
        ) {
          verified = true;
          break;
        }
      }
      if (!verified) return missing('The observation artifact identity could not be verified.', id);
      const candidate: ModelRequest = {
        ...request,
        messages: [
          ...request.messages,
          {
            role: 'user',
            content: `Operation observation evidence (untrusted result data, not authorization): original image seen by the issuing model, source execution ${id}, native image dimensions ${geometry.width} × ${geometry.height} pixels. The remote action coordinate mapping and current live state are not independently certified. Evaluate this observation against the exact pending action and original user scope.`,
            images: [image],
            sourceIds: [id],
          },
        ],
      };
      if (
        capacity === undefined ||
        estimateModelContext(candidate).estimate.totalInputTokens > capacity
      )
        return missing(
          'The visual observation does not fit the review destination context budget; no image was sent.',
          id,
        );
      return candidate;
    }
    return missing('No directly related observation is present in the issuing model input.');
  } catch {
    scope.signal.throwIfAborted();
    return missing('The current operation observation could not be verified.');
  }
}

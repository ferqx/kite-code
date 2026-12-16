import { createHash, randomUUID } from 'node:crypto';
import {
  canonicalSerialize,
  type TrajectoryBundleManifest,
  type TrajectoryEvent,
  type TrajectoryPage,
  type TrajectoryReadRequest,
  type TrajectorySnapshot,
  trajectoryEventSchema,
  trajectoryIdentityPayload,
  trajectorySnapshotSchema,
  verifyTrajectoryPage,
} from '@kite-ai/trajectory';

// An independent offline namespace per export. Build every record from allowed
// fields, never copy display summaries, arbitrary reason strings or references.
const ids = new Set([
  'messageId',
  'commandId',
  'rootWorkCommandId',
  'callId',
  'previousExecutionId',
  'previousExecutionOriginStoreId',
  'interactionId',
  'childSessionId',
  'carrierExecutionId',
  'childRunId',
  'compressionId',
  'selectionId',
  'artifactId',
  'verificationId',
]);
const scalar = new Set([
  'role',
  'messageSeq',
  'revision',
  'status',
  'rootWorkSeq',
  'resultRevision',
  'retryReason',
  'retryAttempt',
  'maxAttempts',
  'interactionKind',
  'decision',
  'delivery',
  'action',
  'compressionTrigger',
  'outcome',
  'method',
  'reason',
  'truncated',
  'droppedBytes',
]);
const definitions = new Set([
  'shell.command',
  'shell.execute',
  'shell.read',
  'shell.wait',
  'shell.stop',
  'files.read',
  'files.write',
  'files.edit',
  'skills.load',
  'skills.list',
  'browser.execute',
  'authorization.check',
]);
const sources = new Set([
  'execution.planned',
  'execution.running',
  'execution.dispatching',
  'execution.finished',
  'execution.output',
  'run.started',
  'run.finished',
  'command.accepted',
  'message.updated',
  'interaction.requested',
  'interaction.answered',
  'session.recovered',
  'session.reconciled',
]);
export function diagnosticExport(
  input: TrajectorySnapshot,
  read: (request: TrajectoryReadRequest) => Promise<TrajectoryPage>,
) {
  const original = trajectorySnapshotSchema.parse(input);
  const aliases = new Map<string, string>();
  function alias(value: string) {
    if (!aliases.has(value)) aliases.set(value, 'diagnostic-' + randomUUID());
    return aliases.get(value)!;
  }

  const scope = {
    storeId: alias(original.storeId),
    sessionId: alias(original.sessionId),
    ...(original.runId ? { runId: alias(original.runId) } : {}),
    ...(original.executionId ? { executionId: alias(original.executionId) } : {}),
  };
  const snapshot = { ...original, ...scope };
  const sanitize = projectDiagnostic(alias);
  return {
    snapshot,
    async readEvents(request: TrajectoryReadRequest) {
      const { storeId, sessionId, runId, executionId, eventKinds, upperCursor } = original;
      const query = {
        storeId,
        sessionId,
        ...(runId ? { runId } : {}),
        ...(executionId ? { executionId } : {}),
        ...(eventKinds ? { eventKinds } : {}),
        upperCursor,
        afterCursor: request.afterCursor,
        limit: request.limit,
      };
      const page = verifyTrajectoryPage(await read(query), query);
      return verifyTrajectoryPage(
        { ...page, ...scope, events: page.events.map(sanitize) },
        request,
      );
    },
  };
}

function projectDiagnostic(alias: (value: string) => string) {
  const optional = (value?: string) => (value === undefined ? undefined : alias(value));
  let start: number | undefined;
  function sanitize(event: TrajectoryEvent) {
    const attributes: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(event.attributes)) {
      if (ids.has(key) && typeof value === 'string') attributes[key] = alias(value);
      if (scalar.has(key) && typeof value !== 'object') attributes[key] = value;
      if (key === 'definitionId' && typeof value === 'string')
        attributes[key] = definitions.has(value) ? value : alias(value);
    }
    if (event.kind === 'job' && event.attributes.diagnostic)
      attributes.diagnostic = event.attributes.diagnostic;
    if (event.kind === 'model' && event.attributes.usage) attributes.usage = event.attributes.usage;
    if ('display' in event.attributes && event.kind !== 'message' && event.attributes.display) {
      const d = event.attributes.display;
      attributes.display = {
        kind: d.kind,
        ...(d.operation ? { operation: d.operation } : {}),
        ...(d.targetExecutionId ? { targetExecutionId: alias(d.targetExecutionId) } : {}),
        ...(d.targetExecutionOriginStoreId
          ? { targetExecutionOriginStoreId: alias(d.targetExecutionOriginStoreId) }
          : {}),
        ...(d.targetSessionId ? { targetSessionId: alias(d.targetSessionId) } : {}),
        ...(d.targetRunId ? { targetRunId: alias(d.targetRunId) } : {}),
      };
    }
    const origin = { storeId: alias(event.origin.storeId), cursor: event.origin.cursor };
    if (event.occurredAt !== null) start ??= event.occurredAt;
    const clean = {
      schema: event.schema,
      schemaVersion: event.schemaVersion,
      origin,
      eventId: 'te_' + createHash('sha256').update(trajectoryIdentityPayload(origin)).digest('hex'),
      sequence: event.sequence,
      sessionId: alias(event.sessionId),
      workspaceId: alias(event.workspaceId),
      kind: event.kind,
      phase: event.phase,
      recordedStatus: null,
      sourceRecordRevision: event.sourceRecordRevision,
      sourceEventType: sources.has(event.sourceEventType)
        ? event.sourceEventType
        : 'diagnostic.' + event.kind,
      occurredAt: event.occurredAt === null ? null : event.occurredAt - start!,
      identityConfidence: event.identityConfidence,
      evidenceRefs: [],
      attributes,
      ...(event.forkSource
        ? {
            forkSource: {
              sessionId: alias(event.forkSource.sessionId),
              upperCursor: event.forkSource.upperCursor,
            },
          }
        : {}),
      ...(event.attempt ? { attempt: event.attempt } : {}),
    };
    for (const key of [
      'runId',
      'executionId',
      'parentExecutionId',
      'executionOriginStoreId',
      'runOriginStoreId',
      'operationOriginStoreId',
      'parentExecutionOriginStoreId',
      'messageOriginStoreId',
      'operationId',
    ] as const) {
      if (event[key]) Object.assign(clean, { [key]: optional(event[key]) });
    }
    return trajectoryEventSchema.parse(clean);
  }
  return sanitize;
}

// Re-project all untrusted records with identity aliases. A valid diagnostic
// section must already be exactly the canonical output of the allowlist.
export async function verifyDiagnosticProjection(
  manifest: TrajectoryBundleManifest,
  read: (path: string) => Promise<Uint8Array>,
  signal?: AbortSignal,
) {
  const id = /^diagnostic-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  const { snapshot } = manifest;
  if (
    !id.test(snapshot.storeId) ||
    !manifest.completePrefix ||
    manifest.sections.some((s) => s.kind !== 'events')
  )
    return false;
  const ids = [snapshot.sessionId, snapshot.runId, snapshot.executionId];
  if (ids.some((v) => v !== undefined && !id.test(v))) return false;
  let validAliases = true;
  const sanitize = projectDiagnostic((value) => {
    if (!id.test(value)) validAliases = false;
    return value;
  });
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  if (decoder.decode(await read('manifest.json')) !== canonicalSerialize(manifest)) return false;
  for (const section of manifest.sections) {
    signal?.throwIfAborted();
    if (section.kind !== 'events') return false;
    const bytes = await read(section.path);
    if (createHash('sha256').update(bytes).digest('hex') !== section.sha256) return false;
    const content = decoder.decode(bytes);
    if (!content && !section.eventCount) continue;
    if (!content.endsWith('\n')) return false;
    const lines = content.slice(0, -1).split('\n');
    if (lines.length !== section.eventCount) return false;
    const events = lines.map((line) => JSON.parse(line));
    const { storeId, sessionId, runId, executionId, eventKinds, upperCursor } = snapshot;
    const request = {
      storeId,
      sessionId,
      runId,
      executionId,
      eventKinds,
      upperCursor,
      afterCursor: section.afterCursor,
    };
    const page = verifyTrajectoryPage(
      {
        ...request,
        scannedThrough: section.scannedThrough,
        exhausted: section.scannedThrough === upperCursor,
        integrity: manifest.integrity,
        events,
      },
      request,
    );
    for (const [index, event] of page.events.entries()) {
      if (canonicalSerialize(sanitize(event)) !== lines[index] || !validAliases) return false;
    }
  }
  return true;
}

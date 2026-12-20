import type { TrajectoryEvent } from '@kite-ai/trajectory';
import { hash } from './operations/contracts';

// Keep scope, coverage, fork and lookup fields readable directly by SQLite.
// Omit repeated store identities only when equal to the original event's store.
const stores = [
  'executionOriginStoreId',
  'messageOriginStoreId',
  'parentExecutionOriginStoreId',
  'operationOriginStoreId',
] as const;
export function compactEvent(event: TrajectoryEvent) {
  const {
    evidenceRefs,
    sourceRecordRevision,
    recordedStatus,
    phase,
    occurredAt,
    attributes,
    ...rest
  } = event;
  let mask = 0;
  stores.forEach((key, i) => {
    if (rest[key] === event.origin.storeId) {
      delete rest[key];
      mask |= 1 << i;
    }
  });
  return {
    ...rest,
    $stores: mask,
    $detail: [sourceRecordRevision, recordedStatus, phase, occurredAt, attributes],
    $refs: evidenceRefs.map((ref) => [
      ref.kind,
      ref.contentVersion,
      ref.availability,
      ...(ref.mediaType === 'application/json' ? [] : [ref.mediaType]),
    ]),
  };
}

// Only the immutable recorded_event join supplies the omitted fields.
export function indexedEvent(event: TrajectoryEvent) {
  const {
    schema: _schema,
    schemaVersion: _version,
    sequence: _cursor,
    sessionId: _session,
    sourceEventType: _type,
    identityConfidence: _confidence,
    origin,
    $detail: _detail,
    ...fields
  } = compactEvent(event);
  // Preserve a different original Store on imported or forked work.
  const sameStore = event.runOriginStoreId === origin.storeId;
  return {
    ...fields,
    ...(sameStore ? {} : { origin: { storeId: origin.storeId } }),
    $stores: fields.$stores | (sameStore ? 16 : 0),
    $detail: [event.sourceRecordRevision, event.recordedStatus, event.phase, event.attributes],
  };
}

export function expandEvent(input: unknown): unknown {
  if (!input || typeof input !== 'object' || !('$refs' in input)) return input;
  const { $refs, $stores, ...event } = input as Record<string, unknown>;
  if (
    !Array.isArray($refs) ||
    typeof $stores !== 'number' ||
    !Number.isInteger($stores) ||
    $stores < 0 ||
    $stores >= 32 ||
    !event.origin ||
    typeof event.origin !== 'object' ||
    typeof event.eventId !== 'string' ||
    'evidenceRefs' in event
  )
    return null;
  // 0017 encoded these fields by name. 0018 stores the same public values in order.
  if (Object.hasOwn(event, '$detail')) {
    const tuple = event.$detail;
    const keys = Object.hasOwn(event, 'occurredAt')
      ? ['sourceRecordRevision', 'recordedStatus', 'phase', 'attributes']
      : ['sourceRecordRevision', 'recordedStatus', 'phase', 'occurredAt', 'attributes'];
    if (!Array.isArray(tuple) || tuple.length !== keys.length || keys.some((key) => key in event))
      return null;
    keys.forEach((key, i) => {
      event[key] = tuple[i];
    });
    delete event.$detail;
  }
  if ($stores & 16) {
    if (
      !Object.hasOwn(event, 'occurredAt') ||
      typeof event.runOriginStoreId !== 'string' ||
      'storeId' in event.origin
    )
      return null;
    event.origin = { ...event.origin, storeId: event.runOriginStoreId };
  }
  if (!event.origin || typeof event.origin !== 'object' || !('storeId' in event.origin))
    return null;
  const storeId = event.origin.storeId;
  for (const [i, key] of stores.entries()) {
    if ($stores & (1 << i)) {
      if (key in event) return null;
      event[key] = storeId;
    }
  }
  const refs = [];
  for (const tuple of $refs) {
    if (!Array.isArray(tuple) || (tuple.length !== 3 && tuple.length !== 4)) return null;
    const [kind, contentVersion, availability, mediaType = 'application/json'] = tuple;
    if (typeof kind !== 'string' || typeof contentVersion !== 'string') return null;
    refs.push({
      kind,
      contentVersion,
      availability,
      mediaType,
      evidenceId: 'ev_' + hash([event.eventId, kind, contentVersion]),
    });
  }
  return { ...event, evidenceRefs: refs };
}

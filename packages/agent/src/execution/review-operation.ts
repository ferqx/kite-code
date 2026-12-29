import type { Json } from '../storage/types';
import { publicOperands } from './review-facts';

type Fields = Record<string, Json>;
function fields(value: Json | undefined): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// The history projector has already applied provenance, privacy and size checks.
// Never re-read remote payloads or promote service-reported data into a guarantee.
function describeResults(entries: Json | undefined) {
  if (!Array.isArray(entries)) return;
  for (const entry of entries) {
    if (!fields(entry) || entry.kind !== 'tool_result' || entry.omitted) continue;
    const { outcome, dispatched, observed, queryEvidence } = entry;
    const execution: Fields = {};
    if (outcome !== undefined) execution.outcome = outcome;
    if (dispatched !== undefined) execution.dispatched = dispatched;
    entry.execution = execution;
    delete entry.outcome;
    delete entry.dispatched;
    if (!fields(observed) || outcome !== 'succeeded' || dispatched !== true) continue;
    // Only a positive uniqueness proof is meaningful. Its absence
    // is not a new requirement for a directly named object.
    if (fields(queryEvidence) && queryEvidence.uniqueResult === 'not_established')
      delete queryEvidence.uniqueResult;
    const registered = fields(queryEvidence) && queryEvidence.source === 'registered_connection';
    // Unregistered reports keep their original trust level. Never manufacture
    // queryEvidence or a cardinality guarantee for a cross-tool observation.
    const coverage: Fields = {};
    for (const key of ['complete', 'count', 'truncated']) {
      const value = observed[key];
      if (key === 'count' ? typeof value === 'number' : typeof value === 'boolean') {
        coverage[key] = value!;
        delete observed[key];
      }
    }
    if (Object.keys(coverage).length)
      entry[registered ? 'reportedQueryCoverage' : 'reportedMetadata'] = coverage;
  }
}

// Reformat only classified, already public operands. Keep the original paths,
// their order, and every value. This projection has no authority at dispatch.
export function operationMaterial(payload: string, limit: number, input?: Json) {
  const packet = JSON.parse(payload) as Fields;
  if (
    (packet.domain !== 'mcp' && packet.domain !== 'delegation') ||
    !fields(packet.target) ||
    !fields(packet.observations)
  )
    return payload;
  const observations = packet.observations;
  const tool: Fields = { ...packet.target };
  delete packet.target;
  if (fields(packet.task) && Array.isArray(packet.task.allTargetIdentifiersIn)) {
    packet.task.directUserMentionsOfAllTargets = packet.task.allTargetIdentifiersIn;
    delete packet.task.allTargetIdentifiersIn;
  }
  if (packet.domain === 'mcp') {
    if (input && Array.isArray(packet.context)) {
      const operands = publicOperands(input, observations.otherFields, packet.context);
      if (operands.length) packet.userNamedParameters = operands;
    }
    if (observations.service !== undefined) {
      tool.service = observations.service;
      delete observations.service;
    }
    for (const [key, role] of [
      ['objects', 'objects'],
      ['proposedValues', 'changes'],
      ['recipients', 'recipients'],
      ['parameters', 'parameters'],
      ['fileReferences', 'fileReferences'],
    ] as const) {
      const values = observations[key];
      if (!fields(values)) continue;
      packet[role] = Object.entries(values).map(([source, value]) => ({ source, value }));
      delete observations[key];
    }
  } else if (observations.target !== undefined) {
    // The assignment name never identifies an existing collaborator.
    if (packet.operation === 'task.spawn') {
      packet.taskName = observations.target;
      observations.effectNow = 'create and start a new child task. taskName is its label';
    } else {
      const queue = packet.operation === 'task.message';
      packet.recipient = observations.target ?? (queue ? 'parent' : null);
      // The registered task protocol limits delivery to direct collaborators.
      // Do not claim this handle exists before the Store resolves it.
      observations.deliveryScope = queue
        ? 'direct parent or child only, verified at delivery'
        : 'existing direct child only, verified at delivery';
      observations.effectNow = queue
        ? 'queue information for the recipient without starting work'
        : 'assign work to the existing recipient, starting a turn if idle or steering the active turn';
    }
    delete observations.target;
  }
  if (fields(packet.history)) {
    describeResults(packet.history.entries);
    const background = packet.decisionBackground;
    const order = packet.history.order;
    if (
      fields(background) &&
      Array.isArray(background.priorInputsInOrder) &&
      Array.isArray(order)
    ) {
      // The transcript already gives the order. Preserve projection
      // membership, keeping the original sequence when it differs.
      const prior = background.priorInputsInOrder;
      const included = new Set(prior);
      const common = order.filter((ref) => included.has(ref));
      if (common.length === prior.length && common.every((ref, i) => ref === prior[i])) {
        const extra = order.filter((ref) => !included.has(ref));
        delete background.priorInputsInOrder;
        if (extra.length) background.additionalRecords = extra;
        if (!Object.keys(background).length) delete packet.decisionBackground;
      }
    }
  }
  const { observations: rest, ...data } = packet;
  const result = JSON.stringify({ ...data, tool, observations: rest });
  return result.length <= limit ? result : payload;
}

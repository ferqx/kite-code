import type { Message } from '@kite-ai/client';
import type { Message as DesktopMessage } from '@kite-ai/ui/desktop';
import type { NativeAgentActivity } from './native-agent-activity';
import { NativeDisplayCache, sameNativeDisplayValue } from './native-display-cache';
import { nativeToolPresentationKey, verifiedNativeAgentControl } from './native-tool-messages';
import type { NativeToolExecution, NativeToolMessageFact } from './tool-messages-bridge';

type Child = { row: DesktopMessage; activity: NativeAgentActivity };
type Completion = NonNullable<NativeToolMessageFact['agentWaitCompletions']>[number];
type Wait = {
  row: DesktopMessage;
  completions: readonly Completion[];
};
type CreationBatch = {
  id: string;
  turnId: string;
  toolKeys: readonly (string | undefined)[];
};
type CreationGroup = {
  id: string;
  first: number;
  members: DesktopMessage[];
  children: Child[];
  expected: number;
  succeeded: number;
  pending: boolean;
  creationsSettled: boolean;
  waits: Wait[];
};
type OperationGroup = { id: string; members: DesktopMessage[]; pending: boolean };

/** Model batch evidence can outlive the bounded execution View that first proved it. */
export class NativeAgentCreationHistory {
  private readonly scopes = new NativeDisplayCache<readonly CreationBatch[]>();

  retain(scope: string, current: readonly CreationBatch[]) {
    const previous = this.scopes.get(scope) ?? [];
    if (!current.length) return previous;
    const all = new Map(previous.map((batch) => [batch.id, batch]));
    for (const batch of current) {
      const saved = all.get(batch.id);
      if (saved?.turnId === batch.turnId && saved.toolKeys.length === batch.toolKeys.length) {
        all.set(batch.id, {
          ...batch,
          toolKeys: batch.toolKeys.map((key, index) => key ?? saved.toolKeys[index]),
        });
      } else all.set(batch.id, batch);
    }
    const batches = [...all.values()];
    if (sameNativeDisplayValue(previous, batches)) return previous;
    this.scopes.set(scope, batches);
    return batches;
  }
}

const agentOperations = new Set([
  'spawn_agent',
  'follow_up_agent',
  'interrupt_agent',
  'send_agent_message',
]);

const rowKey = (row: DesktopMessage) => row.presentationKey ?? row.id;
const needsApproval = (row: DesktopMessage) =>
  row.approval?.state === 'awaiting_user' ||
  row.approval?.state === 'submitted' ||
  row.approval?.state === 'submission_unconfirmed';
const invisibleBoundary = (row: DesktopMessage) =>
  row.systemKind === 'turn_timing' ||
  row.systemKind === 'turn_terminal' ||
  (row.role !== 'tool' && row.presentation === 'hidden') ||
  (row.role === 'assistant' &&
    row.settled &&
    !row.text &&
    !row.hasOutputBody &&
    !row.hasAttachments);
const isPending = (status?: Child['activity']['childAgent']['workStatus']) =>
  status === 'planned' || status === 'dispatching' || status === 'running';

/** Body-free call order from the successful Model and its exact original Tool bindings. */
export function nativeAgentCreationBatches(
  executions: readonly NativeToolExecution[],
  storeId: string,
  sessionId: string,
): CreationBatch[] {
  const batches: CreationBatch[] = [];
  for (const model of executions) {
    if (
      model.kind !== 'model' ||
      model.status !== 'succeeded' ||
      model.originStoreId !== storeId ||
      model.sessionId !== sessionId ||
      !model.runId ||
      !model.result ||
      typeof model.result !== 'object' ||
      Array.isArray(model.result)
    )
      continue;
    const plans = model.result.agentSpawnBatches;
    if (!Array.isArray(plans)) continue;
    for (const plan of plans) {
      if (!Array.isArray(plan) || plan.length < 2) continue;
      const calls = plan.flatMap((call) => {
        if (
          !call ||
          typeof call !== 'object' ||
          Array.isArray(call) ||
          typeof call.callId !== 'string' ||
          !call.callId ||
          (call.executionId !== undefined && typeof call.executionId !== 'string')
        )
          return [];
        return [call];
      });
      if (calls.length !== plan.length) continue;
      const toolKeys = calls.map((call) => {
        const id = call.executionId;
        return typeof id === 'string' && id
          ? nativeToolPresentationKey(storeId, sessionId, model.runId!, id)
          : undefined;
      });
      batches.push({
        id: JSON.stringify([
          'native-agent-creation',
          storeId,
          sessionId,
          model.id,
          calls[0]!.callId,
        ]),
        turnId: JSON.stringify(['native-run', storeId, sessionId, model.runId]),
        toolKeys,
      });
    }
  }
  return batches;
}

export function projectNativeAgentGroups(
  rows: readonly DesktopMessage[],
  {
    activityFor,
    factFor,
    messageFor,
    liveWaitTargets,
    batches = [],
    activeTurn,
  }: {
    activityFor: (row: DesktopMessage) => NativeAgentActivity | undefined;
    factFor: (row: DesktopMessage) => NativeToolMessageFact | undefined;
    messageFor: (row: DesktopMessage) => Message | undefined;
    liveWaitTargets: ReadonlyMap<string, readonly string[]>;
    batches?: readonly CreationBatch[];
    activeTurn?: string;
  },
) {
  const creationGroups = new Map<string, CreationGroup>();
  const operationGroups = new Map<string, OperationGroup>();
  const groupByCarrier = new Map<string, CreationGroup>();
  const groupedWaits = new Set<string>();
  if (
    !batches.length &&
    !rows.some(
      (row) =>
        row.toolName && (agentOperations.has(row.toolName) || row.toolName === 'wait_agent_events'),
    )
  )
    return { creationGroups, operationGroups, groupedWaits, messages: rows };
  const owners = new Map<string, string>();
  const representatives = new Map<number, DesktopMessage>();
  const positions = new Map(rows.map((row, index) => [rowKey(row), { index, row }]));
  const childActivities = new Map<string, NativeAgentActivity>();
  for (const row of rows) {
    if (row.toolName !== 'spawn_agent' && row.toolName !== 'follow_up_agent') continue;
    const fact = factFor(row);
    const control = fact && verifiedNativeAgentControl(fact);
    // Keep sent guidance in the parent's tool history, separate from the original dispatch.
    if (control?.kind === 'follow_up' && control.mode === 'steer') continue;
    const activity = activityFor(row);
    if (activity) childActivities.set(row.id, activity);
  }
  const addGroup = (
    id: string,
    candidates: { index: number; row: DesktopMessage }[],
    expected: number,
  ) => {
    if (!candidates.length) return;
    const members = candidates.map(({ row }) => row);
    const children = members.flatMap((row) => {
      const activity = childActivities.get(row.id);
      return activity ? [{ row, activity }] : [];
    });
    const known = members.map((row) => (row.settled ? factFor(row)?.status : undefined));
    const creationsSettled =
      known.length === expected && known.every((status) => status && !isPending(status));
    const first = Math.min(...candidates.map(({ index }) => index));
    const turnId = members[0]!.turnId;
    const group: CreationGroup = {
      id,
      first,
      members,
      children,
      expected,
      succeeded: known.filter((status) => status === 'succeeded').length,
      pending: turnId === activeTurn && !creationsSettled,
      creationsSettled,
      waits: [],
    };
    creationGroups.set(id, group);
    representatives.set(first, {
      id,
      turnId,
      sealedTurn: members[0]!.sealedTurn,
      role: 'tool',
      toolName: 'spawn_agent',
      presentation: 'standalone',
      presentationGroupId: id,
      text: '',
      settled: !group.pending,
    });
    for (const row of members) {
      owners.set(row.id, id);
      const dispatch = factFor(row)?.agentSpawnDispatchId;
      if (dispatch) groupByCarrier.set(dispatch, group);
    }
    for (const { activity } of children) groupByCarrier.set(activity.executionId, group);
  };
  for (const batch of batches) {
    addGroup(
      batch.id,
      batch.toolKeys.flatMap((key) => {
        const entry = key && positions.get(key);
        return entry && entry.row.turnId === batch.turnId && !needsApproval(entry.row)
          ? [entry]
          : [];
      }),
      batch.toolKeys.length,
    );
  }
  // Adjacent creation attempts outside a sealed Model batch share one group
  // through receipt and child directory updates.
  let adjacent: { index: number; row: DesktopMessage }[] = [];
  const endAdjacent = () => {
    if (adjacent.length > 1) {
      addGroup(`creation-group:${rowKey(adjacent[0]!.row)}`, adjacent, adjacent.length);
    }
    adjacent = [];
  };
  for (const [index, row] of rows.entries()) {
    if (
      row.toolName === 'spawn_agent' &&
      row.turnId &&
      !row.tracePending &&
      !needsApproval(row) &&
      !owners.has(row.id)
    ) {
      if (adjacent.length && adjacent[0]!.row.turnId !== row.turnId) endAdjacent();
      adjacent.push({ index, row });
      continue;
    }
    if (invisibleBoundary(row) || row.tracePending) continue;
    endAdjacent();
  }
  endAdjacent();

  let operations: { index: number; row: DesktopMessage }[] = [];
  const endOperations = () => {
    const first = operations[0];
    if (
      first &&
      operations.length > 1 &&
      operations.some(({ row }) => row.toolName !== 'spawn_agent')
    ) {
      const members = operations.map(({ row }) => row);
      const id = `agent-operations:${rowKey(first.row)}`;
      const pending =
        first.row.turnId === activeTurn &&
        members.some((row) => !row.settled && !row.executionUnconfirmed);
      operationGroups.set(id, { id, members, pending });
      representatives.set(first.index, {
        id,
        turnId: first.row.turnId,
        sealedTurn: first.row.sealedTurn,
        role: 'tool',
        presentation: 'standalone',
        presentationGroupId: id,
        text: '',
        settled: !pending,
        agentWorkPending: members.some((row) =>
          isPending(childActivities.get(row.id)?.childAgent.workStatus),
        ),
      });
      for (const row of members) owners.set(row.id, id);
    }
    operations = [];
  };
  for (const [index, row] of rows.entries()) {
    if (
      row.role === 'tool' &&
      row.turnId &&
      row.toolName &&
      agentOperations.has(row.toolName) &&
      !row.tracePending &&
      row.presentation !== 'hidden' &&
      !row.approval &&
      !owners.has(row.id)
    ) {
      if (operations.length && operations[0]!.row.turnId !== row.turnId) endOperations();
      operations.push({ index, row });
      continue;
    }
    if (invisibleBoundary(row) || row.tracePending) continue;
    endOperations();
  }
  endOperations();

  for (const [index, row] of rows.entries()) {
    if (row.toolName !== 'wait_agent_events' || !row.turnId || row.approval || row.tracePending)
      continue;
    const saved = messageFor(row);
    const fact = factFor(row);
    const exactReceipt =
      saved &&
      !saved.originMessage &&
      saved.role === 'tool' &&
      saved.status === 'complete' &&
      saved.sourceIds?.length === 1 &&
      saved.sourceIds[0] === fact?.executionId &&
      fact?.definitionId === 'task.events' &&
      fact.definitionVersion === '1'
        ? fact
        : undefined;
    const completions = exactReceipt?.agentWaitCompletions ?? [];
    const targets =
      exactReceipt?.agentWaitDispatchIds ??
      liveWaitTargets.get(row.id) ??
      completions.map(({ executionId }) => executionId);
    const group = targets.length ? groupByCarrier.get(targets[0]!) : undefined;
    if (
      !group ||
      group.first >= index ||
      group.members[0]!.turnId !== row.turnId ||
      !targets.every((id) => groupByCarrier.get(id) === group) ||
      !completions.every(({ executionId }) => groupByCarrier.get(executionId) === group)
    )
      continue;
    group.waits.push({ row, completions });
    groupedWaits.add(row.id);
    owners.set(row.id, group.id);
  }

  const pendingChildren = new Set(
    rows.flatMap((row) =>
      !owners.has(row.id) && isPending(childActivities.get(row.id)?.childAgent.workStatus)
        ? [row.id]
        : [],
    ),
  );
  for (const group of creationGroups.values()) {
    if (
      nativeAgentGroupSteps(group).some((step) => step.kind === 'child' && isPending(step.status))
    ) {
      const representative = representatives.get(group.first)!;
      representatives.set(group.first, { ...representative, agentWorkPending: true });
    }
  }
  // Keep original rows available to reading-state retention and tool receipt rendering.
  const messages =
    owners.size || pendingChildren.size
      ? rows.flatMap((row, index) => {
          const group = representatives.get(index);
          const owner = owners.get(row.id);
          const member = owner
            ? { ...row, presentationOwner: { toolGroupId: owner } }
            : pendingChildren.has(row.id)
              ? { ...row, agentWorkPending: true }
              : row;
          return group ? [group, member] : [member];
        })
      : rows;
  return { creationGroups, operationGroups, groupedWaits, messages };
}

type Status = NonNullable<Child['activity']['childAgent']['workStatus']>;
export type NativeAgentGroupStep =
  | { kind: 'child'; key: string; row: DesktopMessage; status: Status }
  | { kind: 'creation'; key: string; row: DesktopMessage }
  | { kind: 'wait'; key: string; row: DesktopMessage };

export function nativeAgentGroupSteps(group: CreationGroup): NativeAgentGroupStep[] {
  const terminalByCarrier = new Map<string, Completion['status']>();
  for (const { completions } of group.waits)
    for (const { executionId, status } of completions) terminalByCarrier.set(executionId, status);

  const byRow = new Map(group.children.map((child) => [child.row.id, child]));
  const steps = group.members.map((row): NativeAgentGroupStep => {
    const key = `child:${rowKey(row)}`;
    const child = byRow.get(row.id);
    if (!child) return { kind: 'creation', key, row };
    const { childAgent, executionId } = child.activity;
    const current = childAgent.workStatus;
    // A saved wait can settle first while the verified child directory catches up.
    const status = isPending(current) ? (terminalByCarrier.get(executionId) ?? current) : current;
    return { kind: 'child', key, row, status };
  });
  for (const { row } of group.waits) steps.push({ kind: 'wait', key: rowKey(row), row });
  return steps;
}

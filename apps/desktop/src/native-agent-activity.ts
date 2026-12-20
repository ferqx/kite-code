import type { BackgroundExecutionItem, Execution, Message } from '@kite-ai/client';
import type { ToolActivity } from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';

import type { ComponentProps } from 'react';
import type { NativeSelection } from './native-bridge';
import { nativeToolPresentationKey, verifiedNativeAgentControl } from './native-tool-messages';
import {
  type NativeToolMessageFact,
  nativeAgentDispatchIds,
  nativeAgentWaitDispatchIds,
  nativeAgentWaitHasEmptyInput,
} from './tool-messages-bridge';

type ChildAgent = NonNullable<ComponentProps<typeof ToolActivity>['childAgent']>;
export type NativeAgentActivity = {
  sourceTool: NonNullable<BackgroundExecutionItem['sourceTool']>;
  parentRunId: string;
  executionId: string;
  sessionId: string;
  parentSessionId: string;
  storeId: string;
  started: boolean;
  childAgent: ChildAgent & { workStatus: NonNullable<ChildAgent['workStatus']> };
};

/** Reuse the environment's verified directory; these facts grant no execution authority. */
export function nativeAgentActivities(
  items: readonly BackgroundExecutionItem[],
  storeId: string | undefined,
  parentSessionId: string | undefined,
): NativeAgentActivity[] {
  if (!storeId || !parentSessionId) return [];
  return items.flatMap((item) => {
    const { execution, sourceTool, childSession, childRun, run, session, rootSession } = item;
    if (
      !sourceTool ||
      !['task.spawn', 'task.follow_up'].includes(sourceTool.definitionId) ||
      sourceTool.definitionVersion !== '1' ||
      sourceTool.id !== execution.parentExecutionId ||
      execution.originStoreId !== storeId ||
      execution.sessionId !== parentSessionId ||
      session.id !== parentSessionId ||
      execution.rootSessionId !== rootSession.id ||
      session.rootSessionId !== rootSession.id ||
      !childSession ||
      childSession.deletedAt !== null ||
      childSession.id !== execution.childSessionId ||
      childSession.parentSessionId !== parentSessionId ||
      childSession.rootSessionId !== rootSession.id ||
      childSession.workspaceId !== session.workspaceId ||
      !run ||
      run.sessionId !== parentSessionId ||
      run.originStoreId !== storeId ||
      run.rootWorkCommandId !== execution.rootWorkCommandId ||
      run.rootWorkSeq !== execution.rootWorkSeq ||
      (childRun &&
        (childRun.sessionId !== childSession.id ||
          childRun.originStoreId !== storeId ||
          childRun.originCommandId !== `child-start-${execution.id}` ||
          childRun.rootWorkCommandId !== execution.rootWorkCommandId ||
          childRun.rootWorkSeq !== execution.rootWorkSeq))
    )
      return [];
    return [
      {
        sourceTool,
        parentRunId: run.id,
        executionId: execution.id,
        sessionId: childSession.id,
        parentSessionId,
        storeId,
        started: Boolean(childRun),
        childAgent: {
          identity: JSON.stringify([storeId, childSession.id]),
          name: childSession.title || displayText('activity', 'subagent'),
          workStatus: execution.status,
        },
      },
    ];
  });
}

/** Session state supplies this input only for the exact captured builtin binding. */
export function nativeLiveAgentWaitDispatchIds(
  execution: Pick<
    Execution,
    | 'kind'
    | 'definitionId'
    | 'definitionVersion'
    | 'runId'
    | 'originStoreId'
    | 'status'
    | 'toolInput'
    | 'authorization'
  > &
    Partial<Pick<Execution, 'result'>>,
): readonly string[] | undefined {
  if (
    execution.kind !== 'tool' ||
    execution.definitionId !== 'task.events' ||
    execution.definitionVersion !== '1' ||
    !execution.runId ||
    !execution.originStoreId ||
    !['planned', 'dispatching', 'running'].includes(execution.status)
  )
    return undefined;
  const { result } = execution;
  if (
    nativeAgentWaitHasEmptyInput(execution.toolInput) &&
    execution.authorization?.dispatched === true &&
    execution.status !== 'planned' &&
    result &&
    typeof result === 'object' &&
    !Array.isArray(result)
  )
    return nativeAgentDispatchIds(result.agentWaitDispatchIds);
  return nativeAgentWaitDispatchIds(execution.toolInput);
}

/** Count only original carriers visible in the same confirmed view as the dispatched wait. */
export function nativeAgentWaitRemaining(
  selection: NativeSelection | undefined,
  turnId: string | undefined,
  include?: (executionId: string, runId: string) => boolean,
): number | true | undefined {
  if (!selection || selection.session.parentSessionId !== null || !turnId) return;
  const { session, storeId } = selection;
  const run = selection.runs.find(
    (candidate) =>
      candidate.isActive &&
      candidate.sessionId === session.id &&
      candidate.originStoreId === storeId &&
      JSON.stringify(['native-run', storeId, session.id, candidate.id]) === turnId,
  );
  if (!run) return;
  const local = selection.executions.filter(
    (execution) => execution.sessionId === session.id && execution.originStoreId === storeId,
  );
  const ids = new Set<string>();
  for (const execution of local) {
    if (
      execution.runId !== run.id ||
      !['dispatching', 'running'].includes(execution.status) ||
      execution.authorization?.dispatched !== true ||
      execution.cancelRequestedAt !== null ||
      include?.(execution.id, run.id) === false
    )
      continue;
    for (const id of nativeLiveAgentWaitDispatchIds(execution) ?? []) ids.add(id);
  }
  if (!ids.size) return;
  const carriers = local.filter(
    (execution) => execution.kind === 'job' && execution.childSessionId && ids.has(execution.id),
  );
  if (carriers.length !== ids.size) return true;
  const remaining = carriers.filter(({ status }) =>
    ['planned', 'dispatching', 'running'].includes(status),
  ).length;
  return remaining || undefined;
}

/** Link the original tool or its verified control receipt to the exact observed carrier. */
export function nativeAgentActivityForTool(
  activities: readonly NativeAgentActivity[],
  message: Message | undefined,
  fact: NativeToolMessageFact | undefined,
): NativeAgentActivity | undefined {
  if (
    !message ||
    !fact ||
    fact.status !== 'succeeded' ||
    message.role !== 'tool' ||
    message.status !== 'complete' ||
    message.originMessage ||
    message.id !== fact.messageId ||
    message.sourceIds?.length !== 1 ||
    message.sourceIds[0] !== fact.executionId
  )
    return;
  const agentControl = verifiedNativeAgentControl(fact);
  const matches = activities.filter((activity) => {
    if (activity.parentSessionId !== message.sessionId) return false;
    const isOriginalSource =
      activity.sourceTool.id === fact.executionId &&
      activity.sourceTool.definitionId === fact.definitionId &&
      activity.sourceTool.definitionVersion === fact.definitionVersion &&
      activity.parentRunId === message.runId;
    if (!agentControl)
      return (
        isOriginalSource &&
        (!fact.agentSpawnDispatchId || activity.executionId === fact.agentSpawnDispatchId)
      );
    return (
      activity.executionId === agentControl.dispatchId &&
      activity.sessionId === agentControl.childSessionId &&
      (agentControl.kind !== 'follow_up' || agentControl.mode !== 'new_turn' || isOriginalSource)
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}

/** A directory binding can prove a live spawn before its durable tool receipt arrives. */
export function nativeAgentActivityForSpawn(
  activities: readonly NativeAgentActivity[],
  presentationKey: string | undefined,
): NativeAgentActivity | undefined {
  if (!presentationKey) return;
  const matches = activities.filter(
    (activity) =>
      activity.started &&
      activity.sourceTool.definitionId === 'task.spawn' &&
      activity.childAgent.workStatus !== 'planned' &&
      nativeToolPresentationKey(
        activity.storeId,
        activity.parentSessionId,
        activity.parentRunId,
        activity.sourceTool.id,
      ) === presentationKey,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/** Resolve a request label from the selected parent's verified child directory. */
export function nativeAgentFollowUpName(
  activities: readonly NativeAgentActivity[],
  target: string,
): string | undefined {
  const alias = /^a[1-9][0-9]{0,18}$/u.test(target);
  const names = new Map<string, string>();
  for (const activity of activities) {
    if ((alias ? activity.sourceTool.agentTarget : activity.sessionId) === target)
      names.set(activity.sessionId, activity.childAgent.name);
  }
  return names.size === 1 ? names.values().next().value : undefined;
}

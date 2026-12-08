import type { Execution, Run } from '@kite-ai/client';
import type { NativeExecutionObservation, NativeState } from './native-bridge';

export function nativeHasUnsettledWork(
  runs: readonly Pick<Run, 'isActive'>[] | undefined,
  executions: readonly Pick<Execution, 'status'>[] | undefined,
): boolean {
  return !!(
    runs?.some((run) => run.isActive) ||
    executions?.some(({ status }) =>
      ['planned', 'dispatching', 'running', 'outcome_unknown'].includes(status),
    )
  );
}

/** Match readonly facts to the exact reading; never manufacture a NativeSelection. */
export function nativeExecutionObservation(
  state:
    | Pick<NativeState, 'generation' | 'historyEpoch' | 'selection' | 'executionObservation'>
    | undefined,
): NativeExecutionObservation | undefined {
  const observation = state?.executionObservation,
    selection = state?.selection;
  return observation &&
    selection &&
    observation.generation === state.generation &&
    observation.historyEpoch === (state.historyEpoch ?? 0) &&
    observation.storeId === selection.storeId &&
    observation.sessionId === selection.session.id &&
    observation.workspaceId === selection.session.workspaceId &&
    observation.viewSelection === (selection.viewSelection ?? selection.viewGeneration)
    ? observation
    : undefined;
}

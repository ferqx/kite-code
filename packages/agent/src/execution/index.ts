import { UnifiedExecution as UnifiedExecutionCore } from './dispatch/core';

export type UnifiedExecution = Pick<
  UnifiedExecutionCore,
  | 'interactionRequesterWithReceipt'
  | 'jobAuthorizationTime'
  | 'requirements'
  | 'requirementEvaluation'
  | 'requirementsChanged'
  | 'authorizationCheck'
  | 'internalModel'
  | 'model'
  | 'tool'
  | 'fileEditBatchExecution'
  | 'toolExecution'
  | 'job'
  | 'unconfirmedJobCount'
  | 'stopUnconfirmedJobs'
  | 'action'
>;
export const UnifiedExecution: {
  new (...args: ConstructorParameters<typeof UnifiedExecutionCore>): UnifiedExecution;
  readonly prototype: UnifiedExecution;
} = UnifiedExecutionCore;

export {
  DesktopWebApprovalPaused,
  type ExecutionOptions,
  type ExecutionScope,
  type ModelResponse,
  PendingUserCancellation,
  type RequirementRegistrationTransition,
  type ScopedBindings,
  type StandaloneScope,
  type ToolExecutionResult,
  type ToolScope,
} from './dispatch/contracts';

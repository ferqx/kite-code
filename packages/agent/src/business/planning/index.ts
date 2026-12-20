import { createPlanContext } from './validation/create-plan-context';
import { createPlanExtension } from './validation/create-plan-extension';
import { createPlanTools } from './validation/create-plan-tools';
import { createPolicy } from './validation/create-policy';
import { finishPlanningValidation } from './validation/finish-planning-validation';

export { createPlanFiles } from './files';
export { canSteerQueuedFollowUp } from './queued-input';

/** Business records and predicates only. Permissions and execution authority remain in the host. */
export function createPlanningValidation(...args: Parameters<typeof createPolicy>) {
  const planPolicy = createPolicy(...args);
  const planTools = createPlanTools(
    planPolicy,
    () => planExtension,
    () => planContext,
  );
  const planExtension = createPlanExtension(planPolicy, planTools, () => planContext);
  const planContext = createPlanContext(planPolicy, planTools);
  return finishPlanningValidation(planExtension, planContext);
}
export {
  currentPlanReference,
  type PlanningInitialization,
  type PlanningOptions,
  type PlanningRunPolicy,
  type PlanningState,
  planningExtensionId,
} from './validation/shared';

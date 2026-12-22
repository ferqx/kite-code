import type { ModelMessage, ModelRequest } from '@kite-ai/ai';
import type { ScopedBindings } from '../execution';
import { createModelToolSurface } from '../model-tools';
import { childDeadlineMessage } from '../run-budget-context';
import type { RunRecord } from '../storage/types';
import { appendChildCapacityNotice } from './capabilities';
import type { SessionPrefix } from './session-prefix';

/** A preview must not commit a session tool catalogue or reserve a child slot. */
export function decisionBudgetRequest(
  request: ModelRequest,
  scope: { bindings: ScopedBindings; sessionPrefix?: SessionPrefix },
) {
  const surface = createModelToolSurface(request, scope.bindings.tools);
  if (scope.sessionPrefix)
    surface.request.tools = [...scope.sessionPrefix.budgetTools(surface, scope.bindings)];
  return surface.request;
}

/** The same late notices apply to automatic preflight and ordinary dispatch.
 * Recheck at dispatch: slots and the remaining time can change during preflight. */
export function decisionNotices(child: boolean, capacity: () => ModelMessage | undefined) {
  let accepted: string | undefined;
  const key = (run: RunRecord, modelId: string) =>
    JSON.stringify([run.id, run.contextSelectionId, modelId]);
  return {
    append(
      messages: readonly ModelMessage[],
      run: RunRecord,
      modelId: string,
      imageWindow: boolean,
    ) {
      const notice = capacity();
      if (notice)
        return appendChildCapacityNotice(messages, notice, accepted !== key(run, modelId));
      const deadline =
        child && !imageWindow && childDeadlineMessage(run.id, run.deadlineAt, Date.now());
      return deadline ? [...messages, deadline] : messages;
    },
    accept(run: RunRecord, modelId: string) {
      accepted = key(run, modelId);
    },
  };
}

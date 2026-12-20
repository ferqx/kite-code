import type { Extension } from '../../../extensions';
import { AgentError } from '../../../storage/types';
import type { createPlanContext } from './create-plan-context';
import type { createPlanExtension } from './create-plan-extension';

export function finishPlanningValidation(
  planExtension: ReturnType<typeof createPlanExtension>,
  planContext: ReturnType<typeof createPlanContext>,
) {
  const { extension, conditions } = planExtension;
  const {
    captureModelContext,
    initializeRequirements,
    permissionGate,
    readApprovedPlanReview,
    readPlanningState,
    sourcesFor,
  } = planContext;

  return {
    extension: {
      ...extension,
      context: {
        async capture(request, context) {
          return captureModelContext(request, context);
        },
        async captureBatch(requests, context) {
          for (const request of requests)
            if (request.sessionId !== context.sessionId)
              throw new AgentError('invalid_extension_scope');
          if (!requests.length) return [];
          const isModelRequest = (request: import('../../../context').SourceRequest) =>
            request.input &&
            typeof request.input === 'object' &&
            !Array.isArray(request.input) &&
            request.input.kind === 'model_request';
          const model =
            requests.find(
              (request) => request.planImplementationGuidance === true && isModelRequest(request),
            ) ?? requests.find(isModelRequest);
          return captureModelContext(model ?? requests[0]!, context);
        },
      },
    } satisfies Extension,
    conditions,
    initializeRequirements,
    permissionGate,
    readApprovedPlanReview,
    readPlanningState,
    sourcesFor,
  };
}

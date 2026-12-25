import type { ToolScope } from '../execution';
import {
  bindExecutionConfirmation,
  executionConfirmationBinding,
  sameExecutionConfirmation,
} from '../execution-confirmation';
import type { AuthorizationRequest } from '../extensions';
import { semanticDigest } from '../json';
import type { ExecutionAdmission } from '../storage/port';
import { AgentError, type Json } from '../storage/types';
import { freeze } from './contracts';
import type { AgentRuntime } from './core';

export async function prepareExecutionConfirmation(
  this: AgentRuntime,
  scope: ToolScope,
  request: AuthorizationRequest,
  execution: ExecutionAdmission,
): Promise<import('../execution-confirmation').PreparedExecutionConfirmation | null> {
  if (request.kind === 'model') return null;
  const behaviors = scope.bindings?.toolBehaviors ?? this.options.toolBehaviors ?? [];
  const behavior = behaviors.find(
    (value) =>
      value.capability.kind === request.kind &&
      value.capability.definitionId === request.definitionId &&
      value.capability.definitionVersion === request.definitionVersion,
  );
  if (request.kind !== 'job' && !behavior?.executionConfirmation) return null;
  if (execution.parentExecutionId && execution.parentHasInteraction && request.kind === 'job') {
    const parent = await this.options.store.getExecution(execution.parentExecutionId);
    const interaction =
      parent?.interactionBinding &&
      (await this.options.store.getInteraction({
        expectedStoreId: execution.originStoreId,
        sessionId: execution.sessionId,
        interactionId: parent.interactionBinding.interactionId,
      }));
    const raw =
      interaction &&
      (interaction.request as { executionConfirmation?: Json }).executionConfirmation;
    if (raw) {
      const binding = executionConfirmationBinding(raw);
      const owner = behaviors.find(
        (behavior) =>
          behavior.capability.kind === parent!.kind &&
          behavior.capability.definitionId === parent!.definitionId &&
          behavior.capability.definitionVersion === parent!.definitionVersion,
      );
      const command = await this.options.store.getCommand(execution.originCommandId);
      const operation = command?.request as { kind?: string; operationKey?: string } | undefined;
      const step = binding.steps.find((step) => step.key === operation?.operationKey);
      if (
        !parent?.authorization?.dispatched ||
        !execution.cancelWithParent ||
        parent.sessionId !== execution.sessionId ||
        parent.originStoreId !== execution.originStoreId ||
        parent.rootWorkCommandId !== execution.rootWorkCommandId ||
        parent.rootWorkSeq !== execution.rootWorkSeq ||
        !owner?.executionConfirmation ||
        !sameExecutionConfirmation(binding.owner, {
          capability: owner.capability,
          contractRef: owner.contractRef,
          configurationDigest: owner.configurationDigest,
        }) ||
        interaction!.state !== 'answered' ||
        !interaction!.acceptedDecisionRevision ||
        interaction!.answer?.kind !== 'approval' ||
        interaction!.answer.decision !== 'approve' ||
        binding.executionId !== parent.id ||
        binding.attempt !== parent.attempt ||
        binding.inputDigest !== (await semanticDigest(parent.input)) ||
        operation?.kind !== 'operation.job' ||
        !step ||
        step.capability.kind !== request.kind ||
        step.capability.definitionId !== request.definitionId ||
        step.capability.definitionVersion !== request.definitionVersion ||
        step.inputDigest !== (await semanticDigest(request.input))
      )
        throw new AgentError('execution_confirmation_step_mismatch');
      return {
        proof: {
          binding,
          interactionId: interaction!.id,
          decisionRevision: interaction!.acceptedDecisionRevision,
          stepKey: step.key,
        },
      };
    }
  }
  if (!behavior?.executionConfirmation) return null;
  const declaration = await behavior.executionConfirmation({
    ...request,
    input: freeze(structuredClone(request.input)),
  });
  request.signal.throwIfAborted();
  if (!declaration) return null;
  const owner = {
    capability: behavior.capability,
    contractRef: behavior.contractRef,
    configurationDigest: behavior.configurationDigest,
  };
  const binding = await bindExecutionConfirmation(owner, request, execution.attempt, declaration);
  return { binding, declaration: freeze(structuredClone(declaration)) };
}

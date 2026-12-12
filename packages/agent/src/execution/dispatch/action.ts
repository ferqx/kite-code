import type { ActionDefinition, ToolResult } from '../../extensions';
import { AgentError, type Json, type ToolCall } from '../../storage/types';
import { AuthorizationCheckUnavailableError } from '../authorization-check-feedback';
import { hostRevocationAuthorization } from '../host-control';
import { isPublicAuthorizationDeniedError } from '../interactions';
import {
  authorizationDeniedContent,
  identity,
  type StandaloneScope,
  type ToolScope,
} from './contracts';
import type { UnifiedExecution } from './core';

export async function recordRejectedTool(
  this: UnifiedExecution,
  scope: ToolScope,
  executionId: string,
  call: ToolCall,
  stepId: string,
  source: Json,
  input: Json,
  code: string,
  version = 'unavailable',
  schemaError?: string,
): Promise<ToolResult> {
  const work = identity(scope);
  await this.prepare(scope, {
    executionId,
    stepId,
    callId: call.id,
    kind: 'tool',
    definitionId: call.name,
    definitionVersion: version,
    input,
    decisionSource: source,
  });
  const result: ToolResult = {
    outcome: 'failed',
    content:
      code === 'workspace_unavailable'
        ? 'The original working directory is unavailable. This tool was not run.'
        : code,
    details: {
      code,
      ...(schemaError ? { schemaError } : {}),
      ...(code === 'workspace_unavailable'
        ? { dispatchCommitted: false, adapterAttempted: false }
        : {}),
    },
  };
  await this.options.store.finishExecution({
    expectedStoreId: work.originStoreId,
    owner: scope.owner,
    executionId,
    status: 'failed',
    result: JSON.parse(JSON.stringify(result)) as Json,
    ...(work.runId && (source as Record<string, Json> | null)?.review !== true
      ? {
          message: {
            role: 'tool' as const,
            content: result.content,
            toolCallId: call.id,
            sourceIds: [executionId],
          },
        }
      : {}),
  });
  return result;
}

export async function action(
  this: UnifiedExecution,
  scope: StandaloneScope,
  input: {
    executionId: string;
    extensionId: string;
    definition: ActionDefinition;
    prepared: Json;
    decisionSource: Json;
    predecessorExecutionId?: string;
    attempt?: number;
    reprepareOnFreshness?: boolean;
    execute: (signal: AbortSignal) => Promise<ToolResult>;
  },
): Promise<ToolResult> {
  return this.liveScope(scope, input.executionId, (bound) => this.performAction(bound, input));
}

export async function performAction(
  this: UnifiedExecution,
  scope: StandaloneScope,
  input: {
    executionId: string;
    extensionId: string;
    definition: ActionDefinition;
    prepared: Json;
    decisionSource: Json;
    predecessorExecutionId?: string;
    attempt?: number;
    reprepareOnFreshness?: boolean;
    execute: (signal: AbortSignal) => Promise<ToolResult>;
  },
): Promise<ToolResult> {
  const definitionId = `${input.extensionId}/${input.definition.id}`;
  const hostAuthorization = hostRevocationAuthorization(input.definition, input.prepared);
  await this.options.store.planAction({
    expectedStoreId: scope.command.originStoreId,
    owner: scope.owner,
    commandId: scope.command.id,
    executionId: input.executionId,
    extensionId: input.extensionId,
    definitionId,
    definitionVersion: input.definition.version,
    input: input.prepared,
    decisionSource: input.decisionSource,
    ...(scope.parentExecutionId ? { parentExecutionId: scope.parentExecutionId } : {}),
    ...(input.predecessorExecutionId
      ? { predecessorExecutionId: input.predecessorExecutionId, attempt: input.attempt }
      : {}),
  });
  let release: (() => void) | undefined;
  let attempted = false;
  let result: ToolResult;
  try {
    const acquired = await this.acquireDispatch(
      scope,
      input.executionId,
      definitionId,
      input.definition.version,
      input.prepared,
      input.decisionSource,
      input.definition.resources,
      { kind: 'job', hostAuthorization },
    );
    release = acquired.release;
    scope.signal.throwIfAborted();
    attempted = true;
    result = await input.execute(scope.signal);
    if (
      !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(result.outcome) ||
      typeof result.content !== 'string'
    )
      throw new AgentError('invalid_action_result');
    if (result.modelImages !== undefined) throw new AgentError('action_images_unsupported');
    if (result.modelContent) {
      if (
        result.modelContent.kind !== 'artifact' ||
        result.modelContent.encoding !== 'utf-8' ||
        !this.options.validateArtifacts
      )
        throw new AgentError('model_content_invalid');
      await this.options.validateArtifacts(scope, [result.modelContent.reference]);
    }
    if (result.artifactRefs?.length) {
      if (!this.options.validateArtifacts) throw new AgentError('artifact_references_unavailable');
      await this.options.validateArtifacts(scope, result.artifactRefs);
    }
  } catch (error) {
    result = {
      outcome: attempted ? 'outcome_unknown' : scope.signal.aborted ? 'cancelled' : 'failed',
      content:
        !attempted && error instanceof AuthorizationCheckUnavailableError
          ? error.message
          : !attempted && isPublicAuthorizationDeniedError(error)
            ? authorizationDeniedContent('action', error.reason)
            : error instanceof AgentError
              ? error.code
              : 'action_failed',
      details: {
        code: error instanceof AgentError ? error.code : 'action_failed',
        adapterAttempted: attempted,
        ...(error instanceof AuthorizationCheckUnavailableError
          ? { authorizationCheck: error.check }
          : {}),
        ...(!attempted && isPublicAuthorizationDeniedError(error) ? { reason: error.reason } : {}),
      },
    };
  }
  try {
    const details = result.details;
    const preparingNextAttempt =
      input.reprepareOnFreshness === true &&
      result.outcome === 'failed' &&
      details &&
      typeof details === 'object' &&
      !Array.isArray(details) &&
      details.code === 'context_refresh_required' &&
      details.adapterAttempted === false;
    await this.options.store.applyExtensionAction({
      expectedStoreId: scope.command.originStoreId,
      owner: scope.owner,
      executionId: input.executionId,
      extensionId: input.extensionId,
      status: result.outcome,
      result: JSON.parse(JSON.stringify(result)) as Json,
      preparingNextAttempt: !!preparingNextAttempt,
    });
    return result;
  } finally {
    release?.();
  }
}

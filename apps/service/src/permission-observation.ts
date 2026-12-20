import { AsyncLocalStorage } from 'node:async_hooks';
import type { AgentRuntime } from '@kite-ai/agent';
import type { resolveSessionExecutionRoot } from './session-execution-root';

type DecisionRoot = {
  runtime?: AgentRuntime;
  sessionId: string;
  executionId: string;
  session?: ReturnType<AgentRuntime['getSession']>;
  execution?: ReturnType<AgentRuntime['getExecution']>;
  storeId?: Promise<string>;
  value?: ReturnType<typeof resolveSessionExecutionRoot>;
};
export const decisionRoot = new AsyncLocalStorage<DecisionRoot>();

// Trust, permission mode and planning read the same identity for one authorization.
// A later authorization (including dispatch) always starts a new scope.
export function withDecisionRoot<T>(
  runtime: AgentRuntime | undefined,
  request: { sessionId: string; executionId: string },
  read: () => Promise<T>,
) {
  if (!runtime) return read();
  const scope: DecisionRoot = {
    runtime,
    sessionId: request.sessionId,
    executionId: request.executionId,
  };
  return decisionRoot.run(scope, async () => {
    try {
      return await read();
    } finally {
      // Async descendants must not retain a decision after its owner returns.
      scope.runtime = undefined;
      scope.session = undefined;
      scope.execution = undefined;
      scope.value = undefined;
    }
  });
}

export function decisionSession(runtime: AgentRuntime, id: string) {
  const scope = decisionRoot.getStore();
  if (scope?.runtime !== runtime || scope.sessionId !== id) return runtime.getSession(id);
  scope.session ??= runtime.getSession(id);
  return scope.session;
}
export function decisionExecution(runtime: AgentRuntime, id: string) {
  const scope = decisionRoot.getStore();
  if (scope?.runtime !== runtime || scope.executionId !== id) return runtime.getExecution(id);
  scope.execution ??= runtime.getExecution(id);
  return scope.execution;
}
export async function decisionStoreId(runtime: AgentRuntime) {
  const scope = decisionRoot.getStore();
  if (scope?.runtime !== runtime) return (await runtime.getMetadata()).storeId;
  scope.storeId ??= runtime.getMetadata().then((m) => m.storeId);
  return scope.storeId;
}

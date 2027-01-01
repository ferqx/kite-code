import { expect } from 'bun:test';
import type { MockChatRequest, MockModelServer, MockResponse } from './fixtures';
import { parseDraftSavedPlan } from './fixtures';
import { waitForCondition } from './terminal-screen';
import {
  observePersistedTurnEvents,
  requirePersistedRuntimeReady,
  type TestWorkspace,
} from './test-workspace';

function toolResult(request: MockChatRequest, id: string): Record<string, unknown> {
  const values = request.messages.filter(
    (message) => message.role === 'tool' && message.tool_call_id === id,
  );
  if (values.length !== 1) throw Error(`current_plan_original_result_missing:${id}`);
  return JSON.parse(String(values[0]!.content));
}

/** Each completed step has a real current-Run File receipt and exact progress CAS. */
export function currentPlanWorkResponses(
  reviewCallId: string,
  steps: readonly string[],
  work?: { kind: 'read'; path: string },
): MockResponse[] {
  let identity: ReturnType<typeof parseDraftSavedPlan>, runId: string;
  return steps.flatMap((stepId, index): MockResponse[] => {
    const previousId = index === 0 ? reviewCallId : `${reviewCallId}-progress-${index - 1}`;
    const startId = `${reviewCallId}-start-${index}`;
    const writeId = `${reviewCallId}-work-${index}`,
      updateId = `${reviewCallId}-progress-${index}`;
    const path = work?.path ?? `plan-evidence-${stepId}.txt`;
    return [
      {
        response(request) {
          let value = toolResult(request, previousId);
          if (index === 0) {
            const references = request.messages.flatMap((message) => {
              if (message.role !== 'user') return [];
              try {
                const candidate = JSON.parse(String(message.content));
                return candidate?.kind === 'current_plan_reference' ? [candidate] : [];
              } catch {
                return [];
              }
            });
            if (value.status !== 'approved' || references.length !== 1)
              throw Error('current_plan_reference_unavailable');
            value = references[0]!;
            identity = parseDraftSavedPlan(JSON.stringify(value));
            if (typeof value.runId !== 'string' || !value.runId)
              throw Error('current_plan_run_unavailable');
            runId = value.runId;
          } else {
            if (
              value.runId !== runId ||
              typeof value.revision !== 'string' ||
              value.planId !== identity.plan_id ||
              value.version !== identity.version ||
              value.digest !== identity.structural_digest ||
              typeof value.progress_ref !== 'string' ||
              !value.progress_ref.startsWith('progress.')
            )
              throw Error('current_plan_progress_receipt_unavailable');
          }
          if (typeof value.plan_ref !== 'string' || !value.plan_ref.startsWith('plan.'))
            throw Error('current_plan_reference_unavailable');
          return {
            expectedRequest: {
              toolResults: [
                {
                  toolCallId: previousId,
                  contentIncludes: index === 0 ? ['"status":"approved"'] : ['"revision"'],
                },
              ],
            },
            message: {
              tool_calls: [
                {
                  id: startId,
                  name: 'planning.update',
                  args: { stepId, status: 'running' },
                },
              ],
            },
          };
        },
      },
      {
        response(request) {
          const started = toolResult(request, startId);
          const steps = started.steps as Record<string, { status?: string }> | undefined;
          if (
            started.runId !== runId ||
            started.planId !== identity.plan_id ||
            started.version !== identity.version ||
            started.digest !== identity.structural_digest ||
            steps?.[stepId]?.status !== 'running'
          )
            throw Error('current_plan_start_receipt_unavailable');
          return {
            expectedRequest: {
              toolResults: [
                { toolCallId: startId, contentIncludes: ['"status":"running"', stepId] },
              ],
            },
            message: {
              tool_calls: [
                {
                  id: writeId,
                  name: work?.kind === 'read' ? 'read_file' : 'write_file',
                  args:
                    work?.kind === 'read'
                      ? { path }
                      : { path, content: `Completed ${stepId} in the approved plan.\n` },
                },
              ],
            },
          };
        },
      },
      {
        response(request) {
          const actual = toolResult(request, writeId);
          if (typeof actual.executionId !== 'string' || actual.runId !== runId)
            throw Error('current_plan_work_receipt_unavailable');
          return {
            expectedRequest: {
              toolResults: [{ toolCallId: writeId, contentIncludes: [path, '"executionId"'] }],
            },
            message: {
              tool_calls: [
                {
                  id: updateId,
                  name: 'planning.update',
                  args: {
                    stepId,
                    status: 'completed',
                    executionId: actual.executionId,
                  },
                },
              ],
            },
          };
        },
      },
    ];
  });
}

/** The new Core has one Run boundary; it does not fabricate separate legacy run/turn events. */
export async function assertCurrentPlanCompletion(
  workspace: TestWorkspace,
  task: string,
  server: MockModelServer,
) {
  await waitForCondition(
    () => {
      const value = observePersistedTurnEvents(workspace, task);
      return (
        value.status === 'ready' &&
        value.value?.events.some(
          (event) => event.type === 'run.finished' && event.status === 'completed',
        ) === true
      );
    },
    `actual completed Run for ${task}`,
    10_000,
  );
  const actual = requirePersistedRuntimeReady(observePersistedTurnEvents(workspace, task));
  expect(actual).toBeDefined();
  const terminal = actual!.events.filter((event) => event.type === 'run.finished');
  expect(terminal).toHaveLength(1);
  expect(terminal[0]!.status).toBe('completed');
  expect(actual!.events.some((event) => event.status === 'outcome_unknown')).toBe(false);
  const diagnostics = new Set(
    server
      .getRequests()
      .flatMap((request) => request.messages)
      .filter(
        (message) =>
          typeof message.content === 'string' &&
          message.content.includes('completion_diagnostic') &&
          message.content.includes('plan_draft_pending'),
      )
      .map((message) => String(message.content)),
  );
  expect(diagnostics.size).toBe(0);
}

import { isDeepStrictEqual } from 'node:util';
import type { Client, Tool } from '@modelcontextprotocol/client';
import {
  CallToolResultSchema,
  CancelTaskResultSchema,
  CreateTaskResultSchema,
  GetTaskResultSchema,
} from '@modelcontextprotocol/core';
import type {
  JobContext,
  JobDefinition,
  JobHandle,
  Json,
  StopConfirmation,
  ToolDefinition,
  ToolResult,
} from '../extensions';
import { isWorkerCleanupFailure } from '../platform/process/owned-worker';
import { McpAdapterError } from './errors';
import { deliverMcpResult, deliverMcpToolResult } from './result-delivery';
import { mcpTaskStatusContent, mcpUnconfirmedContent } from './result-feedback';

/** Private live adapter: no cold restoration and no I/O until the ordinary Job starts. */
export function createTaskBinding(options: {
  descriptor: Tool;
  tool: Pick<ToolDefinition, 'id' | 'version' | 'description' | 'inputSchema'>;
  identity: Json;
  client: Pick<Client, 'request'>;
  timeout: number;
  validateInput(input: Json, signal: AbortSignal): Promise<boolean>;
  validateOutput(input: unknown, signal: AbortSignal): Promise<boolean>;
  beforeStart(signal: AbortSignal): Promise<void>;
  retain(): () => Promise<void>;
  request<T>(work: () => Promise<T>): Promise<T>;
}) {
  const tickets = new Map<string, { input: Json; sessionId: string; originStoreId: string }>();
  const states = new WeakMap<
    JobHandle,
    {
      taskId: string;
      delivery: { executionId: string; artifacts?: JobContext['resultArtifacts'] };
      signal: AbortSignal;
      release: () => Promise<void>;
      terminal?: ToolResult;
      ended: boolean;
      cancellation?: Promise<StopConfirmation>;
    }
  >();
  const jobId = `${options.tool.id}.task`;
  const replies = {
    'tasks/get': GetTaskResultSchema,
    'tasks/result': CallToolResultSchema,
    'tasks/cancel': CancelTaskResultSchema,
  };
  const wire = <M extends keyof typeof replies>(method: M, taskId: string, signal?: AbortSignal) =>
    options.request(() =>
      options.client.request({ method, params: { taskId } }, replies[method], {
        timeout: options.timeout,
        ...(signal ? { signal } : {}),
      }),
    );
  const unknown = (code: string): ToolResult => ({
    outcome: 'outcome_unknown',
    content: mcpUnconfirmedContent(code),
    details: { code, remoteStopConfirmed: false },
  });
  function state(handle: JobHandle) {
    const value = states.get(handle);
    if (!value) throw new Error('mcp_task_live_handle_unavailable');
    return value;
  }
  const job: JobDefinition = {
    resultArtifacts: true,
    id: jobId,
    version: options.tool.version,
    description:
      'Execute one immutable remote MCP Task; transport authentication does not grant this Job',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ticket', 'arguments', 'binding'],
      properties: {
        ticket: { type: 'string' },
        arguments: options.tool.inputSchema,
        binding: { const: options.identity },
      },
    },
    async start(input, context) {
      const ticket =
        input && typeof input === 'object' && !Array.isArray(input) ? input.ticket : undefined;
      const admitted = typeof ticket === 'string' ? tickets.get(ticket) : undefined;
      if (
        !admitted ||
        admitted.sessionId !== context.sessionId ||
        !isDeepStrictEqual((input as Record<string, Json>).arguments, admitted.input) ||
        !isDeepStrictEqual((input as Record<string, Json>).binding, options.identity)
      )
        throw new Error('mcp_task_binding_unavailable');
      tickets.delete(ticket as string);
      await options.beforeStart(context.signal);
      context.signal.throwIfAborted();
      const release = options.retain();
      try {
        const created = await options.request(() =>
          options.client.request(
            {
              method: 'tools/call',
              params: { name: options.descriptor.name, arguments: admitted.input, task: {} },
            },
            CreateTaskResultSchema,
            { timeout: options.timeout, signal: context.signal },
          ),
        );
        const handle: JobHandle = {
          reference: {
            adapter: 'mcp.task',
            adapterVersion: 1,
            binding: options.identity,
            originalStoreId: admitted.originStoreId,
            sessionId: context.sessionId,
            executionId: context.executionId,
            taskId: created.task.taskId,
          },
        };
        states.set(handle, {
          taskId: created.task.taskId,
          delivery: { executionId: context.executionId, artifacts: context.resultArtifacts },
          signal: context.signal,
          release,
          ended: false,
        });
        return handle;
      } catch (error) {
        await release();
        throw error; // Generic Job host preserves dispatched-but-unconfirmed effects.
      }
    },
    async *observe(handle) {
      const active = state(handle);
      let result: ToolResult;
      try {
        for (;;) {
          if (active.terminal) {
            result = active.terminal;
            break;
          }
          active.signal.throwIfAborted();
          const task = await wire('tasks/get', active.taskId, active.signal);
          if (task.taskId !== active.taskId) throw new Error('mcp_task_identity_invalid');
          if (task.status === 'completed') {
            const value = await wire('tasks/result', active.taskId, active.signal);
            active.ended = true;
            const invalid =
              !value.isError &&
              !(await options.validateOutput(value.structuredContent, active.signal));
            const delivered = await deliverMcpToolResult(
              value,
              active.delivery,
              invalid ? 'outcome_unknown' : value.isError ? 'failed' : 'succeeded',
              false,
            );
            result = invalid
              ? {
                  ...delivered,
                  content: `${mcpUnconfirmedContent('mcp_task_output_invalid')}\n${delivered.content}`,
                  details: {
                    ...(delivered.details as Record<string, Json>),
                    code: 'mcp_task_output_invalid',
                    remoteStopConfirmed: false,
                  },
                }
              : delivered;
            break;
          }
          if (task.status === 'failed' || task.status === 'cancelled') {
            active.ended = true;
            result = await deliverMcpResult(
              {
                taskId: task.taskId,
                status: task.status,
                ...(task.statusMessage === undefined ? {} : { statusMessage: task.statusMessage }),
              },
              active.delivery,
              (value) => mcpTaskStatusContent(value as Parameters<typeof mcpTaskStatusContent>[0]),
              task.status === 'cancelled' ? 'cancelled' : 'failed',
              false,
            );
            break;
          }
          if (task.status === 'input_required') {
            result = unknown('mcp_task_input_required_unsupported');
            break;
          }
          yield { type: 'progress', value: { taskId: active.taskId, status: task.status } };
          // Remote poll hints cannot delay cancellation or install an unbounded timer.
          await new Promise<void>((resolve, reject) => {
            const onAbort = () => {
              clearTimeout(timer);
              active.signal.removeEventListener('abort', onAbort);
              reject(new Error('mcp_task_cancelled'));
            };
            const timer = setTimeout(
              () => {
                active.signal.removeEventListener('abort', onAbort);
                resolve();
              },
              Math.max(1, Math.min(250, task.pollInterval ?? 100)),
            );
            active.signal.addEventListener('abort', onAbort, { once: true });
            if (active.signal.aborted) onAbort();
          });
        }
      } catch (error) {
        if (isWorkerCleanupFailure(error)) throw error;
        if (active.cancellation) await active.cancellation;
        result = active.terminal ?? unknown('mcp_task_unconfirmed');
      }
      active.terminal = result;
      yield { type: 'terminal', result, supervision: active.ended ? 'ended' : 'unknown' };
    },
    cancel(handle) {
      const active = state(handle);
      if (active.ended) return Promise.resolve({ status: 'already_finished' as const });
      if (active.cancellation) return active.cancellation;
      active.cancellation = (async (): Promise<StopConfirmation> => {
        try {
          const value = await wire('tasks/cancel', active.taskId);
          if (value.taskId !== active.taskId) return { status: 'unknown' };
          if (value.status === 'cancelled') {
            active.ended = true;
            active.terminal = await deliverMcpResult(
              {
                taskId: value.taskId,
                status: 'cancelled',
                ...(value.statusMessage === undefined
                  ? {}
                  : { statusMessage: value.statusMessage }),
              },
              active.delivery,
              (value) => mcpTaskStatusContent(value as Parameters<typeof mcpTaskStatusContent>[0]),
              'cancelled',
              false,
            );
            return { status: 'stopped' };
          }
          if (value.status === 'completed' || value.status === 'failed') {
            active.ended = true;
            return { status: 'already_finished' };
          }
          return { status: 'requested' };
        } catch {
          return { status: 'unknown' };
        }
      })();
      return active.cancellation;
    },
    async dispose(handle) {
      const active = state(handle);
      if (active.ended) await active.release();
    },
  };
  const tool: ToolDefinition = {
    ...options.tool,
    async execute(input, context) {
      const skipped = (content: string): ToolResult => ({
        outcome: context.signal.aborted ? 'cancelled' : 'failed',
        content: context.signal.aborted ? 'mcp_cancelled_before_call' : content,
        details: { adapterAttempted: false },
      });
      if (context.signal.aborted) return skipped('mcp_cancelled_before_call');
      let captured: Json;
      try {
        captured = structuredClone(input);
        if (!(await options.validateInput(captured, context.signal)))
          return skipped('mcp_arguments_invalid');
      } catch (error) {
        if (isWorkerCleanupFailure(error)) throw error;
        return skipped(error instanceof McpAdapterError ? error.code : 'mcp_payload_limit');
      }
      if (context.signal.aborted) return skipped('mcp_cancelled_before_call');
      const own = await context.getExecution(context.executionId);
      if (context.signal.aborted || !own?.originStoreId)
        return skipped('mcp_task_binding_unavailable');
      if (tickets.size >= 512) return skipped('mcp_task_capacity');
      const ticket = context.executionId;
      if (!tickets.has(ticket))
        tickets.set(ticket, {
          input: captured,
          sessionId: context.sessionId,
          originStoreId: own.originStoreId,
        });
      try {
        const ref = await context.operations.ensure({
          key: 'remote-task',
          cancellation: 'detached',
          request: {
            kind: 'job',
            definitionId: job.id,
            definitionVersion: job.version,
            input: {
              ticket,
              arguments: structuredClone(captured),
              binding: structuredClone(options.identity),
            },
          },
        });
        return {
          outcome: 'succeeded',
          content: 'MCP Task scheduled; this receipt is not remote completion',
          details: { operationRef: ref as unknown as Json, remoteCompleted: false },
        };
      } catch (error) {
        tickets.delete(ticket);
        throw error;
      }
    },
  };
  return { tool, job };
}

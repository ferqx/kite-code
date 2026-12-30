import { Database } from 'bun:sqlite';
import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  type AgentClient,
  type Command,
  canonicalCallerCommandRequest,
  type Run,
} from '@kite-ai/client';
import type { ScheduledTaskClock } from '../../electron/scheduled-task-runner';
import { createScheduledTaskData, scheduledTaskSchemas } from '../../electron/scheduled-tasks';
import type { NativeCreation } from '../../src/native-bridge';

export function fixture(storeId = 'store') {
  const db = new Database(':memory:');
  for (const schema of scheduledTaskSchemas) db.exec(schema);
  const data = createScheduledTaskData(() => db as unknown as DatabaseSync);
  const creations = new Map<string, NativeCreation>();
  const port = {
    ...data,
    begin(input: NativeCreation['input']) {
      const old = creations.get(input.commandId);
      if (old) return { created: false, value: old };
      const value: NativeCreation = { input: structuredClone(input), phase: 'pending' };
      creations.set(input.commandId, value);
      return { created: true, value };
    },
    finish(id: string, phase: NativeCreation['phase']) {
      const value = creations.get(id)!;
      value.phase = phase;
      return value;
    },
  };
  let now = Date.UTC(2026, 9, 15, 8, 59);
  const timers = new Map<unknown, () => void>();
  const clock: ScheduledTaskClock = {
    now: () => now,
    setTimeout(callback) {
      const id = {};
      timers.set(id, callback);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
  const task = data.saveScheduledTask(
    {
      id: 'task',
      name: 'Morning',
      prompt: 'Exact prompt 中文🙂',
      workspaceId: 'workspace',
      modelId: 'fixed',
      storeId,
      enabled: true,
      schedule: { frequency: 'daily', time: '09:00', timeZone: 'UTC' },
    },
    now,
  );
  return {
    db,
    creations,
    data: port,
    task,
    clock,
    timers,
    advance(ms: number) {
      now += ms;
    },
  };
}
export function fakeClient(f: ReturnType<typeof fixture>) {
  const posts: string[] = [],
    commands = new Map<string, Command>(),
    runs = new Map<string, Run>();
  const client = {
    serverInfo: { storeId: 'store' },
    async getPermissionMode(sessionId: string) {
      return {
        storeId: 'store',
        sessionId,
        scopeSessionId: sessionId,
        revision: '1',
        defaultRevision: '1',
      };
    },
    async setPermissionMode() {
      return { state: 'applied' };
    },
    async createSession(input: NativeCreation['input']) {
      expect(
        f.data.scheduledTaskRuns().find((run) => run.createCommandId === input.commandId)!.status,
      ).toBe('creating');
      expect(
        f.data.scheduledTaskRuns().some((run) => run.createCommandId === input.commandId),
      ).toBe(true);
      posts.push('create');
      commands.set(input.commandId, {
        id: input.commandId,
        sessionId: input.sessionId,
        originStoreId: 'store',
        kind: 'session.create',
        status: 'applied',
        receipt: { sessionId: input.sessionId },
        cancelRequestedAt: null,
      });
      return { id: input.sessionId, workspaceId: input.workspaceId, parentSessionId: null };
    },
    async startRun(
      sessionId: string,
      input: { commandId: string; content: string; modelId: string },
    ) {
      expect(
        f.data
          .scheduledTaskRuns()
          .some((run) => run.startCommandId === input.commandId && run.status === 'starting'),
      ).toBe(true);
      expect(input.content).toBe('Exact prompt 中文🙂');
      expect(input.modelId).toBe('fixed');
      posts.push('start');
      const id = `run-${posts.length}`;
      const command: Command = {
        id: input.commandId,
        sessionId,
        originStoreId: 'store',
        kind: 'run.start',
        status: 'applied',
        receipt: { runId: id },
        requestDigest: createHash('sha256')
          .update(
            canonicalCallerCommandRequest({
              kind: 'run.start',
              expectedStoreId: 'store',
              ...input,
            }),
          )
          .digest('hex'),
        cancelRequestedAt: null,
      };
      commands.set(input.commandId, command);
      runs.set(id, {
        id,
        sessionId,
        originCommandId: input.commandId,
        originStoreId: 'store',
        status: 'waiting_interaction',
        isActive: true,
        createdAt: 0,
        finishedAt: null,
        reason: null,
      });
      return command;
    },
    async getCommand(id: string) {
      if (!commands.has(id)) throw Error('not_found');
      return commands.get(id)!;
    },
    async getRun(id: string) {
      return runs.get(id)!;
    },
    async getView(id: string) {
      return {
        storeId: 'store',
        session: { id, workspaceId: 'workspace', parentSessionId: null, deletedAt: null },
        executions: [],
        runs: [...runs.values()].filter((run) => run.sessionId === id),
      };
    },
    async listAllBackgroundExecutions() {
      return [];
    },
  };
  return { client: client as unknown as AgentClient, posts, commands, runs };
}

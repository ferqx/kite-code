import { expect, test } from 'bun:test';
import { decodeNativeRequest } from '../electron/native-ipc';

const input = {
  id: 'task',
  name: 'Review',
  prompt: 'Review the project',
  workspaceId: 'workspace',
  modelId: 'fixed',
  storeId: 'store',
  enabled: true,
  schedule: { frequency: 'weekdays', time: '09:30' },
} as const;
test('scheduled IPC is closed and accepts only local bounded schedule data', () => {
  const request = { method: 'scheduled.save', operation: 'create', generation: 1, input } as const;
  expect(decodeNativeRequest(request)).toEqual(request);
  const read = {
    method: 'scheduled.branch',
    generation: 1,
    workspaceId: input.workspaceId,
  } as const;
  expect(decodeNativeRequest(read)).toEqual(read);
  const custom = {
    ...request,
    input: {
      ...input,
      independentWorktree: true,
      worktreeBranch: 'release/next',
      schedule: { ...input.schedule, fixedTimeZone: 'America/New_York' },
    },
  } as const;
  expect(decodeNativeRequest(custom)).toEqual(custom);
  for (const permissionMode of ['accept_edits', 'auto', 'full'] as const) {
    const configured = { ...request, input: { ...input, permissionMode } };
    expect(decodeNativeRequest(configured)).toEqual(configured);
  }
  const projectless = { ...request, input: { ...input, workspaceId: null } };
  expect(decodeNativeRequest(projectless)).toEqual(projectless);
  for (const bad of [
    { ...read, workspaceId: '../' },
    { ...read, workspaceId: null },
    { ...read, targetBranch: 'main' },
    { ...request, input: { ...input, worktreeBranch: 'main' } },
    ...['', 'HEAD~1', 'feature..x', 'abc.lock', '-d', 'refs/heads/dev', '中'.repeat(82)].map(
      (worktreeBranch) => ({ ...custom, input: { ...custom.input, worktreeBranch } }),
    ),
    { ...custom, input: { ...custom.input, workspaceId: null } },
    {
      ...custom,
      input: { ...custom.input, schedule: { ...custom.input.schedule, missed: 'skip' } },
    },
    {
      ...custom,
      input: { ...custom.input, schedule: { ...custom.input.schedule, missed: 'replay' } },
    },
    {
      ...custom,
      input: {
        ...custom.input,
        schedule: { ...custom.input.schedule, fixedTimeZone: 'Not/AZone' },
      },
    },
    { ...request, input: { ...input, workspaceId: undefined } },
    { ...request, input: { ...input, permissionMode: 'unrestricted' } },
    { ...request, input: { ...input, permissionMode: null } },
    { ...request, extra: true },
    { ...request, operation: undefined },
    { ...request, operation: 'upsert' },
    { ...request, operation: 'update', input: { ...input, id: undefined } },
    { ...request, generation: 0 },
    { ...request, input: { ...input, environment: 'worktree' } },
    { ...request, input: { ...input, schedule: { ...input.schedule, cron: '*' } } },
    { ...request, input: { ...input, schedule: { ...input.schedule, timeZone: 'Not/AZone' } } },
    { ...request, input: { ...input, schedule: { ...input.schedule, timeZone: 'UTC' } } },
    { ...request, input: { ...input, schedule: { ...input.schedule, time: '25:00' } } },
    { method: 'scheduled.toggle', generation: 1, id: 'task', enabled: 'true' },
    { method: 'scheduled.delete', generation: 1, id: '../task' },
  ])
    expect(() => decodeNativeRequest(bad)).toThrow();
  for (const method of ['scheduled.runNow', 'scheduled.delete'] as const) {
    expect(decodeNativeRequest({ method, generation: 1, id: 'task' })).toEqual({
      method,
      generation: 1,
      id: 'task',
    });
  }
});

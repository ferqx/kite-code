import { expect, test } from 'bun:test';
import type { AuthorizationRequest, Json } from '../../../src/extensions';
import { createDefaultTaskRequestClassifier, defaultTaskRoles } from '../../../src/extensions/task';
import {
  builtinCapability,
  type CapabilityDescription,
  createPermissionPolicy,
  isBuiltinTaskTool,
} from '../../../src/permissions';

const request = (
  definitionId: string,
  input: Json,
  kind: 'tool' | 'job' = 'tool',
): AuthorizationRequest =>
  ({
    kind,
    definitionId,
    definitionVersion: '1',
    input,
    signal: new AbortController().signal,
  }) as AuthorizationRequest;

function authorizeTask(
  request: AuthorizationRequest,
  mode: 'accept_edits' | 'auto' | 'full',
  capability: CapabilityDescription,
  missing?: 'selection' | 'trust',
) {
  return createPermissionPolicy({
    readPolicy: () => ({
      mode,
      workspaceTrust: missing !== 'trust',
      revision: 'current-task',
      allowed:
        missing === 'selection'
          ? []
          : [
              {
                kind: request.kind,
                definitionId: request.definitionId,
                definitionVersion: request.definitionVersion,
              },
            ],
    }),
    describeCapability: () => capability,
  }).authorize(request);
}

test('registered coordination skips all approvals in all modes and keeps the actual effects', async () => {
  for (const id of [
    'task.spawn',
    'task.follow_up',
    'task.message',
    'task.events',
    'task.list',
    'task.interrupt',
  ]) {
    const action = request(id, {});
    expect(isBuiltinTaskTool(action)).toBe(true);
    const capability: CapabilityDescription = {
      kind: 'tool',
      definitionId: id,
      definitionVersion: '1',
      ...builtinCapability('builtin.task', id, 'tool', '', '1'),
      revision: 'builtin.task:1:1',
      approvalExempt: 'builtin.task',
      hardAllowed: true,
    };
    for (const mode of ['auto', 'accept_edits', 'full'] as const) {
      const allowed = await authorizeTask(action, mode, capability);
      expect(allowed.allowed).toBe(true);
      expect(allowed.check).toBeUndefined();
      expect(allowed.approval).toBeUndefined();
      expect(allowed.actionRisk).toBeUndefined();
      expect(allowed.snapshot).toMatchObject({
        data: { capability: { effects: capability.effects, approvalExempt: 'builtin.task' } },
      });
      for (const missing of ['selection', 'trust'] as const) {
        const denied = await authorizeTask(action, mode, capability, missing);
        expect(denied).toMatchObject({
          allowed: false,
          reason: missing === 'selection' ? 'capability_not_allowed' : 'workspace_untrusted',
        });
        expect(denied.approval).toBeUndefined();
      }
      expect(
        await authorizeTask(action, mode, {
          ...capability,
          hardAllowed: false,
          denialReason: 'role_denied',
        }),
      ).toMatchObject({ allowed: false, reason: 'role_denied' });
    }
  }
});

test('task exemption is closed to namesakes, altered effect sets, different kinds and future versions', async () => {
  const action = request('task.message', {});
  const base: CapabilityDescription = {
    kind: 'tool',
    definitionId: 'task.message',
    definitionVersion: '1',
    effects: ['unknown', 'record_write'],
    safeRead: false,
    revision: 'builtin.task:1:1',
    hardAllowed: true,
    approvalExempt: 'builtin.task',
  };
  expect(
    builtinCapability('other', 'task.message', 'tool', '', '1').approvalExempt,
  ).toBeUndefined();
  expect(
    builtinCapability('builtin.task', 'task.message', 'tool', '', '1').approvalExempt,
  ).toBeUndefined();
  for (const id of ['task.events', 'task.list'])
    expect(builtinCapability('builtin.task', id, 'tool', '', '2')).toEqual({
      effects: ['unknown'],
      safeRead: false,
    });
  for (const overrides of [
    { definitionVersion: '2' },
    { definitionId: 'task.future' },
    { kind: 'job' },
    { definitionId: 'files.write' },
    { revision: 'other.task:1:1' },
    { effects: ['external'] },
    { effects: ['unknown', 'record_write', 'network'] },
    { requiresApproval: true },
  ] as const) {
    const capability = { ...base, ...overrides };
    const denied = await authorizeTask(
      {
        ...action,
        kind: capability.kind,
        definitionId: capability.definitionId,
        definitionVersion: capability.definitionVersion,
      },
      'auto',
      capability,
    );
    expect(denied).toMatchObject({ allowed: false, reason: 'capability_metadata_invalid' });
    expect(denied.approval).toBeUndefined();
  }
});

test('only exact finite builtin role declarations classify Task creation and carrier as internal records', async () => {
  const describe = createDefaultTaskRequestClassifier(defaultTaskRoles);
  for (const role of defaultTaskRoles) {
    for (const invocation of [
      request('task.spawn', { taskName: 'a', preset: role.id, prompt: 'a' }),
      request(`agent/${role.id}`, { content: 'a' }, 'job'),
    ]) {
      expect(describe(invocation)).toMatchObject({
        internalRecordOnly: true,
        effects: ['record_write'],
        safeRead: false,
      });
    }
  }
  expect(describe(request('task.spawn', { prompt: 'ordinary task' }))).toMatchObject({
    internalRecordOnly: true,
  });
  expect(describe(request('task.spawn', { preset: 'custom', prompt: 'a' }))).toBeUndefined();
  for (const id of [
    'task',
    'task.execute',
    'send_message',
    'followup_task',
    'task_cancel',
    'agent/custom',
  ])
    expect(describe(request(id, { role: 'code' }))).toBeUndefined();
  expect(describe(request('task.execute', { role: 'custom' }))).toBeUndefined();
  for (const id of ['explore']) {
    const original = defaultTaskRoles.find((role) => role.id === id)!;
    expect(
      createDefaultTaskRequestClassifier([{ ...original, toolPolicy: 'parent' }])(
        request('task.spawn', { preset: id, prompt: 'a' }),
      ),
    ).toBeUndefined();
  }
  expect(
    createDefaultTaskRequestClassifier([
      { id: 'general', version: '1', toolPolicy: 'parent', modelId: 'custom' },
    ])(request('task.spawn', { preset: 'general', prompt: 'a' })),
  ).toBeUndefined();
  for (const id of ['worker', 'code', 'plan', 'review']) {
    expect(describe(request('task.spawn', { preset: id, prompt: 'a' }))).toBeUndefined();
    expect(describe(request(`agent/${id}`, { content: 'a' }, 'job'))).toBeUndefined();
  }
  const original = request('task.spawn', { preset: 'general', prompt: 'a' });
  const capability = {
    kind: original.kind,
    definitionId: original.definitionId,
    definitionVersion: '1',
    hardAllowed: true,
    ...describe(original),
  } as CapabilityDescription;
  const policy = createPermissionPolicy({
    readPolicy: () => ({
      mode: 'auto',
      workspaceTrust: true,
      revision: 'source',
      allowed: [
        { kind: original.kind, definitionId: original.definitionId, definitionVersion: '1' },
      ],
    }),
    describeCapability: () => capability,
  });
  const accepted = await policy.authorize(original);
  expect(accepted.allowed).toBe(true);
  expect(accepted.snapshot).toMatchObject({
    namespace: 'builtin.permissions',
    data: { capability: { internalRecordOnly: true } },
  });
  const changed = createPermissionPolicy({
    readPolicy: () => ({
      mode: 'auto',
      workspaceTrust: true,
      revision: 'source',
      allowed: [
        { kind: original.kind, definitionId: original.definitionId, definitionVersion: '1' },
      ],
    }),
    describeCapability: () => ({ ...capability, internalRecordOnly: undefined }),
  });
  expect((await changed.authorize(original)).allowed).toBe(false);
  expect((await changed.authorize(original)).revision).not.toBe(accepted.revision);
  expect(
    describe(request('task.spawn', { preset: 'general', prompt: 'changed' }))?.revision,
  ).not.toBe(capability.revision);
});

test('the omitted general and explicit general retain internal-record authorization in every permission mode', async () => {
  const describe = createDefaultTaskRequestClassifier(defaultTaskRoles);
  const inputs: Json[] = [{ prompt: 'a' }, { preset: 'general', prompt: 'a' }];
  for (const mode of ['auto', 'accept_edits', 'full'] as const) {
    for (const input of inputs) {
      const invocation = request('task.spawn', input);
      const policy = createPermissionPolicy({
        readPolicy: () => ({
          mode,
          workspaceTrust: true,
          revision: 'current-mode',
          allowed: [{ kind: 'tool', definitionId: 'task.spawn', definitionVersion: '1' }],
        }),
        describeCapability: () =>
          ({
            kind: 'tool',
            definitionId: 'task.spawn',
            definitionVersion: '1',
            hardAllowed: true,
            ...describe(invocation),
          }) as CapabilityDescription,
      });
      const decision = await policy.authorize(invocation);
      expect(decision.allowed).toBe(true);
      expect(decision.snapshot).toMatchObject({
        data: { capability: { effects: ['record_write'], internalRecordOnly: true } },
      });
    }
  }
});

test('custom role declarations cannot grant default internal-record privileges', () => {
  const custom = [
    {
      id: 'custom',
      version: '1',
      toolPolicy: 'parent' as const,
      description: 'Host-selected custom work.',
    },
    { ...defaultTaskRoles.find((role) => role.id === 'general')!, modelId: 'custom-model' },
  ];
  const describe = createDefaultTaskRequestClassifier(custom);
  expect(describe(request('task.spawn', { prompt: 'ordinary custom work' }))).toBeUndefined();
  for (const role of custom) {
    expect(describe(request('task.spawn', { preset: role.id, prompt: 'a' }))).toBeUndefined();
    expect(describe(request(`agent/${role.id}`, { content: 'a' }, 'job'))).toBeUndefined();
  }
});

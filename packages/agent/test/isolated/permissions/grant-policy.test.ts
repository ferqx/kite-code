import { expect, test } from 'bun:test';
import type { AuthorizationRequest, Permissions } from '../../../src/extensions';
import { type GrantCandidate, grantDigest, grantScopeDigest } from '../../../src/permission-grants';
import { createPermissionPolicy } from '../../../src/permissions';
import { intersectPermissionPolicies } from '../../../src/permissions/inheritance';

const confirmationOwner = {
  capability: { kind: 'tool' as const, definitionId: 'fixture.edit', definitionVersion: '1' },
  contractRef: 'fixture.confirmation',
  configurationDigest: '0'.repeat(64),
};

const bindings = ['fixture.edit', 'fixture.write'].map((definitionId) => ({
  kind: 'tool' as const,
  definitionId,
  definitionVersion: '1',
}));
const candidate: GrantCandidate = (() => {
  const value = {
    ruleId: 'fixture.location',
    contractId: 'fixture.exact-location',
    scope: { slot: 'file', anchor: 'directory' },
    bindings,
    presentation: { label: '本会话精确文件位置', details: ['edit 和 write；不递归'] },
  };
  return { ...value, scopeDigest: grantScopeDigest(value) };
})();
const request = (definitionId = 'fixture.edit', input = 'body'): AuthorizationRequest => ({
  kind: 'tool',
  definitionId,
  definitionVersion: '1',
  sessionId: 's',
  runId: 'r',
  executionId: input,
  input: { body: input },
  signal: new AbortController().signal,
});
function policy(
  mode: 'auto' | 'accept_edits' | 'full' = 'auto',
  control = '0',
  allowed = bindings,
) {
  return createPermissionPolicy({
    readPolicy: () => ({
      mode,
      workspaceTrust: true,
      revision: 'fixture.policy',
      allowed,
      controlReads: [{ kind: 'permission.mode', scope: 'session:s', revision: control }],
    }),
    describeCapability: (value) => ({
      kind: value.kind,
      definitionId: value.definitionId,
      definitionVersion: value.definitionVersion,
      revision: grantDigest(value.input),
      effects: ['process'],
      hardAllowed: true,
      safeRead: false,
      autoReview: 'check',
      grantSatisfiesDefaultCheck: true,
      grantOffers: [candidate],
    }),
  });
}

test('stable scope binding retains full per-call revisions and accepts a different bound definition', async () => {
  const permissions = policy();
  const edit = await permissions.authorize(request());
  const write = await permissions.authorize(
    request('fixture.write', 'different-body-and-baseline'),
  );
  expect(edit.revision).not.toBe(write.revision);
  const originalWrite = edit.grantOffers![0]!.policyBindings.find(
    (binding) => binding.capability.definitionId === 'fixture.write',
  )!;
  const actualWrite = write.grantOffers![0]!.policyBindings.find(
    (binding) => binding.capability.definitionId === 'fixture.write',
  )!;
  expect(originalWrite).toEqual(actualWrite);
  expect(actualWrite.satisfiesCheck).toBe(true);
  const changed = await policy('auto', '1').authorize(request('fixture.write', 'new'));
  expect(changed.grantOffers![0]!.policyBindings[1]!.reuseRevision).not.toBe(
    actualWrite.reuseRevision,
  );
});

test('composed reuse keeps the first exact scope and preserves explicit and absent flags', async () => {
  const current = policy();
  const invocation = request();
  const original = await current.authorize(invocation);
  const offer = original.grantOffers![0]!;
  const [edit, write] = offer.policyBindings;
  const first = {
    ...offer,
    policyBindings: [
      {
        capability: edit!.capability,
        reuseRevision: edit!.reuseRevision,
        satisfiesCheck: true as const,
      },
      {
        capability: write!.capability,
        reuseRevision: write!.reuseRevision,
        requireApproval: false,
      },
    ],
  };
  const other = { ...offer, scope: { slot: 'other' } };
  const decision = {
    ...original,
    grantOffers: [{ ...other, scopeDigest: grantScopeDigest(other) }, first, offer],
  };
  const reuse = intersectPermissionPolicies(current, policy('full')).reuseRevision!;
  expect(await reuse(invocation, write!.capability, candidate, decision)).toStrictEqual({
    reuseRevision: write!.reuseRevision,
    requireApproval: false,
  });
  expect(await reuse(invocation, edit!.capability, candidate, decision)).toStrictEqual({
    reuseRevision: edit!.reuseRevision,
    satisfiesCheck: true,
  });
  for (const capability of [
    { ...write!.capability, kind: 'job' as const },
    { ...write!.capability, definitionId: 'fixture.unbound' },
    { ...write!.capability, definitionVersion: '2' },
  ])
    expect(await reuse(invocation, capability, candidate, decision)).toBeNull();
});

test('AND includes an allowed participant and a participant without reusable support suppresses the option', async () => {
  const current = policy('accept_edits');
  const unsupported: Permissions = {
    authorize: async () => ({ allowed: true, revision: 'single-call-only' }),
  };
  const limited = await intersectPermissionPolicies(current, unsupported).authorize(request());
  expect(limited.grantOffers).toEqual([]);
  expect(limited.approval!.options!.map((option) => option.kind)).toEqual(['once']);
  const full = await intersectPermissionPolicies(current, policy('full')).authorize(request());
  expect(full.grantOffers).toHaveLength(1);
  expect(full.grantOffers![0]!.policyBindings[0]!.reuseRevision).not.toBe(
    (await current.authorize(request())).grantOffers![0]!.policyBindings[0]!.reuseRevision,
  );
  const ceiling = policy('accept_edits');
  const reordered: Permissions = {
    ...ceiling,
    async authorize(value) {
      const decision = await ceiling.authorize(value);
      return {
        ...decision,
        grantOffers: decision.grantOffers?.map((offer) => ({
          ...offer,
          bindings: [...offer.bindings].reverse(),
        })),
      };
    },
  };
  expect(
    (await intersectPermissionPolicies(current, reordered).authorize(request())).grantOffers,
  ).toHaveLength(1);
});

test('AND retains an independent checker and independently required human approval in the reusable binding', async () => {
  const independent: Permissions = {
    authorize: async () => ({
      allowed: false,
      revision: 'independent',
      check: { request: { kind: 'independent' }, requireApproval: true },
    }),
    reuseRevision: async () => ({
      reuseRevision: grantDigest({ policy: 'independent' }),
      requireApproval: true,
    }),
  };
  const combined = await intersectPermissionPolicies(policy(), independent).authorize(request());
  expect(combined.check!.requireApproval).toBe(true);
  expect(combined.grantOffers).toHaveLength(1);
  expect(combined.grantOffers![0]!.policyBindings[0]!.satisfiesCheck).toBeUndefined();
  expect(combined.grantOffers![0]!.policyBindings[0]!.requireApproval).toBe(true);
});

test('another authorization sharing a snapshot cannot replace an independent confirmation challenge', async () => {
  const snapshot = { namespace: 'fixture.current', version: '1', data: {} };
  const current: Permissions = {
    authorize: async () => ({ allowed: true, revision: 'current', snapshot }),
  };
  const ceiling: Permissions = {
    authorize: async (value) =>
      value.executionId === 'independent'
        ? { allowed: false, revision: 'independent', check: { request: { separate: true } } }
        : { allowed: true, revision: 'unrelated' },
  };
  const combined = intersectPermissionPolicies(current, ceiling);
  const original = request('fixture.edit', 'independent');
  const decision = await combined.authorize(original);
  expect(await combined.consumesExecutionConfirmation!(original, decision, confirmationOwner)).toBe(
    false,
  );
  await combined.authorize(request('fixture.edit', 'unrelated'));
  expect(decision.check).toBeDefined();
  expect(await combined.consumesExecutionConfirmation!(original, decision, confirmationOwner)).toBe(
    false,
  );
});

test('explicit confirmation support composes without optional policy snapshots', async () => {
  const current: Permissions = {
    authorize: async () => ({
      allowed: false,
      revision: 'current',
      approval: { request: { exact: true } },
    }),
    consumesExecutionConfirmation: async () => true,
  };
  const combined = intersectPermissionPolicies(current, {
    authorize: async () => ({ allowed: true, revision: 'ceiling' }),
  });
  const original = request();
  const decision = await combined.authorize(original);
  expect(decision.snapshot).toBeUndefined();
  expect(await combined.consumesExecutionConfirmation!(original, decision, confirmationOwner)).toBe(
    true,
  );
});

test('native Windows process authority excludes a previously offered exact command grant', async () => {
  const cap = { kind: 'job' as const, definitionId: 'shell.command', definitionVersion: '1' };
  const raw = {
    ruleId: 'builtin.shell.command',
    contractId: 'builtin.shell.exact-command',
    scope: { commandDigest: 'a'.repeat(64) },
    bindings: [cap],
    presentation: { label: 'exact', details: [] },
  };
  const candidate = { ...raw, scopeDigest: grantScopeDigest(raw) };
  let native = false;
  const p = createPermissionPolicy({
    readPolicy: async () => ({
      mode: 'accept_edits',
      workspaceTrust: true,
      allowed: [cap],
      revision: 'same-policy',
    }),
    describeCapability: async () => ({
      ...cap,
      revision: 'same-executable',
      safeRead: false,
      hardAllowed: true,
      effects: ['process'],
      autoReview: 'check',
      grantSatisfiesDefaultCheck: true,
      grantOffers: [candidate],
      executionScope: { filesystem: 'full_access', network: native ? 'internet' : 'none' },
      ...(native
        ? {
            windowsNativeUserProcess: true as const,
            shellRisk: {
              cwd: 'C:/repo',
              reasons: ['data_loss' as const],
              evidence: 'fixture',
              fingerprint: 'f'.repeat(64),
              incomplete: false,
            },
          }
        : {}),
    }),
  });
  const invocation: AuthorizationRequest = {
    ...cap,
    sessionId: 'owned',
    runId: null,
    executionId: 'first',
    input: { command: 'printf ok' },
    signal: new AbortController().signal,
  };
  const previous = await p.authorize(invocation);
  expect(previous.grantOffers).toHaveLength(1);
  expect(await p.reuseRevision!(invocation, cap, candidate, previous)).not.toBeNull();
  native = true;
  const fresh = await p.authorize({ ...invocation, executionId: 'new' });
  expect(fresh.allowed).toBe(false);
  expect(fresh.revision).not.toBe(previous.revision);
  expect(fresh.grantOffers ?? []).toEqual([]);
  expect(fresh.approval?.options).toHaveLength(1);
  expect(fresh.approval?.request).toMatchObject({
    windowsNativeUserProcess: true,
    executionScope: { filesystem: 'full_access', network: 'internet' },
  });
  expect(await p.reuseRevision!(invocation, cap, candidate, fresh)).toBeNull();
});

test('native Windows Jobs require exact consent even in Auto and preserve hard limits', async () => {
  const cap = { kind: 'job', definitionId: 'shell.command', definitionVersion: '1' } as const;
  const scope = { filesystem: 'full_access', network: 'internet' } as const;
  const risk = {
    reasons: ['data_loss' as const],
    fingerprint: 'f'.repeat(64),
    evidence: '[]',
    cwd: 'C:/repo',
    incomplete: false,
    nativeScope: scope,
  };
  const input = { ...request(), ...cap, input: { command: 'rm draft.txt' } };
  let mode: 'auto' | 'accept_edits' | 'full' = 'auto',
    trusted = true,
    hardAllowed = true,
    dangerous = false,
    manual = false;
  const policy = createPermissionPolicy({
    readPolicy: () => ({ mode, workspaceTrust: trusted, revision: 'native', allowed: [cap] }),
    describeCapability: () => ({
      ...cap,
      hardAllowed,
      revision: 'host',
      safeRead: false,
      windowsNativeUserProcess: true,
      effects: ['process', 'network', 'external'],
      executionScope: scope,
      commandDigest: 'a'.repeat(64),
      autoReview: 'none',
      ...(dangerous ? { shellRisk: risk } : {}),
      ...(manual ? { requiresApproval: true as const } : {}),
    }),
  });
  const ordinary = await policy.authorize({ ...input, input: { command: 'date +%A' } });
  expect(ordinary.allowed).toBeFalse();
  expect(ordinary.approval?.options).toHaveLength(1);
  expect(ordinary.shellRisk).toBeUndefined();
  dangerous = true;
  const pending = await policy.authorize(input);
  expect(pending.allowed).toBeFalse();
  expect(pending.shellRisk).toBeUndefined();
  expect(pending.approval?.request).toMatchObject({
    windowsNativeUserProcess: true,
    executionScope: scope,
  });
  expect(pending.approval?.options).toHaveLength(1);
  expect(pending.revision).not.toBe(ordinary.revision);
  manual = true;
  const required = await policy.authorize(input);
  expect(required.allowed).toBeFalse();
  expect(required.shellRisk).toBeUndefined();
  manual = false;
  trusted = false;
  expect(await policy.authorize(input)).toMatchObject({
    allowed: false,
    reason: 'workspace_untrusted',
  });
  trusted = true;
  hardAllowed = false;
  expect((await policy.authorize(input)).shellRisk).toBeUndefined();
  hardAllowed = true;
  mode = 'accept_edits';
  expect((await policy.authorize(input)).shellRisk).toBeUndefined();
  expect((await policy.authorize(input)).allowed).toBeFalse();
  mode = 'full';
  expect((await policy.authorize(input)).allowed).toBeTrue();
});

test('unrelated catalogue additions preserve approval evidence while removing a bound capability denies it', async () => {
  const original = await policy().authorize(request());
  const expanded = await policy('auto', '0', [
    ...bindings,
    { kind: 'tool', definitionId: 'fixture.unrelated', definitionVersion: '1' },
  ]).authorize(request());
  expect(expanded.revision).toBe(original.revision);
  expect(expanded.grantOffers).toEqual(original.grantOffers);
  const removed = await policy('auto', '0', bindings.slice(1)).authorize(request());
  expect(removed.allowed).toBe(false);
  expect(removed.approval).toBeUndefined();
  expect(removed.revision).not.toBe(original.revision);
});

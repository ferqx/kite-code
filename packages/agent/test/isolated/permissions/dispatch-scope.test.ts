import { expect, test } from 'bun:test';
import type { JobContext, ToolContext } from '../../../src/extensions';
import { hostExecutionScope } from '../../../src/permissions/shell';

type Snapshot = NonNullable<NonNullable<JobContext['dispatchAuthorization']>['snapshot']>;
function leaf(kind: 'tool' | 'job', mode = 'full'): Snapshot {
  return {
    namespace: 'builtin.permissions',
    version: '1',
    data: {
      mode,
      workspaceTrust: true,
      capability: {
        kind,
        definitionId: kind === 'job' ? 'shell.command' : 'foreign.tool',
        definitionVersion: '1',
        hardAllowed: true,
        revision: 'target',
      },
    },
  };
}
function intersection(parent: Snapshot, child?: Snapshot): Snapshot {
  return {
    namespace: 'agent.permission-intersection',
    version: '1',
    data: {
      policies: [parent, ...(child ? [child] : [])].map((snapshot, index) => ({
        scope: index === 0 ? 'parent' : 'child',
        revision: 'accepted-challenge',
        allowed: false,
        snapshot,
      })),
    },
  };
}
function context(snapshot: Snapshot): JobContext & ToolContext {
  return { dispatchAuthorization: { revision: 'accepted', snapshot } } as JobContext & ToolContext;
}
const verifyShell = (snapshot: Snapshot) => hostExecutionScope(context(snapshot));

test('business wrappers retain the exact permission scope and never interpret business evidence as a ceiling', () => {
  const business = (current: Snapshot, gate: Snapshot | null = null): Snapshot => ({
    namespace: 'builtin.business.permissions',
    version: '1',
    data: { current: current as never, gate: gate as never },
  });
  expect(() => verifyShell(business(leaf('job')))).not.toThrow();
  expect(verifyShell(business(leaf('job', 'auto'), leaf('job', 'full')))).toEqual({
    filesystem: 'workspace_write',
    network: 'none',
  });
  const changed = leaf('job');
  (changed.data as { capability: { definitionId: string } }).capability.definitionId = 'foreign';
  expect(() => verifyShell(business(changed))).toThrow('shell_dispatch_scope_unavailable');
  expect(() => verifyShell(business(leaf('tool')))).toThrow('shell_dispatch_scope_unavailable');
  const malformed = business(leaf('job'));
  (malformed.data as Record<string, unknown>).current = null;
  expect(() => verifyShell(malformed)).toThrow('shell_dispatch_scope_unavailable');
  const malformedGate = business(leaf('job'));
  (malformedGate.data as Record<string, unknown>).gate = {};
  expect(() => verifyShell(malformedGate)).toThrow('shell_dispatch_scope_unavailable');
  expect(() =>
    verifyShell({
      namespace: 'builtin.planning.permissions',
      version: '1',
      data: {
        current: leaf('job') as never,
        ceiling: null,
        planning: { status: 'approved' },
        originalRun: { sessionId: 's', runId: 'r' },
      },
    }),
  ).toThrow('shell_dispatch_scope_unavailable');
});

test('accepted parent and child challenges retain the restrictive Shell ceiling', () => {
  expect(verifyShell(intersection(leaf('job'), leaf('job', 'auto')))).toEqual({
    filesystem: 'workspace_write',
    network: 'none',
  });
  expect(() => verifyShell(leaf('tool'))).toThrow('shell_dispatch_scope_unavailable');
});

test('GUI Shell authority requires direct approval of the right kind and graphical scope in every leaf', () => {
  const graphical = (mode = 'auto', network: 'none' | 'internet' = 'internet'): Snapshot => ({
    namespace: 'builtin.permissions',
    version: '1',
    data: {
      mode,
      workspaceTrust: true,
      capability: {
        kind: 'job',
        definitionId: 'shell.command',
        definitionVersion: '1',
        hardAllowed: true,
        macosGuiShell: true,
        desktopApplication: 'd'.repeat(64),
        executionScope: { filesystem: 'full_access', network },
      },
    },
  });
  const approve = (snapshot: Snapshot, directApproval: 'human' | 'model' = 'model') =>
    hostExecutionScope({
      ...context(snapshot),
      // Feed the retired discriminator through the untyped wire boundary.
      dispatchAuthorization: {
        revision: 'accepted',
        snapshot,
        directApproval: directApproval as 'human',
      },
    });
  expect(() => verifyShell(graphical())).toThrow('macos_gui_shell_approval_required');
  expect(() => approve(graphical(), 'model')).toThrow('macos_gui_shell_approval_required');
  expect(approve(graphical(), 'human')).toMatchObject({ gui: true });
  const snapshot = graphical();
  expect(
    hostExecutionScope({
      ...context(snapshot),
      dispatchAuthorization: {
        revision: 'accepted',
        snapshot,
        directApproval: 'human',
        materialReviewed: true,
      },
    }),
  ).toMatchObject({ gui: true });
  expect(() => approve(graphical('accept_edits'))).toThrow('macos_gui_shell_approval_required');
  expect(() => approve(intersection(graphical(), leaf('job')))).toThrow(
    'macos_gui_shell_approval_required',
  );
  expect(() => approve(intersection(graphical(), graphical('auto', 'none')))).toThrow(
    'macos_gui_shell_approval_required',
  );
  expect(() => approve(intersection(graphical(), graphical('full')))).toThrow(
    'macos_gui_shell_approval_required',
  );
  const malformed = graphical('full');
  const capability = (malformed.data as { capability: Record<string, unknown> }).capability;
  delete capability.executionScope;
  expect(() => approve(malformed, 'human')).toThrow('shell_dispatch_scope_unavailable');
  capability.executionScope = { filesystem: ['workspace_write'], network: ['none'] };
  expect(() => approve(malformed, 'human')).toThrow('shell_dispatch_scope_unavailable');
  expect(approve(intersection(graphical(), graphical()), 'human')).toEqual({
    filesystem: 'full_access',
    network: 'internet',
    gui: true,
  });
  expect(approve(graphical('full'), 'human')).toEqual({
    filesystem: 'full_access',
    network: 'internet',
    gui: true,
  });
});

test('adapter proof trees keep the original 8192-node bound without recursive traversal', () => {
  for (const kind of ['job'] as const) {
    let snapshot = leaf(kind);
    for (let count = 1; count < 8192; count++) snapshot = intersection(snapshot);
    const verify = (value: Snapshot) => hostExecutionScope(context(value));
    expect(() => verify(snapshot)).not.toThrow();
    expect(() => verify(intersection(snapshot))).toThrow('shell_dispatch_scope_unavailable');
  }
});

test('malformed policy order and parent subtrees reject the Shell dispatch', () => {
  const reversed = intersection(leaf('job'), leaf('job'));
  const policies = (reversed.data as { policies: { scope: string }[] }).policies;
  policies[0]!.scope = 'child';
  policies[1]!.scope = 'parent';
  expect(() => verifyShell(reversed)).toThrow('shell_dispatch_scope_unavailable');
  const malformedParent: Snapshot = {
    namespace: 'agent.permission-intersection',
    version: '1',
    data: null,
  };
  expect(() => verifyShell(intersection(malformedParent, leaf('job')))).toThrow(
    'shell_dispatch_scope_unavailable',
  );
});

test('full-user Windows Bash cannot inherit historical or narrower Store authority', () => {
  const native = (filesystem = 'full_access', network = 'internet'): Snapshot => ({
    namespace: 'builtin.permissions',
    version: '1',
    data: {
      mode: 'accept_edits',
      workspaceTrust: true,
      capability: {
        kind: 'job',
        definitionId: 'shell.command',
        definitionVersion: '1',
        hardAllowed: true,
        windowsNativeUserProcess: true,
        executionScope: { filesystem, network },
      },
    },
  });
  const verify = (snapshot: Snapshot) => {
    const job = context(snapshot);
    return hostExecutionScope(
      {
        ...job,
        dispatchAuthorization: { ...job.dispatchAuthorization!, directApproval: 'human' },
      },
      'shell.command',
      true,
    );
  };
  expect(() => hostExecutionScope(context(native()), 'shell.command', true)).toThrow(
    'windows_native_shell_authority_missing',
  );
  expect(verify(native())).toEqual({ filesystem: 'full_access', network: 'internet' });
  for (const old of [
    leaf('job', 'full'),
    leaf('job', 'accept_edits'),
    native('workspace_write'),
    native('full_access', 'none'),
  ]) {
    expect(() => verify(old)).toThrow('windows_native_shell_authority_missing');
    expect(() => verify(intersection(native(), old))).toThrow(
      'windows_native_shell_authority_missing',
    );
  }
});

test('retired Shell GUI grants cannot authorize a new process even with the original digest', () => {
  const snapshot: Snapshot = {
    namespace: 'builtin.permissions',
    version: '1',
    data: {
      mode: 'auto',
      workspaceTrust: true,
      capability: {
        kind: 'job',
        definitionId: 'shell.command',
        definitionVersion: '1',
        hardAllowed: true,
        macosGuiShell: true,
        guiSession: 'shell.command',
        commandDigest: 'a'.repeat(64),
        executionScope: { filesystem: 'full_access', network: 'internet' },
      },
    },
  };
  const run = (commandDigest: string, tool = 'shell.command') =>
    hostExecutionScope({
      ...context(snapshot),
      dispatchAuthorization: {
        revision: 'accepted',
        snapshot,
        acceptedGrant: {
          contractId: 'builtin.gui.session',
          scope: { tool, gui: 'Electron', commandDigest },
        },
      },
    });
  expect(() => run('a'.repeat(64))).toThrow('macos_gui_shell_approval_required');
  expect(() => run('b'.repeat(64))).toThrow('macos_gui_shell_approval_required');
  expect(() => run('a'.repeat(64), 'computer.execute')).toThrow(
    'macos_gui_shell_approval_required',
  );
});

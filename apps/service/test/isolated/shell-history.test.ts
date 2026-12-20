import { expect, test } from 'bun:test';
import { childUsesSameCheckout, shellSnapshotForHistory } from '../../src/worktree-host';

test('a historical Git tree digest is opaque and cannot replace current launch assets', () => {
  const current = { assets: { shell: 'current', supervisor: 'runner' }, cwd: 'here' };
  const saved = {
    assets: { shell: 'old', windowsNativeUserProcess: 'historical' },
    cwd: 'elsewhere',
  };
  expect(shellSnapshotForHistory(current, saved)).toEqual({
    ...current,
    assets: { ...current.assets, windowsNativeUserProcess: 'historical' },
  });
  expect(shellSnapshotForHistory(current)).toBe(current);
  expect(current.assets).not.toHaveProperty('windowsNativeUserProcess');
});

test('a child at epoch zero shares only its parent’s verified checkout', () => {
  const parent = {
    root: 'checkout',
    binding: {
      sessionId: 'parent',
      workspaceId: 'workspace',
      effectiveRootUri: 'file:///checkout',
      epoch: '4',
      identity: { dev: '1', ino: '2' },
    },
  };
  const child = { ...parent, binding: { ...parent.binding, sessionId: 'child', epoch: '0' } };
  expect(childUsesSameCheckout(parent, child)).toBe(true);
  expect(childUsesSameCheckout(parent, parent)).toBe(false);
  expect(childUsesSameCheckout(parent, { ...child, root: 'other' })).toBe(false);
  expect(
    childUsesSameCheckout(parent, {
      ...child,
      binding: { ...child.binding, identity: { dev: '1', ino: '3' } },
    }),
  ).toBe(false);
});

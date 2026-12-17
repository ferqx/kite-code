import { expect, test } from 'bun:test';
import type { Json } from '../../../src/extensions';
import { compileModelSchema } from '../../../src/model-schema';
import {
  type GitWorktreeInput,
  gitWorktreeModelSchema,
  gitWorktreePublicModelSchema,
  parseGitWorktreeInput,
  parseGitWorktreeRequest,
} from '../../../src/tools/git-worktree/protocol';

const absolutePath = process.platform === 'win32' ? 'C:\\kite\\test' : '/kite/test';

test('new worktree model accepts only create and parameterless exit', () => {
  const validate = compileModelSchema(gitWorktreePublicModelSchema as Record<string, Json>);
  expect(validate({ action: 'create' })).toBe(true);
  expect(
    validate({
      action: 'create',
      path: absolutePath,
      baseRef: 'HEAD',
      newBranch: 'test',
      timeoutMs: 1000,
      filesystem: 'workspace_write',
    }),
  ).toBe(true);
  expect(validate({ action: 'exit' })).toBe(true);
  for (const input of [
    {},
    { action: 'list' },
    { action: 'use', path: absolutePath },
    { action: 'remove', path: absolutePath },
    { action: 'observe', operationRef: 'gw_sabc' },
    { action: 'exit', path: absolutePath },
    { action: 'create', path: 'relative' },
    { action: 'create', key: 'legacy' },
    { action: 'create', operationRef: 'gw_sabc' },
  ])
    expect(validate(input), JSON.stringify(input)).toBe(false);
});

test('sealed model schemas and frozen worker inputs retain the original actions', () => {
  const historical = compileModelSchema(gitWorktreeModelSchema as Record<string, Json>);
  for (const input of [
    { action: 'list' },
    { action: 'use', path: absolutePath },
    { action: 'remove', path: absolutePath },
    { action: 'observe', operationRef: 'gw_sabc' },
  ])
    expect(historical(input), JSON.stringify(input)).toBe(true);

  const frozen: GitWorktreeInput = {
    action: 'remove',
    key: 'legacy',
    path: absolutePath,
    timeoutMs: 1000,
    permissions: { filesystem: 'full_access', network: 'none' },
  };
  expect(parseGitWorktreeInput(frozen)).toEqual(frozen);
  expect(parseGitWorktreeRequest(frozen, 'new-execution')).toEqual(frozen);
});

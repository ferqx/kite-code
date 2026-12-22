import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectGitCheckoutObservation } from '@kite-ai/agent/shell';
import { NativeProcessOwner } from '../../electron/native-processes';
import { readActivityCheckout } from '../../electron/workspace-changes/shell-environment';
import { sessionShellEnvironment } from '../../src/desktop/session-execution-environment';
import type { NativeToolMessageFact } from '../../src/tool-messages-bridge';

test('a real Git-created linked checkout reports its branch or detached HEAD; foreign and protected paths do not', async () => {
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'kite-shell-environment-')));
  const processes = new NativeProcessOwner();
  try {
    const source = join(fixture, 'source');
    const linked = join(fixture, 'linked');
    const detached = join(fixture, 'detached');
    const foreign = join(fixture, 'foreign');
    mkdirSync(source);
    mkdirSync(foreign);
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, stdio: 'ignore' });
    git(source, 'init', '-b', 'main');
    git(
      source,
      '-c',
      'user.name=Kite',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'fixture',
    );
    git(source, 'worktree', 'add', '-b', 'experiment', linked);
    git(source, 'worktree', 'add', '--detach', detached);
    git(foreign, 'init');
    const child = join(linked, 'src');
    mkdirSync(child);
    const read = (cwd: string, identity?: string, protectedRoots: string[] = []) =>
      readActivityCheckout(
        processes,
        protectedRoots,
        pathToFileURL(source).href,
        cwd,
        new AbortController().signal,
        identity,
      );
    const identity = (path: string) =>
      inspectGitCheckoutObservation(source, path)?.checkoutIdentity;
    const oldLinked = identity(linked);
    const oldDetached = identity(detached);
    expect(oldLinked).toBeDefined();
    expect(oldDetached).toBeDefined();
    expect(await read(child, oldLinked)).toEqual({ directory: linked, branch: 'experiment' });
    expect(await read(detached, oldDetached)).toEqual({ directory: detached, branch: null });
    expect(await read(foreign, oldLinked)).toBeUndefined();
    expect(await read(linked, oldLinked, [linked])).toBeUndefined();
    expect(await read(linked)).toBeUndefined();
    expect(await read(source)).toEqual({ directory: source, branch: 'main' });
    git(linked, 'switch', '-c', 'same-checkout');
    git(
      linked,
      '-c',
      'user.name=Kite',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'ordinary HEAD advance',
    );
    expect(await read(child, oldLinked)).toEqual({ directory: linked, branch: 'same-checkout' });
    git(linked, 'init', 'nested');
    expect(await read(join(linked, 'nested'), oldLinked)).toBeUndefined();
    rmSync(join(linked, 'nested'), { recursive: true });
    git(source, 'worktree', 'remove', linked);
    expect(await read(linked, oldLinked)).toBeUndefined();
    git(source, 'worktree', 'add', '-b', 'replacement', linked);
    const fresh = identity(linked);
    expect(fresh).toBeDefined();
    expect(fresh).not.toBe(oldLinked);
    expect(await read(linked, oldLinked)).toBeUndefined();
    expect(await read(linked, fresh)).toEqual({ directory: linked, branch: 'replacement' });
  } finally {
    await processes.close();
    rmSync(fixture, { recursive: true, force: true });
  }
});

const makeFact = (
  id: string,
  extra: Partial<NativeToolMessageFact> = {},
): NativeToolMessageFact => ({
  messageId: id,
  executionId: id,
  definitionId: 'shell.execute',
  definitionVersion: '1',
  status: 'succeeded',
  resultRevision: '0',
  ...extra,
});

test('creation alone, unrelated session, forked history and late background results do not change authority', () => {
  const ids = ['create', 'a', 'b', 'poll', 'use', 'created-entered', 'late', 'fork', 'other'];
  const messages = ids.map((id) => ({
    id,
    sessionId: id === 'other' ? 'other-session' : 'local',
    ...(id === 'fork' ? { originMessage: {} } : {}),
  }));
  const env = (cwd: string) => ({ cwd, branch: 'experiment' });
  const poll = (id: string, target: string) =>
    makeFact(id, {
      shellExecutionEnvironment: env('/a'),
      shellSession: {
        sessionId: 1,
        jobExecutionId: 'job',
        starterExecutionId: target,
        terminal: true,
        end: { afterSeq: '0', offset: 0 },
      },
    });
  const a = makeFact('a');
  const b = makeFact('b', { shellExecutionEnvironment: env('/b') });
  const create = makeFact('create', { worktreeSummary: { action: 'create', path: '/created' } });
  const use = makeFact('use', { worktreeSummary: { action: 'use' } });
  const entered = makeFact('created-entered', {
    worktreeSummary: { action: 'create', path: '/created', entered: true },
  });
  expect(sessionShellEnvironment('local', messages, [create])).toBeUndefined();
  expect(sessionShellEnvironment('local', messages, [a, b, poll('poll', 'a')])).toEqual(env('/b'));
  const unknown = makeFact('b', { shellExecutionEnvironmentReset: true });
  expect(
    sessionShellEnvironment('local', messages, [a, unknown, poll('poll', 'a')]),
  ).toBeUndefined();
  expect(
    sessionShellEnvironment('local', messages, [
      makeFact('a', { shellExecutionEnvironment: env('/a') }),
      b,
      {
        ...poll('poll', 'b'),
        shellExecutionEnvironment: undefined,
        shellExecutionEnvironmentReset: true,
      },
    ]),
  ).toBeUndefined();
  expect(
    sessionShellEnvironment('local', messages, [a, b, use, poll('late', 'a')]),
  ).toBeUndefined();
  expect(
    sessionShellEnvironment('local', messages, [a, b, entered, poll('late', 'a')]),
  ).toBeUndefined();
  expect(
    sessionShellEnvironment('local', messages, [
      a,
      b,
      makeFact('fork', { shellExecutionEnvironment: env('/fork') }),
      makeFact('other', { shellExecutionEnvironment: env('/other') }),
    ]),
  ).toEqual(env('/b'));
});

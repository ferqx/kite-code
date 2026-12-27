import { expect, test } from 'bun:test';
import { posix, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  rememberShellCheckout,
  workspaceShellEnvironment,
} from '../../src/workspace-shell-environment';

for (const platform of ['win32', 'darwin'] as const) {
  const windows = platform === 'win32';
  const { join, delimiter } = windows ? win32 : posix;
  const project = windows ? 'D:\\Repo' : '/Users/dev/Repo';
  const checkout = join(project, 'custom location');
  const sibling = join(project, 'sibling');
  const global = windows ? 'C:\\Tools' : '/usr/bin';
  const bin = (root: string) => join(root, 'packages', 'web', 'node_modules', '.bin');
  const python = windows ? 'PythonHome' : 'PYTHONHOME';
  const host = { EMPTY: '', ...(windows ? {} : { pythonhome: 'case-sensitive' }) };
  const env = {
    ...host,
    PATH: [bin(project), bin(checkout), bin(sibling), global].join(delimiter),
    [python]: [global, join(checkout, '.venv')].join(delimiter),
    VIRTUAL_ENV: join(checkout, '.venv'),
    BUN_INSTALL: join(checkout, 'bun'),
  };

  test(`${platform} keeps active package bins and excludes a nested checkout after reopening`, async () => {
    const roots = new Set<string>();
    const sessionId = 'session';
    const history = [project, checkout, project, sibling, project];
    const reads: string[] = [];
    const runtime = {
      async getSessionExecutionRoot(input: { sessionId: string; epoch?: string }) {
        expect(input.sessionId).toBe(sessionId);
        reads.push(input.epoch!);
        return {
          sessionId,
          epoch: input.epoch!,
          workspaceId: 'project',
          effectiveRootUri: pathToFileURL(history[Number(input.epoch)]!, { windows }).href,
          identity: null,
        };
      },
    };
    await rememberShellCheckout(roots, platform, runtime, { sessionId, epoch: '4' }, project);
    expect(reads).toEqual(['0', '1', '2', '3']);
    expect(workspaceShellEnvironment(platform, env, project, roots, project)).toEqual({
      ...host,
      PATH: [bin(project), global].join(delimiter),
    });
    expect(workspaceShellEnvironment(platform, env, checkout, roots, project)).toEqual({
      ...env,
      PATH: [bin(checkout), global].join(delimiter),
    });
    const earlier = new Set<string>();
    await rememberShellCheckout(earlier, platform, runtime, { sessionId, epoch: '2' }, project);
    expect(earlier.has(windows ? sibling.toUpperCase() : sibling)).toBeFalse();
    await rememberShellCheckout(roots, platform, runtime, { sessionId, epoch: '5' }, checkout);
    expect(reads).toEqual(['0', '1', '2', '3', '4']);
  });

  test(`${platform} stops reading checkout history on cancellation without publishing partial roots`, async () => {
    const stop = new AbortController();
    const roots = new Set<string>();
    let reads = 0;
    const runtime = {
      async getSessionExecutionRoot() {
        reads++;
        stop.abort(Error('cancelled'));
        return {
          sessionId: 's',
          workspaceId: 'w',
          epoch: '0',
          effectiveRootUri: pathToFileURL(project, { windows }).href,
          identity: null,
        };
      },
    };
    await expect(
      rememberShellCheckout(
        roots,
        platform,
        runtime,
        { sessionId: 's', epoch: '4' },
        project,
        stop.signal,
      ),
    ).rejects.toThrow('cancelled');
    expect(reads).toBe(1);
    expect(roots.size).toBe(0);
  });

  test(`${platform} retains earlier in-run roots without looking up pre-fork epochs`, async () => {
    const roots = new Set<string>();
    for (const root of [checkout, sibling, project]) {
      await rememberShellCheckout(
        roots,
        platform,
        {
          async getSessionExecutionRoot() {
            throw new Error('unexpected read');
          },
        },
        { sessionId: root, epoch: '0' },
        root,
      );
    }
    expect(workspaceShellEnvironment(platform, env, project, roots, project)).toEqual({
      ...host,
      PATH: [bin(project), global].join(delimiter),
    });
  });
}

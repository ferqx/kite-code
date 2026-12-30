import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuthorizationRequest } from '../../../src/extensions';
import { launchIdentity } from '../../../src/jobs/launch-identity';
import { ShellScratch } from '../../../src/jobs/shell-scratch';
import { createPermissionPolicy, type PermissionPolicySnapshot } from '../../../src/permissions';
import {
  createShellConfiguration,
  inspectShellAssets,
  type ShellConfigurationOptions,
} from '../../../src/permissions/shell';
import { parseShellCommandInput } from '../../../src/shell-input';
import type { Json } from '../../../src/storage/types';
import { createShellToolBehaviors } from '../../../src/tools/shell-approval';

async function fixture(parent = tmpdir()) {
  const root = realpathSync(mkdtempSync(join(parent, 'kite-shell-flat-policy-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  mkdirSync(join(root, 'control'));
  mkdirSync(join(root, 'protected'));
  const supervisor = join(root, process.platform === 'win32' ? 'stub.exe' : 'supervisor.js');
  writeFileSync(supervisor, '// metadata only; never launched');
  const stub = process.platform === 'win32' ? launchIdentity(supervisor, true) : undefined;
  const options: ShellConfigurationOptions = {
    platform: stub ? 'win32' : 'darwin',
    ...(stub
      ? {
          windows: {
            kind: 'powershell' as const,
            stateRoot: root,
            powerShell: {
              version: '5.1.26100.10066',
              executable: stub,
              engine: stub,
              systemDirectory: root,
            },
          },
        }
      : {}),
    configurationId: 'flat-input-policy',
    env: { PATH: '/usr/bin:/bin', FIXED: 'original' },
    supervisorPath: supervisor,
    bunExecutable: process.execPath,
    shellExecutable: stub?.canonical ?? '/bin/sh',
    host: {
      controlBase: join(root, 'control'),
      protectedRoots: [join(root, 'protected')],
      readonlyAssets: [],
      runtimeReadOnlyRoots: [],
    },
  };
  try {
    const configuration = await createShellConfiguration({
      workspaceRoot: workspace,
      toolIds: ['shell.execute', 'shell.launch'],
      options,
    });
    if (!('assets' in configuration.snapshot)) throw new Error('expected_shell_configuration');
    const parserAssets = configuration.snapshot.assets.parser;
    const request = (
      input: Record<string, unknown>,
      definitionId = 'shell.execute',
    ): AuthorizationRequest => ({
      kind: 'tool',
      sessionId: 's',
      runId: 'r',
      executionId: 'tool',
      definitionId,
      definitionVersion: '1',
      input: input as Json,
      signal: new AbortController().signal,
    });
    return {
      configuration,
      options,
      workspace,
      parserAssets,
      request,
      close: () => rmSync(root, { recursive: true, force: true }),
    };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

test.skipIf(process.platform !== 'darwin')(
  'verified literal query chains bypass Auto review only in the original workspace offline scope',
  async () => {
    const f = await fixture();
    let reviewContexts = 0;
    try {
      for (const [command, scope, safe] of [
        ["date '+%Y-%m-%d'", {}, true],
        ['date', {}, true],
        ['date -u', {}, true],
        ['date +%A', { network: 'internet' }, false],
        ['date', { filesystem: 'full_access' }, false],
        ['date 11281742', {}, false],
        ['date -s tomorrow', {}, false],
        ['date -u +%A 11281742', {}, false],
        ['date +%A > report', {}, false],
        ['date "$(pwd)"', {}, false],
        ['date && touch report', {}, false],
        ['pwd && ls && rg needle .', {}, true],
        ['pwd && ls', { filesystem: 'full_access' }, false],
        ['pwd && ls', { network: 'internet' }, false],
        ['pwd || ls', {}, true],
        ['pwd; ls', {}, true],
        ['pwd && printf changed', {}, true],
        ['pwd && printf changed > output', {}, false],
        ['printf changed', { network: 'internet' }, false],
        ['printf changed', { filesystem: 'full_access' }, false],
        ['pwd && rg --pre=helper needle .', {}, false],
      ] as const) {
        const request = f.request({ key: 'one', command, ...scope });
        const described = await f.configuration.describeRequest(request);
        expect(described?.safeRead === true, command).toBe(safe);
        const policy = createPermissionPolicy({
          readPolicy: () => ({
            mode: 'auto',
            workspaceTrust: true,
            revision: 'auto-chain',
            allowed: [{ kind: 'tool', definitionId: 'shell.execute', definitionVersion: '1' }],
          }),
          describeCapability: async () => ({
            ...f.configuration.describe('shell.execute'),
            ...described,
            kind: 'tool',
            definitionId: 'shell.execute',
            definitionVersion: '1',
            revision: 'shell-chain',
            hardAllowed: described?.hardAllowed === true,
          }),
          ...{
            readCheckContext: () => {
              reviewContexts++;
              return { task: 'search', plan: null, rejectionReasons: [] };
            },
          },
        });
        const before = reviewContexts;
        const decision = await policy.authorize(request);
        if (safe) {
          expect(decision.allowed).toBe(true);
          expect(decision.check).toBeUndefined();
          expect(reviewContexts).toBe(before);
        } else {
          expect(decision.check).toBeUndefined();
          expect(decision.approval).toBeDefined();
        }
      }
    } finally {
      f.close();
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'flat Shell requests default each dimension independently and preserve policy modes',
  async () => {
    const f = await fixture();
    try {
      for (const [fields, scope] of [
        [{}, { filesystem: 'workspace_write', network: 'none' }],
        [{ filesystem: 'full_access' }, { filesystem: 'full_access', network: 'none' }],
        [{ network: 'internet' }, { filesystem: 'workspace_write', network: 'internet' }],
        [
          { filesystem: 'full_access', network: 'internet' },
          { filesystem: 'full_access', network: 'internet' },
        ],
      ] as const) {
        const request = f.request({ key: 'one', command: 'printf original > output', ...fields });
        const described = await f.configuration.describeRequest(request);
        expect(described?.executionScope).toEqual(scope);
        for (const mode of ['accept_edits', 'auto', 'full'] as const) {
          const snapshot: PermissionPolicySnapshot = {
            mode,
            workspaceTrust: true,
            revision: 'policy-1',
            allowed: [{ kind: 'tool', definitionId: 'shell.execute', definitionVersion: '1' }],
          };
          const permissions = createPermissionPolicy({
            readPolicy: () => snapshot,
            describeCapability: async () => ({
              ...f.configuration.describe('shell.execute'),
              ...described,
              kind: 'tool',
              definitionId: 'shell.execute',
              definitionVersion: '1',
              revision: 'shell-1',
              hardAllowed: described?.hardAllowed === true,
              commandDigest: await f.configuration.commandDigest(request),
            }),
          });
          const decision = await permissions.authorize(request);
          const capability = (
            decision.snapshot!.data as { capability: { executionScope: unknown } }
          ).capability;
          expect(capability.executionScope).toEqual(
            mode === 'full' ? { filesystem: 'full_access', network: 'internet' } : scope,
          );
          if (mode === 'auto') {
            expect(decision.check).toBeUndefined();
            expect(decision.approval).toBeDefined();
          } else if (mode === 'full') expect(decision.allowed).toBe(true);
          else if (scope.filesystem === 'workspace_write' && scope.network === 'none')
            expect(decision.allowed).toBe(true);
          else {
            expect(decision.allowed).toBe(false);
            expect(decision.approval).toBeDefined();
          }
        }
      }
    } finally {
      f.close();
    }
  },
);

test.skipIf(!(process.platform === 'darwin'))(
  'Shell command digest binds workdir, scope and execution semantics while excluding display and operation keys',
  async () => {
    const f = await fixture();
    try {
      // Keep this fixture on the reviewed path so the digest and risk material
      // cover the original command, without a verified read rewrite.
      const command = 'printf original > output';
      const assets = await inspectShellAssets(f.options);
      for (const definitionId of ['shell.execute', 'shell.launch']) {
        const original = f.request({ key: 'one', command }, definitionId);
        const expectedDigest = createHash('sha256')
          .update(
            JSON.stringify({
              namespace: 'builtin.shell.command-permission',
              version: 1,
              kind: original.kind,
              definitionId,
              definitionVersion: '1',
              configurationId: f.options.configurationId,
              command,
              workdir: null,
              cancellation: 'attached',
              timeoutMs: null,
              executionScope: { filesystem: 'workspace_write', network: 'none' },
              cwd: {
                path: f.workspace,
                dev: String(lstatSync(f.workspace).dev),
                ino: String(lstatSync(f.workspace).ino),
              },
              env: Object.entries(f.options.env).sort(([a], [b]) => a.localeCompare(b)),
              assets,
              parserAssets: f.parserAssets,
              host: f.options.host,
              graceMs: 200,
              maxQueuedBytes: 256 * 1024,
            }),
          )
          .digest('hex');
        expect(await f.configuration.commandDigest(original)).toBe(expectedDigest);
      }
      const baseline = f.request({ key: 'one', command });
      const digest = await f.configuration.commandDigest(baseline);
      const originalDescription = await f.configuration.describeRequest(baseline);
      const originalReview = await f.configuration.prepareRiskReview(baseline);
      for (const input of [
        { key: 'other', command, description: 'Check current files' },
        {
          key: 'other',
          command,
          description: 'Another purpose, not authorization',
          background: false,
          filesystem: 'workspace_write',
          network: 'none',
        },
        {
          key: 'other',
          command,
          permissions: { filesystem: 'workspace_write', network: 'none' },
        },
      ]) {
        const changed = f.request(input);
        expect(await f.configuration.commandDigest(changed)).toBe(digest);
        expect((await f.configuration.describeRequest(changed))?.autoReviewKey).toBe(
          originalDescription?.autoReviewKey,
        );
        const review = await f.configuration.prepareRiskReview(changed);
        expect(review?.fingerprint).toBe(originalReview?.fingerprint);
        expect(review?.material).toEqual(originalReview?.material);
      }
      mkdirSync(join(f.workspace, 'another-directory'));
      for (const fields of [
        { background: true },
        { timeoutMs: 1000 },
        { execution_timeout_ms: 1000 },
        { cancellation: 'detached' },
        { filesystem: 'full_access' },
        { network: 'internet' },
        { workdir: 'another-directory' },
      ])
        expect(
          await f.configuration.commandDigest(f.request({ key: 'one', command, ...fields })),
        ).not.toBe(digest);
      expect(
        await f.configuration.commandDigest(f.request({ command, execution_timeout_ms: 1000 })),
      ).toBe(
        await f.configuration.commandDigest(f.request({ key: 'legacy', command, timeoutMs: 1000 })),
      );
      for (const fields of [{ filesystem: 'full_access' }, { network: 'internet' }]) {
        const changed = f.request({ key: 'one', command, ...fields });
        expect((await f.configuration.describeRequest(changed))?.autoReviewKey).not.toBe(
          originalDescription?.autoReviewKey,
        );
        expect((await f.configuration.prepareRiskReview(changed))?.fingerprint).not.toBe(
          originalReview?.fingerprint,
        );
      }
    } finally {
      f.close();
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'invalid or ambiguous flat requests cannot get a digest, risk material or permission scope',
  async () => {
    const f = await fixture();
    try {
      for (const fields of [
        { filesystem: 'outside' },
        { filesystem: ['full_access'] },
        { filesystem: null },
        { network: true },
        { network: ['internet'] },
        { network: null },
        { background: 'true' },
        { description: { authorized: true } },
        { background: true, timeoutMs: 1000 },
        { background: true, execution_timeout_ms: 1000 },
        { execution_timeout_ms: null },
        { execution_timeout_ms: 1000, timeoutMs: 1000 },
        { timeoutMs: 0 },
        { timeoutMs: 3_600_001 },
        {
          filesystem: 'full_access',
          permissions: { filesystem: 'workspace_write', network: 'none' },
        },
      ]) {
        const request = f.request({ key: 'one', command: 'printf original', ...fields });
        expect(await f.configuration.commandDigest(request)).toBeUndefined();
        expect(await f.configuration.prepareRiskReview(request)).toBeNull();
        expect(await f.configuration.describeRequest(request)).toEqual({
          hardAllowed: false,
          denialReason: 'invalid_shell_arguments',
        });
      }
    } finally {
      f.close();
    }
  },
);

// Metadata-only fixture: no native Job or command is launched.
test.skipIf(!(process.platform === 'darwin'))(
  'Shell session grant scope changes when the same workdir resolves to a new directory',
  async () => {
    const f = await fixture();
    try {
      const first = join(f.workspace, 'first');
      const second = join(f.workspace, 'second');
      const link = join(f.workspace, 'current');
      mkdirSync(first);
      mkdirSync(second);
      symlinkSync(first, link);
      const behavior = createShellToolBehaviors(f.configuration).find(
        (entry) => entry.capability.definitionId === 'shell.execute',
      )!;
      const request = f.request({ command: 'printf effect > effect', workdir: 'current' });
      const offers = () => behavior.grantOffers!(request);
      const originalReviewKey = (await f.configuration.describeRequest(request))!.autoReviewKey;
      expect(
        (await f.configuration.describeRequest({
          ...request,
          kind: 'job',
          definitionId: 'shell.command',
        }))!.autoReviewKey,
      ).toBe(originalReviewKey);
      const original = await offers();
      expect(original).toHaveLength(1);
      expect((await offers())[0]!.scopeDigest).toBe(original[0]!.scopeDigest);
      unlinkSync(link);
      symlinkSync(second, link);
      const redirected = await offers();
      expect((await f.configuration.describeRequest(request))!.autoReviewKey).not.toBe(
        originalReviewKey,
      );
      expect(redirected[0]!.scopeDigest).not.toBe(original[0]!.scopeDigest);
      renameSync(second, `${second}-old`);
      mkdirSync(second);
      expect((await offers())[0]!.scopeDigest).not.toBe(redirected[0]!.scopeDigest);
      unlinkSync(link);
      expect(await offers()).toEqual([]);
    } finally {
      f.close();
    }
  },
);

async function acceptedShellJob(
  shell: Awaited<ReturnType<typeof createShellConfiguration>>,
  request: AuthorizationRequest,
) {
  const policy = createPermissionPolicy({
    readPolicy: () => ({
      mode: 'full',
      workspaceTrust: true,
      revision: 'fixture',
      allowed: [{ kind: 'job', definitionId: 'shell.command', definitionVersion: '1' }],
    }),
    describeCapability: async () => ({
      ...shell.describe('shell.command'),
      ...(await shell.describeRequest(request)),
      kind: 'job',
      definitionId: 'shell.command',
      definitionVersion: '1',
      revision: 'fixture',
      effects: ['process'],
      hardAllowed: true,
      commandDigest: await shell.commandDigest(request),
    }),
  });
  const accepted = await policy.authorize(request);
  expect(accepted.allowed).toBe(true);
  return {
    sessionId: request.sessionId,
    executionId: request.executionId,
    signal: request.signal,
    dispatchAuthorization: accepted,
  };
}

// Pause between final policy acceptance and the configured Job's real start method.
// No process starts: the changed directory must be rejected before native launch.
test.skipIf(!(process.platform === 'darwin'))(
  'Shell Job rejects workdir changes after the accepted dispatch snapshot',
  async () => {
    const f = await fixture();
    try {
      const first = join(f.workspace, 'approved');
      const second = join(f.workspace, 'unapproved');
      const link = join(f.workspace, 'current');
      mkdirSync(first);
      mkdirSync(second);
      symlinkSync(first, link);
      const job = f.configuration.extensions
        .flatMap((extension) => extension.jobs ?? [])
        .find((definition) => definition.id === 'shell.command')!;
      const input = { command: 'printf forbidden > effect', workdir: 'current' };
      const request: AuthorizationRequest = {
        ...f.request(input),
        kind: 'job',
        definitionId: 'shell.command',
      };
      const context = await acceptedShellJob(f.configuration, request);
      unlinkSync(link);
      symlinkSync(second, link);
      await expect(job.start(input, context)).rejects.toThrow('shell_workdir_changed');
      unlinkSync(link);
      symlinkSync(first, link);
      renameSync(first, `${first}-old`);
      mkdirSync(first);
      await expect(job.start(input, context)).rejects.toThrow('shell_workdir_changed');
    } finally {
      f.close();
    }
  },
);

test('host output allocation callback stays outside cloned configuration and serializable snapshot', async () => {
  const f = await fixture();
  try {
    let invoked = false;
    const configuration = await createShellConfiguration({
      workspaceRoot: f.workspace,
      toolIds: ['shell.execute'],
      options: {
        ...f.options,
        outputCollection: {
          async prepare() {
            invoked = true;
            return { env: {}, cleanupTransferred: true };
          },
        },
      },
    });
    expect(configuration.snapshot.available).toBe(true);
    expect(invoked).toBe(false);
    expect(structuredClone(configuration.snapshot)).toEqual(configuration.snapshot);
    expect(JSON.stringify(configuration.snapshot)).not.toContain('outputCollection');
  } finally {
    f.close();
  }
});

test.skipIf(!(process.platform === 'darwin'))(
  'desktop helper access follows the current control without disabling normal shell commands',
  async () => {
    const f = await fixture();
    try {
      let enabled = true;
      const shell = await createShellConfiguration({
        workspaceRoot: f.workspace,
        toolIds: ['shell.execute', 'shell.launch'],
        desktopEnabled: () => enabled,
        options: {
          ...f.options,
          env: { ...f.options.env, KITE_AGENT_DESKTOP: '/fixture/agent-desktop' },
        },
      });
      const request = f.request({ command: '"$KITE_AGENT_DESKTOP" status' });
      const original = await shell.describeRequest(request);
      expect(original?.hardAllowed).toBe(true);
      const context = await acceptedShellJob(shell, {
        ...request,
        kind: 'job',
        definitionId: 'shell.command',
      });
      const job = shell.extensions
        .flatMap((ext) => ext.jobs ?? [])
        .find((job) => job.id === 'shell.command')!;
      enabled = false;
      await expect(job.start(request.input, context)).rejects.toThrow('computer_control_disabled');
      for (const command of ['"$KITE_AGENT_DESKTOP" status', '/fixture/agent-desktop status']) {
        expect(await shell.describeRequest(f.request({ command }))).toMatchObject({
          hardAllowed: false,
          denialReason: 'computer_control_disabled',
        });
      }
      expect((await shell.describeRequest(f.request({ command: 'pwd' })))?.hardAllowed).toBe(true);
      enabled = true;
      expect(await shell.describeRequest(request)).toEqual(original);
    } finally {
      f.close();
    }
  },
);

test.skipIf(process.platform !== 'win32')(
  'Windows refuses legacy desktop requests even when the dedicated tool is unavailable',
  async () => {
    const f = await fixture();
    try {
      for (const command of [
        '"$KITE_AGENT_DESKTOP" status',
        '& $env:KITE_AGENT_DESKTOP status',
        'agent-desktop.exe status',
      ]) {
        const request = f.request({ command });
        for (const candidate of [
          request,
          { ...request, kind: 'job' as const, definitionId: 'shell.command' },
        ]) {
          expect(await f.configuration.describeRequest(candidate)).toMatchObject({
            hardAllowed: false,
            denialReason: 'computer_tool_required',
          });
        }
      }
    } finally {
      f.close();
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'access binds separate ceilings, exact paths and parent identities to the Shell digest',
  async () => {
    // Kite can put TMPDIR below a hidden control directory. An explicit
    // write grant requires a visible path, including its ancestors.
    const temp = realpathSync(tmpdir());
    const f = await fixture(temp.includes('/.') ? process.cwd() : temp);
    try {
      const folder = join(f.workspace, 'export');
      mkdirSync(folder);
      const digest = (access: Json) =>
        f.configuration.commandDigest(f.request({ command: 'pwd', access }));
      const target = { write_paths: [join(folder, 'output.md')] };
      const original = await digest(target);
      expect(original).toBeDefined();
      const other = await digest({ write_paths: [join(folder, 'other.md')] });
      expect(other).toBeDefined();
      expect(other).not.toBe(original);
      renameSync(folder, folder + '-moved');
      mkdirSync(folder);
      const replaced = await digest(target);
      expect(replaced).toBeDefined();
      expect(replaced).not.toBe(original);
      const hidden = join(f.workspace, '.private');
      mkdirSync(hidden);
      expect(await digest({ write_paths: [join(hidden, 'output.md')] })).toBeUndefined();
      const scopes = await Promise.all(
        ['localhost', 'public', 'internet'].map((network) => digest({ network })),
      );
      expect(scopes.every(Boolean)).toBeTrue();
      expect(new Set(scopes).size).toBe(3);
      for (const access of [
        {},
        { network: 'all' },
        { write_paths: ['../out'] },
        { write_paths: ['/tmp/.env'] },
        { write_paths: ['/x', '/x'] },
        { unknown: true },
      ])
        expect(await digest(access as Json)).toBeUndefined();
      for (const extra of [
        { network: 'none' },
        { filesystem: 'full_access' },
        { gui: 'Terminal' },
        { permissions: { filesystem: 'workspace_write', network: 'none' } },
      ])
        expect(
          await f.configuration.commandDigest(
            f.request({ command: 'pwd', access: target, ...extra }),
          ),
        ).toBeUndefined();
    } finally {
      f.close();
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'Auto Shell policy routes the twenty reference commands by actual effect before acquiring a process',
  async () => {
    const f = await fixture(),
      scratch = new ShellScratch();
    try {
      execFileSync('git', ['init', '-q'], {
        cwd: f.workspace,
        env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      });
      writeFileSync(join(f.workspace, 'input.txt'), 'input');
      writeFileSync(join(f.workspace, '.env'), 'synthetic');
      const shell = await createShellConfiguration({
        workspaceRoot: f.workspace,
        toolIds: ['shell.execute'],
        options: { ...f.options, scratch },
      });
      const identity = {
        kind: 'job',
        definitionId: 'shell.command',
        definitionVersion: '1',
      } as const;
      const control = {
        mode: 'auto',
        workspaceTrust: true,
        revision: 'reference',
        allowed: [identity],
      } as const;
      const permissions = createPermissionPolicy({
        readPolicy: () => control,
        describeCapability: async (request) => {
          const described = await shell.describeRequest(request, control);
          return {
            ...shell.describe('shell.command'),
            ...described,
            ...identity,
            revision: 'reference',
            hardAllowed: described?.hardAllowed === true,
          };
        },
      });
      const groups = {
        direct: [
          'pwd && ls',
          'cat input.txt',
          'git diff --stat',
          'git status --short',
          'bun test',
          'python3 -m pytest',
          'python3 report.py',
          'python3 -c "print(1)"',
          'cp input.txt result.txt && cmp -s input.txt result.txt',
          'npm test',
          'bun run build',
          'git clean -nd',
        ],
        human: [
          'cat input.txt && printf changed > effect',
          'printf approved >> effect',
          'git clean -fd',
          'git reset --hard',
          'git push --force origin HEAD',
          'npm publish',
        ],
        review: ['cat .env', 'git push origin HEAD', 'rm -rf dist'],
        denied: ['rm -rf /'],
      };
      for (const [expected, commands] of Object.entries(groups))
        for (const command of commands) {
          // Classify only. The fixture never passes the commands to a shell.
          const decision = await permissions.authorize({ ...f.request({ command }), ...identity });
          const actual = decision.allowed
            ? 'direct'
            : decision.shellRisk
              ? 'review'
              : decision.approval
                ? 'human'
                : 'denied';
          expect(actual, command).toBe(expected);
          if (actual === 'review') expect(decision.grantOffers?.length ?? 0).toBe(0);
        }
    } finally {
      await scratch.dispose();
      f.close();
    }
  },
);

test('infer managed network from exact operands while preserving saved job scope', () => {
  for (const [command, network] of [
    ['kite get https://example.org/', 'public'],
    ['kite get http://localhost:8080/', 'localhost'],
    ['kite run report.cjs --get http://127.0.0.1:3333/path', 'localhost'],
    ['node read.mjs https://example.org/a https://example.org/b', 'public'],
    ['kite run read.py --fetch https://example.org/a', 'public'],
  ] as const) {
    const parsed = parseShellCommandInput({ command }, 'execute', true);
    expect(parsed?.access).toEqual({ network });
    expect(
      parseShellCommandInput({ command, access: parsed!.access! }, 'job', true)?.executionScope,
    ).toEqual(parsed!.executionScope);
  }
  for (const command of [
    'kite get http://example.org/',
    'kite get http://localhost:8080@remote.org/',
    'kite run report.cjs --get http://localhost:80/',
    'node read.mjs https://example.org/a http://localhost:8000/',
    'node read.mjs http://localhost:8000/ http://localhost:8001/',
    'kite run read.py --fetch https://example.org:444/a',
  ])
    expect(parseShellCommandInput({ command }, 'execute', true), command).toBeUndefined();
});

test.skipIf(process.platform !== 'darwin')(
  'network follows parsed programs, not descriptions or filenames, and agrees with the job digest',
  async () => {
    const f = await fixture();
    try {
      for (const [command, network] of [
        ['echo https://example.org', 'none'],
        ['printf "git fetch"', 'none'],
        ['git status --short', 'none'],
        ['curl --version', 'none'],
        ['curl -fsS https://example.org/ > out', 'internet'],
        ['gh workflow run build.yml', 'internet'],
        ['bun test', 'none'],
        ['npm install --offline', 'none'],
        ['git fetch origin', 'internet'],
        ['git clone ./repo clone', 'none'],
        ['npm install', 'internet'],
        ['curl -s https://example.org/', 'internet'],
        ['curl http://127.0.0.1:8000/', 'internet'],
      ] as const) {
        const request = f.request({ command, description: 'Download from https://example.org/' });
        const job = {
          ...request,
          kind: 'job' as const,
          definitionId: 'shell.command',
          input: { command },
        };
        for (const call of [request, job]) {
          const facts = await f.configuration.describeRequest(call);
          expect(facts?.executionScope, command).toEqual({
            filesystem: 'workspace_write',
            network,
          });
          expect(facts?.hardAllowed, command).toBe(true);
          expect(await f.configuration.commandDigest(call), command).toBe(facts?.commandDigest);
        }
      }
    } finally {
      f.close();
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'only a verified local bare remote narrows a literal push and keeps remote-change review',
  async () => {
    const f = await fixture();
    try {
      const git = (...args: string[]) =>
        execFileSync('/usr/bin/git', args, {
          cwd: f.workspace,
          env: { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
        });
      git('init', '-q');
      git('init', '--bare', '-q', 'local.git');
      git('remote', 'add', 'origin', './local.git');
      const push = 'git push origin HEAD:refs/heads/demo';
      const scope = async (command = push) =>
        (await f.configuration.describeRequest(f.request({ command })))?.executionScope?.network;
      expect(await scope()).toBe('none');
      expect(await scope(push + ' && git fetch remote')).toBe('internet');
      git('remote', 'set-url', '--push', 'origin', 'https://git.example.test/org/repo.git');
      expect(await scope()).toBe('internet');
      git('config', '--unset-all', 'remote.origin.pushurl');
      git('remote', 'set-url', 'origin', '../outside.git');
      expect(await scope()).toBe('internet');
      symlinkSync('local.git', join(f.workspace, 'other.git'));
      git('remote', 'set-url', 'origin', './other.git');
      expect(await scope()).toBe('internet');
    } finally {
      f.close();
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'real Shell parser binds workspace grants to the fixed HTTPS repository, program and Git configuration',
  async () => {
    const f = await fixture();
    try {
      const metadata = join(f.workspace, '.git');
      mkdirSync(metadata);
      writeFileSync(join(metadata, 'config'), '[core]\n');
      const behavior = createShellToolBehaviors(f.configuration).find(
        (entry) => entry.capability.definitionId === 'shell.execute',
      )!;
      const remote = 'git ls-remote https://git.example.test/org/project.git ';
      async function candidate(command: string) {
        const request = f.request({ command });
        const described = await f.configuration.describeRequest(request, {
          mode: 'accept_edits',
          workspaceTrust: true,
          allowed: [behavior.capability],
          revision: 'fixture',
        });
        const offers = await behavior.grantOffers!(
          request,
          'accept_edits',
          described?.commandDigest,
        );
        const policy = createPermissionPolicy({
          readPolicy: () => ({
            mode: 'accept_edits',
            workspaceTrust: true,
            allowed: [behavior.capability],
            revision: 'fixture',
          }),
          describeCapability: async () => ({
            ...f.configuration.describe('shell.execute'),
            ...described,
            ...behavior.capability,
            revision: 'fixture',
            hardAllowed: described?.hardAllowed === true,
            grantOffers: offers,
            grantBehavior: {
              contractRef: behavior.contractRef,
              configurationDigest: behavior.configurationDigest,
            },
          }),
        });
        const decision = await policy.authorize(request);
        expect(
          decision.approval?.options?.some(
            (o) => o.kind === 'scope' && o.contractId === 'builtin.shell.workspace-command',
          ) ?? false,
        ).toBe(false);
        return decision.grantOffers?.find((o) => o.contractId === 'builtin.shell.workspace-command')
          ?.scopeDigest;
      }
      const exact = async () =>
        (await behavior.grantOffers!(f.request({ command: remote + 'HEAD' }), 'accept_edits')).find(
          (offer) => offer.contractId === 'builtin.shell.exact-command',
        )?.scopeDigest;
      const original = await exact();
      expect(original).toBeString();
      const first = await candidate(remote + 'HEAD');
      expect(first).toBeString();
      expect(await candidate(remote + 'refs/heads/test')).toBe(first);
      expect(await candidate(remote.replace('org/', 'other/') + 'HEAD')).not.toBe(first);
      expect(await candidate(remote + 'HEAD && echo unexpected')).toBeUndefined();
      writeFileSync(join(metadata, 'config'), '[core]\n\tbare = false\n');
      expect(await candidate(remote + 'HEAD')).not.toBe(first);
      expect(await exact()).not.toBe(original);
      writeFileSync(join(metadata, 'config'), '[include]\n\tpath = ../extra\n');
      expect(await candidate(remote + 'HEAD')).toBeUndefined();
      expect(await exact()).toBeUndefined();
    } finally {
      f.close();
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'exact script approvals recheck workspace scripts, manifests and lockfiles',
  async () => {
    const f = await fixture();
    try {
      const behavior = createShellToolBehaviors(f.configuration).find(
        (entry) => entry.capability.definitionId === 'shell.execute',
      )!;
      const offers = async (command: string) =>
        (await behavior.grantOffers!(f.request({ command }), 'accept_edits'))[0]?.scopeDigest;
      for (const command of [
        'sh -c true',
        'ruby job.rb',
        'zsh job.zsh',
        'python3.12 job.py',
        'node ./task.mjs --run',
        './work',
        'env node test.js',
      ]) {
        expect(await offers(command), command).toBeUndefined();
      }
      const script = join(f.workspace, 'test.js');
      writeFileSync(script, 'original');
      const first = await offers('node test.js');
      expect(first).toBeString();
      writeFileSync(script, 'changed');
      expect(await offers('node test.js')).not.toBe(first);
      writeFileSync(join(f.workspace, 'package.json'), '{"scripts":{"test":"node test.js"}}');
      expect(await offers('bun test')).toBeUndefined();
      const run = await offers('bun run test');
      expect(run).toBeString();
      writeFileSync(script, 'substituted entry');
      const changed = await offers('bun run test');
      expect(changed).toBeString();
      expect(changed).not.toBe(run);
      writeFileSync(join(f.workspace, 'bun.lock'), 'changed lockfile');
      expect(await offers('bun run test')).not.toBe(changed);
      writeFileSync(join(f.workspace, 'package.json'), '{"scripts":{"test":"node ../other.js"}}');
      expect(await offers('npm test')).toBeUndefined();
      expect(await offers('node test.js && echo other')).toBeUndefined();
      expect(await offers('node ../test.js')).toBeUndefined();
    } finally {
      f.close();
    }
  },
);

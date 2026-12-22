import { expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent, type ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../src/artifacts';
import { authorizationCheckText } from '../../../src/authorization-check-input';
import type { AuthorizationRequest } from '../../../src/extensions';
import { createPermissionPolicy } from '../../../src/permissions';
import { createShellConfiguration, linkedGitWrites } from '../../../src/permissions/shell';
import { createRuntime } from '../../../src/runtime';
import {
  shellRiskInstructions,
  shellRiskReviewContractDigest,
} from '../../../src/shell-risk-review';
import { openSqliteStore } from '../../../src/sqlite';
import { createShellToolBehaviors } from '../../../src/tools/shell-approval';
import { fixtureReviewBinding } from '../../fixtures/review-behavior';

test('Shell review retains independent risk assessment and in-scope project reads', () => {
  expect(shellRiskInstructions.startsWith('Assess one exact Shell operation.')).toBe(true);
  expect(shellRiskInstructions).toContain('Authorization never lowers risk.');
  expect(shellRiskInstructions).toContain(
    'including uncertain scope or insufficient authorization: You must write reason in two short sentences',
  );
  expect(shellRiskInstructions).toContain('suggest one practical way');
  expect(shellRiskInstructions).toContain('Do not return a permission decision');
  expect(shellRiskInstructions).toContain('inside the active workspace or selected worktree');
  expect(shellRiskInstructions).toContain(
    'regardless of whether the actor is the parent or a child',
  );
  expect(shellRiskInstructions).toContain('not establish permission for a new effect');
  expect(shellRiskInstructions).toContain('do not substitute implementation_unknown');
  expect(shellRiskInstructions).toContain('independent authorized steps');
  expect(shellRiskInstructions).toContain('report the task as incomplete');
  expect(shellRiskInstructions).not.toContain('so the user can decide');
  expect(shellRiskInstructions).toContain('Never request manual approval.');
});

test('a recovered Shell binding keeps its identity but requires fresh model evidence after a review upgrade', async () => {
  const tool = {
    id: 'shell.execute',
    version: '1',
    description: 'Fixture',
    inputSchema: { type: 'object' as const },
    async execute() {
      throw Error('test_no_dispatch');
    },
  };
  const oldReviewIdentity = '9'.repeat(64);
  const materialFingerprint = 'a'.repeat(64);
  const options = {
    extensions: [{ id: 'builtin.shell', version: '1', apiMajor: 1 as const, tools: [tool] }],
    snapshot: {},
    commandDigest: () => undefined,
    async prepareRiskReview() {
      return { material: { fixture: true }, reusable: true, fingerprint: materialFingerprint };
    },
  };
  const [current] = createShellToolBehaviors(options);
  const [recovered] = createShellToolBehaviors({
    ...options,
    savedReviewIdentity: oldReviewIdentity,
  });
  const request: AuthorizationRequest = {
    kind: 'tool',
    definitionId: tool.id,
    definitionVersion: tool.version,
    executionId: 'fixture-execution',
    sessionId: 'fixture-session',
    runId: 'fixture-run',
    input: { command: 'pwd' },
    signal: new AbortController().signal,
  };
  expect(recovered!.configurationDigest).not.toBe(current!.configurationDigest);
  const fresh = await recovered!.prepareReview!(request);
  expect(fresh?.instructions).toBe(shellRiskInstructions);
  expect(fresh?.fingerprint).not.toBe(materialFingerprint);
  expect(fresh?.fingerprint).toBe((await recovered!.prepareReview!(request))?.fingerprint);
  expect((await current!.prepareReview!(request))?.fingerprint).toBe(materialFingerprint);
  expect(
    recovered!.interpretReview!(
      JSON.stringify({
        risk: 'ordinary',
        authorization: 'medium',
        scopeMatch: 'matched',
        reason: 'Fixture',
      }),
    )?.evidence,
  ).toMatchObject({ contractDigest: shellRiskReviewContractDigest });
});

test.skipIf(process.platform !== 'darwin')(
  'Shell review captures ordinary Workspace scripts and excludes protected and external bytes',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-shell-review-paths-')));
    try {
      const workspace = join(root, 'workspace');
      const protectedRoot = join(workspace, 'private');
      mkdirSync(protectedRoot, { recursive: true });
      const control = join(root, 'control');
      mkdirSync(control);
      const supervisor = join(workspace, 'supervisor.js');
      writeFileSync(supervisor, '// fixed asset, never launched');
      const script = '#!/bin/sh\nprintf must-not-run\n';
      writeFileSync(join(workspace, 'script.sh'), script);
      writeFileSync(join(protectedRoot, 'script.sh'), 'protected script bytes');
      writeFileSync(join(root, 'external.sh'), 'outside workspace');
      const configuration = await createShellConfiguration({
        workspaceRoot: workspace,
        toolIds: ['shell.launch'],
        options: {
          platform: 'darwin',
          configurationId: 'review-paths',
          env: { PATH: '/usr/bin:/bin' },
          supervisorPath: supervisor,
          bunExecutable: process.execPath,
          shellExecutable: '/bin/sh',
          host: {
            controlBase: control,
            protectedRoots: [protectedRoot],
            readonlyAssets: [],
            runtimeReadOnlyRoots: [],
          },
        },
      });
      const request = (command: string): AuthorizationRequest => ({
        kind: 'tool',
        sessionId: 's',
        runId: 'r',
        executionId: 'tool',
        definitionId: 'shell.launch',
        definitionVersion: '1',
        input: { key: 'review', command, filesystem: 'full_access' },
        signal: new AbortController().signal,
      });
      const result = await configuration.prepareRiskReview(request('./script.sh'));
      expect(result?.material).toMatchObject({
        directScripts: [{ path: './script.sh', text: script, complete: true }],
      });
      const protectedReview = await configuration.prepareRiskReview(request('./private/script.sh'));
      expect(protectedReview?.material).toMatchObject({
        directScripts: [{ availability: 'unavailable', complete: false }],
      });
      expect(JSON.stringify(protectedReview?.material)).not.toContain('protected script bytes');
      const asset = await configuration.prepareRiskReview(request('./supervisor.js'));
      expect(asset?.material).toMatchObject({
        directScripts: [{ text: '// fixed asset, never launched', complete: true }],
      });
      const external = await configuration.prepareRiskReview(request(join(root, 'external.sh')));
      expect(external?.material).toMatchObject({
        directScripts: [{ availability: 'unavailable', complete: false }],
      });
    } finally {
      // Ordinary script fixtures only; no process or Git worktree is created.
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== 'darwin' || !Bun.which('git'))(
  'Shell review reports the registered writable Git metadata root without granting new access',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-shell-review-worktree-')));
    try {
      const repo = join(root, 'main-checkout');
      const worktree = join(root, 'metrics');
      const control = join(root, 'control');
      mkdirSync(repo);
      mkdirSync(control);
      const git = (...args: string[]) => {
        const result = Bun.spawnSync([Bun.which('git')!, ...args], {
          cwd: repo,
          env: {
            PATH: '/usr/bin:/bin',
            HOME: root,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
          },
        });
        if (result.exitCode) throw Error(result.stderr.toString());
      };
      git('init', '-b', 'main');
      git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '--allow-empty',
        '-m',
        'Fixture baseline',
      );
      git('worktree', 'add', '-b', 'metrics', worktree);
      const supervisor = join(root, 'supervisor.js');
      writeFileSync(supervisor, '// fixed fixture, never launched');
      let current = repo;
      const config = async (workspaceRoot = worktree, reviewProjectRoot?: string) =>
        createShellConfiguration({
          workspaceRoot,
          reviewProjectRoot,
          readGitWrites: (path) => linkedGitWrites(current, path),
          toolIds: ['shell.execute'],
          options: {
            platform: 'darwin',
            configurationId: 'review-worktree-paths',
            env: { PATH: '/usr/bin:/bin' },
            supervisorPath: supervisor,
            bunExecutable: process.execPath,
            shellExecutable: '/bin/sh',
            host: {
              controlBase: control,
              protectedRoots: [],
              readonlyAssets: [],
              runtimeReadOnlyRoots: [],
            },
          },
        });
      const request: AuthorizationRequest = {
        kind: 'tool',
        sessionId: 's',
        runId: 'r',
        executionId: 'review',
        definitionId: 'shell.execute',
        definitionVersion: '1',
        input: { command: 'git add -- convert.py result.json' },
        signal: new AbortController().signal,
      };
      const linked = await config();
      const review = await linked.prepareRiskReview(request);
      expect(review?.material).toMatchObject({
        cwd: worktree,
        hostWriteBoundary: {
          workspaceRoot: worktree,
          linkedGitMetadataWriteRoots: [join(repo, '.git')],
          notUserAuthorization: true,
        },
      });
      expect(await linked.prepareRiskReview(request)).toEqual(review);
      const reviewerInput = JSON.parse(
        authorizationCheckText({
          behavior: { contractRef: 'builtin.shell.risk-and-command' },
          review: { material: { material: review?.material ?? null } },
          authorizationContext: { availability: 'available', taskInputs: [] },
        }),
      );
      expect(reviewerInput.material.hostWriteBoundary).toEqual({
        workspaceRoot: worktree,
        linkedGitMetadataWriteRoots: [join(repo, '.git')],
        notUserAuthorization: true,
      });
      expect(reviewerInput.authorizationContext.taskInputs).toEqual([]);
      const full = await linked.prepareRiskReview({
        ...request,
        input: { command: 'git add -- convert.py result.json', filesystem: 'full_access' },
      });
      expect(full?.material).not.toHaveProperty('hostWriteBoundary');
      const exact = { ...request, input: { command: 'pwd', workdir: worktree } };
      const checker = await config(repo, repo);
      const legacy = await config(repo);
      const verified = await checker.prepareRiskReview(exact);
      const baseline = await legacy.prepareRiskReview(exact);
      const sealed = (value: typeof verified) =>
        JSON.parse(
          authorizationCheckText({
            behavior: { contractRef: 'builtin.shell.risk-and-command' },
            review: { material: { material: value?.material ?? null } },
            authorizationContext: { availability: 'available', taskInputs: [] },
          }),
        ).material;
      expect(sealed(baseline)).not.toHaveProperty('worktreeRelationship');
      expect(sealed(verified).worktreeRelationship).toEqual({
        kind: 'registered_linked_checkout',
        cwd: worktree,
        projectRoot: repo,
        notUserAuthorization: true,
      });
      expect(sealed(verified).scope).toEqual(sealed(baseline).scope);
      expect(sealed(verified).hostWriteBoundary).toEqual(sealed(baseline).hostWriteBoundary);
      expect(verified?.fingerprint).not.toEqual(baseline?.fingerprint);
      const before = await checker.describeRequest(exact);
      expect(before?.executionScope).toEqual((await legacy.describeRequest(exact))?.executionScope);
      expect(before?.safeRead).toEqual((await legacy.describeRequest(exact))?.safeRead);
      const missing = join(root, 'pending');
      mkdirSync(missing);
      expect(
        sealed(
          await checker.prepareRiskReview({
            ...exact,
            input: { command: 'pwd', workdir: missing },
          }),
        ),
      ).not.toHaveProperty('worktreeRelationship');
      const link = join(root, 'linked-by-symlink');
      symlinkSync(worktree, link);
      expect(
        sealed(
          await checker.prepareRiskReview({ ...exact, input: { command: 'pwd', workdir: link } }),
        ),
      ).not.toHaveProperty('worktreeRelationship');
      const foreign = await config(repo, missing);
      expect(sealed(await foreign.prepareRiskReview(exact))).not.toHaveProperty(
        'worktreeRelationship',
      );
      const marker = join(worktree, '.git');
      const original = readFileSync(marker, 'utf8');
      writeFileSync(marker, `gitdir: ${missing}\n`);
      expect(sealed(await checker.prepareRiskReview(exact))).not.toHaveProperty(
        'worktreeRelationship',
      );
      expect((await checker.describeRequest(exact))?.commandDigest).not.toBe(before?.commandDigest);
      writeFileSync(marker, original);
      expect((await checker.prepareRiskReview(exact))?.fingerprint).not.toBe(verified?.fingerprint);
      expect((await checker.describeRequest(exact))?.commandDigest).not.toBe(before?.commandDigest);
      const received = await captureWorktreeReview(root, repo, worktree, checker);
      expect(received.material.worktreeRelationship).toEqual(sealed(verified).worktreeRelationship);
      expect(received.material.scope).toEqual(sealed(verified).scope);
      const stale = await captureWorktreeReview(root, repo, worktree, checker, () =>
        writeFileSync(marker, `gitdir: ${missing}\n`),
      );
      expect(stale.material.worktreeRelationship).toEqual(received.material.worktreeRelationship);
      writeFileSync(marker, original);
      current = root;
      await expect(linked.prepareRiskReview(request)).rejects.toThrow('shell_workdir_changed');
      const unverified = await (await config()).prepareRiskReview(request);
      expect(unverified?.material).toMatchObject({
        hostWriteBoundary: { workspaceRoot: worktree, linkedGitMetadataWriteRoots: [] },
      });
      expect(unverified?.fingerprint).not.toEqual(review?.fingerprint);
    } finally {
      // Fixture-owned local repository; no user worktree or pending changes.
      rmSync(root, { recursive: true, force: true });
    }
  },
);

async function captureWorktreeReview(
  root: string,
  repo: string,
  worktree: string,
  checker: Awaited<ReturnType<typeof createShellConfiguration>>,
  revokeRelationship?: () => void,
) {
  const profile = { dataRoot: mkdtempSync(join(root, 'runtime-')), profile: 'fixture' };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const behaviors = createShellToolBehaviors(checker);
  const finish = {
    type: 'finish',
    reason: 'stop',
    usage: { inputTokens: 1, outputTokens: 1 },
  } satisfies ModelEvent;
  const captured: ModelRequest[] = [];
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    extensions: checker.extensions,
    toolBehaviors: behaviors,
    modelId: 'fixture',
    model: createFixedModel([
      [
        {
          type: 'tool_call',
          id: 'worktree-read',
          name: 'exec_command',
          arguments: JSON.stringify({ cmd: 'pwd; git status --short', workdir: worktree }),
        },
        { ...finish, reason: 'tool_calls' },
      ],
      [finish],
    ]),
    permissions: createPermissionPolicy({
      readPolicy: () => ({
        mode: 'auto',
        workspaceTrust: true,
        revision: 'fixture',
        allowed: [
          { kind: 'model', definitionId: 'fixture', definitionVersion: '1' },
          { kind: 'tool', definitionId: 'shell.execute', definitionVersion: '1' },
        ],
      }),
      async describeCapability(request) {
        const base = {
          kind: request.kind,
          definitionId: request.definitionId,
          definitionVersion: request.definitionVersion,
          revision: 'fixture',
          hardAllowed: true,
          safeRead: true,
          effects: ['read' as const],
        };
        if (request.kind !== 'tool') return base;
        return {
          ...base,
          ...(await checker.describeRequest(request)),
          safeRead: false,
          effects: ['process', 'unknown', 'record_write'],
          autoReview: 'check',
          reviewBehavior: fixtureReviewBinding(behaviors, request),
        };
      },
    }),
    authorizationCheck: {
      id: 'reviewer',
      version: '1',
      modelId: 'reviewer',
      timeoutMs: 5000,
      model: {
        async *stream(request) {
          captured.push(request);
          const staleApprove = captured.length === 1 && revokeRelationship !== undefined;
          if (staleApprove) revokeRelationship?.();
          yield {
            type: 'text_delta',
            text: JSON.stringify({
              risk: staleApprove ? 'ordinary' : 'critical',
              authorization: staleApprove ? 'medium' : 'low',
              scopeMatch: staleApprove ? 'matched' : 'uncertain',
              reason: staleApprove ? 'Checked the original checkout.' : 'Controlled denial.',
            }),
          };
          yield finish;
        },
      },
    },
  });
  const scope = { sessionId: 's', expectedStoreId, subjectId: 'owner' };
  try {
    await runtime.createWorkspace({
      id: 'w',
      expectedStoreId,
      name: 'fixture',
      rootUri: pathToFileURL(repo).href,
    });
    await runtime.createSession({
      ...scope,
      workspaceId: 'w',
      title: 'fixture',
      commandId: 'create',
    });
    await runtime.submitCommand({
      ...scope,
      commandId: 'work',
      request: { kind: 'run.start', content: 'Inspect one scoped operation.' },
    });
    expect((await runtime.waitForCommand('work', { timeoutMs: 10000 })).status).toBe('applied');
    if (revokeRelationship) expect(captured.length).toBeGreaterThanOrEqual(1);
    else expect(captured).toHaveLength(1);
    const rows = await store.listExecutions('s');
    expect(rows.find((r) => r.definitionId === 'shell.execute')).toMatchObject({
      status: 'failed',
      authorization: { dispatched: false },
    });
    if (revokeRelationship)
      expect(rows.find((r) => r.definitionId === 'shell.execute')?.result).toMatchObject({
        details: { code: 'authorization_check_binding_changed' },
      });
    expect(rows.some((r) => r.definitionId === 'shell.command')).toBe(false);
    return JSON.parse(captured[0]!.messages.find((m) => m.role === 'user')!.content);
  } finally {
    await runtime.close();
  }
}

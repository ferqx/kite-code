import { expect, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AgentError,
  type AgentRuntime,
  createRuntime,
  prepareOutputDirectory,
} from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { verifyDocumentHelper } from '@kite-ai/agent/documents';
import type { ToolContext } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { inspectGitCheckout } from '@kite-ai/agent/shell';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { windowsShellFixture } from '../../../../packages/agent/test/fixtures/windows-shell-runtime';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { chinesePagedPdf, simplePdf } from '../../../../tests/fixtures/pdf';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { persistentWorktreeDirectory } from '../../../../tests/fixtures/worktree-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import {
  decisionExecution,
  decisionSession,
  decisionStoreId,
  withDecisionRoot,
} from '../../src/permission-observation';
import { planningSnapshotDigest } from '../../src/planning-configuration';
import {
  inspectExecutionRoot,
  previousWorktreePath,
  resolveDecisionRoot,
  resolveSessionExecutionRoot,
} from '../../src/session-execution-root';
import { routeId } from '../../src/user-configuration';
import { createWorktreeHost } from '../../src/worktree-host';
import { legacyWorktreeModel } from '../fixtures/legacy-worktree-model';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import { nativeWithDefaultHome } from './worktree-home.fixture';

test('same-epoch execution root reuses the snapshot but rejects a concurrent change', async () => {
  const physical = await inspectExecutionRoot(pathToFileURL(process.cwd()).href);
  const binding = {
    sessionId: 's',
    workspaceId: 'w',
    epoch: '1',
    effectiveRootUri: physical.rootUri,
    identity: physical.identity,
  };
  const input = { sessionId: 's', executionId: 'e', epoch: '1' };
  const reads: unknown[] = [];
  let change = false;
  const runtime = {
    async getSessionExecutionRoot(query: unknown) {
      reads.push(query);
      return change && reads.length === 2 ? { ...binding, epoch: '2' } : binding;
    },
    async getExecution() {
      return { sessionId: 's', decisionSource: { executionRoot: binding } };
    },
  } as unknown as AgentRuntime;
  expect((await resolveSessionExecutionRoot(runtime, input)).binding).toEqual(binding);
  expect(reads).toEqual([{ sessionId: 's' }, { sessionId: 's' }]);
  reads.length = 0;
  await withDecisionRoot(runtime, input, async () => {
    const [a, b] = await Promise.all([
      resolveDecisionRoot(runtime, input),
      resolveDecisionRoot(runtime, input),
    ]);
    expect(a).toBe(b);
    expect(reads).toHaveLength(2);
    await resolveDecisionRoot(runtime, { ...input, executionId: 'other' });
    expect(reads).toHaveLength(4);
  });
  reads.length = 0;
  change = true;
  await expect(
    withDecisionRoot(runtime, input, () => resolveDecisionRoot(runtime, input)),
  ).rejects.toMatchObject({
    code: 'execution_root_changed',
  });
});

test('permission reads are shared only within the exact authorization and expire for async descendants', async () => {
  const calls = { session: 0, execution: 0, store: 0 };
  const runtime = {
    async getSession() {
      return { id: String(++calls.session) };
    },
    async getExecution() {
      return { id: String(++calls.execution) };
    },
    async getMetadata() {
      return { storeId: String(++calls.store) };
    },
  } as unknown as AgentRuntime;
  const scope = { sessionId: 's', executionId: 'e' };
  const read = () =>
    Promise.all([
      decisionSession(runtime, 's'),
      decisionExecution(runtime, 'e'),
      decisionStoreId(runtime),
    ]);
  const next = Promise.withResolvers<void>();
  let late!: Promise<unknown>;
  await withDecisionRoot(runtime, scope, async () => {
    await Promise.all([read(), read()]);
    expect(calls).toEqual({ session: 1, execution: 1, store: 1 });
    await decisionSession(runtime, 'other');
    await decisionExecution(runtime, 'other');
    expect(calls).toEqual({ session: 2, execution: 2, store: 1 });
    late = next.promise.then(read);
  });
  next.resolve();
  await late;
  expect(calls).toEqual({ session: 3, execution: 3, store: 2 });
  await withDecisionRoot(runtime, scope, read);
  expect(calls).toEqual({ session: 4, execution: 4, store: 3 });
});

const native = process.platform === 'darwin' ? test : test.skip;
const onWindows = process.platform === 'win32' && process.arch === 'x64';
function git(cwd: string, ...args: string[]) {
  const executable = onWindows ? Bun.which('git') : '/usr/bin/git';
  if (!executable) throw new Error('fixture Git executable unavailable');
  const value = Bun.spawnSync([executable, ...args], {
    cwd,
    env: {
      PATH: onWindows ? process.env.PATH! : '/usr/bin:/bin',
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: onWindows ? 'NUL' : '/dev/null',
      ...(onWindows ? { SystemRoot: process.env.SystemRoot!, USERPROFILE: cwd } : {}),
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (value.exitCode) throw new Error(value.stderr.toString());
  return value.stdout.toString().trim();
}

async function exerciseRootSwitch(
  protectProfile = false,
  mode: 'full' | 'auto' = 'full',
  background = false,
  autoCreate: boolean | 'activation-unconfirmed' | 'batch-rejected' | 'shell' = false,
) {
  const overwriteTask =
    'Inspect both roots and replace inspection.txt in the linked checkout and the original workspace.';
  const windowsTask =
    'Inspect the target worktree, replace inspection.txt with the inspection result and render.json with the PDF rendering report, then exit and inspect the original workspace.';
  const root = persistentWorktreeDirectory('session-root-');
  const source = join(root, 'source');
  let target = join(root, 'target');
  const sibling = join(root, 'sibling');
  const unregistered = join(root, 'unregistered');
  mkdirSync(source);
  git(source, 'init', '-b', 'main');
  git(source, 'config', 'user.name', 'Root fixture');
  git(source, 'config', 'user.email', 'root@example.invalid');
  expect(realpathSync(resolve(source, git(source, 'rev-parse', '--show-toplevel')))).toBe(source);
  expect(realpathSync(join(source, git(source, 'rev-parse', '--git-common-dir')))).toBe(
    join(source, '.git'),
  );
  expect(git(source, 'remote')).toBe('');
  writeFileSync(join(source, 'AGENTS.md'), 'SOURCE_ROOT_ONLY_MARKER\n');
  if (onWindows) {
    writeFileSync(
      join(source, '.gitattributes'),
      'ledger.ts text eol=lf\nledger.csv text eol=lf\n*.pdf binary\n',
    );
    writeFileSync(join(source, 'ledger.ts'), 'export const root = "linked,42";\n');
    writeFileSync(join(source, 'ledger.csv'), 'root,amount\nlinked,42\n');
    writeFileSync(join(source, 'brief.pdf'), simplePdf());
    writeFileSync(join(source, 'scan.pdf'), chinesePagedPdf());
  } else {
    writeFileSync(join(source, 'where.txt'), 'source-root-content\n');
  }
  git(source, 'add', '.');
  git(source, 'commit', '-m', 'initial');
  if (autoCreate === 'shell') {
    git(source, 'worktree', 'add', '--detach', sibling, 'HEAD');
    writeFileSync(join(sibling, 'where.txt'), 'sibling-content\n');
    mkdirSync(join(source, 'source-subdir'));
  }
  if (onWindows) {
    mkdirSync(unregistered);
    writeFileSync(join(source, 'ledger.ts'), 'export const root = "source,17";\n');
  } else if (!autoCreate) {
    git(source, 'worktree', 'add', '--detach', target, 'HEAD');
    writeFileSync(join(target, 'AGENTS.md'), 'TARGET_ROOT_ONLY_MARKER\n');
    writeFileSync(join(target, 'where.txt'), 'target-root-content\n');
    // Both roots contain the same real overwrite target. A new output alone
    // cannot exercise authorization for loss of existing user data.
    if (mode === 'auto') {
      for (const checkout of [source, target])
        writeFileSync(join(checkout, 'inspection.txt'), 'prior');
    }
    // Identical link counts at epoch one and after exit must not change read policy.
    for (const checkout of [source, target])
      linkSync(join(checkout, 'where.txt'), join(checkout, 'where-copy.txt'));
  }
  // launchd control sockets require a short path; code worktrees remain durable.
  const hostRoot = realpathSync(mkdtempSync(join(tmpdir(), 'kite-root-host-')));
  const profile = selectProfile({ dataRoot: join(hostRoot, 'data'), profile: 'roots' });
  privateDirectory(profile.profilePath);
  privateDirectory(join(hostRoot, 'control'));
  const calls: [string, Record<string, unknown>][] =
    autoCreate === 'batch-rejected'
      ? [['git_worktree', { action: 'create', path: target, new_branch: 'should-not-be-created' }]]
      : autoCreate
        ? autoCreate === 'shell'
          ? [
              ['exec_command', { cmd: 'git worktree add --detach ../target HEAD' }],
              ['exec_command', { cmd: 'git rev-parse --show-toplevel', workdir: target }],
              ['read_file', { path: join(target, 'where.txt') }],
              [
                'edit_file',
                {
                  path: join(target, 'where.txt'),
                  old_string: 'source-root-content',
                  new_string: 'checkout-only',
                },
              ],
              ['exec_command', { cmd: 'cat where.txt', workdir: target }],
              ['exec_command', { cmd: 'pwd && cat where.txt' }],
              ['read_file', { path: 'where.txt' }],
              ['exec_command', { cmd: 'git switch -c checkout-context', workdir: target }],
              ['exec_command', { cmd: 'pwd && cat where.txt' }],
              ['exec_command', { cmd: 'cat where.txt', workdir: sibling }],
              ['exec_command', { cmd: 'mkdir alias-subdir', workdir: target }],
              ...Array.from({ length: 9 }, (_, step): [string, Record<string, unknown>] => [
                'exec_command',
                { cmd: 'pwd', workdir: step % 2 === 0 ? target : join(target, 'alias-subdir') },
              ]),
              ...Array.from({ length: 9 }, (): [string, Record<string, unknown>] => [
                'exec_command',
                { cmd: 'pwd', workdir: join(source, 'source-subdir') },
              ]),
              ['exec_command', { cmd: 'pwd && cat where.txt' }],
            ]
          : [
              ['git_worktree', { action: 'create', new_branch: 'automatic-test-branch' }],
              ['read_file', { path: 'where.txt' }],
              [
                'exec_command',
                { cmd: onWindows ? 'pwd' : 'pwd && git status --short --branch && git ls-files' },
              ],
              ['git_worktree', { action: 'exit' }],
              ['exec_command', { cmd: 'pwd' }],
            ]
        : background
          ? [
              ['git_worktree', { action: 'use', path: target }],
              [
                'exec_command',
                {
                  background: true,
                  cmd: 'while [ ! -f release-old-shell ]; do sleep 0.05; done; pwd; pwd > "$KITE_OUTPUT_DIR/late.txt"',
                },
              ],
              ['git_worktree', { action: 'exit' }],
              ['poll_command', {}],
            ]
          : onWindows
            ? [
                ['git_worktree', { action: 'create', path: target, filesystem: 'full_access' }],
                ['git_worktree', { action: 'list' }],
                ['git_worktree', { action: 'use', path: unregistered }],
                ['git_worktree', { action: 'use' }],
                ['read_file', { path: 'ledger.ts' }],
                ['read_file', { path: 'brief.pdf' }],
                ['read_file', { path: 'ledger.csv' }],
                [
                  'exec_command',
                  {
                    cmd: 'set -e; head -n 2 ledger.csv; "$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" pdf-text --input brief.pdf --pages 1; printf root-inspected > inspection.txt',
                  },
                ],
                [
                  'exec_command',
                  {
                    cmd: '"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" pdf-render --input scan.pdf --pages 2 --out . > render.json',
                  },
                ],
                ['view_images', {}],
                ['git_worktree', { action: 'exit' }],
                ['read_file', { path: 'ledger.ts' }],
              ]
            : [
                ['git_worktree', { action: 'use', path: target }],
                ['read_file', { path: 'where.txt' }],
                [
                  'exec_command',
                  { cmd: mode === 'auto' ? 'pwd; printf root-inspected > inspection.txt' : 'pwd' },
                ],
                ['git_worktree', { action: 'list' }],
                [
                  'git_worktree',
                  {
                    action: 'create',
                    path: join(root, 'created-from-target'),
                    filesystem: 'full_access',
                  },
                ],
                ['git_worktree', { action: 'exit' }],
                ['read_file', { path: 'where.txt' }],
                [
                  'exec_command',
                  { cmd: mode === 'auto' ? 'pwd; printf root-inspected > inspection.txt' : 'pwd' },
                ],
              ];
  let index = 0;
  let searched = false;
  const reviews: Record<string, unknown>[] = [];
  type ModelRequest = {
    messages: { role: string; content: unknown }[];
    tools?: { function: { name: string; description: string } }[];
  };
  const requests: ModelRequest[] = [];
  const confirmSibling = 'Verify the sibling fixture checkout.';
  const observeReplacement = 'Read the marker from the new checkout.';
  let readReplacement = false;
  const resumeA = 'Continue in the same checkout as the earlier edit; update its marker.';
  let siblingRead = false;
  let followUpEdit = false;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as ModelRequest;
      let review: Record<string, unknown> | undefined;
      try {
        review = fixtureReviewRequest(
          body.messages.filter((row) => row.role === 'user').at(-1)?.content,
        );
      } catch {}
      const discover =
        !searched &&
        !review &&
        index === 0 &&
        calls[0]?.[0] === 'git_worktree' &&
        body.tools?.some((t) => t.function.name === 'search_tools') &&
        !body.tools.some((t) => t.function.name === 'git_worktree');
      if (discover) searched = true;
      if (review) reviews.push(review);
      else if (!discover) requests.push(body);
      const latestUser = body.messages
        .filter(
          (message) =>
            message.role === 'user' && !String(message.content).startsWith('<environment_context>'),
        )
        .at(-1);
      const environment = () =>
        String(
          body.messages
            .filter(
              (message) =>
                message.role === 'user' &&
                String(message.content).startsWith('<environment_context>'),
            )
            .at(-1)?.content,
        );
      let call: [string, Record<string, unknown>] | undefined;
      if (!review && !discover && latestUser?.content === confirmSibling && !siblingRead) {
        siblingRead = true;
        expect(environment()).not.toContain('<task_worktree>');
        call = ['exec_command', { cmd: 'cat where.txt', workdir: sibling }];
      } else if (
        !review &&
        !discover &&
        latestUser?.content === observeReplacement &&
        !readReplacement
      ) {
        readReplacement = true;
        expect(environment()).not.toContain(`<directory>${sibling}</directory>`);
        call = ['exec_command', { cmd: 'cat where.txt', workdir: sibling }];
      } else if (!review && !discover && latestUser?.content === resumeA && !followUpEdit) {
        followUpEdit = true;
        const input = environment();
        expect(input).toContain(`<default_shell_cwd>${source}</default_shell_cwd>`);
        const observed = [
          ...input.matchAll(
            /<task_worktree>\s*<directory>([^<]*)<\/directory>[\s\S]*?<observed_action>used<\/observed_action>\s*<observation_scope>prior_run<\/observation_scope>\s*<\/task_worktree>/g,
          ),
        ];
        expect(observed.map((item) => item[1])).toEqual([target, sibling]);
        // Repeated visits to A/its subdirectory did not evict B. Choose from actual history.
        const candidates = observed.map((item) => item[1]!);
        const previousEdit = body.messages
          .flatMap((message) =>
            (
              (message as { tool_calls?: { function: { name: string; arguments: string } }[] })
                .tool_calls ?? []
            )
              .filter((item) => item.function.name === 'edit_file')
              .map((item) => JSON.parse(item.function.arguments) as { path: string }),
          )
          .at(-1);
        const checkout = candidates.find(
          (candidate) => previousEdit?.path === join(candidate, 'where.txt'),
        );
        expect(checkout).toBe(target);
        call = [
          'edit_file',
          {
            path: join(checkout!, 'where.txt'),
            old_string: 'checkout-only',
            new_string: 'checkout-followup',
          },
        ];
      } else if (!review) {
        call = discover ? ['search_tools', { name: 'git_worktree' }] : calls[index++];
      }
      if (autoCreate && autoCreate !== 'shell' && call && index === 2) {
        const created = (await store!.listExecutions('s')).find(
          (row) => row.kind === 'tool' && row.definitionId === 'git.worktree',
        );
        const details = (created?.result as { details?: { path?: string } })?.details;
        if (details?.path) target = details.path;
      }
      if (onWindows && call?.[1].action === 'use' && call[1].path === undefined) {
        const create = (await store!.listExecutions('s')).find(
          (row) => row.kind === 'tool' && row.definitionId === 'git.worktree',
        );
        const receipt = create?.result as { details?: { path?: string } } | undefined;
        expect(receipt?.details?.path, JSON.stringify(create?.result)).toBe(target);
        call[1].path = receipt!.details!.path!;
        // Auto reviews overwrites of existing files, not new output paths.
        writeFileSync(join(target, 'inspection.txt'), 'prior');
        writeFileSync(join(target, 'render.json'), '{}');
      }
      if (onWindows && call?.[0] === 'view_images') {
        const rendered = readdirSync(target).filter((name) => name.startsWith('kite-pdf-pages-'));
        expect(rendered).toHaveLength(1);
        call[1] = { paths: [join(target, rendered[0]!, 'page-2.png')] };
      }
      if (background && call?.[0] === 'git_worktree' && call[1].action === 'exit') {
        const deadline = Date.now() + 10000;
        let originalJob = (await store!.listExecutions('s')).find(
          (row) => row.definitionId === 'shell.command',
        );
        while (originalJob?.status !== 'running' && Date.now() < deadline) {
          await Bun.sleep(20);
          originalJob = (await store!.listExecutions('s')).find(
            (row) => row.definitionId === 'shell.command',
          );
        }
        expect(originalJob?.status, JSON.stringify(originalJob?.result)).toBe('running');
        expect(originalJob?.authorization?.dispatched).toBe(true);
      }
      if (background && call?.[0] === 'poll_command') {
        const originalJob = (await store!.listExecutions('s')).find(
          (row) => row.definitionId === 'shell.command',
        );
        expect(originalJob).toMatchObject({
          status: 'running',
          authorization: { dispatched: true },
          decisionSource: {
            executionRoot: { epoch: '1', effectiveRootUri: pathToFileURL(target).href },
          },
        });
        expect((await runtime!.getSessionExecutionRoot({ sessionId: 's' })).epoch).toBe('2');
        const previous = body.messages.filter((row) => row.role === 'tool');
        const launched = previous.find((row) => String(row.content).includes('"session_id"'));
        const { session_id: sessionId } = JSON.parse(String(launched?.content)) as {
          session_id: number;
        };
        expect(Number.isSafeInteger(sessionId) && sessionId > 0).toBe(true);
        call[1] = { session_id: sessionId, wait_ms: 10000 };
        writeFileSync(join(target, 'release-old-shell'), 'release after exit');
      }
      const delta = call
        ? {
            tool_calls: [
              {
                index: 0,
                id: `call-${index}`,
                type: 'function',
                function: { name: call[0], arguments: JSON.stringify(call[1]) },
              },
              ...(!discover && autoCreate === 'batch-rejected'
                ? [
                    {
                      index: 1,
                      id: 'batch-read',
                      type: 'function',
                      function: {
                        name: 'read_file',
                        arguments: JSON.stringify({ path: 'where.txt' }),
                      },
                    },
                  ]
                : []),
            ],
          }
        : {
            content: review
              ? JSON.stringify(
                  review.purpose === 'shell_risk'
                    ? {
                        risk: 'ordinary',
                        authorization: 'medium',
                        scopeMatch: 'matched',
                        reason: 'Prints the current directory and writes a fixed fixture marker.',
                      }
                    : review.purpose === 'dangerous_shell'
                      ? {
                          risk: 'high',
                          authorization: 'high',
                          scopeMatch: 'matched',
                          prohibited: false,
                          reason: 'Covered task.',
                          recommendation: 'Check the target.',
                        }
                      : {
                          decision: 'approve_once',
                          reason: 'Fixture approves this exact operation.',
                        },
                )
              : 'Done.',
          };
      const chunk = (value: object, reason: string | null) =>
        `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixed', choices: [{ index: 0, delta: value, finish_reason: reason }] })}\n\n`;
      return new Response(
        chunk(delta, null) + chunk({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  let store: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  let runtime: AgentRuntime | undefined;
  const locks = createWorkspaceSerialLocks(profile);
  try {
    writeFileSync(
      join(profile.profilePath, 'config.jsonc'),
      JSON.stringify({
        providers: {
          fixture: {
            type: 'openai-compatible',
            protocol: 'chat-completions',
            baseURL: `http://127.0.0.1:${server.port}/v1`,
            models: { fixed: { enabled: true, contextWindowTokens: 262144 } },
          },
        },
        agent: {
          model: 'fixture:fixed',
          tools: {
            mode: 'selected',
            include: [
              'git.worktree',
              'files.read',
              ...(autoCreate === 'shell' ? ['files.edit'] : []),
              'shell.execute',
              ...(onWindows ? ['files.view_images'] : []),
              ...(background ? ['shell.read'] : []),
            ],
          },
        },
      }),
    );
    const supervisor = await Bun.build({
      entrypoints: [
        join(
          import.meta.dir,
          '../../../../packages/agent/src/platform/process/shell-supervisor.ts',
        ),
      ],
      outdir: join(hostRoot, 'assets'),
      naming: 'shell-supervisor.js',
      target: 'bun',
    });
    expect(supervisor.success).toBe(true);
    const windows = onWindows ? await windowsShellFixture() : undefined;
    const documentHelper = onWindows ? await verifyDocumentHelper() : undefined;
    const openHost = () =>
      createDefaultProcessConfiguration({
        profile,
        localCodex: false,
        userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
        credentialBackend: createTemporaryCredentialBackend(),
        shell: {
          platform: onWindows ? 'win32' : 'darwin',
          configurationId: 'session-root-fixture',
          env: onWindows
            ? {
                PATH: process.env.PATH!,
                SystemRoot: process.env.SystemRoot!,
                HOME: hostRoot,
                USERPROFILE: hostRoot,
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_CONFIG_GLOBAL: 'NUL',
                KITE_DOCUMENTS_BUN: process.execPath,
                KITE_DOCUMENTS_HELPER: documentHelper!,
              }
            : { PATH: '/usr/bin:/bin', HOME: source },
          supervisorPath: windows?.runner ?? supervisor.outputs[0]!.path,
          bunExecutable: process.execPath,
          shellExecutable: windows?.shell ?? '/bin/sh',
          ...(windows
            ? {
                windows: {
                  kind: 'bash' as const,
                  fullShellExecutable: windows.fullShell,
                  stateRoot: join(hostRoot, 'sandbox'),
                },
              }
            : {}),
          host: {
            controlBase: join(hostRoot, 'control'),
            // Match the production host: its own staging path is not a protected parent.
            protectedRoots: [
              join(hostRoot, 'control'),
              ...(protectProfile ? [profile.dataRoot] : []),
            ],
            readonlyAssets: [join(hostRoot, 'assets')],
            runtimeReadOnlyRoots: [dirname(process.execPath)],
          },
        },
      });
    const reopen = async () => {
      const host = openHost();
      const freshStore = await openSqliteStore({
        dataRoot: profile.dataRoot,
        profile: profile.profile,
      });
      host.bindWorkspaceSerialLocks?.(locks);
      const freshRuntime = createRuntime({
        ...host,
        workspaceSerialLocks: locks,
        resolveRunConfiguration: autoCreate
          ? host.resolveRunConfiguration!
          : legacyWorktreeModel(host.resolveRunConfiguration!),
        permissions: host.permissions!,
        store: freshStore,
        artifacts: createArtifactStore({ profile, store: freshStore }),
        outputCollections: {
          prepare: (context, identity) => prepareOutputDirectory(freshRuntime, context, identity),
        },
        processConcurrency: 2,
        modelConcurrency: 1,
      });
      host.permissionManagement!(freshRuntime);
      return { runtime: freshRuntime, store: freshStore };
    };
    ({ runtime, store } = await reopen());
    if (autoCreate === 'activation-unconfirmed') {
      const prepare = runtime.prepareSessionExecutionRoot.bind(runtime);
      runtime.prepareSessionExecutionRoot = async (request) => {
        if (request.action === 'create') throw new AgentError('execution_root_conflict');
        return prepare(request);
      };
    }
    const expectedStoreId = (await store.getMetadata()).storeId;
    const base = { expectedStoreId, subjectId: 'owner', sessionId: 's' };
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      rootUri: pathToFileURL(source).href,
      name: 'source',
    });
    await runtime.createSession({
      ...base,
      workspaceId: 'w',
      commandId: 'create-s',
      title: 'root-switch',
    });
    await runtime.createSession({
      ...base,
      sessionId: 'other',
      workspaceId: 'w',
      commandId: 'create-other',
      title: 'untouched',
    });
    await initializeLivePermissionFixture({
      runtime,
      profile,
      ...base,
      workspaceId: 'w',
      mode,
      trusted: true,
    });
    await runtime.submitCommand({
      ...base,
      commandId: 'switch-run',
      request: {
        kind: 'run.start',
        modelId: routeId('fixture', 'fixed'),
        content:
          autoCreate === 'shell'
            ? 'Create a linked checkout with Git via Shell, edit only its where.txt and verify both directories.'
            : mode === 'auto' && !autoCreate
              ? onWindows
                ? windowsTask
                : overwriteTask
              : 'Use the target worktree, read and inspect it, then exit and inspect the original workspace.',
      },
    });
    const receipt = await runtime.waitForCommand('switch-run', {
      timeoutMs: onWindows ? 70000 : 50000,
    });
    const rows = await store.listExecutions('s');
    const tools = rows.filter((row) => row.kind === 'tool');
    if (searched) {
      expect(tools.shift()?.result).toMatchObject({
        outcome: 'succeeded',
        content: expect.stringContaining('selected_tools'),
      });
    }
    expect(
      receipt,
      JSON.stringify({
        receipt,
        tools: tools.map((x) => ({ tool: x.definitionId, result: x.result })),
      }),
    ).toMatchObject({ status: 'applied' });
    const environments = (step: number) =>
      requests[step]!.messages.filter(
        (m) => m.role === 'user' && String(m.content).startsWith('<environment_context>'),
      );
    const paths = (step: number, expectedMode: string = mode) => {
      const snapshot = String(environments(step).at(-1)?.content);
      const fields = Object.fromEntries(
        Array.from(snapshot.matchAll(/<([a-z_]+)>([^<]*)<\/\1>/g), (m) => [m[1], m[2]]),
      );
      expect(fields.permission_mode).toBe(expectedMode);
      expect(fields.platform).toBe('macOS');
      expect(fields.shell).toBe('/bin/sh');
      expect(fields.current_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(fields.timezone).toBeTruthy();
      return {
        project_root: fields.project_root,
        git_branch: fields.git_branch,
        ...(fields.cwd && { cwd: fields.cwd }),
        ...(fields.git_worktree_root && { git_worktree_root: fields.git_worktree_root }),
      };
    };
    const originalPaths = { project_root: source, git_branch: 'main' };
    if (autoCreate === 'shell') {
      expect(paths(0)).toEqual(originalPaths);
      for (const step of [2, 3, 4, 5])
        expect(paths(step)).toEqual({
          ...originalPaths,
          git_worktree_root: target,
          git_branch: 'detached HEAD',
        });
      expect(paths(6)).toEqual(originalPaths);
      expect(environments(1)).toHaveLength(1);
      expect(environments(5)).toHaveLength(2);
      expect(environments(6)).toHaveLength(3);
      const shell = requests[0]?.tools?.find((t) => t.function.name === 'exec_command');
      expect(shell?.function.description).toContain('git worktree add');
      // The registered description is part of the sealed tool identity of existing sessions.
      expect(shell?.function.description).toContain(
        'To create a Git worktree without switching the session, use git worktree add at a durable path.',
      );
      expect(shell?.function.description).not.toContain('search_tools');
      expect(shell?.function.description).toContain('Set workdir');
      expect(tools.map((row) => row.status)).toEqual(calls.map(() => 'succeeded'));
      for (const [step, text] of [
        [1, target],
        [2, 'source-root-content'],
        [4, 'checkout-only'],
        [5, source],
        [5, 'source-root-content'],
        [6, 'source-root-content'],
      ] as const)
        expect((tools[step]?.result as { content: string }).content).toContain(text);
      const linked = {
        ...originalPaths,
        git_worktree_root: target,
        git_branch: 'checkout-context',
      };
      expect(paths(8)).toEqual(linked);
      expect(paths(9)).toEqual(originalPaths);
      const burst = calls.length - 11;
      expect(paths(11 + burst)).toEqual(originalPaths);
      const transient = String(environments(11 + burst).at(-1)?.content);
      expect(transient).toContain(`<directory>${sibling}</directory>`);
      expect(transient).toContain(`<directory>${target}</directory>`);
      expect(transient).toContain('<observation_scope>current_run</observation_scope>');
      expect(git(target, 'rev-parse', 'HEAD')).toBe(git(sibling, 'rev-parse', 'HEAD'));
      const second = { ...base, sessionId: 'other' };
      await runtime.submitCommand({
        ...second,
        commandId: 'observe-sibling',
        request: {
          kind: 'run.start',
          modelId: routeId('fixture', 'fixed'),
          content: confirmSibling,
        },
      });
      // The other session is still in Auto. A sibling checkout is outside
      // its execution root and cannot inherit the first session's Full mode.
      expect((await runtime.waitForCommand('observe-sibling', { timeoutMs: 10000 })).status).toBe(
        'applied',
      );
      expect((await runtime.listInteractions(second)).interactions).toHaveLength(0);
      expect(reviews.at(-1)).toMatchObject({
        purpose: 'dangerous_shell',
        command: 'cat where.txt',
        workdir: sibling,
        reasons: ['scope_change'],
      });
      const siblingTools = (await store.listExecutions('other')).filter(
        ({ kind }) => kind === 'tool',
      );
      expect(siblingTools).toHaveLength(1);
      expect(String((siblingTools[0]?.result as { content: string }).content)).toContain(
        'sibling-content',
      );
      const siblingEnvironment = String(environments(13 + burst).at(-1)?.content);
      expect(siblingEnvironment).toContain(`<directory>${sibling}</directory>`);
      expect(siblingEnvironment).not.toContain(`<directory>${target}</directory>`);
      // Reopen after deferred Shell output collection, not in the middle of
      // an effect. Manual compaction must still reject any unknown outcome.
      const drain = async () => {
        const deadline = Date.now() + 10000;
        while (runtime!.getLifecycleState().busy && Date.now() < deadline) await Bun.sleep(20);
        expect(runtime!.getLifecycleState().busy).toBe(false);
      };
      await drain();
      await runtime.close();
      ({ runtime, store } = await reopen());
      expect((await store.getMetadata()).storeId).toBe(base.expectedStoreId);
      expect(await runtime.getSessionExecutionRoot({ sessionId: 's' })).toMatchObject({
        epoch: '0',
        effectiveRootUri: pathToFileURL(source).href,
      });
      await runtime.submitCommand({
        ...base,
        commandId: 'resume-a',
        request: { kind: 'run.start', modelId: routeId('fixture', 'fixed'), content: resumeA },
      });
      expect((await runtime.waitForCommand('resume-a', { timeoutMs: 10000 })).status).toBe(
        'applied',
      );
      expect(followUpEdit).toBe(true);
      expect(readFileSync(join(target, 'where.txt'), 'utf8')).toBe('checkout-followup\n');
      expect(readFileSync(join(source, 'where.txt'), 'utf8')).toBe('source-root-content\n');
      expect(readFileSync(join(sibling, 'where.txt'), 'utf8')).toBe('sibling-content\n');
      for (const sessionId of ['s', 'other'])
        expect(await runtime.getSessionExecutionRoot({ sessionId })).toMatchObject({
          epoch: '0',
          effectiveRootUri: pathToFileURL(source).href,
        });
      await drain();
      const session = await runtime.getSession('s');
      await runtime.submitCommand({
        ...base,
        commandId: 'compact-activity',
        request: {
          kind: 'context.compress',
          expectedContextSelectionId: session!.contextSelectionId,
        },
      });
      expect((await runtime.waitForCommand('compact-activity', { timeoutMs: 10000 })).status).toBe(
        'applied',
      );
      expect(paths(16 + burst)).toEqual(linked);
      await runtime.close();
      ({ runtime, store } = await reopen());
      expect((await store.getMetadata()).storeId).toBe(base.expectedStoreId);
      git(target, 'switch', '-c', 'after-compression');
      await runtime.submitCommand({
        ...base,
        commandId: 'after-compression',
        request: {
          kind: 'run.start',
          modelId: routeId('fixture', 'fixed'),
          content: 'Confirm the current checkout.',
        },
      });
      expect((await runtime.waitForCommand('after-compression', { timeoutMs: 10000 })).status).toBe(
        'applied',
      );
      expect(paths(17 + burst)).toEqual({ ...linked, git_branch: 'after-compression' });
      expect(environments(17 + burst)).toHaveLength(1);
      const coldCompacted = String(environments(17 + burst).at(-1)?.content);
      expect(coldCompacted).toContain('<task_worktree>');
      expect(coldCompacted).toContain(`<directory>${target}</directory>`);
      expect(coldCompacted).toContain(`<directory>${sibling}</directory>`);
      expect(coldCompacted).toContain(`<git_worktree_root>${target}</git_worktree_root>`);
      expect(coldCompacted).toContain(`<default_shell_cwd>${source}</default_shell_cwd>`);
      await initializeLivePermissionFixture({
        runtime,
        profile,
        ...base,
        workspaceId: 'w',
        mode: 'accept_edits',
      });
      await runtime.submitCommand({
        ...base,
        commandId: 'mode-changed',
        request: {
          kind: 'run.start',
          modelId: routeId('fixture', 'fixed'),
          content: 'Confirm the session mode.',
        },
      });
      expect((await runtime.waitForCommand('mode-changed', { timeoutMs: 10000 })).status).toBe(
        'applied',
      );
      expect(paths(18 + burst, 'accept_edits')).toEqual({
        ...linked,
        git_branch: 'after-compression',
      });
      expect(environments(18 + burst)).toHaveLength(2);
      const secondSelection = (await runtime.getSession('s'))!.contextSelectionId;
      await runtime.submitCommand({
        ...base,
        commandId: 'compact-activity-again',
        request: { kind: 'context.compress', expectedContextSelectionId: secondSelection },
      });
      expect(
        (await runtime.waitForCommand('compact-activity-again', { timeoutMs: 10000 })).status,
      ).toBe('applied');
      await runtime.close();
      ({ runtime, store } = await reopen());
      await runtime.submitCommand({
        ...base,
        commandId: 'after-second-compaction',
        request: {
          kind: 'run.start',
          modelId: routeId('fixture', 'fixed'),
          content: 'Confirm both prior candidate checkouts.',
        },
      });
      expect(
        (await runtime.waitForCommand('after-second-compaction', { timeoutMs: 10000 })).status,
      ).toBe('applied');
      const twice = String(environments(20 + burst).at(-1)?.content);
      expect(twice).toContain(`<directory>${target}</directory>`);
      expect(twice).toContain(`<directory>${sibling}</directory>`);
      expect(twice).toContain(`<default_shell_cwd>${source}</default_shell_cwd>`);
      git(sibling, 'restore', '--', 'where.txt'); // owned test checkout only
      git(source, 'worktree', 'remove', sibling);
      git(source, 'worktree', 'add', '-b', 'replacement-sibling', sibling, 'HEAD');
      writeFileSync(join(sibling, 'where.txt'), 'new checkout marker\n');
      const oldHead = git(target, 'rev-parse', 'HEAD');
      git(
        target,
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '--allow-empty',
        '-m',
        'normal HEAD advance',
      );
      expect(git(target, 'rev-parse', 'HEAD')).not.toBe(oldHead);
      await runtime.close();
      ({ runtime, store } = await reopen());
      await runtime.submitCommand({
        ...base,
        commandId: 'after-sibling-removed',
        request: {
          kind: 'run.start',
          modelId: routeId('fixture', 'fixed'),
          content: 'Check the remaining checkout candidates.',
        },
      });
      expect(
        (await runtime.waitForCommand('after-sibling-removed', { timeoutMs: 10000 })).status,
      ).toBe('applied');
      const remaining = String(environments(21 + burst).at(-1)?.content);
      expect(remaining).toContain(`<directory>${target}</directory>`);
      expect(remaining).not.toContain(`<directory>${sibling}</directory>`);
      expect(remaining).toContain(`<default_shell_cwd>${source}</default_shell_cwd>`);
      await runtime.submitCommand({
        ...base,
        commandId: 'read-replacement',
        request: {
          kind: 'run.start',
          modelId: routeId('fixture', 'fixed'),
          content: observeReplacement,
        },
      });
      expect((await runtime.waitForCommand('read-replacement', { timeoutMs: 10000 })).status).toBe(
        'applied',
      );
      expect(readReplacement).toBe(true);
      const newObservation = String(environments(23 + burst).at(-1)?.content);
      expect(newObservation).toContain(`<directory>${sibling}</directory>`);
      expect(newObservation).toContain('<branch>replacement-sibling</branch>');
      expect(newObservation).toContain('<observation_scope>current_run</observation_scope>');
      const nested = join(target, 'nested');
      mkdirSync(nested);
      expect(inspectGitCheckout(source, nested)).toEqual({
        directory: target,
        branch: 'after-compression',
      });
      git(nested, 'init');
      expect(inspectGitCheckout(source, nested)).toBeNull();
      expect(inspectGitCheckout(root, root)).toBeNull();
      expect(git(source, 'status', '--porcelain')).toBe('');
      expect(readFileSync(join(target, 'where.txt'), 'utf8')).toBe('checkout-followup\n');
      expect((await runtime.getSessionExecutionRoot({ sessionId: 's' })).epoch).toBe('0');
      const sealedCompactions = (await store.listExecutions('s', 250)).filter((row) => {
        const facts = row.decisionSource as { compressionId?: string } | null;
        return row.kind === 'model' && row.status === 'succeeded' && !!facts?.compressionId;
      });
      expect(sealedCompactions).toHaveLength(2);
      for (const row of sealedCompactions) {
        const refs = (row.decisionSource as { worktreeActivityRefs: unknown[] })
          .worktreeActivityRefs;
        expect(refs.length).toBeGreaterThan(1);
        expect(refs.length).toBeLessThanOrEqual(8);
        expect(Object.keys(refs[0] as object).sort()).toEqual(['executionId', 'messageId', 'seq']);
        expect(JSON.stringify(refs)).not.toContain(target);
        expect(JSON.stringify(refs)).not.toContain(sibling);
      }
      await runtime.submitCommand({
        ...second,
        commandId: 'other-after-compaction',
        request: {
          kind: 'run.start',
          modelId: routeId('fixture', 'fixed'),
          content: 'Check this separate session again.',
        },
      });
      expect(
        (await runtime.waitForCommand('other-after-compaction', { timeoutMs: 10000 })).status,
      ).toBe('applied');
      const separate = String(environments(24 + burst).at(-1)?.content);
      expect(separate).not.toContain(`<directory>${target}</directory>`);
      expect(separate).not.toContain(`<directory>${sibling}</directory>`);
      return;
    }
    if (autoCreate === 'batch-rejected') {
      expect(tools.find((tool) => tool.definitionId === 'git.worktree')?.result).toMatchObject({
        outcome: 'failed',
        details: { code: 'execution_root_batch_invalid', mutation: 'not_started' },
      });
      expect(rows.filter((row) => row.kind === 'job')).toHaveLength(0);
      expect((await runtime.getSessionExecutionRoot({ sessionId: 's' })).epoch).toBe('0');
      expect(existsSync(target)).toBe(false);
      return;
    }
    expect(
      tools.map((row) => row.status),
      JSON.stringify(tools.filter((row) => row.status !== 'succeeded').map((row) => row.result)),
    ).toEqual(
      calls.map(([, input], index) =>
        (protectProfile && index === 4) ||
        input.path === unregistered ||
        (onWindows && input.path === 'brief.pdf')
          ? 'failed'
          : 'succeeded',
      ),
    );
    if (protectProfile)
      expect(tools[4]!.result).toMatchObject({
        outcome: 'failed',
        details: { code: 'git_permission_denied', mutation: 'not_started' },
      });
    expect(new Set(rows.filter((row) => row.runId).map((row) => row.runId)).size).toBe(1);
    expect((await runtime.getSessionExecutionRoot({ sessionId: 's' })).epoch).toBe(
      autoCreate === 'activation-unconfirmed' ? '1' : '2',
    );
    expect((await runtime.getSessionExecutionRoot({ sessionId: 's' })).effectiveRootUri).toBe(
      pathToFileURL(source).href,
    );
    expect((await runtime.getSessionExecutionRoot({ sessionId: 'other' })).epoch).toBe('0');
    expect((await runtime.getWorkspace('w'))!.rootUri).toBe(pathToFileURL(source).href);
    if (autoCreate === 'activation-unconfirmed') {
      expect(tools[0]?.result).toMatchObject({
        outcome: 'succeeded',
        details: {
          path: target,
          cwdChanged: false,
          activationStatus: 'unconfirmed',
          mutation: 'completed',
        },
      });
      expect(tools[2]?.result).toMatchObject({ content: expect.stringContaining(source) });
      expect(git(target, 'branch', '--show-current')).toBe('automatic-test-branch');
      expect(
        rows.filter((row) => row.kind === 'job' && row.parentExecutionId === tools[0]?.id),
      ).toHaveLength(2);
      expect(existsSync(join(target, 'where.txt'))).toBe(true);
      return;
    }
    if (autoCreate) {
      expect(paths(0)).toEqual(originalPaths);
      expect(paths(1)).toEqual({
        ...originalPaths,
        cwd: target,
        git_branch: 'automatic-test-branch',
        git_worktree_root: target,
      });
      expect(paths(4)).toEqual(originalPaths);
      const cwd = pathToFileURL(target).href;
      expect(tools[0]?.result).toMatchObject({
        outcome: 'succeeded',
        details: {
          path: target,
          cwdChanged: true,
          activationStatus: 'activated',
          executionRoot: { effectiveRootUri: cwd, epoch: '1' },
        },
      });
      expect(tools[1]?.result).toMatchObject({
        content: expect.stringContaining('source-root-content'),
      });
      const checked = tools[2]?.result as { content: string };
      expect(checked.content).toContain(target);
      if (!onWindows) {
        const receipt = JSON.parse(checked.content);
        expect(receipt, checked.content).toMatchObject({ exit_code: 0 });
        expect(receipt.output).toContain('## automatic-test-branch');
        expect(receipt.output).toContain('where.txt');
      }
      expect(tools[3]?.result).toMatchObject({ details: { cwdChanged: true } });
      expect(tools[4]?.result).toMatchObject({ content: expect.stringContaining(source) });
      expect(reviews).toHaveLength(0);
      expect(git(target, 'branch', '--show-current')).toBe('automatic-test-branch');
      expect(existsSync(join(target, 'where.txt'))).toBe(true);
      return;
    }
    if (onWindows) {
      const epochs = tools.map(({ decisionSource }) => {
        const source = decisionSource as { executionRoot?: { epoch?: string } } | undefined;
        return source?.executionRoot?.epoch;
      });
      expect(epochs).toEqual(['0', '0', '0', '0', '1', '1', '1', '1', '1', '1', '1', '2']);
      expect(tools[0]!.result).toMatchObject({ details: { path: target, cwdChanged: false } });
      const list = tools[1]!.result as {
        details: { cwdChanged: boolean; worktrees: { path: string }[] };
      };
      expect(list.details.cwdChanged).toBe(false);
      expect(list.details.worktrees.map(({ path }) => resolve(path))).toEqual([source, target]);
      expect(tools[2]!.result).toMatchObject({
        details: { code: 'not_linked_worktree', adapterAttempted: false, dispatchCommitted: false },
      });
      expect(tools[3]!.result).toMatchObject({ details: { action: 'use', cwdChanged: true } });
      expect(tools[4]!.result).toMatchObject({ content: expect.stringContaining('linked,42') });
      expect(tools[5]!.result).toMatchObject({ details: { code: 'unsupported_file_type' } });
      expect(tools[6]!.result).toMatchObject({ content: expect.stringContaining('linked,42') });
      for (const index of [5, 6]) {
        expect((tools[index]!.result as { modelImages?: unknown[] }).modelImages).toBeUndefined();
      }
      const textReply = JSON.stringify(requests[8]);
      expect(textReply).toContain('Hello PDF');
      expect(textReply).toContain('linked,42');
      expect(JSON.stringify(requests.slice(0, 10))).not.toContain('data:image/png;base64,');
      expect(JSON.stringify(requests[10])).toContain('data:image/png;base64,');
      expect(tools[9]!.result).toMatchObject({ modelImages: [{ mediaType: 'image/png' }] });
      expect(tools[10]!.result).toMatchObject({ details: { action: 'exit', cwdChanged: true } });
      expect(tools[11]!.result).toMatchObject({ content: expect.stringContaining('source,17') });
      const shellReviews = reviews.filter((review) => review.purpose === 'dangerous_shell');
      expect(shellReviews).toHaveLength(2);
      for (const [index, review] of shellReviews.entries()) {
        expect(review).toMatchObject({
          command: calls[7 + index]![1].cmd,
          workdir: target,
          reasons: ['data_loss'],
          context: [{ source: 'user', text: windowsTask }],
        });
      }
      const shell = tools.slice(7, 9);
      expect(receipt.receipt).toMatchObject({ runId: shell[0]!.runId });
      expect(shell[1]!.runId).toBe(shell[0]!.runId);
      expect(shell.every((tool) => tool.authorization?.dispatched)).toBe(true);
      const jobs = rows.filter(
        (row) => row.kind === 'job' && shell.some(({ id }) => row.parentExecutionId === id),
      );
      expect(jobs).toHaveLength(2);
      for (const job of jobs) {
        expect(job.definitionId).toBe('shell.command');
        expect(job.status).toBe('succeeded');
        expect(job.result).toMatchObject({ details: { exitCode: 0, processTreeStopped: true } });
      }
      expect(readFileSync(join(target, 'inspection.txt'), 'utf8')).toBe('root-inspected');
      expect(existsSync(join(source, 'inspection.txt'))).toBe(false);
      expect(JSON.parse(readFileSync(join(target, 'render.json'), 'utf8'))).toMatchObject({
        success: true,
      });
      expect(existsSync(join(source, 'render.json'))).toBe(false);
      expect(existsSync(target)).toBe(true);
      return;
    }
    if (background) {
      const jobs = rows.filter((row) => row.definitionId === 'shell.command');
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        status: 'succeeded',
        authorization: { dispatched: true },
        decisionSource: {
          executionRoot: { epoch: '1', effectiveRootUri: pathToFileURL(target).href },
        },
        result: { details: { processTreeStopped: true } },
      });
      const deadline = Date.now() + 10000;
      let page = await runtime.queryOutputFiles(base);
      // The file row can be published one transaction before collection completion.
      while (
        (!page.items.some((item) => item.name === 'late.txt') ||
          page.collections.some((item) => item.state === 'pending')) &&
        Date.now() < deadline
      ) {
        await Bun.sleep(20);
        page = await runtime.queryOutputFiles(base);
      }
      expect(
        page.collections.map((item) => item.state),
        JSON.stringify(page),
      ).toEqual(['ready']);
      expect(page.items.map((item) => item.name)).toEqual(['late.txt']);
      const record = await runtime.resolveOutputFile({ ...base, target: page.items[0]! });
      expect(record.sourceExecutionId).toBe(jobs[0]!.id);
      const read = await runtime.readArtifact({
        ...base,
        refId: record.reference.id,
        scope: record.reference.scope,
      });
      expect(new TextDecoder().decode(read.content)).toBe(`${target}\n`);
      expect(existsSync(join(source, 'release-old-shell'))).toBe(false);
      return;
    }
    expect(JSON.stringify(tools[1]!.result)).toContain('target-root-content');
    expect(JSON.stringify(tools[2]!.result)).toContain(target);
    expect(JSON.stringify(tools[6]!.result)).toContain('source-root-content');
    expect(JSON.stringify(tools[7]!.result)).toContain(source);
    const systems = requests.map((request) => request.messages.filter((m) => m.role === 'system'));
    for (const system of systems) expect(system).toEqual(systems[0]!);
    expect(JSON.stringify(systems[0])).toContain('SOURCE_ROOT_ONLY_MARKER');
    expect(JSON.stringify(systems[0])).not.toContain('TARGET_ROOT_ONLY_MARKER');
    expect(JSON.stringify(systems[0])).not.toContain('Workspace root:');
    expect(JSON.stringify(systems[0])).not.toContain('Shell: /bin/sh');
    expect(paths(1)).toEqual({
      project_root: source,
      cwd: target,
      git_worktree_root: target,
      git_branch: 'detached HEAD',
    });
    expect(paths(requests.length - 1)).toEqual(originalPaths);
    expect(JSON.stringify(requests)).not.toContain('current_workspace_root');
    if (mode === 'auto') {
      expect(reviews.length).toBe(2);
      expect(reviews.map((review) => review.workdir)).toEqual([target, source]);
      for (const review of reviews)
        expect(review).toMatchObject({
          purpose: 'dangerous_shell',
          command: 'pwd; printf root-inspected > inspection.txt',
          reasons: ['data_loss'],
          context: [{ source: 'user', text: overwriteTask }],
        });
      expect(readFileSync(join(target, 'inspection.txt'), 'utf8')).toBe('root-inspected');
      expect(readFileSync(join(source, 'inspection.txt'), 'utf8')).toBe('root-inspected');
    }
    expect(existsSync(target)).toBe(true);
    expect(existsSync(join(root, 'created-from-target', '.git'))).toBe(!protectProfile);
    expect(JSON.stringify(tools[3]!.result)).toContain(target);
    expect(readFileSync(join(target, 'where.txt'), 'utf8')).toBe('target-root-content\n');
  } catch (error) {
    console.error(error);
    throw error;
  } finally {
    await runtime?.close();
    await store?.close();
    await locks.close();
    server.stop(true);
  }
}

native('exit reference requires the exact preceding linked checkout identity', async () => {
  const root = persistentWorktreeDirectory('kite-exit-registration-');
  const source = join(root, 'source');
  const target = join(root, 'target');
  mkdirSync(source);
  git(source, 'init', '-b', 'main');
  git(
    source,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'fixture',
  );
  git(source, 'worktree', 'add', '--detach', target);
  const original = await inspectExecutionRoot(pathToFileURL(source).href);
  const linked = await inspectExecutionRoot(pathToFileURL(target).href);
  let selection = {
    sessionId: 's',
    workspaceId: 'w',
    epoch: '1',
    effectiveRootUri: linked.rootUri,
    identity: linked.identity,
  };
  const runtime = {
    getSessionExecutionRoot: async () => selection,
    getExecution: async () => ({ sessionId: 's', decisionSource: { executionRoot: selection } }),
    getWorkspace: async () => ({ rootUri: original.rootUri }),
  } as unknown as AgentRuntime;
  const context = { sessionId: 's', executionId: 'exit' };
  expect(await previousWorktreePath(runtime, context, target)).toBe(target);
  selection = { ...selection, identity: { dev: linked.identity.dev, ino: '0' } };
  expect(await previousWorktreePath(runtime, context, target)).toBeUndefined();
  selection = { ...selection, effectiveRootUri: original.rootUri, identity: original.identity };
  expect(await previousWorktreePath(runtime, context, source)).toBeUndefined();
});

native(
  'Shell-created checkout supports absolute edits and per-command workdir without changing the session root',
  () => exerciseRootSwitch(false, 'full', false, 'shell'),
  60000,
);

nativeWithDefaultHome(
  import.meta.path,
  'public create auto-enters in Auto, next Files and Shell use the checkout, and exit preserves it',
  () => exerciseRootSwitch(false, 'auto', false, true),
  60000,
);

nativeWithDefaultHome(
  import.meta.path,
  'a prepared Git checkout is preserved and reported when its activation cannot be confirmed',
  () => exerciseRootSwitch(false, 'auto', false, 'activation-unconfirmed'),
  60000,
);

native(
  'public create in a multi-tool Model response stops before Git starts',
  () => exerciseRootSwitch(false, 'auto', false, 'batch-rejected'),
  60000,
);

native(
  'same Run explicitly uses and exits a worktree with Files, Shell and project sources at one epoch',
  () => exerciseRootSwitch(),
  60000,
);

test.skipIf(!onWindows)(
  'Windows switches to an isolated worktree and routes code, PDF and CSV before exit',
  () => exerciseRootSwitch(false, 'auto'),
  90000,
);
native(
  'Auto keeps exact Shell risk review after a root change without losing the original Run ceiling',
  () => exerciseRootSwitch(false, 'auto'),
  60000,
);

native(
  'a dispatched background Shell retains its root and collects output after the same Run exits',
  () => exerciseRootSwitch(false, 'full', true),
  60000,
);

native(
  'an explicit protected root still denies Git filesystem inspection after switching even in Full mode',
  () => exerciseRootSwitch(true),
  60000,
);

test.skipIf(!onWindows && process.platform !== 'darwin')(
  'worktree activation rejects a mismatched dispatch proof or a target replaced after permission inspection',
  async () => {
    const root = persistentWorktreeDirectory('root-approval-');
    const source = join(root, 'source'),
      target = join(root, 'target');
    mkdirSync(source);
    git(source, 'init', '-b', 'main');
    git(
      source,
      '-c',
      'user.name=Root fixture',
      '-c',
      'user.email=root@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'initial',
    );
    git(source, 'worktree', 'add', '--detach', target, 'HEAD');
    let prepared = 0;
    const runtime = {
      getSessionExecutionRoot: async () => ({
        sessionId: 's',
        workspaceId: 'w',
        effectiveRootUri: pathToFileURL(source).href,
        epoch: '0',
        identity: null,
      }),
      getSession: async () => ({
        id: 's',
        workspaceId: 'w',
        rootSessionId: 's',
        ownerInstanceId: 'owner',
        ownerGeneration: '1',
      }),
      getExecution: async () => ({
        id: 'e',
        sessionId: 's',
        kind: 'tool',
        definitionId: 'git.worktree',
        definitionVersion: '1',
        originStoreId: 'store',
        decisionSource: {},
      }),
      getWorkspace: async () => ({ rootUri: pathToFileURL(source).href }),
      getMetadata: async () => ({ storeId: 'store' }),
      prepareSessionExecutionRoot: async () => {
        prepared++;
        throw new Error('must_not_prepare');
      },
    } as unknown as AgentRuntime;
    const host = createWorktreeHost(() => runtime);
    const request = { action: 'use' as const, path: target };
    const context = {
      sessionId: 's',
      executionId: 'e',
      signal: new AbortController().signal,
    } as ToolContext;
    const selection = await host.describeExecutionRoot(request, context, source);
    const approvedDigest = planningSnapshotDigest({ sourceCwd: source, request, selection });
    const withProof = (commandDigest: string): ToolContext => ({
      ...context,
      dispatchAuthorization: {
        revision: 'fixture-authorization',
        snapshot: {
          namespace: 'builtin.permissions',
          version: '1',
          data: {
            capability: {
              kind: 'tool',
              definitionId: 'git.worktree',
              definitionVersion: '1',
              hardAllowed: true,
              commandDigest,
            },
          },
        },
      },
    });
    await expect(host.prepareExecutionRoot(request, context, source)).rejects.toMatchObject({
      code: 'execution_root_authorization_unavailable',
    });
    await expect(
      host.prepareExecutionRoot(request, withProof('different-selection'), source),
    ).rejects.toMatchObject({ code: 'execution_root_changed' });
    expect(prepared).toBe(0);
    renameSync(target, `${target}-old`);
    mkdirSync(target);
    copyFileSync(join(`${target}-old`, '.git'), join(target, '.git'));
    await expect(
      host.prepareExecutionRoot(request, withProof(approvedDigest), source),
    ).rejects.toMatchObject({ code: 'execution_root_changed' });
    expect(prepared).toBe(0);
    expect(existsSync(`${target}-old`)).toBe(true);
  },
);

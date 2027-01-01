import { expect } from 'bun:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type AgentRuntime, createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import type { AuthorizationRequest, Json, PermissionDecision } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { AgentRuntime as RuntimeCore } from '../../../../packages/agent/src/runtime/core';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { desktopHistoryOptions } from '../../src/evaluation-profile';
import { routeId } from '../../src/user-configuration';
import { assignmentReply } from '../fixtures/history-review';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

// Retired output paths are ordinary external targets.
const retiredOutputDirectory = (profile: string, store: string, session: string) =>
  join(
    profile,
    'files',
    ...[store, session].map((value) => createHash('sha256').update(value).digest('hex')),
    'outputs',
  );

export type Body = {
  messages: { role: string; content: string }[];
  tools: { function: { name: string; description: string; parameters: unknown } }[];
};
export type Paths = {
  root: string;
  workspace: string;
  target: string;
  privateTarget: string;
  output: string;
  foreignOutput: string;
};
export type Call = { name: string; input: Json };
export type Program = (
  body: Body,
  step: number,
  actor: 'root' | 'child',
  paths: Paths,
) => Call | readonly Call[] | null;

export function observeBatchTargets(runtime: AgentRuntime, beforeGroup: () => void) {
  const active = new AsyncLocalStorage<{ executionId: string; modelReads: number }>();
  const observations: { grouped: boolean; modelReads: number; verified: boolean }[] = [];
  const readExecution = runtime.getExecution.bind(runtime);
  runtime.getExecution = (id) => {
    const observation = active.getStore();
    if (observation?.executionId === id) observation.modelReads++;
    return readExecution(id);
  };
  const execution = (runtime as RuntimeCore).execution;
  const executeBatch = execution.fileEditBatchExecution.bind(execution);
  execution.fileEditBatchExecution = (scope, ...args) => {
    const bindings = scope.bindings;
    if (!bindings?.toolBehaviors) return executeBatch(scope, ...args);
    const toolBehaviors = bindings.toolBehaviors.map((behavior) => {
      const read = behavior.fileEditBatchTarget;
      if (!read) return behavior;
      return {
        ...behavior,
        async fileEditBatchTarget(request, context, batch) {
          if (batch) beforeGroup();
          const observation = { executionId: request.executionId, modelReads: 0 };
          const result = await active.run(observation, () => read(request, context, batch));
          observations.push({
            grouped: batch !== undefined,
            modelReads: observation.modelReads,
            verified: Boolean(result),
          });
          return result;
        },
      } satisfies typeof behavior;
    });
    return executeBatch({ ...scope, bindings: { ...bindings, toolBehaviors } }, ...args);
  };
  return observations;
}

export async function fixture(options: {
  mode?: 'full' | 'accept_edits' | 'auto';
  editOnly?: boolean;
  images?: boolean;
  failBatchSnapshot?: boolean;
  afterBatchPublication?: () => Promise<void>;
  beforeBatchSettlement?: () => Promise<void>;
  afterBatchSettlement?: () => Promise<void>;
  fixtureParent?: string;
  ordinaryHostTools?: true;
  forbidHumanApproval?: boolean;
  childFileCeiling?: 'approval' | 'deny';
  beforeDispatch?: 'demote' | 'untrust';
  afterEditDispatch?: (paths: Paths) => void;
  decision?: 'approve' | 'deny' | 'ask_user' | 'unavailable' | 'timeout' | 'cancel' | 'invalid';
  humanAnswer?: 'approve' | 'deny';
  task?: (paths: Paths) => string;
  beforeAnswer?: (paths: Paths) => void;
  batchAnswer?: (
    card: import('@kite-ai/agent/storage').InteractionRecord,
    paths: Paths,
  ) => 'approve' | 'deny' | 'hold';
  reviewResponse?: (body: Body) => string;
  reviewDecision?: (body: Body) => 'approve' | 'deny';
  decisionTool?: string;
  retryTimeouts?: number;
  reviewInputLimitStatus?: 400 | 413;
  desktopHistory?: boolean;
  shellComparison?: boolean;
  actionHistory?: boolean;
  verifySource?: boolean;
  beforeReview?: (body: Body, paths: Paths) => void | Promise<void>;
  pauseFileRecheck?: boolean;
  afterAuthorize?: (
    request: AuthorizationRequest,
    decision: PermissionDecision,
    paths: Paths,
  ) => void | Promise<void>;
  assistantText?: (step: number) => string;
  assistantReasoning?: (step: number) => string;
  businessFinish?: (body: Body, step: number) => 'length' | 'eof' | 403 | undefined;
  compressionSummary?: string;
  program: Program;
}) {
  const root = realpathSync(
    mkdtempSync(join(options.fixtureParent ?? tmpdir(), 'kite-full-external-files-')),
  );
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'profiles'), profile: 'test' });
  privateDirectory(profile.profilePath);
  const paths = {
    root,
    workspace,
    target: join(root, 'external', 'missing-parent', 'report.txt'),
    privateTarget: join(profile.profilePath, 'profile-example.txt'),
    output: '',
    foreignOutput: '',
  };
  const requests: Body[] = [];
  const reviewInputs: Body[] = [];
  let reviewing = false;
  let reviewRequests = 0;
  const steps = new Map<string, number>();
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Body;
      if (!body.tools?.length) {
        const frame = (delta: unknown, finishReason: string | null) =>
          `data: ${JSON.stringify({ id: 'check', object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
        if (
          options.compressionSummary &&
          body.messages.some((message) =>
            message.content.endsWith('Focus (user data): Capture the option discussion.'),
          )
        ) {
          return new Response(
            `${frame({ content: options.compressionSummary }, null)}${frame({}, 'stop')}data: [DONE]\n\n`,
            { headers: { 'content-type': 'text/event-stream' } },
          );
        }
        reviewInputs.push(body);
        await options.beforeReview?.(body, paths);
        reviewing = true;
        reviewRequests += 1;
        if (options.reviewInputLimitStatus)
          return Response.json(
            {
              error: {
                code:
                  options.reviewInputLimitStatus === 400
                    ? 'context_length_exceeded'
                    : 'request_too_large',
                message: 'private limit details',
              },
            },
            { status: options.reviewInputLimitStatus },
          );
        if (reviewRequests <= (options.retryTimeouts ?? 0))
          return new Response(JSON.stringify({ error: { message: 'controlled timeout' } }), {
            status: 408,
            headers: { 'content-type': 'application/json' },
          });
        const review = body.messages
          .map((message) => fixtureReviewRequest(message.content))
          .find((candidate) => candidate?.target);
        const decision =
          !options.decisionTool || review?.target?.definitionId === options.decisionTool
            ? (options.reviewDecision?.(body) ?? options.decision)
            : 'approve';
        if (decision === 'timeout') await Bun.sleep(1800);
        if (decision === 'cancel') await Bun.sleep(300);
        if (decision === 'unavailable')
          return new Response('controlled unavailable reviewer', { status: 503 });
        const packet = options.verifySource ? JSON.parse(body.messages.at(-1)!.content) : undefined;
        const history = body.messages.at(-1)?.content;
        const assignment =
          history?.startsWith('Recorded events\n') &&
          JSON.parse(history.split('\n').at(-1)!).domain === 'delegation';
        const answer = assignment
          ? assignmentReply(decision !== 'deny')
          : options.verifySource && review?.purpose === 'tool_action'
            ? JSON.stringify({
                review: packet.localChecks?.includes('content')
                  ? { inspect: 'content' }
                  : {
                      risk: 'medium',
                      authorization: decision === 'deny' ? 'none' : 'high',
                      scope: decision === 'deny' ? 'forbidden' : 'within',
                      ...(decision === 'deny' ? { reason: 'Explicitly excluded.' } : {}),
                      consent: null,
                      ...(decision === 'deny'
                        ? { catastrophicEffect: 'none', acceptsConsequence: false }
                        : {}),
                      ...(packet.sourceCatalog
                        ? {
                            source: {
                              selection: 'approved_version',
                              ordinal: 1,
                              file: null,
                              field: null,
                            },
                          }
                        : {}),
                    },
              })
            : decision === 'invalid'
              ? 'not-json'
              : review?.purpose === 'tool_action' && decision !== 'ask_user'
                ? JSON.stringify({
                    risk: 'medium',
                    authorization: 'high',
                    scopeMatch: decision === 'deny' ? 'limit_violated' : 'matched',
                    prohibited: decision === 'deny',
                    reason: 'Controlled fixture decision',
                    recommendation: 'Inspect the selected target.',
                  })
                : JSON.stringify({
                    decision:
                      decision === 'deny'
                        ? 'reject'
                        : decision === 'ask_user'
                          ? 'ask_user'
                          : 'approve_once',
                    reason: 'Controlled fixture decision',
                  });
        return new Response(
          `${frame({ content: options.reviewResponse?.(body) ?? answer }, null)}${frame({}, 'stop')}data: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      requests.push(body);
      const actor = body.messages.some(
        (message) =>
          message.role === 'user' &&
          typeof message.content === 'string' &&
          message.content.startsWith('CHILD_'),
      )
        ? 'child'
        : 'root';
      const step = steps.get(actor) ?? 0;
      steps.set(actor, step + 1);
      const call = options.program(body, step, actor, paths);
      const finish = options.businessFinish?.(body, step);
      if (finish === 403)
        return Response.json(
          { error: { message: 'Controlled permanent failure' } },
          { status: 403 },
        );
      const content = options.assistantText?.(step) ?? 'Controlled file journey finished.';
      const frame = (delta: unknown, finishReason: string | null) =>
        `data: ${JSON.stringify({ id: `full-files-${requests.length}`, object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
      return new Response(
        `${frame(
          call
            ? {
                ...(options.assistantReasoning
                  ? { reasoning_content: options.assistantReasoning(step) }
                  : {}),
                ...(finish === 'eof' || (options.verifySource && step === 2) ? { content } : {}),
                tool_calls: (Array.isArray(call) ? call : [call as Call]).map(
                  (member: Call, index) => ({
                    index,
                    id: Array.isArray(call)
                      ? `call-${actor}-${step}-${index}`
                      : `call-${actor}-${step}`,
                    type: 'function',
                    function: { name: member.name, arguments: JSON.stringify(member.input) },
                  }),
                ),
              }
            : { content },
          null,
        )}${finish === 'eof' ? '' : `${frame({}, finish ?? (call ? 'tool_calls' : 'stop'))}data: [DONE]\n\n`}`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const configurationPath = join(profile.profilePath, 'config.jsonc');
  writeFileSync(
    configurationPath,
    JSON.stringify({
      providers: {
        local: {
          type: 'openai-compatible',
          baseURL: provider.url.href + 'v1',
          models: { fixed: {} },
        },
      },
    }),
  );
  const supervisor =
    options.shellComparison &&
    (await Bun.build({
      entrypoints: [
        join(
          import.meta.dir,
          '../../../../packages/agent/src/platform/process/shell-supervisor.ts',
        ),
      ],
      target: 'bun',
      outdir: join(root, 'assets'),
      naming: 'shell-supervisor.js',
    }));
  if (supervisor && !supervisor.success) throw new AggregateError(supervisor.logs);
  const host = createDefaultProcessConfiguration({
    ordinaryHostTools: options.ordinaryHostTools,
    ...(supervisor
      ? {
          shell: {
            platform: 'darwin' as const,
            configurationId: 'workspace-file-comparison',
            env: { PATH: '/usr/bin:/bin' },
            supervisorPath: supervisor.outputs[0]!.path,
            bunExecutable: process.execPath,
            shellExecutable: '/bin/sh',
          },
        }
      : {}),
    profile,
    userConfigurationPath: configurationPath,
    hostConfiguration: {
      configuration: {
        tools: (options.editOnly
          ? ['files.read', 'files.edit']
          : [
              'files.read',
              'files.write',
              'files.edit',
              'task.spawn',
              'task.events',
              'task.list',
              ...(supervisor ? ['shell.execute', 'shell.read', 'shell.stop'] : []),
              ...(options.images ? ['files.view_images'] : []),
            ]
        ).map((id) => ({ id })),
      },
    },
    localCodex: false,
    credentialBackend: createTemporaryCredentialBackend(),
    ...(options.childFileCeiling
      ? {
          permissions: {
            async authorize(request: AuthorizationRequest) {
              const limited = request.sessionId !== 's' && request.definitionId === 'files.write';
              return {
                allowed: !limited,
                revision: 'independent-child-file-ceiling',
                ...(limited && options.childFileCeiling === 'approval'
                  ? { approval: { request: { reason: 'independent_child_confirmation' } } }
                  : limited
                    ? { reason: 'independent_child_denial' }
                    : {}),
              };
            },
          },
        }
      : {}),
  });
  const store = await openSqliteStore({
    dataRoot: profile.dataRoot,
    profile: profile.profile,
    ...desktopHistoryOptions(!!options.desktopHistory, profile.dataRoot),
  });
  const storeId = (await store.getMetadata()).storeId;
  paths.output = join(retiredOutputDirectory(profile.profilePath, storeId, 's'), 'report.txt');
  paths.foreignOutput = join(
    retiredOutputDirectory(profile.profilePath, storeId, 'foreign-session'),
    'report.txt',
  );
  const artifacts = createArtifactStore({
    profile,
    store,
    compactModelBodies: !!options.desktopHistory,
  });
  const locks = createWorkspaceSerialLocks(profile);
  host.bindWorkspaceSerialLocks?.(locks);
  let changedBeforeDispatch = false;
  let management: ReturnType<NonNullable<typeof host.permissionManagement>>;
  const observedStore = new Proxy(store, {
    get(target, property) {
      if (
        property === 'finishExecution' &&
        (options.beforeBatchSettlement || options.afterBatchSettlement)
      ) {
        return async (input: Parameters<typeof store.finishExecution>[0]) => {
          if (options.beforeBatchSettlement) {
            const pending = await store.getExecution(input.executionId);
            if (
              pending?.definitionId === 'files.edit' &&
              (pending.decisionSource as Record<string, Json>).fileEditBatch
            )
              await options.beforeBatchSettlement();
          }
          const receipt = await store.finishExecution(input);
          if (
            receipt.definitionId === 'files.edit' &&
            receipt.status === 'succeeded' &&
            (receipt.decisionSource as Record<string, Json>).fileEditBatch
          )
            await options.afterBatchSettlement?.();
          return receipt;
        };
      }
      if (property !== 'markDispatching') return Reflect.get(target, property);
      return async (input: Parameters<typeof store.markDispatching>[0]) => {
        const actual = await store.getExecution(input.executionId);
        if (
          options.beforeDispatch &&
          !changedBeforeDispatch &&
          actual?.definitionId === 'files.write' &&
          (actual.input as { path?: string }).path === paths.target
        ) {
          changedBeforeDispatch = true;
          if (options.beforeDispatch === 'demote') {
            const mode = await management.readMode({
              expectedStoreId: storeId,
              subjectId: 'owner',
              sessionId: 's',
            });
            await management.setMode({
              expectedStoreId: storeId,
              subjectId: 'owner',
              commandId: 'demote-before-publish',
              sessionId: 's',
              mode: 'accept_edits',
              makeDefault: false,
              ifRevision: mode.revision,
              ifDefaultRevision: mode.defaultRevision,
            });
          } else {
            const trust = await management.readTrust({
              expectedStoreId: storeId,
              subjectId: 'owner',
              workspaceId: 'w',
            });
            await management.setTrust({
              expectedStoreId: storeId,
              subjectId: 'owner',
              commandId: 'untrust-before-publish',
              workspaceId: 'w',
              trusted: false,
              ifRevision: trust.revision,
              canonicalIdentity: trust.canonicalIdentity,
              externalReadScopeDigest: trust.externalReadScopeDigest,
            });
          }
        }
        const receipt = await store.markDispatching(input);
        if (actual?.definitionId === 'files.edit') options.afterEditDispatch?.(paths);
        return receipt;
      };
    },
  });
  const observedArtifacts =
    options.failBatchSnapshot || options.afterBatchPublication
      ? new Proxy(artifacts, {
          get(target, property) {
            if (property !== 'publish') return Reflect.get(target, property);
            return async (input: Parameters<typeof target.publish>[0]) => {
              const execution =
                input.scope.kind === 'execution' ? await store.getExecution(input.scope.id) : null;
              if (input.mediaType === 'text/plain' && execution?.definitionId === 'files.edit') {
                if (options.failBatchSnapshot)
                  throw new Error('fixture-cannot-confirm-published-file');
                await options.afterBatchPublication?.();
              }
              return target.publish(input);
            };
          },
        })
      : artifacts;
  // Pause at the real final permission check without adding a production lock.
  const release = Promise.withResolvers<void>();
  const observed = new Set<string>();
  let waiting = false;
  const runtime = createRuntime({
    ...host,
    async resolveRunConfiguration(input) {
      const binding = await host.resolveRunConfiguration!(input);
      if (options.actionHistory !== undefined && binding.permissions?.shellReviewer)
        binding.permissions.shellReviewer.actionHistory = options.actionHistory;
      if (options.verifySource && binding.permissions?.shellReviewer)
        binding.permissions.shellReviewer.evidenceDomains = ['files'];
      if ((options.afterAuthorize || options.pauseFileRecheck) && binding.permissions) {
        const permissions = binding.permissions;
        return {
          ...binding,
          permissions: {
            ...permissions,
            async authorize(request: AuthorizationRequest) {
              if (
                options.pauseFileRecheck &&
                (request.definitionId === 'files.write' || request.definitionId === 'files.edit')
              ) {
                const { executionId, signal } = request;
                if (observed.has(executionId)) {
                  const binding = (await store.readExecutionAdmission(executionId))
                    ?.interactionBinding;
                  if (!binding || binding.decisionRevision) {
                    waiting = true;
                    const abort = () => release.resolve();
                    signal.throwIfAborted();
                    signal.addEventListener('abort', abort, { once: true });
                    try {
                      await release.promise;
                      signal.throwIfAborted();
                    } finally {
                      signal.removeEventListener('abort', abort);
                    }
                  }
                }
                observed.add(executionId);
              }
              const decision = await permissions.authorize(request);
              await options.afterAuthorize?.(request, decision, paths);
              return decision;
            },
          },
        };
      }
      return binding;
    },
    store: observedStore,
    artifacts: observedArtifacts,
    workspaceSerialLocks: locks,
    permissions: host.permissions!,
  });
  management = host.permissionManagement!(runtime);
  await runtime.createWorkspace({
    expectedStoreId: storeId,
    id: 'w',
    name: 'Owned external files',
    rootUri: pathToFileURL(workspace).href,
  });
  await runtime.createSession({
    expectedStoreId: storeId,
    sessionId: 's',
    commandId: 'create',
    workspaceId: 'w',
    subjectId: 'owner',
    title: 'Full external file operations',
  });
  await initializeLivePermissionFixture({
    runtime,
    profile,
    expectedStoreId: storeId,
    sessionId: 's',
    workspaceId: 'w',
    subjectId: 'owner',
    mode: options.mode ?? 'full',
    trusted: true,
  });
  return {
    ...paths,
    runtime,
    store,
    storeId,
    configurationPath,
    management,
    locks,
    waitingForRecheck: () => waiting,
    releaseRecheck: release.resolve,
    databasePath: profile.databasePath,
    profilePath: profile.profilePath,
    requests,
    reviewInputs,
    reviewing: () => reviewing,
    reviewRequests: () => reviewRequests,
    changed: () => changedBeforeDispatch,
    async run(
      commandId = 'work',
      content = options.task?.(paths) ?? 'FULL_FILE_JOURNEY: operate only owned test targets.',
    ) {
      await runtime.submitCommand({
        expectedStoreId: storeId,
        sessionId: 's',
        commandId,
        subjectId: 'owner',
        request: {
          kind: 'run.start',
          modelId: routeId('local', 'fixed'),
          content,
        },
      });
      let settled = false;
      const completion = runtime.waitForCommand(commandId, { timeoutMs: 10000 }).finally(() => {
        settled = true;
      });
      const end = Date.now() + 10000;
      while (!settled && Date.now() < end) {
        const { interactions } = await runtime.listInteractions({
          expectedStoreId: storeId,
          sessionId: 's',
          state: 'pending',
          limit: 100,
        });
        if (options.forbidHumanApproval) expect(interactions).toEqual([]);
        for (const card of interactions) {
          if (options.decision === 'cancel') {
            reviewing = true;
            continue;
          }
          options.beforeAnswer?.(paths);
          const decision =
            options.decisionTool && options.decisionTool !== card.definitionId
              ? 'approve'
              : options.batchAnswer?.(card, paths);
          if (decision === 'hold') continue;
          await runtime.answerInteraction({
            expectedStoreId: storeId,
            commandId: `answer-${card.id}`,
            presentationSessionId: card.presentationSessionId,
            interactionId: card.id,
            expectedRevision: card.revision,
            subjectId: 'owner',
            answer:
              (decision ?? options.humanAnswer ?? options.decision) === 'deny'
                ? { kind: 'approval', decision: 'deny' }
                : { kind: 'approval', decision: 'approve', optionId: 'once' },
          });
        }
        await Bun.sleep(10);
      }
      await completion;
    },
    async close() {
      release.resolve();
      await runtime.close();
      await locks.close();
      await artifacts.close();
      await store.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

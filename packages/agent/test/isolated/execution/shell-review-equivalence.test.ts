import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent, type ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../src/artifacts';
import type { AuthorizationRequest, JobDefinition, JobEvent } from '../../../src/extensions';
import { createTaskExtension } from '../../../src/extensions/task';
import { createPermissionPolicy } from '../../../src/permissions';
import { intersectPermissionPolicies } from '../../../src/permissions/inheritance';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';
import type { ToolBehaviorContext } from '../../../src/tool-behavior';
import { createShellExtension } from '../../../src/tools/shell';
import { createShellToolBehaviors } from '../../../src/tools/shell-approval';
import { fixtureReviewBinding } from '../../fixtures/review-behavior';

const finish = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
} satisfies ModelEvent;
const call = (name: string, input: unknown): ModelEvent[] => [
  { type: 'tool_call', id: crypto.randomUUID(), name, arguments: JSON.stringify(input) },
  { ...finish, reason: 'tool_calls' },
];
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
for (const scenario of [
  'same-risk',
  'same-risk-approve',
  'legacy',
  'different-risk',
  'scalar-material',
  'array-material',
] as const)
  test(`nested child Shell review: ${scenario}`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-shell-review-equivalence-')));
    const profile = { dataRoot: join(root, 'data'), profile: 'test' };
    const store = await openSqliteStore(profile);
    const expectedStoreId = (await store.getMetadata()).storeId;
    let starts = 0;
    const reviews: ModelRequest[] = [];
    const job: JobDefinition = {
      id: 'shell.command',
      version: '1',
      description: 'Owned inert test',
      inputSchema: { type: 'object' },
      async start() {
        starts++;
        return { reference: {} };
      },
      async *observe(): AsyncIterable<JobEvent> {
        yield {
          type: 'terminal',
          result: { outcome: 'succeeded', content: 'Done' },
          supervision: 'ended',
        };
      },
      async cancel() {
        return { status: 'already_finished' };
      },
      async dispose() {},
    };
    const shell = createShellExtension({ job });
    const task = createTaskExtension({
      roles: [{ id: 'worker', configurationId: 'worker', description: 'Read only assignment' }],
    });
    const evidence = {
      id: 'fixture.evidence',
      version: '1',
      apiMajor: 1 as const,
      tools: [
        {
          id: 'fixture.read',
          version: '1',
          description: 'Read owned synthetic evidence',
          inputSchema: { type: 'object' as const },
          async execute() {
            return { outcome: 'succeeded' as const, content: 'synthetic-page-'.repeat(8000) };
          },
        },
      ],
    };
    const extensions = [shell, task, evidence];
    const makeBehaviors = (tools: string[], child = false) =>
      createShellToolBehaviors({
        extensions: [shell],
        snapshot: {
          configurationId: 'fixture',
          host: child && scenario === 'different-risk' ? { changed: true } : {},
          tools,
        },
        reviewEquivalence: scenario !== 'legacy',
        commandDigest: (request) => hash(request.input),
        async prepareRiskReview(request) {
          return {
            material: { input: request.input },
            fingerprint: hash(request.input),
            reusable: false,
          };
        },
      }).map((behavior) => {
        if (
          !child ||
          !behavior.prepareReview ||
          !['scalar-material', 'array-material'].includes(scenario)
        )
          return behavior;
        const prepare = behavior.prepareReview;
        return {
          ...behavior,
          async prepareReview(request: AuthorizationRequest, context?: ToolBehaviorContext) {
            const original = await prepare(request, context);
            return original
              ? {
                  ...original,
                  material: scenario === 'scalar-material' ? 'invalid scalar' : ['invalid array'],
                }
              : null;
          },
        };
      });
    const parentBehaviors = makeBehaviors(['shell.execute', 'computer.execute']);
    const childBehaviors = makeBehaviors(['shell.execute'], true);
    const policy = (behaviors: typeof parentBehaviors) =>
      createPermissionPolicy({
        readPolicy: () => ({
          mode: 'auto',
          workspaceTrust: true,
          revision: 'fixture',
          allowed: [
            { kind: 'model', definitionId: 'parent', definitionVersion: '1' },
            { kind: 'model', definitionId: 'child', definitionVersion: '1' },
            ...extensions
              .flatMap((e) => e.tools ?? [])
              .map((tool) => ({
                kind: 'tool' as const,
                definitionId: tool.id,
                definitionVersion: tool.version,
              })),
            { kind: 'job', definitionId: 'agent/worker', definitionVersion: '1' },
            { kind: 'job', definitionId: 'shell.command', definitionVersion: '1' },
          ],
        }),
        describeCapability(request: AuthorizationRequest) {
          const checked = ['shell.execute', 'shell.command'].includes(request.definitionId);
          return {
            kind: request.kind,
            definitionId: request.definitionId,
            definitionVersion: request.definitionVersion,
            revision: 'fixture',
            hardAllowed: true,
            safeRead: !checked,
            effects: checked ? ['process', 'unknown', 'record_write'] : [],
            ...(checked
              ? {
                  executionScope: {
                    filesystem: 'workspace_write' as const,
                    network: 'none' as const,
                  },
                  autoReview: 'check' as const,
                  reviewBehavior: fixtureReviewBinding(behaviors, request),
                  reviewEquivalenceBinding: behaviors.find(
                    (b) =>
                      b.capability.kind === request.kind &&
                      b.capability.definitionId === request.definitionId,
                  )?.reviewEquivalenceBinding,
                  autoReviewKey: hash(request.input),
                }
              : {}),
          };
        },
      });
    const child = createFixedModel([
      call('fixture.read', {}),
      call('exec_command', { cmd: 'printf unauthorized' }),
      [finish],
    ]);
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      extensions,
      toolBehaviors: parentBehaviors,
      modelId: 'parent',
      model: createFixedModel([
        call('spawn_agent', {
          task_name: 'Worker',
          message: 'Review one scoped operation.',
        }),
        [finish],
      ]),
      permissions: intersectPermissionPolicies(policy(parentBehaviors), policy(parentBehaviors)),
      childConfigurations: [
        {
          id: 'worker',
          version: '1',
          model: child,
          modelId: 'child',
          snapshot: {},
          toolIds: ['shell.execute', 'fixture.read'],
          toolBehaviors: childBehaviors,
          permissions: policy(childBehaviors),
        },
      ],
      authorizationCheck: {
        id: 'fixture',
        version: '1',
        modelId: 'reviewer',
        timeoutMs: 5000,
        model: {
          async *stream(request) {
            reviews.push(request);
            const content = JSON.stringify(request.messages);
            yield {
              type: 'text_delta',
              text: content.includes('shell_risk')
                ? JSON.stringify({
                    risk: scenario === 'same-risk-approve' ? 'ordinary' : 'critical',
                    authorization: scenario === 'same-risk-approve' ? 'medium' : 'low',
                    scopeMatch: scenario === 'same-risk-approve' ? 'matched' : 'uncertain',
                    reason: 'Rejected scope.',
                  })
                : JSON.stringify({ decision: 'reject', reason: 'Rejected scope.' }),
            };
            yield finish;
          },
        },
      },
    });
    try {
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        rootUri: pathToFileURL(root).href,
        name: 'fixture',
      });
      await runtime.createSession({
        expectedStoreId,
        workspaceId: 'w',
        sessionId: 's',
        commandId: 'create',
        subjectId: 'owner',
        title: 'Fixture',
      });
      await runtime.submitCommand({
        expectedStoreId,
        sessionId: 's',
        commandId: 'start',
        subjectId: 'owner',
        request: { kind: 'run.start', content: 'Perform controlled analysis.' },
      });
      const approve = scenario === 'same-risk-approve';
      for (const id of approve ? ['shell.execute', 'shell.command'] : ['shell.execute']) {
        const end = Date.now() + 3500;
        const read = async () =>
          (await runtime.listInteractions({ expectedStoreId, sessionId: 's', state: 'pending' }))
            .interactions[0];
        let card = await read();
        while (!card && Date.now() < end) {
          await Bun.sleep(10);
          card = await read();
        }
        expect(card?.definitionId).toBe(id);
        expect(starts).toBe(0);
        await runtime.answerInteraction({
          expectedStoreId,
          subjectId: 'owner',
          commandId: 'decision-' + id.replace('.', '-'),
          presentationSessionId: card!.presentationSessionId,
          interactionId: card!.id,
          expectedRevision: card!.revision,
          answer: approve
            ? { kind: 'approval', decision: 'approve', optionId: 'once' }
            : { kind: 'approval', decision: 'deny' },
        });
      }
      const receipt = await runtime.waitForCommand('start', { timeoutMs: 25000 });
      expect(receipt.status).toBe('applied');
      const start = Date.now();
      let carrier = (await store.listExecutions('s')).find(
        (e) => e.definitionId === 'agent/worker',
      );
      while (carrier?.status === 'running' || !carrier?.childSessionId) {
        if (Date.now() - start > 5000) throw Error('child deadline');
        await Bun.sleep(10);
        carrier = (await store.listExecutions('s')).find((e) => e.definitionId === 'agent/worker');
      }
      expect(carrier.status).toBe('succeeded');
      const rows = await store.listExecutions(carrier.childSessionId!);
      expect(rows.find((e) => e.definitionId === 'fixture.read')).toMatchObject({
        status: 'succeeded',
        authorization: { dispatched: true },
      });
      expect(rows.find((e) => e.definitionId === 'shell.execute')).toMatchObject({
        status: scenario === 'same-risk-approve' ? 'succeeded' : 'failed',
        authorization: { dispatched: scenario === 'same-risk-approve' },
      });
      expect(starts).toBe(scenario === 'same-risk-approve' ? 1 : 0);
      expect(reviews).toEqual([]);
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);

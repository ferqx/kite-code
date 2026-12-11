import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Json, ToolContext } from '@kite-ai/agent/extensions';
import { builtinSkillInstallToolId } from '@kite-ai/agent/permissions';
import {
  conversationSkillToolId,
  createConversationSkillRegistration,
} from '../../src/conversation-skill-registration';

const document = (body: string) =>
  '---\nname: harmless\ndescription: Fixture only.\n---\n\n' + body + '\n';

type Options = Parameters<typeof createConversationSkillRegistration>[0];
async function setup(
  work: (h: {
    base: string;
    root: string;
    workspace: string;
    create(options?: Partial<Options>): ReturnType<typeof createConversationSkillRegistration>;
    context(
      id: string,
      choose: (request: Json) => Promise<boolean>,
      install?: 'authorized' | 'unverified',
    ): ToolContext;
    modelBodies: Map<string, string>;
    invalidate(id: string): void;
  }) => Promise<void>,
) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'kite-registration-lifecycle-')));
  const root = join(base, 'user', 'skills');
  const workspace = join(base, 'workspace');
  await mkdir(join(base, 'user'));
  await mkdir(workspace);
  const executions = new Map<string, Record<string, unknown>>();
  const decisions = new Map<string, Record<string, unknown>>();
  const modelBodies = new Map<string, string>();
  function context(
    id: string,
    choose: (request: Json) => Promise<boolean>,
    install?: 'authorized' | 'unverified',
  ) {
    const scope = {
      originStoreId: 'store',
      sessionId: 'session-' + id,
      runId: 'run-' + id,
      attempt: 1,
      definitionId: install ? builtinSkillInstallToolId : conversationSkillToolId,
      definitionVersion: '1',
    };
    executions.set(id, {
      ...scope,
      id,
      kind: 'tool',
      status: 'running',
      cancelRequestedAt: null,
      ...(install === 'authorized'
        ? {
            authorization: {
              dispatched: true,
              check: {
                status: 'succeeded',
                decision: 'approve_once',
                executionId: `${id}-check`,
                requireApproval: false,
              },
            },
          }
        : {}),
    });
    let count = 0;
    return {
      ...scope,
      executionId: id,
      signal: new AbortController().signal,
      async requestInteractionWithReceipt({ request }: { request: Json }) {
        const interactionId = id + '-' + ++count;
        const answer = {
          kind: 'question',
          answers: { decision: (await choose(request)) ? 'approve' : 'reject' },
        };
        const accepted = {
          ...scope,
          executionId: id,
          interactionId,
          decisionRevision: String(count),
          request,
          answer,
        };
        decisions.set(interactionId, {
          ...accepted,
          kind: 'question',
          state: 'answered',
          acceptedDecisionRevision: String(count),
        });
        return accepted;
      },
      artifacts: {
        async publish(input: { content: Uint8Array; mediaType: string }) {
          modelBodies.set(id, Buffer.from(input.content).toString('utf8'));
          return { id, mediaType: input.mediaType, size: String(input.content.length) };
        },
      },
    } as unknown as ToolContext;
  }
  const create = (options?: Partial<Options>) =>
    createConversationSkillRegistration({
      userSkillRoot: root,
      runtime: (() => ({
        async getExecution(id: string) {
          return executions.get(id);
        },
        async getRun(id: string) {
          const found = [...executions.values()].find((entry) => entry.runId === id);
          return found ? { ...found, isActive: true } : undefined;
        },
        async getInteraction({ interactionId }: { interactionId: string }) {
          return decisions.get(interactionId);
        },
      })) as unknown as Options['runtime'],
      bindLocalRead: async () => ({
        workspaceRoot: workspace,
        async assertCurrent() {},
        async protectRead() {},
      }),
      ...options,
    });
  try {
    await work({
      base,
      root,
      workspace,
      create,
      context,
      modelBodies,
      invalidate(id) {
        executions.get(id)!.cancelRequestedAt = 1;
      },
    });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test.each([
  'same',
  'different',
  'reject-a',
])('two local sessions pending together (%s)', async (mode) => {
  await setup(async ({ root, workspace, create, context, modelBodies }) => {
    const docs = { a: document('A'), b: document(mode === 'same' ? 'A' : 'B') };
    for (const key of ['a', 'b'] as const) {
      const dir = join(workspace, key, 'harmless');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'SKILL.md'), docs[key]);
    }
    let arrived = 0;
    const { promise, resolve } = Promise.withResolvers<void>();
    const tool = create().tools![0]!;
    const choose = (key: string) => async (request: Json) => {
      expect(request).toHaveProperty('skillRegistration.source', 'local');
      if (++arrived === 2) resolve();
      await promise;
      return !(mode === 'reject-a' && key === 'a');
    };
    const results = await Promise.all(
      (['a', 'b'] as const).map((key) =>
        tool.execute({ source: 'local', directory: key + '/harmless' }, context(key, choose(key))),
      ),
    );
    expect(arrived).toBe(2);
    const winner = results.findIndex((result) => result.modelContent !== undefined);
    expect(winner).toBeGreaterThanOrEqual(0);
    expect(results.filter((result) => result.modelContent).length).toBe(1);
    const winnerId = (['a', 'b'] as const)[winner]!;
    expect(await readdir(root)).toEqual(['harmless']);
    expect(await readFile(join(root, 'harmless', 'SKILL.md'), 'utf8')).toBe(docs[winnerId]);
    expect(modelBodies).toEqual(new Map([[winnerId, docs[winnerId]]]));
    if (mode === 'reject-a') {
      expect(results[0]).toEqual({ outcome: 'succeeded', content: '技能未注册。' });
    } else {
      expect(results[1 - winner]).toMatchObject({
        outcome: 'failed',
        content: expect.stringContaining('同名技能已存在'),
      });
    }
  });
});

test.each([
  'deny-network',
  'deny-install',
  'accept',
])('remote literal URL obtains separate scoped confirmations (%s)', async (mode) => {
  await setup(async ({ root, create, context, modelBodies }) => {
    const url = 'https://docs.example.com/SKILL.md';
    const bytes = Buffer.from(document('Remote'), 'utf8');
    let gets = 0;
    const extension = create({
      remote: async (received, binding, { signal, admitHop }) => {
        gets++;
        expect(received).toBe(url);
        const hop = { ...binding, url, originalUrl: url, resource: 'page' as const, hop: 0 };
        expect((await admitHop(hop, { signal })).allowed).toBe(true);
        expect((await admitHop({ ...hop, hop: 1 }, { signal })).allowed).toBe(false);
        expect((await admitHop({ ...hop, sessionId: 'other' }, { signal })).allowed).toBe(false);
        expect(
          (await admitHop({ ...hop, url: 'https://other.example/' }, { signal })).allowed,
        ).toBe(false);
        return { url, bytes };
      },
    });
    const requests: Json[] = [];
    const result = await extension.tools![0]!.execute(
      { source: 'remote', url },
      context('remote', async (request) => {
        requests.push(request);
        await expect(readdir(root)).rejects.toMatchObject({ code: 'ENOENT' });
        if (requests.length === 1) {
          expect(request).toHaveProperty('skillSourceRead.url', url);
          expect(gets).toBe(0);
          return mode !== 'deny-network';
        }
        expect(request).toHaveProperty('skillRegistration.name', 'harmless');
        expect(request).toHaveProperty('skillRegistration.url', url);
        return mode === 'accept';
      }),
    );
    expect(gets).toBe(mode === 'deny-network' ? 0 : 1);
    if (mode === 'accept') {
      expect(result.modelContent?.kind).toBe('artifact');
      expect(modelBodies.get('remote')).toBe(bytes.toString('utf8'));
      expect(await readdir(join(root, 'harmless'))).toEqual(['SKILL.md']);
    } else {
      expect(result.modelContent).toBeUndefined();
      await expect(readdir(root)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });
});

test('a confirmed Skill cannot publish after the original execution becomes stale', async () => {
  await setup(async ({ root, workspace, create, context, invalidate, modelBodies }) => {
    const source = join(workspace, 'harmless');
    await mkdir(source);
    await writeFile(join(source, 'SKILL.md'), document('Never publish after cancellation.'));
    const result = await create().tools![0]!.execute(
      { source: 'local', directory: 'harmless' },
      context('stale', async (request) => {
        expect(request).toHaveProperty('skillRegistration.name', 'harmless');
        invalidate('stale');
        return true;
      }),
    );
    expect(result.outcome).toBe('failed');
    expect(modelBodies.size).toBe(0);
    await expect(readdir(root)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

test.each([
  'authorized',
  'unverified',
  'cancelled',
] as const)('direct HTTPS installation binds the original task decision without an interaction (%s)', async (mode) => {
  await setup(async ({ root, create, context, invalidate, modelBodies }) => {
    const url = 'https://docs.example.com/SKILL.md';
    const bytes = Buffer.from(document('Install only.'));
    let acquisitions = 0;
    let interactions = 0;
    const extension = create({
      async remote(received, binding, { signal, admitHop }) {
        acquisitions++;
        expect(received).toBe(url);
        const hop = { ...binding, url, originalUrl: url, resource: 'page' as const, hop: 0 };
        expect(await admitHop(hop, { signal })).toEqual({
          allowed: true,
          revision: 'direct-check',
        });
        expect((await admitHop({ ...hop, hop: 1 }, { signal })).allowed).toBe(false);
        expect(
          (await admitHop({ ...hop, url: 'https://other.example/' }, { signal })).allowed,
        ).toBe(false);
        if (mode === 'cancelled') {
          invalidate('direct');
          expect((await admitHop(hop, { signal })).allowed).toBe(false);
        }
        return { url, bytes };
      },
    });
    const tool = extension.tools!.find((entry) => entry.id === builtinSkillInstallToolId)!;
    const result = await tool.execute(
      { source: 'remote', url },
      context(
        'direct',
        async () => {
          interactions++;
          return false;
        },
        mode === 'unverified' ? mode : 'authorized',
      ),
    );
    expect(acquisitions).toBe(mode === 'unverified' ? 0 : 1);
    expect(interactions).toBe(0);
    expect(modelBodies.size).toBe(0);
    if (mode === 'authorized') {
      expect(result).toMatchObject({ outcome: 'succeeded', content: '技能已安装：harmless' });
      expect(await readFile(join(root, 'harmless', 'SKILL.md'))).toEqual(bytes);
    } else {
      expect(result.outcome).toBe('failed');
      await expect(readdir(root)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });
});

import { expect, test } from 'bun:test';
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Json, ToolContext } from '@kite-ai/agent/extensions';
import { builtinSkillInstallToolId } from '@kite-ai/agent/permissions';
import {
  conversationSkillToolId,
  createConversationSkillRegistration,
} from '../../src/conversation-skill-registration';

test('the historical Skill registration adapter preserves its durable and model identities', () => {
  const ext = createConversationSkillRegistration({
    userSkillRoot: join(tmpdir(), '.kite-skill-name-test'),
    runtime: () => {
      throw Error('registration model metadata must not access runtime');
    },
  });
  const tool = ext.tools?.[0];
  expect(tool).toMatchObject({
    id: 'skills.register.github',
    version: '1',
    model: { name: 'register_skill' },
  });
});

test.each([
  'approve',
  'approve-url-only',
  'direct',
  'direct-invalid-title',
  'reject',
  'stale',
  'altered',
])('exact Skill decision: %s', async (choice) => {
  const home = await mkdtemp(join(tmpdir(), 'kite-skill-reg-test-'));
  const userSkillRoot = join(home, '.kite-code', 'skills');
  const revision = 'a'.repeat(40);
  const doc = '---\nname: harmless\ndescription: Test data.\n---\n\nQA fixture.\n';
  const invalidTitle = choice === 'direct-invalid-title';
  const direct = choice === 'direct' || invalidTitle;
  try {
    const scope = {
      originStoreId: 'store-1',
      sessionId: 'session-1',
      runId: 'run-1',
      attempt: 1,
      definitionId: direct ? builtinSkillInstallToolId : conversationSkillToolId,
      definitionVersion: '1',
    };
    const own = {
      ...scope,
      id: 'tool-1',
      kind: 'tool',
      status: 'running',
      cancelRequestedAt: null,
      ...(direct
        ? {
            authorization: {
              dispatched: true,
              check: { status: 'succeeded', decision: 'approve_once', executionId: 'check-1' },
            },
          }
        : {}),
    };
    const answer = {
      kind: 'question',
      answers: { decision: choice === 'reject' ? 'reject' : 'approve' },
    };
    let question: Json | undefined;
    const runtime = () => ({
      getExecution: async () => own,
      getRun: async () => ({ ...scope, isActive: true }),
      getInteraction: async () => ({
        ...scope,
        kind: 'question',
        state: 'answered',
        executionId: own.id,
        attempt: choice === 'stale' ? 2 : 1,
        acceptedDecisionRevision: '3',
        request: choice === 'altered' ? { unexpected: true } : question,
        answer,
      }),
    });
    const ext = createConversationSkillRegistration({
      userSkillRoot,
      runtime: runtime as unknown as Parameters<
        typeof createConversationSkillRegistration
      >[0]['runtime'],
      acquire: async (repository, ref, directory) => {
        expect(invalidTitle).toBe(false);
        expect(repository).toBe('kite-test/fixtures');
        expect(ref).toBe(revision);
        expect(directory).toBe('skills/harmless');
        return {
          source: repository,
          revision,
          files: new Map([['skills/harmless/SKILL.md', Buffer.from(doc)]]),
        };
      },
    });
    const ctx = {
      ...scope,
      executionId: own.id,
      signal: new AbortController().signal,
      requestInteractionWithReceipt: async ({ request }: { request: Json }) => {
        question = request;
        await expect(lstat(userSkillRoot)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(JSON.stringify(request)).toContain(revision);
        expect(JSON.stringify(request)).toMatch(/snapshotSha256":"[a-f0-9]{64}/);
        return {
          ...scope,
          interactionId: 'interaction-1',
          executionId: own.id,
          decisionRevision: '3',
          request,
          answer,
        };
      },
    } as unknown as ToolContext;
    const tool = ext.tools!.find(({ id }) => id === scope.definitionId)!;
    const result = await tool.execute(
      {
        repository: 'kite-test/fixtures',
        ref: revision,
        directory: 'skills/harmless',
        ...(choice !== 'approve-url-only' && !direct ? { name: 'harmless' } : {}),
        ...(invalidTitle ? { name: 'Harmless Skill' } : {}),
      },
      ctx,
    );
    if (choice === 'approve' || choice === 'approve-url-only' || choice === 'direct') {
      expect(result.content).toBe(direct ? '技能已安装：harmless' : '技能已注册：harmless');
      expect(await readFile(join(userSkillRoot, 'harmless', 'SKILL.md'), 'utf8')).toBe(doc);
      if (direct) expect(question).toBeUndefined();
    } else {
      expect(result.outcome).toBe(choice === 'reject' ? 'succeeded' : 'failed');
      if (invalidTitle) expect(result.content).toContain('省略 name');
      await expect(lstat(userSkillRoot)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

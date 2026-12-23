import { expect, test } from 'bun:test';
import { finish, fixture, permissionSnapshot } from './fixture';

export function registerDecisionsTests() {
  for (const allowed of [false, true])
    for (const requireApproval of [false, true])
      test(`retired check rejects mixed decisions before any effect (allowed=${allowed}, human=${requireApproval})`, async () => {
        let calls = 0;
        const f = await fixture(
          {
            async *stream() {
              calls++;
              yield finish;
            },
          },
          {
            async authorize(request) {
              return request.kind === 'model'
                ? { allowed: true, revision: 'p1' }
                : {
                    allowed,
                    revision: 'old',
                    snapshot: permissionSnapshot,
                    check: { request: { task: 'legacy' }, requireApproval },
                    ...(requireApproval ? { approval: { request: { title: 'legacy' } } } : {}),
                  };
            },
          },
        );
        try {
          await f.runtime.waitForCommand('work');
          await f.runtime.submitCommand({
            expectedStoreId: f.expectedStoreId,
            commandId: 'work',
            sessionId: 's',
            subjectId: 'owner',
            request: { kind: 'run.start', content: 'perform exact harmless effect' },
          });
          const rows = await f.store.listExecutions('s');
          expect(rows.filter((row) => row.kind === 'model').map((row) => row.definitionId)).toEqual(
            ['fixed', 'fixed'],
          );
          const tools = rows.filter((row) => row.kind === 'tool');
          expect(tools).toHaveLength(1);
          expect(tools[0]?.status).toBe('failed');
          expect((await f.store.getExecution(tools[0]!.id))?.result).toMatchObject({
            details: { reason: 'authorization_check_unavailable' },
          });
          expect(
            (
              await f.runtime.listInteractions({
                expectedStoreId: f.expectedStoreId,
                sessionId: 's',
              })
            ).interactions,
          ).toHaveLength(0);
          expect(f.effects()).toBe(0);
          expect(calls).toBe(0);
        } finally {
          await f.close();
        }
      });
}

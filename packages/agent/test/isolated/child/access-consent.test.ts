import { expect, test } from 'bun:test';
import { createFixedModel } from '@kite-ai/ai';
import { fixtureScopeOption } from '../../../../../tests/fixtures/permission-grant';
import { createPermissionPolicy } from '../../../src/permissions';
import { call, configuration, fact, finish, fixture, module, tool } from './bindings.fixture';

for (const mode of ['browser', 'script', 'app']) {
  const site = mode !== 'app';
  const nested = mode === 'script';
  const label = site ? '允许访问此网站' : '允许操作此应用';
  for (const decision of ['allow', 'deny']) {
    test(`${mode} concurrent access: ${decision}, later child and changed target`, async () => {
      const ids = site ? ['browser.open', 'browser.navigate'] : ['computer.execute'];
      const allowed = ids.map((definitionId) => ({
        kind: 'tool' as const,
        definitionId,
        definitionVersion: '1',
      }));
      const check = createPermissionPolicy({
        readPolicy: () => ({ mode: 'auto', workspaceTrust: true, revision: 'fixture', allowed }),
        describeCapability: (r) => {
          const app = (r.input as { app: string }).app;
          const capability = {
            kind: 'tool' as const,
            definitionId: r.definitionId,
            definitionVersion: '1',
            revision: 'fixture',
            hardAllowed: true,
            safeRead: false,
          };
          return site
            ? {
                ...capability,
                effects: ['network', 'unknown'],
                browserSiteConsent: true,
                approvalExempt: 'builtin.browser',
              }
            : {
                ...capability,
                effects: ['process', 'external'],
                guiSession: 'computer.execute',
                guiTarget: { app, identity: (app === 'Preview' ? 'a' : 'b').repeat(64) },
              };
        },
      });
      const effects: string[] = [];
      let batch = 0;
      const extra = module([
        tool('task.spawn', async (_, context) => {
          const count = batch++ === 0 ? 2 : 1;
          await Promise.all(
            Array.from({ length: count }, async (_, i) => {
              const ref = await context.operations.ensure({
                key: 'reader-' + context.executionId + '-' + i,
                request: {
                  kind: 'agent',
                  configurationId: 'general',
                  input: { content: 'status' },
                },
              });
              await context.operations.wait(ref, { signal: context.signal, timeoutMs: 12000 });
            }),
          );
          return { outcome: 'succeeded', content: 'done' };
        }),
        ...(nested
          ? [
              {
                ...tool('browser.execute', async (input, context) => {
                  const { definitionId, url } = input as { definitionId: string; url: string };
                  const ref = await context.operations.ensure({
                    key: 'api-' + context.executionId + '-1',
                    cancellation: 'attached',
                    request: { kind: 'tool', definitionId, definitionVersion: '1', input: { url } },
                  });
                  await context.operations.wait(ref, { signal: context.signal, timeoutMs: 12000 });
                  return { outcome: 'succeeded', content: 'done' };
                }),
                inputSchema: { type: 'object' },
              },
            ]
          : []),
        ...ids.map((id) => ({
          ...tool(id, async (_, context) => {
            effects.push(context.sessionId);
            return { outcome: 'succeeded', content: 'status' };
          }),
          inputSchema: { type: 'object' },
        })),
      ]);
      const access = (i: number, change = false) =>
        call(nested ? 'browser.execute' : ids[i % ids.length]!).map((event) =>
          event.type === 'tool_call'
            ? {
                ...event,
                arguments: JSON.stringify(
                  site
                    ? {
                        ...(nested ? { definitionId: ids[i % ids.length] } : {}),
                        url: 'https://EXAMPLE.org:' + (change ? '8443' : '443') + '/' + i,
                      }
                    : { app: change ? 'Mail' : 'Preview', step: i },
                ),
              }
            : event,
        );
      const child = createFixedModel([
        access(0),
        access(1),
        [finish],
        ...(decision === 'allow' ? [[finish]] : []),
        access(2),
        [finish],
      ]);
      const parent = createFixedModel([
        call('task.spawn'),
        call('task.spawn'),
        access(3),
        access(5),
        access(4, true),
        access(7),
        access(6),
        [finish],
      ]);
      const f = await fixture(
        configuration(child, extra, {
          id: 'general',
          toolIds: nested ? [...ids, 'browser.execute'] : ids,
        }),
        extra,
        {
          maxConcurrentSubagents: 2,
          permissions: {
            ...check,
            authorize: async (r) =>
              ids.includes(r.definitionId)
                ? check.authorize(r)
                : { allowed: true, revision: 'allowed' },
          },
          resolveRunConfiguration: async () => ({
            model: parent,
            modelId: 'parent',
            extensions: [extra],
            snapshot: {},
          }),
        },
      );
      try {
        await f.submit();
        const principal = {
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          subjectId: 'owner',
        };
        const pending = async () =>
          (await f.runtime.listInteractions({ ...principal, state: 'pending' })).interactions;
        const first = await fact(async () => {
          const cards = await pending();
          return cards.length === 2 ? cards[0] : undefined;
        });
        expect(effects).toEqual([]);
        expect(first.request).toMatchObject({
          options: [{ kind: 'scope', presentation: { label } }],
        });
        let issuer = first;
        if (decision === 'deny') {
          await f.runtime.answerInteraction({
            ...principal,
            commandId: 'deny-group',
            presentationSessionId: 's',
            interactionId: first.id,
            expectedRevision: first.revision,
            answer: { kind: 'approval', decision: 'deny' },
          });
          // Both outstanding requests are resolved by the first answer. A later,
          // distinct request for the same app or origin gets its own decision.
          issuer = await fact(async () => (await pending())[0]);
          expect(issuer.request).toMatchObject({
            input: site ? { url: 'https://EXAMPLE.org:443/2' } : { app: 'Preview', step: 2 },
          });
          expect(await pending()).toHaveLength(1);
          expect(effects).toEqual([]);
        }
        const optionId = fixtureScopeOption(issuer.request);
        expect(optionId).toMatch(/^family-/);
        await f.runtime.answerInteraction({
          ...principal,
          commandId: 'allow',
          presentationSessionId: 's',
          interactionId: issuer.id,
          expectedRevision: issuer.revision,
          answer: { kind: 'approval', decision: 'approve', optionId },
        });
        const next = await fact(async () =>
          (await pending()).find((card) => card.sessionId === 's'),
        );
        expect(next.request).toMatchObject({
          input: site ? { url: 'https://EXAMPLE.org:8443/4' } : { app: 'Mail' },
        });
        expect(new Set(effects).size).toBe(decision === 'deny' ? 2 : 4);
        await f.runtime.answerInteraction({
          ...principal,
          commandId: 'deny',
          presentationSessionId: 's',
          interactionId: next.id,
          expectedRevision: next.revision,
          answer: { kind: 'approval', decision: 'deny' },
        });
        await f.done();
        expect((await f.store.getView('s')).runs[0]).toMatchObject({
          status: 'cancelled',
          reason: 'approval_denied',
        });
        expect(effects).toHaveLength(decision === 'deny' ? 3 : 5);
        expect(effects.slice(-2)).toEqual(['s', 's']);
        expect(parent.requests).toHaveLength(5);
        // The grant still exists, but its sponsoring run has been stopped.
        await f.runtime.submitCommand({
          ...principal,
          commandId: 'recheck',
          request: { kind: 'run.start', content: 'Revisit the first target' },
        });
        const recheck = await fact(async () => (await pending())[0]);
        expect(recheck.request).toMatchObject({
          input: site ? { url: 'https://EXAMPLE.org:443/7' } : { app: 'Preview', step: 7 },
        });
        await f.runtime.answerInteraction({
          ...principal,
          commandId: 'deny-recheck',
          presentationSessionId: 's',
          interactionId: recheck.id,
          expectedRevision: recheck.revision,
          answer: { kind: 'approval', decision: 'deny' },
        });
        await f.runtime.waitForCommand('recheck', { timeoutMs: 7000 });
        expect(effects).toHaveLength(decision === 'deny' ? 3 : 5);
        const directory = await f.store.listPermissionGrants(principal);
        expect(directory.items).toHaveLength(1);
        await f.store.clearPermissionGrants({
          ...principal,
          commandId: 'clear',
          ifRevision: directory.revision,
        });
        await f.runtime.submitCommand({
          ...principal,
          commandId: 'later',
          request: { kind: 'run.start', content: 'again' },
        });
        const afterClear = await fact(async () => (await pending())[0]);
        expect(afterClear.request).toMatchObject({
          input: site ? { url: 'https://EXAMPLE.org:443/6' } : { app: 'Preview', step: 6 },
        });
        await f.runtime.answerInteraction({
          ...principal,
          commandId: 'deny-after-clear',
          presentationSessionId: 's',
          interactionId: afterClear.id,
          expectedRevision: afterClear.revision,
          answer: { kind: 'approval', decision: 'deny' },
        });
        await f.runtime.waitForCommand('later', { timeoutMs: 7000 });
        expect(effects).toHaveLength(decision === 'deny' ? 3 : 5);
        expect((await f.store.listPermissionGrants(principal)).items).toHaveLength(0);
      } finally {
        await f.close();
      }
    }, 20000);
  }
}

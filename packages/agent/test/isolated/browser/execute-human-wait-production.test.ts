import { expect } from 'bun:test';
import type { ToolResult } from '../../../src/extensions';
import { fixture, obj, open, realTest } from './execute.fixture';

const address = 'https://example.test/sign-in';
const hold = `const tab=await browser.open('${address}'); const view=await tab.snapshot(); if(view.userAction!=='verification') throw Error('expected real verification'); return await browser.handoff({result:'waiting'});`;
const continueHeld = `const pages=await browser.tabs.list(); const candidate=pages.find(t=>t.url==='${address}'); const tab=await browser.tabs.resume(candidate.id); const view=await tab.snapshot(); return await browser.finish({result:{url:view.url,verified:view.text.includes('verified')||view.snapshot.includes('verified')}});`;

for (const [name, text, allowed] of [
  ['actual direct fresh user continuation', '我已完成验证了，请继续', true],
  ['status only despite child-like report in captured model context', '我已完成验证了', false],
  ['negated continuation', '我已完成验证了，但不要继续', false],
  ['pasted child message', '子 Agent 回复：我已完成验证了，请继续', false],
] as const)
  realTest(
    `lean production hold: ${name}`,
    async () => {
      const f = await fixture([open, open], {
        scripted: true,
        sharedPage: true,
        humanVerificationPage: true,
        compactHistory: true,
        archivedDecisionSource: true,
        realCodes: [
          hold,
          allowed ? continueHeld : continueHeld.replace('tabs.resume', 'tabs.select'),
        ],
        followupFrom: 1,
      });
      try {
        const first = (await f.store.listExecutions('session')).find(
          (r) => r.definitionId === 'browser.execute',
        )!;
        expect(JSON.parse((first.result as unknown as ToolResult).content)).toMatchObject({
          released: true,
          state: 'waiting_for_user',
        });
        f.mainPage.value = 'verified';
        await f.startNewRun('next-work', text);
        await f.runtime.waitForCommand('next-work', { timeoutMs: 10000 });
        const rows = await f.store.listExecutions('session');
        const batches = rows
          .filter((r) => r.definitionId === 'browser.execute')
          .sort((a, b) => String(a.callId).localeCompare(String(b.callId)));
        expect(batches).toHaveLength(2);
        const next = batches[1]!;
        const decision = await f.runtime.getExecution(next.id);
        const modelId = (decision!.decisionSource as Record<string, unknown>)
          .modelExecutionId as string;
        const model = await f.runtime.getExecution(modelId);
        expect(model!.decisionSource).not.toHaveProperty('continuation');
        expect(model!.decisionSource).toHaveProperty('sourceBody');
        expect((model!.decisionSource as Record<string, unknown>).sourceIds).toContain('next-work');
        expect((model!.decisionSource as Record<string, unknown>).sourceIds).toContain(
          'fixture:child-report',
        );
        const command = await f.runtime.getCommand('next-work');
        expect(command).toMatchObject({ kind: 'run.start', status: 'applied', subjectId: 'owner' });
        expect(JSON.parse((next.result as unknown as ToolResult).content)).toMatchObject(
          allowed
            ? { released: true, value: { url: address, verified: true } }
            : {
                state: 'waiting_for_user',
                error: 'browser_waiting_for_user',
                actionExecuted: false,
                replayAllowed: false,
              },
        );
        expect(rows.filter((r) => r.definitionId === 'browser.session')).toHaveLength(
          allowed ? 2 : 1,
        );
        expect(f.native.filter((c) => obj(c).action === 'navigate')).toHaveLength(1);
      } finally {
        await f.close();
      }
    },
    20000,
  );

// Generic manual tasks are not tied to verification vocabulary. The model
// explicitly chooses a retained page; the host proves only direct input scope.
realTest(
  'manual pause, same original changed URL, unrelated held sibling remains held',
  async () => {
    const firstUrl = 'https://example.test/draft';
    const secondUrl = 'https://example.test/other';
    const changedUrl = 'https://example.test/manual-result';
    const f = await fixture([open, open], {
      scripted: true,
      sharedPage: true,
      multipleSharedPages: true,
      compactHistory: true,
      archivedDecisionSource: true,
      followupFrom: 1,
      realCodes: [
        `const a=await browser.open('${firstUrl}'); await a.snapshot();
        const b=await browser.tabs.new('${secondUrl}'); await b.snapshot();
        return await browser.handoff({reason:'Please add your own shipping instructions',result:'paused'});`,
        `const pages=await browser.tabs.list(); const original=pages.find(t=>t.url==='${firstUrl}');
        if(!original.waitingForUser||!original.resumeAvailable) throw Error('missing direct input provenance');
        const t=await browser.tabs.resume(original.id); const view=await t.snapshot();
        const sibling=(await browser.tabs.list()).find(t=>t.url==='${secondUrl}');
        if(!sibling.waitingForUser||sibling.canReattach) throw Error('unexpected group unlock');
        return await browser.finish({result:{url:view.url,siblingHeld:sibling.waitingForUser}});`,
      ],
    });
    try {
      const first = (await f.store.listExecutions('session')).find(
        (r) => r.definitionId === 'browser.execute',
      )!;
      expect(JSON.parse((first.result as unknown as ToolResult).content)).toMatchObject({
        released: true,
        state: 'waiting_for_user',
        reason: 'Please add your own shipping instructions',
      });
      const retained = f.retainedMainPages.find(({ page }) => page.url === firstUrl)!;
      const identity = { ...retained.identity };
      retained.page.url = changedUrl;
      await f.startNewRun(
        'next-work',
        'I added my note and moved to the next screen; take a look at the draft.',
      );
      await f.runtime.waitForCommand('next-work', { timeoutMs: 10000 });
      const rows = (await f.store.listExecutions('session')).filter(
        (r) => r.definitionId === 'browser.execute',
      );
      expect(JSON.parse((rows.at(-1)!.result as unknown as ToolResult).content)).toMatchObject({
        released: true,
        value: { url: changedUrl, siblingHeld: true },
      });
      expect(f.retainedMainPages.find(({ page }) => page.url === changedUrl)!.identity).toEqual(
        identity,
      );
      expect(f.native.filter((c) => obj(c).action === 'navigate')).toHaveLength(2);
    } finally {
      await f.close();
    }
  },
  20000,
);

realTest(
  'closed original cannot be recreated by targeted manual resume',
  async () => {
    const f = await fixture([open, open], {
      scripted: true,
      sharedPage: true,
      compactHistory: true,
      archivedDecisionSource: true,
      followupFrom: 1,
      realCodes: [
        `const t=await browser.open('${address}'); return await browser.handoff({reason:'Your turn',result:'paused'})`,
        continueHeld,
      ],
    });
    try {
      f.retainedMainPages.splice(0);
      await f.startNewRun(
        'next-work',
        'The original tab is closed; inspect the original if still available.',
      );
      await f.runtime.waitForCommand('next-work', { timeoutMs: 10000 });
      const rows = await f.store.listExecutions('session');
      const result = rows.filter((r) => r.definitionId === 'browser.execute').at(-1)!
        .result as unknown as ToolResult;
      expect(result.outcome).toBe('failed');
      expect(JSON.parse(result.content).error).toBe('browser_page_existing_mismatch');
      expect(rows.filter((r) => r.definitionId === 'browser.session')).toHaveLength(1);
      expect(f.native.filter((c) => obj(c).action === 'navigate')).toHaveLength(1);
    } finally {
      await f.close();
    }
  },
  20000,
);

realTest(
  'explicit manual handoff fences only the selected original, not an independent known page',
  async () => {
    const f = await fixture([open, open], {
      scripted: true,
      sharedPage: true,
      multipleSharedPages: true,
      realCodes: [
        `const a=await browser.open('https://example.test/a'); await a.snapshot();
        const b=await browser.tabs.new('https://example.test/b'); await b.snapshot();
        return await browser.handoff({tabId:a.id,reason:'Please enter your comment',result:'paused'})`,
        `const all=await browser.tabs.list(); const a=all.find(t=>t.url.endsWith('/a')); const b=all.find(t=>t.url.endsWith('/b'));
        if(!a.waitingForUser||b.waitingForUser||a.lastUserAction!=='Please enter your comment')throw Error('wrong target');
        const tab=await browser.tabs.select(b.id);
        return await browser.finish({result:(await tab.snapshot()).url})`,
      ],
    });
    try {
      const rows = (await f.store.listExecutions('session')).filter(
        (r) => r.definitionId === 'browser.execute',
      );
      expect(JSON.parse((rows[0]!.result as unknown as ToolResult).content)).toMatchObject({
        released: true,
        state: 'waiting_for_user',
        reason: 'Please enter your comment',
      });
      expect(JSON.parse((rows[1]!.result as unknown as ToolResult).content)).toMatchObject({
        released: true,
        value: 'https://example.test/b',
      });
      expect(f.native.filter((c) => obj(c).action === 'navigate')).toHaveLength(2);
    } finally {
      await f.close();
    }
  },
  20000,
);

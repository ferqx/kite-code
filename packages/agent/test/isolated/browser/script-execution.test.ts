import { expect } from 'bun:test';
import scriptBody from '../../../assets/skills/browser-use/SKILL.md' with { type: 'text' };
import type { ToolResult } from '../../../src/extensions';
import { fixture, obj, observationPngs, open, realTest } from './execute.fixture';

for (const mode of ['complete', 'stop', 'failure', 'capture', 'limit', 'unknown'] as const) {
  realTest(
    `scripted Native browser keeps exactly the verified images: ${mode}`,
    async () => {
      const urls = ['one', 'two', 'three', 'four', 'five', 'six'].map(
        (path) => `https://example.test/${path}`,
      );
      const code = `const pages=${JSON.stringify(urls)};
    const tab=await browser.open(pages[0]);
    if(browser.call)throw Error('unexpected public port');
    for(const [i,url] of pages.entries()){
      if(i) await tab.navigate(url);
      if(i===2&&${mode === 'stop'}) break;
      if(i===2&&${mode === 'failure'}) throw Error('unexpected document');
      await tab.screenshot();
      if(i===3&&${mode === 'complete'}) break;
    }
    return await browser.finish({result:'done'});`;
      const f = await fixture([open], {
        scripted: true,
        sharedPage: true,
        failImageAt: mode === 'capture' ? 3 : undefined,
        cancelNavigationAt: mode === 'unknown' ? 2 : undefined,
        realCodes: [code],
      });
      try {
        const rows = await f.store.listExecutions('session');
        const batch = rows.find((row) => row.definitionId === 'browser.execute')!;
        const result = batch.result as unknown as ToolResult;
        const success = mode === 'complete' || mode === 'stop';
        const length = mode === 'unknown' ? 1 : mode === 'limit' || mode === 'complete' ? 4 : 2;
        expect(f.screenshotUrls).toEqual(urls.slice(0, length));
        expect(f.native.filter((e) => obj(e).action === 'navigate').map((e) => obj(e).url)).toEqual(
          urls.slice(0, length + (mode === 'complete' ? 0 : 1)),
        );
        const images = rows.filter(
          (r) => r.parentExecutionId === batch.id && r.definitionId === 'browser.image',
        );
        expect(images.filter((i) => i.status === 'succeeded')).toHaveLength(length);
        expect(images.filter((i) => i.status !== 'succeeded')).toHaveLength(
          mode === 'capture' ? 1 : 0,
        );
        expect(batch.status).toBe(
          success ? 'succeeded' : mode === 'unknown' ? 'outcome_unknown' : 'failed',
        );
        expect(result.artifactRefs).toHaveLength(length);
        const delivered = f.model.requests[1]?.messages.find((m) => m.toolCallId === batch.callId);
        if (success) {
          expect(JSON.parse(result.content)).toEqual({ released: true, value: 'done' });
          expect(result.modelImages).toEqual(result.artifactRefs);
          expect(delivered?.images?.map((i) => i.data)).toEqual(observationPngs.slice(0, length));
        } else {
          expect(result.modelImages).toBeUndefined();
          expect(delivered?.images?.length ?? 0).toBe(0);
          expect(result.content).not.toContain('"released":true');
        }
        if (mode === 'unknown') {
          expect((await f.store.getRun(batch.runId!))?.status).toBe('cancelled');
          expect(
            rows.filter((r) => r.definitionId === 'browser.navigate').map((r) => r.status),
          ).toEqual(['outcome_unknown']);
        }
      } finally {
        await f.close();
      }
    },
    15000,
  );
}

realTest(
  'a successful script reports only host-confirmed input kinds in order, separately from returned data',
  async () => {
    const code = `const t = await browser.open("https://example.test/one");
await t.getByRole("textbox",{name:"Name"}).fill("private-input-marker");
const view = await t.snapshot();
await t.click(view.elements[0].ref);
await t.snapshot();
return await browser.finish({result:{confirmedInputs:[]}});`;
    const f = await fixture([open], { scripted: true, sharedPage: true, realCodes: [code] });
    try {
      const rows = await f.store.listExecutions('session');
      const result = rows.find((r) => r.definitionId === 'browser.execute')!
        .result as unknown as ToolResult;
      expect(result.outcome).toBe('succeeded');
      expect(JSON.parse(result.content)).toEqual({
        value: { confirmedInputs: [] },
        released: true,
        confirmedInputs: ['fill', 'click'],
      });
      expect(result.content).not.toContain('private-input-marker');
      expect(f.native.filter((c) => obj(c).action === 'click')).toHaveLength(1);
      const delivered = f.model.requests
        .flatMap((r) => r.messages)
        .filter((m) => m.role === 'tool');
      expect(delivered.some((m) => m.content.includes('"confirmedInputs":["fill","click"]'))).toBe(
        true,
      );
    } finally {
      await f.close();
    }
  },
  15000,
);

function skillExample(includes: string) {
  const block = scriptBody.match(/(?:^ {4}.+\n)+/gm)?.find((s) => s.includes(includes));
  if (!block) throw Error(`missing skill example for ${includes}`);
  return block;
}

realTest(
  'the skill extracts the requested line and hands off in one call',
  async () => {
    const code = `const url = "https://example.test/sign-in", requestedLabel = "身份验证";
${skillExample('requestedLabel')}`;
    const f = await fixture([open], { scripted: true, sharedPage: true, realCodes: [code] });
    try {
      const rows = await f.store.listExecutions('session');
      const result = rows.find((r) => r.definitionId === 'browser.execute')!
        .result as unknown as ToolResult;
      expect(JSON.parse(result.content)).toEqual({
        value: {
          line: '请先完成身份验证',
          url: 'https://example.test/sign-in',
          reason: 'verification',
        },
        released: true,
        state: 'waiting_for_user',
      });
      expect(rows.filter((r) => r.definitionId === 'browser.execute')).toHaveLength(1);
      expect(
        rows.filter((r) => r.definitionId === 'browser.close' && r.status === 'succeeded'),
      ).toHaveLength(1);
      // The structured navigation and the explicit snapshot each observe once.
      expect(f.native.filter((c) => obj(c).action === 'snapshot')).toHaveLength(2);
    } finally {
      await f.close();
    }
  },
  15000,
);

const address = 'https://example.test/one';
const start = `const tab=await browser.open('${address}');`;
const resume = `const pages=await browser.tabs.list();
  if(pages.length!==1||!pages[0].waitingForUser||!pages[0].resumeAvailable) throw Error("missing held candidate");
  const tab=await browser.tabs.resume(pages[0].id); await tab.snapshot();`;
realTest(
  'only checked host release ends a script group, retaining the original page across a later turn',
  async () => {
    // Run the actual skill's resume example with the real worker. Only the
    // last known address survives. The previous call's tab id must not.
    const realCodes = [
      `${start}return {released:true,userAction:"verification",browserTask:{phase:"finish"}}`,
      'return await browser.handoff({result:"waiting"})',
      `${resume}return await browser.finish({result:"resumed"})`,
      `const lastKnownUrl=${JSON.stringify(address)};
${skillExample('browser.tabs.list(')}
if(view.url !== lastKnownUrl) throw Error("unexpected page");
return await browser.finish({text:"new assignment",phase:"handoff",released:false})`,
    ];
    const f = await fixture(
      realCodes.map(() => open),
      { scripted: true, sharedPage: true, realCodes, followupFrom: 2 },
    );
    try {
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
      const rows = await f.store.listExecutions('session');
      const batches = rows
        .filter((r) => r.definitionId === 'browser.execute')
        .sort((a, b) => String(a.callId).localeCompare(String(b.callId)));
      expect(batches.map((r) => r.status)).toEqual(realCodes.map(() => 'succeeded'));
      const results = batches.map((r) => r.result as unknown as ToolResult);
      const tasks = results.map((r) => obj(obj(r.details!).browserTask!));
      expect(tasks.map((t) => t.phase)).toEqual(['active', 'handoff', 'finish', 'finish']);
      expect(tasks[1]!.id).toBe(tasks[0]!.id);
      expect(new Set(tasks.map((t) => t.id)).size).toBe(3);
      for (const task of tasks) expect(task.pages).toEqual([f.mainIdentity.incarnation]);
      expect(JSON.parse(results[0]!.content).released).toBe(false);
      expect(JSON.parse(results[1]!.content)).toEqual({
        released: true,
        value: 'waiting',
        state: 'waiting_for_user',
      });
      expect(JSON.parse(results[2]!.content)).toEqual({ released: true, value: 'resumed' });
      expect(JSON.parse(results[3]!.content)).toEqual({
        value: { text: 'new assignment', phase: 'handoff', released: false },
        released: true,
      });
      for (const r of results) expect(r.content).not.toContain(f.mainIdentity.incarnation);
      expect(f.native.filter((c) => obj(c).action === 'navigate')).toHaveLength(1);
      expect(
        rows.filter((r) => r.definitionId === 'browser.close' && r.status === 'succeeded'),
      ).toHaveLength(3);
    } finally {
      await f.close();
    }
  },
  20000,
);

for (const mode of [
  'unchanged',
  'snapshot_redirect',
  'stale_screenshot',
  'screenshot_reload',
  'before_navigation',
  'failed-raw',
] as const) {
  realTest(
    `ordered script observation checks ownership and stops exactly at the affected item: ${mode}`,
    async () => {
      const items = ['one', 'two', 'three'].map((path) => ({
        url: `https://example.test/${path}`,
        observe: 'both',
      }));
      const code = `const report=await browser.observePages(${JSON.stringify(items)}); return await browser.finish({result:report})`;
      const f = await fixture([open], {
        scripted: true,
        sharedPage: true,
        realCodes: [code],
        observationChange: mode === 'failed-raw' ? 'unchanged' : mode,
        failImageAt: mode === 'failed-raw' ? 2 : undefined,
      });
      try {
        const rows = await f.store.listExecutions('session');
        const batch = rows.find((r) => r.definitionId === 'browser.execute')!;
        const result = batch.result as unknown as ToolResult;
        expect(result.artifactRefs?.length).toBe(mode === 'unchanged' ? 3 : 1);
        const reply = JSON.parse(result.content);
        if (mode === 'failed-raw') {
          expect(batch.status).toBe('failed');
          expect(reply.replayAllowed).toBe(false);
          expect(reply.observations).toMatchObject({
            items: [{ index: 1, status: 'completed' }],
            interrupted_at: 2,
            not_run: [3],
          });
          expect(result.modelImages).toBeUndefined();
        } else {
          expect(batch.status).toBe('succeeded');
          expect(result.modelImages).toEqual(result.artifactRefs);
          expect(reply.value.items.map((i: { status: string }) => i.status)).toEqual(
            mode === 'unchanged'
              ? ['completed', 'completed', 'completed']
              : ['completed', mode === 'before_navigation' ? 'not_run' : 'stopped', 'not_run'],
          );
          expect(reply.value.items[0].imageRef).toBe(result.modelImages![0]!.id);
          expect(reply.value.items[0].finalUrl).toBe(address);
          expect(reply.value.status).toBe(mode === 'unchanged' ? 'completed' : 'stopped');
          if (mode !== 'unchanged')
            expect(reply.value.items[1].reason).toBe('observation_page_changed');
        }
        expect(f.native.some((a) => obj(a).url === items[2]!.url)).toBe(mode === 'unchanged');
      } finally {
        await f.close();
      }
    },
    15000,
  );
}

for (const mode of ['missing', 'after-input', 'unknown'] as const) {
  realTest(
    `script errors distinguish confirmed input from validation and lost receipts: ${mode}`,
    async () => {
      const target = mode === 'missing' ? 'Missing' : 'Name';
      const code =
        start +
        `try{await tab.getByRole("textbox",{name:"${target}"}).fill("draft");
      await tab.getByRole("button",{name:"Absent"}).click();}
      catch{await tab.getByRole("textbox",{name:"Name"}).fill("repeat");}`;
      const f = await fixture([open], {
        scripted: true,
        sharedPage: true,
        realCodes: [code],
        unknownFill: mode === 'unknown',
      });
      try {
        const rows = await f.store.listExecutions('session');
        const batch = rows.find((r) => r.definitionId === 'browser.execute')!;
        const result = batch.result as unknown as ToolResult;
        const data = JSON.parse(result.content);
        expect(data.replayAllowed).toBe(false);
        expect(data.actionExecuted).toBe(mode === 'unknown' ? 'unknown' : mode === 'after-input');
        expect(data.recoverable).toBe(mode !== 'unknown');
        expect(f.native.filter((c) => obj(c).action === 'fill').map((c) => obj(c).value)).toEqual(
          mode === 'missing' ? [] : ['draft'],
        );
        if (mode !== 'unknown') {
          expect(data.error).toBe('browser_locator_not_found');
          expect(data.recovery).toContain('tab.snapshot()');
          const sent = f.model.requests[1]?.messages.find((m) => m.toolCallId === batch.callId);
          expect(JSON.stringify(sent?.content)).toContain('replayAllowed');
        }
      } finally {
        await f.close();
      }
    },
    15000,
  );
}
for (const [operation, error, guidance] of [
  ['browser.tabs.select("expired")', 'browser_tab_stale', 'waiting_for_user'],
  ['tab.scroll({x:0,y:900})', 'browser_scroll_arguments', 'tab.snapshot()'],
  ['tab.waitForText("ready",300001)', 'browser_wait_timeout_invalid', '300000'],
  ['tab.getByRole("link",{name:/Next/i}).click()', 'browser_locator_name_invalid', 'tab.navigate'],
] as const) {
  realTest(
    `invalid script arguments tell the model how to continue on this page: ${error}`,
    async () => {
      const f = await fixture([open], {
        scripted: true,
        sharedPage: true,
        realCodes: [
          start +
            `await ${operation}; await tab.getByRole("textbox",{name:"Name"}).fill("unexpected");`,
        ],
      });
      try {
        const rows = await f.store.listExecutions('session');
        const batch = rows.find((r) => r.definitionId === 'browser.execute')!;
        const data = JSON.parse((batch.result as unknown as ToolResult).content);
        expect(data).toMatchObject({
          error,
          actionExecuted: false,
          recoverable: true,
          replayAllowed: false,
        });
        expect(data.recovery).toContain(guidance);
        expect(
          f.native.some((c) => ['click', 'fill', 'wait', 'scroll'].includes(String(obj(c).action))),
        ).toBe(false);
      } finally {
        await f.close();
      }
    },
    15000,
  );
}
for (const unconfirmed of [false, true]) {
  realTest(
    `a plain script return hands a verified blocker to the user, cleanup uncertain = ${unconfirmed}`,
    async () => {
      const code = `const tab=await browser.open('https://example.test/sign-in');
        const check=await tab.snapshot(); return {prompt:check.userAction, phase:'finish'};`;
      const f = await fixture([open], {
        scripted: true,
        sharedPage: true,
        realCodes: [code],
        unconfirmedTransportClose: unconfirmed,
      });
      try {
        const rows = await f.store.listExecutions('session');
        const batch = rows.find((r) => r.definitionId === 'browser.execute')!;
        const result = batch.result as unknown as ToolResult;
        const task = obj(obj(result.details!).browserTask!);
        const closes = rows.filter((r) => r.definitionId === 'browser.close');
        expect(closes).toHaveLength(1);
        expect(f.native.some((c) => ['fill', 'click'].includes(String(obj(c).action)))).toBe(false);
        if (unconfirmed) {
          expect(batch.status).toBe('outcome_unknown');
          expect(task.phase).toBe('active');
          expect(result.content).not.toContain('"released":true');
        } else {
          expect(closes[0]!.status).toBe('succeeded');
          expect(batch.status).toBe('succeeded');
          expect(task.phase).toBe('handoff');
          expect(JSON.parse(result.content)).toEqual({
            released: true,
            state: 'waiting_for_user',
            value: { prompt: 'verification', phase: 'finish' },
          });
        }
      } finally {
        await f.close();
      }
    },
    15000,
  );
}
realTest(
  'a pending check leaves other listed originals readable across calls before handing off',
  async () => {
    const realCodes = [
      start +
        `const auth=await browser.tabs.new("https://example.test/sign-in"); return await browser.handoff({tabId:auth.id,result:(await auth.snapshot()).userAction});`,
      `const tabs=await browser.tabs.list(); const auth=await browser.tabs.resume(tabs.find(t=>t.url.endsWith('/sign-in')).id);
    const view=await auth.snapshot(); ({blocked:view.userAction});`,
      `const tabs=await browser.tabs.list(); const draft=await browser.tabs.select(tabs.find(t=>t.url==='${address}').id);
    const view=await draft.snapshot(); ({draft:view.url});`,
    ];
    const f = await fixture(
      realCodes.map(() => open),
      { scripted: true, sharedPage: true, multipleSharedPages: true, realCodes, followupFrom: 1 },
    );
    try {
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
      const rows = await f.store.listExecutions('session');
      const batches = rows
        .filter((row) => row.definitionId === 'browser.execute')
        .sort((a, b) => String(a.callId).localeCompare(String(b.callId)));
      expect(batches.map((b) => b.status)).toEqual(['succeeded', 'succeeded', 'succeeded']);
      const results = batches.map((b) => b.result as unknown as ToolResult);
      const tasks = results.map((r) => obj(obj(r.details!).browserTask!));
      expect(tasks.map((t) => t.phase)).toEqual(['handoff', 'active', 'handoff']);
      const challenge = (tasks[0]!.pages as string[]).find((p) => p !== f.mainIdentity.incarnation);
      expect(challenge).toBeDefined();
      expect(tasks[0]!.handoffPage).toBe(challenge);
      expect(tasks[1]!.handoffPage).toBeUndefined();
      expect(tasks[2]!.handoffPage).toBe(challenge);
      expect(results[2]!.content).not.toContain(challenge!);
      const sessions = rows.filter((row) => row.definitionId === 'browser.session');
      expect(sessions.length).toBeGreaterThan(1);
      for (const session of sessions) {
        expect(session.status).toBe('cancelled');
        expect((session.result as unknown as ToolResult).content).toContain(
          'released control of one tab',
        );
      }
      const delivered = f.model.requests
        .flatMap((request) => request.messages)
        .filter((message) => message.content.includes('released control of one tab'));
      expect(delivered.length).toBeGreaterThan(0);
      expect(
        delivered.every(
          (message) => message.role === 'user' && message.content.includes('not a user stop'),
        ),
      ).toBe(true);
      expect(tasks[0]!.id).not.toBe(tasks[1]!.id);
      expect(tasks[1]!.id).toBe(tasks[2]!.id);
      expect(JSON.parse(results[1]!.content)).toMatchObject({
        released: false,
        state: 'user_action_required',
        value: { blocked: 'verification' },
      });
      expect(JSON.parse(results[2]!.content)).toEqual({
        released: true,
        state: 'waiting_for_user',
        guidance: expect.stringContaining('Verify its live destination and userAction'),
        value: { draft: address },
      });
      expect(f.native.filter((c) => obj(c).action === 'navigate')).toHaveLength(2);
      expect(f.native.some((c) => ['click', 'fill'].includes(String(obj(c).action)))).toBe(false);
    } finally {
      await f.close();
    }
  },
  20000,
);

// Use the real worker and sealed fixed-model decisions. An alias issued after
// release is valid metadata, never an implicit user request to take control.
const hold = `${start}return await browser.handoff({result:"waiting"})`;
const takeBack = `const pages=await browser.tabs.list();
  const candidate=pages.find(t=>t.url===${JSON.stringify(address)});
  const retained=await browser.tabs.select(candidate.id);
  return await browser.finish({result:(await retained.snapshot()).url});`;
for (const [label, next, allowed] of [
  ['no message', '', false],
  ['independent work', '继续整理文档，浏览器先放着。', false],
  ['negated request', '不要继续操作浏览器。', false],
  ['documentation about browser tasks', '继续浏览器任务的文档编写', false],
  ['continuation after verification', '我已完成验证了，请继续。', true],
  ['explicit continuation', '已完成，请继续。', true],
] as const) {
  realTest(
    `a released original needs a new explicit user request: ${label}`,
    async () => {
      const f = await fixture([open, open], {
        scripted: true,
        sharedPage: true,
        realCodes: [
          hold,
          allowed || !next ? takeBack.replace('tabs.select', 'tabs.resume') : takeBack,
        ],
        ...(next ? { followupFrom: 1 } : {}),
      });
      try {
        if (next) {
          await f.startNewRun('next-work', next);
          await f.runtime.waitForCommand('next-work', { timeoutMs: 10000 });
        }
        const rows = await f.store.listExecutions('session');
        const calls = rows
          .filter((r) => r.definitionId === 'browser.execute')
          .sort((a, b) => String(a.callId).localeCompare(String(b.callId)));
        expect(calls).toHaveLength(2);
        const result = calls[1]!.result as unknown as ToolResult;
        expect(JSON.parse(result.content)).toMatchObject(
          allowed
            ? { released: true, value: address }
            : {
                error: 'browser_waiting_for_user',
                state: 'waiting_for_user',
                actionExecuted: false,
                recoverable: false,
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
}
realTest(
  'a held original does not block an independent page or permit reopening its address',
  async () => {
    const independent = `const pages=await browser.tabs.list();
    if(pages[0].canReattach || !pages[0].waitingForUser) throw Error('missing hold');
    const t=await browser.open('https://example.test/two');
    return await browser.finish({result:(await t.snapshot()).url});`;
    const f = await fixture([open, open, open], {
      scripted: true,
      sharedPage: true,
      multipleSharedPages: true,
      realCodes: [hold, independent, start],
    });
    try {
      const rows = await f.store.listExecutions('session');
      const calls = rows
        .filter((r) => r.definitionId === 'browser.execute')
        .sort((a, b) => String(a.callId).localeCompare(String(b.callId)));
      expect(calls.map((r) => r.status)).toEqual(['succeeded', 'succeeded', 'failed']);
      expect(JSON.parse((calls[2]!.result as unknown as ToolResult).content).error).toBe(
        'browser_waiting_for_user',
      );
      expect(f.native.filter((c) => obj(c).action === 'navigate').map((c) => obj(c).url)).toEqual([
        address,
        'https://example.test/two',
      ]);
      expect(rows.filter((r) => r.definitionId === 'browser.session')).toHaveLength(2);
    } finally {
      await f.close();
    }
  },
  20000,
);
for (const method of ['handoff', 'finish'] as const) {
  realTest(
    `a later evaluation error cannot revoke a confirmed ${method}`,
    async () => {
      const code =
        start +
        `await tab.getByRole('textbox',{name:'Name'}).fill('one');
      await browser.${method}({result:'done'}); throw Error('formatting failed')`;
      const f = await fixture([open], { scripted: true, sharedPage: true, realCodes: [code] });
      try {
        const rows = await f.store.listExecutions('session');
        const result = rows.find((r) => r.definitionId === 'browser.execute')!
          .result as unknown as ToolResult;
        expect(result.outcome).toBe('failed');
        expect(result.details).toMatchObject({
          releaseConfirmed: true,
          browserTask: { phase: method },
        });
        const reply = JSON.parse(result.content);
        expect(reply).toMatchObject({
          error: 'browser_script_evaluation',
          released: true,
          recoverable: false,
          replayAllowed: false,
          actionExecuted: true,
          confirmedInputs: ['fill'],
        });
        expect(reply.state).toBe(method === 'handoff' ? 'waiting_for_user' : undefined);
        expect(
          rows.filter((r) => r.definitionId === 'browser.close' && r.status === 'succeeded'),
        ).toHaveLength(1);
        expect(f.native.filter((c) => obj(c).action === 'fill')).toHaveLength(1);
      } finally {
        await f.close();
      }
    },
    15000,
  );
}
realTest(
  'large plain and explicit UTF-8 results succeed and larger results retain immutable pages without replay',
  async () => {
    const realCodes = [
      "return 'a'.repeat(16382)",
      "return 'a'.repeat(16383)",
      "return '界'.repeat(6000)",
      `${start}return await browser.finish({result:'界'.repeat(150000)})`,
    ];
    const f = await fixture(
      realCodes.map(() => open),
      { scripted: true, sharedPage: true, realCodes },
    );
    try {
      const rows = (await f.store.listExecutions('session'))
        .filter((r) => r.definitionId === 'browser.execute')
        .sort((a, b) => String(a.callId).localeCompare(String(b.callId)));
      expect(rows.map((r) => r.status)).toEqual([
        'succeeded',
        'succeeded',
        'succeeded',
        'succeeded',
      ]);
      const result = rows.at(-1)!.result as unknown as ToolResult;
      const reply = JSON.parse(result.content);
      expect(reply).toMatchObject({
        released: true,
        body: { complete: true, offset: 0, format: 'json' },
      });
      expect(reply.body.nextOffset).toBeGreaterThan(0);
      expect(result.artifactRefs).toHaveLength(1);
      expect(Number(result.artifactRefs![0]!.size)).toBeGreaterThan(450000);
      expect(f.native.filter((c) => obj(c).action === 'navigate')).toHaveLength(1);
    } finally {
      await f.close();
    }
  },
  30000,
);

realTest(
  'handoff protects all bound originals even if the final page is an independent draft',
  async () => {
    const codes = [
      start +
        `const auth=await browser.tabs.new("https://example.test/sign-in");
      await auth.snapshot();await browser.tabs.select(tab.id);
      return await browser.handoff({result:'hold'})`,
      `const all=await browser.tabs.list();return all.map(t=>({waiting:t.waitingForUser,url:t.url,previous:t.lastUserAction??null}))`,
      `const all=await browser.tabs.list(); const auth=all.find(t=>t.lastUserAction);
      await browser.tabs.select(auth.id);return 'must not be reached'`,
      `const all=await browser.tabs.list();const other=all.find(t=>!t.lastUserAction);
      await browser.tabs.select(other.id);return 'must not be reached'`,
      `const all=await browser.tabs.list();const auth=all.filter(t=>t.lastUserAction && t.waitingForUser && t.resumeAvailable);
      if(auth.length!==1)throw Error('missing tagged original');
      const t=await browser.tabs.resume(auth[0].id);
      return await browser.handoff({result:(await t.snapshot()).url})`,
    ];
    const f = await fixture(
      codes.map(() => open),
      {
        scripted: true,
        sharedPage: true,
        multipleSharedPages: true,
        realCodes: codes,
        followupFrom: 4,
      },
    );
    try {
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 10000 });
      const rows = await f.store.listExecutions('session');
      const calls = rows
        .filter((row) => row.definitionId === 'browser.execute')
        .sort((a, b) => String(a.callId).localeCompare(String(b.callId)));
      const replies = calls.map((row) => JSON.parse((row.result as unknown as ToolResult).content));
      expect(replies[1].value).toEqual(
        expect.arrayContaining([
          { waiting: true, url: address, previous: null },
          { waiting: true, url: 'https://example.test/sign-in', previous: 'verification' },
        ]),
      );
      expect(replies.slice(2, 4).map((r) => r.error)).toEqual([
        'browser_waiting_for_user',
        'browser_waiting_for_user',
      ]);
      expect(replies[4]).toMatchObject({
        value: 'https://example.test/sign-in',
        released: true,
        state: 'waiting_for_user',
      });
      expect(rows.filter((r) => r.definitionId === 'browser.session')).toHaveLength(4);
      expect(f.native.filter((c) => obj(c).action === 'navigate')).toHaveLength(2);
    } finally {
      await f.close();
    }
  },
  20000,
);

realTest(
  'deadline stops the script before later input and returns a recoverable pending result',
  async () => {
    const f = await fixture([open], {
      scripted: true,
      sharedPage: true,
      expireWait: true,
      realCodes: [
        `const tab=await browser.open('https://example.test/'); await tab.waitForText('ready'); await tab.press('Enter'); return await browser.finish({result:'wrong'})`,
      ],
    });
    try {
      const rows = await f.store.listExecutions('session');
      const batch = rows.find((r) => r.definitionId === 'browser.execute')!;
      const result = batch.result as unknown as ToolResult;
      expect(result.outcome).toBe('succeeded');
      expect(JSON.parse(result.content)).toMatchObject({
        state: 'pending',
        matched: false,
        released: false,
        replayAllowed: false,
      });
      expect(f.native.some((e) => obj(e).action === 'press')).toBe(false);
      expect(f.native.find((e) => obj(e).action === 'wait')).toMatchObject({ timeout: 180000 });
    } finally {
      await f.close();
    }
  },
  15000,
);

realTest(
  'large immutable browser body is read page by page in Runtime without reacquiring a page or evaluating code',
  async () => {
    const expected = '🪁界'.repeat(150000);
    const original = `return '🪁界'.repeat(150000)`;
    const full = JSON.stringify({ value: expected, output: '' });
    // Page boundaries preserve Unicode; determine the number of calls from exact body length.
    let remaining = full;
    let count = 0;
    while (remaining.length > 64 * 1024) {
      let end = 64 * 1024;
      if (/[\uD800-\uDBFF]/u.test(remaining[end - 1]!)) end--;
      remaining = remaining.slice(end);
      count++;
    }
    const realCodes = [
      original,
      ...Array(count).fill('throw Error("must not evaluate page read")'),
    ];
    const f = await fixture(
      realCodes.map(() => open),
      { scripted: true, sharedPage: true, realCodes, readResultPages: true },
    );
    try {
      const rows = (await f.store.listExecutions('session'))
        .filter((r) => r.definitionId === 'browser.execute')
        .sort(
          (a, b) =>
            Number(String(a.callId).split('-').at(-1)) - Number(String(b.callId).split('-').at(-1)),
        );
      expect(rows).toHaveLength(count + 1);
      expect(rows.every((r) => r.status === 'succeeded')).toBeTrue();
      const pages = rows.map((r) => JSON.parse((r.result as unknown as ToolResult).content).body);
      expect(pages.map((p) => p.text).join('')).toBe(full);
      expect(pages.at(-1).nextOffset).toBeNull();
      expect(f.executorCalls).toEqual([original]);
      expect(f.native).toEqual([]);
    } finally {
      await f.close();
    }
  },
  30000,
);

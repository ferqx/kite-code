import { expect, test } from 'bun:test';
import type { Json, ToolResult } from '../../../src/extensions';
import { registerExecutorTests } from './execute.executor.cases';
import { fill, fixture, largeSnapshot, obj, open, realOpen, realTest } from './execute.fixture';
import { registerRuntimeTests } from './execute.runtime.cases';

registerRuntimeTests();
registerExecutorTests();

realTest(
  'three real Runs retain A and B and select the original A by canonical URL with fresh refs',
  async () => {
    const finalContent = 'The requested page result is verified and this task is finished.';
    const codes = [
      'var page = await browser.open("https://EXAMPLE.test:443/a"); var seen = await page.snapshot(); await page.fill(seen.elements[0].ref, "retained-A"); var seen = await page.snapshot(); ({page:page.id, ref:seen.elements[0].ref, text:seen.snapshot})',
      'var beforeB = await browser.pages(); var page = await browser.open("https://example.test/b"); var seen = await page.snapshot(); var activePages = await browser.pages(); var again = await browser.pages(); await browser.page(activePages[0].id).fill(seen.elements[0].ref, "retained-B"); var seen = await page.snapshot(); ({beforeB, activePages, again, page:page.id, ref:seen.elements[0].ref, text:seen.snapshot})',
      'var known = await browser.pages(); var again = await browser.pages(); var matches = known.filter(candidate => new URL(candidate.url).href === new URL("https://EXAMPLE.test:443/a").href); if(matches.length !== 1) throw Error("intended page is not unique"); var [candidate] = matches; var page = browser.page(candidate.id); ({known, again, page:page.id})',
      'var seen = await page.snapshot(); var activePages = await browser.pages(); var again = await browser.pages(); ({activePages, again, page:page.id, ref:seen.elements[0].ref, text:seen.snapshot})',
      'replaced with the original Run page id',
      'replaced with the original Run ref',
      'var seen = await page.snapshot(); await page.fill(seen.elements[0].ref, "finished-A"); var verified = await page.snapshot(); ({ref:verified.elements[0].ref, text:verified.snapshot})',
    ];
    const f = await fixture(
      codes.map(() => async () => null),
      {
        realCodes: codes,
        sharedPage: true,
        multipleSharedPages: true,
        runBreaks: [1, 2],
        processConcurrency: 2,
        finalContent,
      },
    );
    try {
      const first = (await f.store.listExecutions('session')).find(
        (row) => row.definitionId === 'browser.execute',
      )!;
      const old = obj(obj((first.result as unknown as ToolResult).details!).value!);
      expect(old.text).toContain('retained-A');
      const originalA = structuredClone(f.retainedMainPages[0]!);
      f.mainPage.value = 'human-edited-A';
      await f.startNewRun('second-work');
      await f.runtime.waitForCommand('second-work', { timeoutMs: 6000 });
      expect(f.retainedMainPages).toHaveLength(2);
      expect(f.mainPage).toMatchObject({
        id: originalA.page.id,
        url: 'https://example.test/a',
        value: 'human-edited-A',
        clicks: 0,
      });
      expect(f.retainedMainPages[1]!.page).toMatchObject({
        url: 'https://example.test/b',
        value: 'retained-B',
        clicks: 0,
      });
      f.setCode(4, `await browser.page(${JSON.stringify(old.page)}).snapshot()`);
      f.setCode(5, `await page.fill(${JSON.stringify(old.ref)}, "forbidden-old-ref")`);
      await f.startNewRun('third-work');
      await f.runtime.waitForCommand('third-work', { timeoutMs: 6000 });
      const rows = await f.store.listExecutions('session');
      const batches = rows.filter((row) => row.definitionId === 'browser.execute');
      expect(batches.map((row) => row.status)).toEqual([
        'succeeded',
        'succeeded',
        'succeeded',
        'succeeded',
        'failed',
        'failed',
        'succeeded',
      ]);
      const onB = obj(obj((batches[1]!.result as unknown as ToolResult).details!).value!);
      const activeB = onB.activePages as Json[];
      expect(activeB).toHaveLength(2);
      expect(onB.again).toEqual(activeB);
      expect(activeB[0]).toEqual({
        state: 'active',
        id: onB.page!,
        url: 'https://example.test/b',
        title: 'Local form',
      });
      expect(activeB[1]).toMatchObject({
        url: 'https://example.test/a',
        state: 'released',
        bindingRequired: true,
        lastKnown: true,
      });
      expect(new Set(activeB.map((page) => obj(page).id)).size).toBe(2);
      const listed = obj(obj((batches[2]!.result as unknown as ToolResult).details!).value!);
      const known = listed.known as Json[];
      expect(known).toHaveLength(2);
      expect(known.map((page) => obj(page).url)).toEqual([
        'https://example.test/a',
        'https://example.test/b',
      ]);
      expect(listed.again).toEqual(known);
      expect(listed.page).toBe(obj(known[0]!).id);
      expect(new Set(known.map((page) => obj(page).id)).size).toBe(2);
      expect(known.every((page) => obj(page).bindingRequired === true)).toBe(true);
      expect(
        rows.filter((row) => row.kind === 'tool' && row.parentExecutionId === batches[2]!.id),
      ).toEqual([]);
      expect(f.realBoundaries[2]).toMatchObject({ state: 'closed', closes: 2 });
      const rebound = obj(obj((batches[3]!.result as unknown as ToolResult).details!).value!);
      const activeA = rebound.activePages as Json[];
      expect(activeA).toHaveLength(2);
      expect(rebound.again).toEqual(activeA);
      expect(activeA[0]).toEqual({
        state: 'active',
        id: rebound.page!,
        url: 'https://example.test/a',
        title: 'Local form',
      });
      expect(activeA[1]).toMatchObject({
        url: 'https://example.test/b',
        state: 'released',
        bindingRequired: true,
        lastKnown: true,
      });
      expect(rebound.page).toBe(listed.page);
      expect(rebound.page).not.toBe(old.page);
      expect(rebound.ref).not.toBe(old.ref);
      expect(rebound.text).toContain('human-edited-A');
      expect(rebound.text).toContain('Clicks: 0');
      for (const [index, code] of [
        [4, 'browser_tab_stale'],
        [5, 'browser_stale_element'],
      ] as const) {
        expect(obj((batches[index]!.result as unknown as ToolResult).details!).code).toBe(code);
        expect(rows.filter((row) => row.parentExecutionId === batches[index]!.id)).toEqual([]);
      }
      expect(f.controller.releasedPage!('session', 'https://EXAMPLE.test:443/a')).toMatchObject({
        identity: originalA.identity,
      });
      expect(f.retainedMainPages[0]!.identity).toEqual(originalA.identity);
      expect(f.mainPage.value).toBe('finished-A');
      expect(f.retainedMainPages[1]!.page.value).toBe('retained-B');
      expect(f.native.filter((command) => obj(command).action === 'navigate')).toEqual([
        { action: 'navigate', url: 'https://example.test/a', waitUntil: 'domcontentloaded' },
        { action: 'navigate', url: 'https://example.test/b', waitUntil: 'domcontentloaded' },
      ]);
      expect(f.native.filter((command) => obj(command).action === 'fill')).toEqual([
        { action: 'fill', selector: '@e1', value: 'retained-A' },
        { action: 'fill', selector: '@e1', value: 'retained-B' },
        { action: 'fill', selector: '@e1', value: 'finished-A' },
      ]);
      expect(f.native.filter((command) => obj(command).action === 'click')).toEqual([]);
      for (const { identity } of f.retainedMainPages) {
        expect(JSON.stringify(f.model.requests)).not.toContain(identity.pageId);
        expect(JSON.stringify(f.model.requests)).not.toContain(identity.incarnation);
      }
      expect(rows.filter((row) => row.definitionId === 'browser.session')).toHaveLength(3);
      expect(f.owners).toBe(3);
      expect(f.checker.requests).toEqual([]);
      expect(
        (
          await f.runtime.listInteractions({
            expectedStoreId: (await f.store.getMetadata()).storeId,
            sessionId: 'session',
          })
        ).interactions,
      ).toEqual([]);
      expect(new Set(batches.map((row) => row.runId)).size).toBe(3);
      for (const runId of new Set(batches.map((row) => row.runId)))
        expect(await f.store.getRun(runId!)).toMatchObject({
          status: 'completed',
          isActive: false,
        });
      const messages = await f.store.listMessages('session');
      expect(messages.filter((message) => message.role === 'user')).toHaveLength(3);
      expect(
        messages.filter(
          (message) => message.role === 'assistant' && message.content === finalContent,
        ),
      ).toHaveLength(3);
      expect(f.model.requests.at(-1)!.messages.at(-1)!.content).toContain('finished-A');
    } finally {
      await f.close();
    }
  },
  20000,
);

realTest(
  'a released A candidate stays passive while B is active and cannot replace its binding',
  async () => {
    const codes = [
      'var page = await browser.open("https://example.test/a"); await page.snapshot()',
      'var page = await browser.open("https://example.test/b"); var seen = await page.snapshot(); var known = await browser.pages(); ({known, page:page.id, ref:seen.elements[0].ref})',
      'var candidate = known.find(candidate => candidate.bindingRequired); await browser.page(candidate.id).fill(seen.elements[0].ref, "wrong")',
      'await page.fill(seen.elements[0].ref, "still-B"); var verified = await page.snapshot(); ({known:await browser.pages(), text:verified.snapshot})',
    ];
    const f = await fixture(
      codes.map(() => async () => null),
      {
        realCodes: codes,
        sharedPage: true,
        multipleSharedPages: true,
        followupFrom: 1,
        processConcurrency: 2,
      },
    );
    try {
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
      const rows = await f.store.listExecutions('session');
      const batches = rows.filter((row) => row.definitionId === 'browser.execute');
      expect(batches.map((row) => row.status)).toEqual([
        'succeeded',
        'succeeded',
        'failed',
        'succeeded',
      ]);
      expect(obj((batches[2]!.result as unknown as ToolResult).details!).code).toBe(
        'browser_tab_stale',
      );
      expect(rows.filter((row) => row.parentExecutionId === batches[2]!.id)).toEqual([]);
      expect(rows.filter((row) => row.definitionId === 'browser.open')).toHaveLength(2);
      expect(f.owners).toBe(2);
      expect(f.states).toHaveLength(2);
      const onB = obj(obj((batches[1]!.result as unknown as ToolResult).details!).value!);
      const verified = obj(obj((batches[3]!.result as unknown as ToolResult).details!).value!);
      expect(verified.known).toEqual(onB.known);
      expect(verified.text).toContain('still-B');
      expect(f.retainedMainPages).toHaveLength(2);
      expect(f.retainedMainPages[0]!.page.value).toBe('');
      expect(f.retainedMainPages[1]!.page.value).toBe('still-B');
      expect(f.native.filter((command) => obj(command).action === 'navigate')).toEqual([
        { action: 'navigate', url: 'https://example.test/a', waitUntil: 'domcontentloaded' },
        { action: 'navigate', url: 'https://example.test/b', waitUntil: 'domcontentloaded' },
      ]);
      expect(f.native.filter((command) => obj(command).action === 'fill')).toEqual([
        { action: 'fill', selector: '@e1', value: 'still-B' },
      ]);
    } finally {
      await f.close();
    }
  },
  15000,
);

realTest(
  'an active handle and eight released candidates share the UTF8 observation and done-frame budget',
  async () => {
    const codes = [
      realOpen,
      'var page = await browser.open("https://example.test/b"); await page.snapshot(); await browser.pages()',
    ];
    const f = await fixture(
      codes.map(() => async () => null),
      {
        realCodes: codes,
        followupFrom: 1,
        sharedPage: true,
        multipleSharedPages: true,
        largeSnapshot: true,
        duplicateReleasedCandidate: 8,
        processConcurrency: 2,
      },
    );
    try {
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
      const batches = (await f.store.listExecutions('session')).filter(
        (row) => row.definitionId === 'browser.execute',
      );
      expect(batches.map((row) => row.status)).toEqual(['succeeded', 'succeeded']);
      const message = f.model.requests
        .flatMap((request) => request.messages)
        .filter((message) => message.toolCallId === batches[1]!.callId)
        .at(-1);
      const delivered = JSON.parse(message?.content as string);
      const result = batches[1]!.result as unknown as ToolResult;
      const listed = (delivered.value ??
        JSON.parse(new TextDecoder().decode(await f.readResultArtifact(result.artifactRefs![0]!)))
          .value) as Json[];
      expect(listed).toHaveLength(9);
      expect(obj(listed[0]!).bindingRequired).toBeUndefined();
      expect(listed.slice(1).every((page) => obj(page).bindingRequired === true)).toBe(true);
      expect(new Set(listed.map((page) => obj(page).id)).size).toBe(9);
      expect(Buffer.byteLength(JSON.stringify(listed))).toBeLessThanOrEqual(4 * 1024 * 1024);
      expect(f.owners).toBe(2);
      expect(f.native.filter((command) => obj(command).action === 'navigate')).toHaveLength(2);
      expect(f.native.filter((command) => obj(command).action === 'fill')).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  15000,
);

realTest(
  'legacy single releasedPage controllers still list and bind one candidate',
  async () => {
    const codes = [
      realOpen,
      'var known = await browser.pages(); var [candidate] = known; var page = browser.page(candidate.id); var seen = await page.snapshot(); ({known, text:seen.snapshot})',
    ];
    const f = await fixture(
      codes.map(() => async () => null),
      {
        realCodes: codes,
        sharedPage: true,
        legacyReleasedPage: true,
        followupFrom: 1,
        processConcurrency: 2,
      },
    );
    try {
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
      const batches = (await f.store.listExecutions('session')).filter(
        (row) => row.definitionId === 'browser.execute',
      );
      expect(batches.map((row) => row.status)).toEqual(['succeeded', 'succeeded']);
      const value = obj(obj((batches[1]!.result as unknown as ToolResult).details!).value!);
      expect(value.known).toHaveLength(1);
      expect(value.text).toContain('Clicks: 0');
      expect(f.owners).toBe(2);
      expect(f.native.filter((command) => obj(command).action === 'navigate')).toHaveLength(1);
    } finally {
      await f.close();
    }
  },
  15000,
);

realTest(
  `same-URL released candidates reject URL-only opening before dispatch`,
  async () => {
    const codes = [
      realOpen,
      'var known = await browser.pages(); ({known, again:await browser.pages()})',
      'try { await browser.open("https://EXAMPLE.test:443/"); } catch {} try { await browser.open("https://example.test/alternative"); } catch {}',
    ];
    const f = await fixture(
      codes.map(() => async () => null),
      {
        realCodes: codes,
        sharedPage: true,
        duplicateReleasedCandidate: true,
        followupFrom: 1,
        processConcurrency: 2,
        finalContent: 'The intended page is ambiguous, so this task is finished.',
      },
    );
    try {
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
      const rows = await f.store.listExecutions('session');
      const batches = rows.filter((row) => row.definitionId === 'browser.execute');
      expect(batches.map((row) => row.status)).toEqual(['succeeded', 'succeeded', 'failed']);
      const value = obj(obj((batches[1]!.result as unknown as ToolResult).details!).value!);
      const known = value.known as Json[];
      expect(known).toHaveLength(2);
      expect(value.again).toEqual(known);
      expect(new Set(known.map((page) => obj(page).id)).size).toBe(2);
      expect(new Set(known.map((page) => obj(page).url))).toEqual(
        new Set(['https://example.test/']),
      );
      expect((batches[2]!.result as unknown as ToolResult).content).toContain(
        'Multiple existing pages match this address',
      );
      expect(obj((batches[2]!.result as unknown as ToolResult).details!).code).toBe(
        'browser_page_existing_ambiguous',
      );
      expect(rows.filter((row) => row.parentExecutionId === batches[2]!.id)).toEqual([]);
      expect(rows.filter((row) => row.definitionId === 'browser.open')).toHaveLength(1);
      expect(rows.filter((row) => row.definitionId === 'browser.session')).toHaveLength(1);
      expect(f.owners).toBe(1);
      expect(f.native.filter((command) => obj(command).action === 'navigate')).toHaveLength(1);
      expect(f.native.filter((command) => obj(command).action === 'fill')).toEqual([]);
      expect(JSON.stringify(f.model.requests)).not.toContain('duplicate-main-page');
      expect(JSON.stringify(f.model.requests)).not.toContain('duplicate-inc');
      expect(f.checker.requests).toEqual([]);
      expect(await f.store.getRun(batches[2]!.runId!)).toMatchObject({
        status: 'completed',
        isActive: false,
      });
    } finally {
      await f.close();
    }
  },
  15000,
);

realTest(
  'standalone closed browser pages expose no retained-page descriptor in a new Run',
  async () => {
    const codes = [realOpen, 'await browser.pages()'];
    const f = await fixture(
      codes.map(() => async () => null),
      { realCodes: codes, followupFrom: 1, processConcurrency: 2 },
    );
    try {
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
      const batches = (await f.store.listExecutions('session')).filter(
        (row) => row.definitionId === 'browser.execute',
      );
      expect(batches.map((row) => row.status)).toEqual(['succeeded', 'succeeded']);
      expect(obj((batches[1]!.result as unknown as ToolResult).details!).value).toEqual([]);
      expect(f.controller.releasedPage!('session')).toBeNull();
      expect(f.owners).toBe(1);
      expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(1);
    } finally {
      await f.close();
    }
  },
  15000,
);

for (const count of [1, 8])
  realTest(
    `${count} released shared binding candidates stay bounded and perform no binding while listed`,
    async () => {
      const codes = [realOpen, 'await browser.pages()'];
      const f = await fixture(
        codes.map(() => async () => null),
        {
          realCodes: codes,
          followupFrom: 1,
          sharedPage: true,
          largeSnapshot: true,
          duplicateReleasedCandidate: count > 1 ? count : false,
          processConcurrency: 2,
        },
      );
      try {
        await f.startNewRun();
        await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
        const batches = (await f.store.listExecutions('session')).filter(
          (row) => row.definitionId === 'browser.execute',
        );
        expect(batches.map((row) => row.status)).toEqual(['succeeded', 'succeeded']);
        const message = f.model.requests
          .flatMap((request) => request.messages)
          .filter((message) => message.toolCallId === batches[1]!.callId)
          .at(-1);
        const delivered = JSON.parse(message?.content as string);
        const result = batches[1]!.result as unknown as ToolResult;
        const listed = (delivered.value ??
          JSON.parse(new TextDecoder().decode(await f.readResultArtifact(result.artifactRefs![0]!)))
            .value) as Json[];
        expect(listed).toHaveLength(count);
        for (const page of listed) {
          expect(obj(page).bindingRequired).toBe(true);
          expect(String(obj(page).url).length).toBeLessThanOrEqual(
            new URL(largeSnapshot.url).href.length,
          );
          expect(String(obj(page).title).length).toBeLessThanOrEqual(256);
          expect(String(obj(page).id)).toMatch(/^t[0-9a-f]+-\d+$/);
        }
        expect(Buffer.byteLength(JSON.stringify(listed))).toBeLessThanOrEqual(4 * 1024 * 1024);
        expect(f.owners).toBe(1);
      } finally {
        await f.close();
      }
    },
    15000,
  );

realTest(
  'a pending retained-page candidate rejects input before binding and then snapshots the existing page',
  async () => {
    const codes = [
      realOpen,
      'var page = browser.page((await browser.pages())[0].id); page.id',
      'try { await page.fill("missing-ref", "forbidden"); } catch {} try { await page.click("missing-ref"); } catch {}',
      'var observed = await page.snapshot(); ({page: page.id, ref: observed.elements[0].ref})',
    ];
    const f = await fixture(
      codes.map(() => async () => null),
      { realCodes: codes, followupFrom: 1, sharedPage: true, processConcurrency: 2 },
    );
    try {
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
      const rows = await f.store.listExecutions('session');
      const batches = rows.filter((row) => row.definitionId === 'browser.execute');
      expect(batches.map((row) => row.status)).toEqual([
        'succeeded',
        'succeeded',
        'failed',
        'succeeded',
      ]);
      expect(obj((batches[2]!.result as unknown as ToolResult).details!).code).toBe(
        'browser_page_selection_required',
      );
      expect(rows.filter((row) => row.parentExecutionId === batches[2]!.id)).toEqual([]);
      expect(f.realBoundaries[1]).toMatchObject({ state: 'closed', closes: 1 });
      expect(f.realBoundaries[2]).toMatchObject({ state: 'closed', closes: 1 });
      expect(f.realBoundaries[2]!.jobs).toHaveLength(1);
      expect(
        rows
          .filter((row) => row.kind === 'tool' && row.parentExecutionId === batches[3]!.id)
          .map((row) => row.definitionId),
      ).toEqual(['browser.open', 'browser.snapshot']);
      expect(f.owners).toBe(2);
      expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(1);
      expect(
        f.native.filter((value) => ['fill', 'click'].includes(String(obj(value).action))),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  15000,
);

realTest(
  'a new Run observes the exact released redirected page without replaying an unknown initial navigation',
  async () => {
    const codes = [
      'var page = await browser.open("https://example.test/requested");',
      'var known = await browser.pages(); var recovery = known.filter(p => p.observationRequired); if(recovery.length !== 1) throw Error("No unique original page"); ({known, candidate:recovery[0].id});',
      'await browser.open("https://example.test/requested");',
      'var page = browser.page(recovery[0].id); var seen = await page.snapshot(); await page.fill(seen.elements[0].ref, "new-task-input"); var verified = await page.snapshot(); ({text:verified.snapshot, page:page.id});',
      'await browser.finish({result:true});',
    ];
    const f = await fixture(
      codes.map(() => async () => null),
      {
        realCodes: codes,
        sharedPage: true,
        recoverInitialNavigation: true,
        followupFrom: 1,
        processConcurrency: 2,
      },
    );
    try {
      const before = await f.store.listExecutions('session');
      const original = before.find((row) => row.definitionId === 'browser.session')!;
      const originalResult = structuredClone(original.result);
      expect(original.status).toBe('outcome_unknown');
      expect(f.controller.view('session')?.state).toBe('outcome_unknown');
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
      const rows = await f.store.listExecutions('session');
      const batches = rows.filter((row) => row.definitionId === 'browser.execute');
      expect(batches.map((row) => row.status)).toEqual([
        'outcome_unknown',
        'succeeded',
        'failed',
        'succeeded',
        'succeeded',
      ]);
      const candidates = obj(obj((batches[1]!.result as unknown as ToolResult).details!).value!);
      const listed = candidates.known as Json[];
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({
        url: 'https://example.test/redirected',
        observationRequired: true,
        lastKnown: true,
        bindingRequired: true,
      });
      expect(JSON.stringify(listed)).not.toContain(f.mainIdentity.incarnation);
      expect(obj((batches[2]!.result as unknown as ToolResult).details!).code).toBe(
        'browser_page_recovery_required',
      );
      expect(rows.filter((row) => row.definitionId === 'browser.session')).toHaveLength(2);
      expect((await f.store.getExecution(original.id))?.result).toEqual(originalResult);
      expect(f.native.filter((command) => obj(command).action === 'navigate')).toEqual([
        {
          action: 'navigate',
          url: 'https://example.test/requested',
          waitUntil: 'domcontentloaded',
        },
      ]);
      expect(f.native.filter((command) => obj(command).action === 'fill')).toEqual([
        { action: 'fill', selector: '@e1', value: 'new-task-input' },
      ]);
      expect(f.mainPage).toMatchObject({
        url: 'https://example.test/redirected',
        value: 'new-task-input',
      });
      expect(new Set(f.nativePages)).toEqual(new Set([f.mainPage.id]));
      expect(f.owners).toBe(2);
    } finally {
      await f.close();
    }
  },
  15000,
);

realTest(
  'confirmed missing binding retires its old candidate and a later explicit opening gets a fresh page without replay',
  async () => {
    const codes = [
      'var page = await browser.open("https://example.test/"); var seen = await page.snapshot(); await page.fill(seen.elements[0].ref, "completed-before-closure");',
      'var candidate = (await browser.pages())[0]; var oldPage = browser.page(candidate.id); await oldPage.snapshot();',
      'await oldPage.snapshot();',
      'var page = await browser.open("https://example.test/"); var seen = await page.snapshot(); ({page:page.id, text:seen.snapshot});',
    ];
    const f = await fixture(
      codes.map(() => async () => null),
      {
        realCodes: codes,
        followupFrom: 1,
        sharedPage: true,
        multipleSharedPages: true,
        confirmedMissingRetainedOnce: true,
        processConcurrency: 2,
      },
    );
    try {
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
      const rows = await f.store.listExecutions('session');
      const batches = rows.filter((row) => row.definitionId === 'browser.execute');
      expect(batches.map((row) => row.status)).toEqual([
        'succeeded',
        'failed',
        'failed',
        'succeeded',
      ]);
      expect(obj((batches[1]!.result as unknown as ToolResult).details!).code).toBe(
        'browser_page_existing_missing',
      );
      expect(obj((batches[2]!.result as unknown as ToolResult).details!).code).toBe(
        'browser_tab_stale',
      );
      expect(rows.filter((row) => row.parentExecutionId === batches[2]!.id)).toEqual([]);
      expect(rows.filter((row) => row.definitionId === 'browser.session')).toHaveLength(2);
      expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(2);
      expect(f.native.filter((value) => obj(value).action === 'fill')).toEqual([
        { action: 'fill', selector: '@e1', value: 'completed-before-closure' },
      ]);
      expect(f.retainedMainPages).toHaveLength(1);
      expect(f.retainedMainPages[0]!.identity).not.toEqual(f.mainIdentity);
      expect(f.retainedMainPages[0]!.page).toMatchObject({ value: '', clicks: 0 });
      expect(f.owners).toBe(2);
    } finally {
      await f.close();
    }
  },
  15000,
);

realTest(
  'one confirmed missing candidate leaves the other original page bindable in the same Run',
  async () => {
    const codes = [
      'var page = await browser.open("https://example.test/"); var seen = await page.snapshot(); await page.fill(seen.elements[0].ref, "old-page-value");',
      'var page = await browser.open("https://example.test/current"); var seen = await page.snapshot(); await page.fill(seen.elements[0].ref, "current-page-value");',
      'var known = await browser.pages(); var missing = known.find(p => p.url === "https://example.test/"); var oldPage = browser.page(missing.id); await oldPage.snapshot();',
      'var remaining = await browser.pages(); if(remaining.length !== 1 || remaining[0].url !== "https://example.test/current") throw Error("remaining original target missing"); var page = browser.page(remaining[0].id); var seen = await page.snapshot(); ({remaining, text:seen.snapshot})',
      'await browser.finish({result:true});',
    ];
    const f = await fixture(
      codes.map(() => async () => null),
      {
        realCodes: codes,
        runBreaks: [1, 2],
        sharedPage: true,
        multipleSharedPages: true,
        confirmedMissingRetainedOnce: true,
        processConcurrency: 2,
      },
    );
    try {
      await f.startNewRun('second-work');
      await f.runtime.waitForCommand('second-work', { timeoutMs: 6000 });
      expect(f.retainedMainPages).toHaveLength(2);
      const currentPage = structuredClone(f.retainedMainPages[1]!);
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
      const rows = await f.store.listExecutions('session');
      const batches = rows.filter((row) => row.definitionId === 'browser.execute');
      expect(batches.map((row) => row.status)).toEqual([
        'succeeded',
        'succeeded',
        'failed',
        'succeeded',
        'succeeded',
      ]);
      expect(obj((batches[2]!.result as unknown as ToolResult).details!).code).toBe(
        'browser_page_existing_missing',
      );
      const rebound = obj(obj((batches[3]!.result as unknown as ToolResult).details!).value!);
      expect(rebound.text).toContain('current-page-value');
      expect(rebound.remaining).toMatchObject([
        { url: 'https://example.test/current', bindingRequired: true },
      ]);
      expect(f.retainedMainPages).toEqual([currentPage]);
      expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(2);
      expect(f.native.filter((value) => obj(value).action === 'fill')).toEqual([
        { action: 'fill', selector: '@e1', value: 'old-page-value' },
        { action: 'fill', selector: '@e1', value: 'current-page-value' },
      ]);
      expect(f.owners).toBe(3);
    } finally {
      await f.close();
    }
  },
  15000,
);

realTest(
  'a missing retained page never falls back to another open or a replacement page',
  async () => {
    const codes = [
      realOpen,
      'var known = await browser.pages(); var page = browser.page(known[0].id); try { await page.snapshot(); } catch {} try { await browser.open(known[0].url); } catch {}',
    ];
    const f = await fixture(
      codes.map(() => async () => null),
      {
        realCodes: codes,
        followupFrom: 1,
        sharedPage: true,
        missingRetained: true,
        processConcurrency: 2,
      },
    );
    try {
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
      const rows = await f.store.listExecutions('session');
      const batches = rows.filter((row) => row.definitionId === 'browser.execute');
      expect(batches.map((row) => row.status)).toEqual(['succeeded', 'failed']);
      expect(obj((batches[1]!.result as unknown as ToolResult).details!).code).toBe(
        'browser_existing_page_unavailable',
      );
      expect(
        rows
          .filter((row) => row.kind === 'tool' && row.parentExecutionId === batches[1]!.id)
          .map((row) => row.definitionId),
      ).toEqual(['browser.open']);
      expect(rows.filter((row) => row.definitionId === 'browser.session')).toHaveLength(1);
      expect(f.owners).toBe(1);
      expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(1);
      expect(
        f.native.filter((value) => ['fill', 'click'].includes(String(obj(value).action))),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  15000,
);

for (const code of ['browser_page_existing_missing', 'browser_page_existing_mismatch'] as const)
  realTest(
    `the next Model receives a readable ${code} explanation after the retained page cannot be bound`,
    async () => {
      const codes = [
        realOpen,
        'var page = browser.page((await browser.pages())[0].id); try { await page.snapshot(); } catch {} try { await browser.open("https://example.test/"); } catch {}',
      ];
      const f = await fixture(
        codes.map(() => async () => null),
        {
          realCodes: codes,
          followupFrom: 1,
          sharedPage: true,
          retainedFailure: code,
          processConcurrency: 2,
          finalContent: 'The retained page could not be used; no replacement was opened.',
        },
      );
      try {
        await f.startNewRun();
        await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
        const rows = await f.store.listExecutions('session');
        const batch = rows.filter((row) => row.definitionId === 'browser.execute')[1]!;
        const original = rows.find(
          (row) => row.parentExecutionId === batch.id && row.definitionId === 'browser.open',
        )!;
        expect(batch.status).toBe('failed');
        expect(original.status).toBe('failed');
        expect((original.result as unknown as ToolResult).content).toBe(code);
        const result = batch.result as unknown as ToolResult;
        expect(obj(result.details!).code).toBe(code);
        expect(result.content).toContain(
          code === 'browser_page_existing_missing'
            ? 'closed or unavailable'
            : 'address, identity or navigation state changed',
        );
        expect(result.content).toContain(
          'did not create or refresh a replacement page or navigate back',
        );
        const delivered = f.model.requests[3]!.messages.find(
          (message) => message.toolCallId === 'batch-1',
        )!;
        expect(structuredClone(delivered)).toMatchObject({
          sourceIds: [batch.id],
          content: expect.stringContaining(result.content),
        });
        expect(delivered.content).not.toContain('Diagnostic code:');
        expect(delivered.content).toContain(code);
        expect(rows.filter((row) => row.definitionId === 'browser.session')).toHaveLength(1);
        expect(
          rows.filter((row) => row.kind === 'tool' && row.parentExecutionId === batch.id),
        ).toHaveLength(1);
        expect(f.owners).toBe(1);
        expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(1);
        expect(
          f.native.filter((value) => ['fill', 'click'].includes(String(obj(value).action))),
        ).toHaveLength(0);
        expect(await f.store.getRun(batch.runId!)).toMatchObject({
          status: 'completed',
          isActive: false,
        });
      } finally {
        await f.close();
      }
    },
    15000,
  );

realTest(
  'the next Model receives page/control-loss uncertainty without replaying dispatched input',
  async () => {
    const codes = [
      realOpen,
      'var page = browser.page((await browser.pages())[0].id); var observed = await page.snapshot(); try { await page.fill(observed.elements[0].ref, "once"); } catch {} try { await page.click(observed.elements[0].ref); } catch {}',
    ];
    const f = await fixture(
      codes.map(() => async () => null),
      {
        realCodes: codes,
        followupFrom: 1,
        sharedPage: true,
        unknownFill: true,
        processConcurrency: 2,
        finalContent: 'The browser lost confirmation; I cannot say whether the input completed.',
      },
    );
    try {
      await f.startNewRun();
      await f.runtime.waitForCommand('next-work', { timeoutMs: 6000 });
      const rows = await f.store.listExecutions('session');
      const batch = rows.filter((row) => row.definitionId === 'browser.execute')[1]!;
      const original = rows.find((row) => row.definitionId === 'browser.fill')!;
      const result = batch.result as unknown as ToolResult;
      expect(batch.status).toBe('outcome_unknown');
      expect(original.status).toBe('outcome_unknown');
      expect((original.result as unknown as ToolResult).content).toContain(
        'browser_action_outcome_unknown',
      );
      expect(obj((original.result as unknown as ToolResult).details!).code).toBe(
        'browser_action_outcome_unknown',
      );
      expect(obj(result.details!).code).toBe('browser_action_outcome_unknown');
      const delivered = f.model.requests[3]!.messages.find(
        (message) => message.toolCallId === 'batch-1',
      )!;
      expect(structuredClone(delivered)).toMatchObject({
        sourceIds: [batch.id],
        content: expect.stringContaining(result.content),
      });
      expect(delivered.content).toContain('target page or its control connection may have ended');
      expect(delivered.content).toContain('may or may not have completed');
      expect(delivered.content).toContain('Do not replay');
      expect(delivered.content).toContain('browser_action_outcome_unknown');
      expect(delivered.content).not.toContain('was not executed');
      expect(delivered.content).not.toContain('user closed');
      expect(f.native.filter((value) => obj(value).action === 'fill')).toHaveLength(1);
      expect(f.native.filter((value) => obj(value).action === 'click')).toHaveLength(0);
      expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(1);
      const saved = await f.store.getExecution(original.id);
      expect(saved?.resultRevision).toBe(original.resultRevision);
      expect(saved?.result).toEqual(original.result);
      expect(await f.store.getRun(batch.runId!)).toMatchObject({
        status: 'completed',
        isActive: false,
      });
    } finally {
      await f.close();
    }
  },
  15000,
);

realTest(
  'released metadata cannot bypass the original same-Run close fence',
  async () => {
    const codes = [realOpen, 'await browser.finish({result:true})', 'await page.snapshot()'];
    const f = await fixture(
      codes.map(() => async () => null),
      { realCodes: codes, sharedPage: true, processConcurrency: 2 },
    );
    try {
      const batches = (await f.store.listExecutions('session')).filter(
        (row) => row.definitionId === 'browser.execute',
      );
      expect(batches.map((row) => row.status)).toEqual(['succeeded', 'succeeded', 'failed']);
      expect(JSON.parse((batches[2]!.result as unknown as ToolResult).content)).toMatchObject({
        error: 'browser_script_evaluation',
        actionExecuted: false,
        message: 'ReferenceError: page is not defined',
      });
      expect(f.owners).toBe(1);
      expect(f.states).toHaveLength(2);
      expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(1);
      expect(
        f.native.filter((value) => ['click', 'fill'].includes(String(obj(value).action))),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  15000,
);

test('a shared transport cancelled before Agent admission exposes no retained metadata', async () => {
  const f = await fixture([open], { sharedPage: true, deferReady: true, waitForCompletion: false });
  try {
    await f.transportCreated;
    expect(f.controller.view('session')?.state).toBe('starting');
    await f.runtime.cancelCommand({
      expectedStoreId: (await f.store.getMetadata()).storeId,
      sessionId: 'session',
      subjectId: 'owner',
      commandId: 'cancel-never-bound-page',
      targetCommandId: 'work',
    });
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect(f.controller.releasedPage!('session')).toBeNull();
    expect(f.native.filter((value) => obj(value).action === 'navigate')).toHaveLength(0);
  } finally {
    f.releaseNavigation();
    await f.close();
  }
});

test('a previously bound shared page with an unknown effect exposes no released descriptor', async () => {
  const f = await fixture([open, fill], { sharedPage: true, unknownFill: true });
  try {
    expect(f.controller.view('session')?.state).toBe('outcome_unknown');
    expect(f.controller.releasedPage!('session')).toBeNull();
    const affected = (await f.store.listExecutions('session')).find(
      (row) => row.definitionId === 'browser.fill',
    )!;
    expect(affected.status).toBe('outcome_unknown');
    expect(f.native.filter((value) => obj(value).action === 'fill')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

realTest('UTF8 code limit is rejected before any environment or process admission', async () => {
  const codes = [`//${'雪'.repeat(22000)}`];
  const f = await fixture(
    codes.map(() => async () => null),
    { realCodes: codes },
  );
  try {
    const rows = await f.store.listExecutions('session');
    expect(rows.filter((row) => row.definitionId === 'browser.execute')[0]!.result).toMatchObject({
      outcome: 'failed',
      details: { code: 'browser_executor_code_limit' },
    });
    expect(rows.filter((row) => row.kind === 'job')).toEqual([]);
    expect(f.executorCalls).toEqual([]);
    expect(f.native).toEqual([]);
  } finally {
    await f.close();
  }
});

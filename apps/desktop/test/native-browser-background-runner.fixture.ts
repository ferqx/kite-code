import assert from 'node:assert/strict';
import { type LiveBrowserProvider, runBrowserHarness } from './native-browser-harness.fixture';
import { browserTaskPage } from './native-browser-task-page.fixture';

type ScriptScenario = {
  page: string;
  navigationOnly?: boolean;
  model(input: {
    origin: string;
    messages: { role: string; content: unknown }[];
    requests: string[];
    call: (index: number, name: string, args: Record<string, string>) => Response;
    response: (delta: Record<string, unknown>, reason: 'stop') => Response;
    later: Promise<void>;
  }): Promise<Response>;
};

type CodexScenario = LiveBrowserProvider & {
  secondPage: string;
};

/** Shared isolated profile. Only the dedicated Codex entry supplies a live provider. */
export async function runNativeBrowserFixture(scenario?: ScriptScenario | CodexScenario) {
  const live = scenario && 'codexHome' in scenario ? scenario : undefined;
  const script = scenario && 'model' in scenario ? scenario : undefined;
  await runBrowserHarness({
    live,
    driver: scenario
      ? 'native-browser-script-driver.fixture.ts'
      : 'native-browser-background-driver.fixture.ts',
    sessions: [
      ['browser-a', 'Browser A'],
      ['browser-b', 'Browser B'],
    ],
    serve(db) {
      const requests: string[] = [];
      const effects: { at: number; receipt: string }[] = [];
      let release!: () => void;
      const later = new Promise<void>((resolve) => {
        release = resolve;
      });
      const response = (
        delta: Record<string, unknown>,
        reason: 'tool_calls' | 'stop',
        thought?: string,
      ) => {
        const frame = (value: Record<string, unknown>, finish: string | null) =>
          `data: ${JSON.stringify({
            id: 'owned-browser-acceptance',
            object: 'chat.completion.chunk',
            model: 'fixture',
            choices: [{ index: 0, delta: value, finish_reason: finish }],
          })}\n\n`;
        const preceding = thought ? frame({ reasoning_content: thought }, null) : '';
        return new Response(
          `${preceding}${frame(delta, null)}${frame({}, reason)}data: [DONE]\n\n`,
          {
            headers: { 'content-type': 'text/event-stream' },
          },
        );
      };
      const call = (index: number, name: string, args: Record<string, string>) =>
        response(
          {
            tool_calls: [
              {
                index: 0,
                id: `owned-browser-call-${index}`,
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
          'tool_calls',
          index >= 2 && index <= 4 ? `测试步骤 ${index - 1}` : undefined,
        );
      let showRoute!: () => void;
      const routeRequested = new Promise<void>((resolve) => {
        showRoute = resolve;
      });
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          const { pathname, origin } = new URL(request.url);
          if (pathname === '/icon.svg')
            return new Response(
              '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" rx="4" fill="#245c54"/></svg>',
              {
                headers: { 'content-type': 'image/svg+xml' },
              },
            );
          if (live && request.method === 'GET' && ['/page', '/park'].includes(pathname)) {
            requests.push(pathname);
            return new Response(pathname === '/page' ? browserTaskPage : live.secondPage, {
              headers: { 'content-type': 'text/html; charset=utf-8' },
            });
          }
          if (
            script &&
            request.method === 'GET' &&
            ['/query', '/park', '/ambiguous', '/pending', '/nav-race', '/nav-result'].includes(
              pathname,
            )
          ) {
            requests.push(pathname);
            return new Response(pathname === '/park' ? browserTaskPage : script.page, {
              headers: { 'content-type': 'text/html; charset=utf-8' },
            });
          }
          if (pathname === '/page' && request.method === 'GET')
            return new Response(browserTaskPage, {
              headers: { 'content-type': 'text/html; charset=utf-8' },
            });
          if (pathname === '/effect' && request.method === 'POST') {
            if (script) {
              const receipt = await request.text();
              effects.push({ at: Date.now(), receipt });
              await routeRequested;
              return new Response(`查询成功 · ${receipt} · 西湖环线`);
            }
            effects.push({ at: Date.now(), receipt: 'marked' });
            return new Response(null, { status: 204 });
          }
          if (pathname === '/show-route' && request.method === 'POST') {
            showRoute();
            return new Response(null, { status: 204 });
          }
          if (pathname === '/release' && request.method === 'POST') {
            release();
            return new Response(null, { status: 204 });
          }
          if (pathname === '/facts' && request.method === 'GET')
            return Response.json({
              effects,
              requests,
              ...(scenario
                ? {
                    children: db
                      .query(
                        `SELECT adapter_id AS id, state,
                        json_extract(result_json, '$.details.browserId') AS owner,
                        json_extract(intent_json, '$.existingPage.pageId') IS NOT NULL AS existing,
                        json_extract(intent_json, '$.url') AS url
                        FROM execution WHERE session_id='browser-a' AND parent_execution_id IS NOT NULL
                          AND adapter_id LIKE 'browser.%' ORDER BY rowid`,
                      )
                      .all(),
                  }
                : {}),
              runs: db
                .query(`
            SELECT r.id, r.status, e.cursor AS completedCursor
            FROM run r LEFT JOIN change_event e
              ON e.object_id = r.id AND e.scope_session_id = r.session_id AND e.type = 'run.finished'
            WHERE r.session_id = 'browser-a' ORDER BY r.rowid`)
                .all(),
              tools: db
                .query(`
            SELECT adapter_id AS adapterId, state, completed_cursor AS completedCursor,
              CASE WHEN json_valid(json_extract(result_json,'$.content')) THEN
                json_extract(json_extract(result_json,'$.content'),'$.released') END AS released
            FROM execution WHERE session_id = 'browser-a' AND parent_execution_id IS NULL
              AND adapter_id IN ('browser.execute', 'files.read')
            ORDER BY completed_cursor`)
                .all(),
            });
          if (live || pathname !== '/v1/chat/completions' || request.method !== 'POST')
            return new Response(null, { status: 404 });
          const body = (await request.json()) as {
            messages: { role: string; content: unknown }[];
            tools?: { function?: { name?: string } }[];
          };
          if (!body.tools?.length) {
            // Separate the local fixture's click assessment from title generation.
            const text = body.messages.at(-1)?.content;
            if (script && typeof text === 'string' && text.startsWith('{')) {
              const proposal = JSON.parse(text);
              if (
                proposal.purpose === 'tool_action' &&
                proposal.domain === 'browser' &&
                proposal.target?.definitionId === 'browser.click'
              ) {
                return response(
                  {
                    content: JSON.stringify({
                      risk: 'medium',
                      authorization: 'high',
                      scopeMatch: 'matched',
                      prohibited: false,
                      reason: 'Controlled local test button.',
                      recommendation: 'Only click the fixture button.',
                    }),
                  },
                  'stop',
                );
              }
            }
            return response({ content: 'Browser acceptance' }, 'stop');
          }
          const catalog = body.tools
            .map((t) => t.function?.name)
            .filter((name) => name?.startsWith('browser_'));
          assert.deepEqual(catalog, ['browser_execute']);
          if (script) {
            return script.model({
              origin,
              messages: body.messages,
              requests,
              call,
              response,
              later,
            });
          }
          if (
            !body.messages.some(
              (row) =>
                row.role === 'user' &&
                String(row.content).includes('BROWSER_BACKGROUND_ACCEPTANCE'),
            )
          )
            throw Error('unexpected_model_input');
          const history = body.messages.filter((row) => row.role === 'tool');
          if (!history.length) {
            requests.push('read-plan');
            return call(0, 'read_file', { path: '出发计划.txt' });
          }
          if (!String(history[0]!.content).includes('先看路线')) throw Error('plan_not_read');
          const receipts = history.slice(1);
          if (!receipts.length) {
            requests.push('initial-tool');
            return call(1, 'browser_execute', {
              code: `const tab=await browser.open(${JSON.stringify(`${origin}/page`)}); return await tab.snapshot();`,
            });
          }
          if (receipts.length < 3) {
            const opening = receipts.length === 1;
            const target = opening ? '查看路线' : '收藏行程';
            if (!String(receipts.at(-1)!.content).includes(target))
              throw Error('local_marker_not_observed');
            requests.push(opening ? 'preview-gated' : 'later-tool-gated');
            await (opening ? routeRequested : later);
            return call(opening ? 2 : 3, 'browser_execute', {
              code: `const tab=await browser.tabs.select((await browser.tabs.list()).find(t=>t.url===${JSON.stringify(`${origin}/page`)}).id); await tab.getByRole('button',{name:${JSON.stringify(target)}}).click();return await tab.snapshot();`,
            });
          }
          if (receipts.length === 3) {
            requests.push('verify-background');
            return call(4, 'browser_execute', {
              description: '核对行程收藏状态',
              code: `var active = (await browser.pages()).filter(item => !item.bindingRequired && item.url === ${JSON.stringify(`${origin}/page`)});
if (active.length !== 1) throw Error('original_page_not_observed');
var page = browser.page(active[0].id);
await page.wait('已收藏', 5000);
var verified = await page.snapshot();
if (!verified.snapshot.includes('已收藏')) throw Error('local_marker_not_verified');
console.log('MARKER_VERIFIED');`,
            });
          }
          if (!String(receipts[3]!.content).includes('MARKER_VERIFIED'))
            throw Error(
              `later_browser_tool_unconfirmed: ${String(receipts.at(-1)?.content).slice(0, 700)}`,
            );
          if (receipts.length === 4) {
            requests.push('read-notes');
            return call(5, 'read_file', { path: '行程备注.txt' });
          }
          if (receipts.length !== 5 || !String(receipts[4]!.content).includes('确认已收藏'))
            throw Error('notes_not_read');
          requests.push('final');
          return response({ content: 'BACKGROUND MARKER COMPLETE' }, 'stop');
        },
        error(error) {
          console.error('browser_background_provider_failure', error.message);
          return new Response('owned fixture provider failed', { status: 400 });
        },
      });
      return {
        origin: server.url.origin,
        ...(script?.navigationOnly ? { args: ['navigation-only'] } : {}),
        unblock() {
          showRoute();
          release();
        },
        stop() {
          server.stop(true);
        },
      };
    },
  });
}
if (import.meta.main) await runNativeBrowserFixture();

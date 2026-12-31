import type { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import {
  type BrowserCase,
  type BrowserFacts,
  caseTitle,
  controlledCases,
  fieldMarker,
  isContinuation,
  isStationSequence,
  isUnrelatedSteer,
  sessionId,
} from './native-browser-boundary-cases.fixture';
import { controlledModel, type ScenarioLog } from './native-browser-boundary-model.fixture';
import { boundaryPage } from './native-browser-boundary-pages.fixture';
import { continuationOrigins } from './native-browser-continuation-pages.fixture';
import { type LiveBrowserProvider, runBrowserHarness } from './native-browser-harness.fixture';

export function selectBrowserCases(allowed: readonly BrowserCase[], args: string[]) {
  if (!args.length) return allowed;
  assert.equal(args.length, 1);
  assert.ok(args[0]?.startsWith('--case='));
  const cases = args[0]!.slice('--case='.length).split(',') as BrowserCase[];
  assert.equal(cases.length, new Set(cases).size, 'duplicate_case');
  for (const name of cases) assert.ok(allowed.includes(name), `unexpected_case_${name}`);
  return cases;
}

function startSite(db: Database, cases: readonly BrowserCase[], live: boolean) {
  const logs = new Map<BrowserCase, ScenarioLog>();
  for (const name of cases)
    logs.set(name, {
      visits: [],
      effects: [],
      events: [],
      requests: 0,
      barrier: Promise.withResolvers(),
      changed: Promise.withResolvers(),
    });
  const sites = cases.some(isContinuation) ? continuationOrigins(logs) : undefined;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 60,
    async fetch(request) {
      const { pathname, origin } = new URL(request.url);
      if (!live && request.method === 'POST' && pathname === '/v1/chat/completions')
        return controlledModel(request, logs);
      const [, key, step] = pathname.split('/');
      const name = key as BrowserCase;
      const log = logs.get(name);
      if (!log || !step) return new Response(null, { status: 404 });
      if (request.method === 'POST') {
        const value = await request.text();
        if (step === 'event') {
          log.events.push(value);
          if (value === 'changed') log.changed.resolve();
          if (isStationSequence(name) && value === 'station-3') await log.barrier.promise;
          return new Response(null, { status: 204 });
        }
        if (step === 'effect') {
          log.effects.push(value);
          const receipt =
            value === '杭州'
              ? 'U42'
              : value === 'center'
                ? 'P19'
                : value === '南京'
                  ? 'J89'
                  : '意外操作';
          return new Response(`回执 ${receipt}`);
        }
      }
      if (step === 'barrier') {
        await log.barrier.promise;
        return new Response(null, { status: 204 });
      }
      log.visits.push(step);
      if (sites && isContinuation(name)) return sites.request(name, step);
      if (name === 'slow' && step === '2') await log.barrier.promise;
      if ((name === 'redirect' || name === 'mismatch') && step === '1')
        return Response.redirect(`${origin}/${key}/destination`, 302);
      return boundaryPage(name, step);
    },
    error(e) {
      console.error('boundary_server_error', e.message);
      return new Response('fixture error', { status: 400 });
    },
  });
  const fieldLeaks = db.query(
    "SELECT count(*) AS count FROM execution WHERE session_id=? AND adapter_id LIKE 'browser.%' AND instr(result_json,?)>0",
  );
  const steering = db.query(`SELECT count(DISTINCT r.id) AS runs,
    count(c.id) AS accepted, count(CASE WHEN c.status='applied' THEN 1 END) AS applied
    FROM run r LEFT JOIN command c ON c.input_target_run_id=r.id AND c.kind='input.steer' AND c.status IN ('accepted','applied')
    WHERE r.session_id=?`);
  const interactions = db.query(
    "SELECT count(*) AS count, count(CASE WHEN definition_id='browser.open' AND kind='approval' AND state='answered' THEN 1 END) AS sites FROM interaction WHERE session_id=?",
  );
  const run =
    db.query(`SELECT r.status, r.cancel_requested AS cancelling, e.cursor AS done FROM run r
    LEFT JOIN change_event e ON e.object_id=r.id AND e.scope_session_id=r.session_id AND e.type='run.finished'
    WHERE r.session_id=? ORDER BY r.rowid DESC LIMIT 1`);
  const decisions =
    db.query(`SELECT count(DISTINCT json_extract(intent_json,'$.operation.dialogRef')) AS count
    FROM execution WHERE session_id=? AND adapter_id='browser.control' AND state='succeeded'
    AND json_extract(intent_json,'$.operation.action')='dialog'`);
  // Compare UI grouping with the saved transcript. A natural model can put
  // visible prose or another tool between two separate browser tasks.
  const actions = db.query(`WITH timeline AS (
    SELECT source.id AS execution_id, max(CASE
      WHEN m.role = 'user' AND json_extract(m.source_json,'$.originCommandId') IS NOT NULL
        OR m.role = 'assistant' AND length(trim(json_extract(m.source_json,'$.content'))) > 0
        OR m.role = 'tool' AND source.adapter_id NOT LIKE 'browser.%'
      THEN m.seq ELSE 0 END) OVER (ORDER BY m.seq) AS section
    FROM message m LEFT JOIN execution source
      ON source.session_id=m.session_id AND source.id=json_extract(m.source_json,'$.sourceIds[0]')
    WHERE m.session_id=?1
  ) SELECT adapter_id AS id,state,
    CASE WHEN adapter_id='browser.execute' THEN (SELECT section FROM timeline WHERE execution_id=execution.id) END AS section,
    coalesce(json_array_length(result_json,'$.artifactRefs'),0) AS images,
    coalesce(json_array_length(result_json,'$.modelImages'),0) AS delivered,
    parent_execution_id IS NULL AS parent,
    json_extract(result_json,'$.details.browserTask.id') AS task,
    json_extract(result_json,'$.details.browserTask.phase') AS phase,
    CASE WHEN state IN ('failed','outcome_unknown') AND adapter_id LIKE 'browser.%'
      THEN substr(CASE WHEN adapter_id = 'browser.execute' AND json_valid(json_extract(result_json,'$.content'))
        THEN coalesce(json_extract(json_extract(result_json,'$.content'),'$.message'),json_extract(result_json,'$.content'))
        ELSE json_extract(result_json,'$.content') END,1,190) ELSE NULL END AS detail,
    json_extract(intent_json,'$.operation.action') AS operation,
    json_extract(result_json,'$.details.code') AS errorCode,
    CASE WHEN adapter_id='browser.snapshot' AND state='succeeded'
      THEN instr(json_extract(result_json,'$.details.snapshot'),'可查询') > 0 END AS hasExpectedText,
    CASE WHEN adapter_id='browser.snapshot' AND state='succeeded'
      THEN json_extract(result_json,'$.details.url') END AS observedUrl,
    CASE WHEN adapter_id='browser.open'
      THEN json_type(intent_json,'$.existingPage') IS 'object' END AS retained,
    CASE WHEN adapter_id='files.read' THEN json_extract(intent_json,'$.path')='行程备注.txt' END AS note,
    CASE WHEN adapter_id = 'browser.execute' AND json_valid(json_extract(result_json,'$.content'))
      THEN json_extract(json_extract(result_json,'$.content'),'$.released') END AS released
    FROM execution WHERE session_id=?1 AND (adapter_id LIKE 'browser.%' OR adapter_id IN ('gpt-6-luna','files.read')) ORDER BY rowid`);
  // Child browser Jobs have no direct run_id. Join through their actual
  // root command so a tab switch cannot stand in for the final release.
  const turns =
    db.query(`SELECT r.status, CAST(r.finished_at AS INTEGER)-CAST(r.started_at AS INTEGER) AS elapsedMs,
    sum(e.adapter_id='gpt-6-luna') AS modelCalls,
    sum(e.adapter_id='gpt-6-luna' AND json_type(e.result_json,'$.usage.inputTokens')='integer') AS measured,
    sum(e.parent_execution_id IS NULL AND e.adapter_id LIKE 'browser.%') AS browserCalls,
    sum(e.parent_execution_id IS NULL AND e.adapter_id LIKE 'browser.%' AND e.state='failed') AS failedCalls,
    sum(CASE WHEN e.adapter_id='gpt-6-luna' THEN coalesce(json_extract(e.result_json,'$.usage.inputTokens'),0) ELSE 0 END) AS input,
    sum(CASE WHEN e.adapter_id='gpt-6-luna' THEN coalesce(json_extract(e.result_json,'$.usage.cachedInputTokens'),0) ELSE 0 END) AS cached,
    sum(CASE WHEN e.adapter_id='gpt-6-luna' THEN coalesce(json_extract(e.result_json,'$.usage.outputTokens'),0) ELSE 0 END) AS output,
    max(CASE WHEN e.adapter_id='gpt-6-luna' AND e.state='succeeded' AND json_extract(e.result_json,'$.finishReason')='stop'
      THEN CAST(e.completed_cursor AS INTEGER) END) AS reply,
    sum(e.adapter_id='browser.session') AS sessions,
    sum(e.adapter_id='browser.session' AND e.state='cancelled') AS closed,
    max(CASE WHEN e.adapter_id='browser.session' THEN CAST(e.completed_cursor AS INTEGER) END) AS released,
    f.cursor AS done
    FROM run r JOIN execution e ON e.session_id=r.session_id AND e.root_work_command_id=r.root_work_command_id
    LEFT JOIN change_event f ON f.scope_session_id=r.session_id AND f.object_id=r.id AND f.type='run.finished'
    WHERE r.session_id=? GROUP BY r.id ORDER BY r.rowid`);
  // Kept off the page origin. No SQLite or control endpoint is available to a page.
  const proof = crypto.randomUUID();
  const monitor = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const name = new URL(request.url).pathname.slice(1) as BrowserCase;
      const log = logs.get(name);
      if (!log || request.headers.get('x-fixture') !== proof)
        return new Response(null, { status: 404 });
      if (
        !live &&
        (isContinuation(name) ||
          isStationSequence(name) ||
          isUnrelatedSteer(name) ||
          name === 'close-handoff' ||
          name === 'run-cleanup') &&
        request.method === 'POST'
      ) {
        if (isStationSequence(name)) log.barrier.resolve();
        else log.changed.resolve();
        return new Response(null, { status: 204 });
      }
      const id = sessionId(name);
      const { visits, effects, events, requests } = log;
      const approvals = interactions.get(id) as { count: number; sites: number };
      const current = run.get(id) as BrowserFacts['run'];
      const steer =
        name === 'steer' || name === 'steer-resume' || isUnrelatedSteer(name)
          ? (steering.get(id) as BrowserFacts['steer'])
          : undefined;
      if (steer?.accepted) log.barrier.resolve();
      if (
        (name === 'stop-between' || name === 'slow' || name === 'dialog-stop') &&
        current?.done &&
        current.status === 'cancelled'
      ) {
        // Deliver the late response only after the original Run has stopped.
        // Holding an unanswered GET until suite shutdown lets Chromium retry
        // a socket that expires during unrelated cases or a cold restart.
        log.barrier.resolve();
      }
      return Response.json({
        origins: sites?.origins ?? [],
        steer,
        visits,
        interactions: approvals.count,
        siteApprovals: approvals.sites,
        ...(name === 'fields'
          ? { fieldLeaks: (fieldLeaks.get(id, fieldMarker) as { count: number }).count }
          : {}),
        dialogDecisions: (decisions.get(id) as { count: number }).count,
        effects,
        events,
        requests,
        run: current,
        actions: actions.all(id),
        ...(live ? { turns: turns.all(id) } : {}),
      });
    },
  });
  return {
    origin: server.url.origin,
    args: [monitor.url.origin, proof, ...cases],
    unblock() {
      for (const log of logs.values()) {
        log.barrier.resolve();
        log.changed.resolve();
      }
    },
    stop() {
      server.stop(true);
      monitor.stop(true);
      sites?.stop();
    },
  };
}

export async function runBoundaryCases(
  cases: readonly BrowserCase[],
  live?: LiveBrowserProvider,
  single = false,
) {
  assert.ok(cases.length > 0);
  assert.ok(!single || live);
  const fixtureModes = new Map<string, 'accept_edits' | 'full' | 'auto'>();
  if (!live)
    for (const name of cases) {
      if (name === 'full' || name === 'workspace' || name === 'form')
        fixtureModes.set(
          sessionId(name),
          name === 'full' ? 'full' : name === 'workspace' ? 'accept_edits' : 'auto',
        );
    }
  await runBrowserHarness({
    fixtureModes,
    live,
    driver: 'native-browser-boundary-driver.fixture.ts',
    sessions: cases.map((name) => [sessionId(name), caseTitle(name)]),
    timeoutMs:
      60000 + (cases.length + cases.filter(isContinuation).length) * (live ? 200000 : 48000),
    serve(db) {
      const site = startSite(db, cases, !!live);
      site.args.unshift(single ? 'single' : 'script');
      return site;
    },
  });
}

if (import.meta.main) {
  await runBoundaryCases(selectBrowserCases(controlledCases, process.argv.slice(2)));
}

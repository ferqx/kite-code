import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';

export async function verifyAccessRun(root: string, recoveryOnly = false) {
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'desktop' });
  using db = new Database(profile.databasePath, { readwrite: true });
  db.exec('PRAGMA query_only=ON');
  db.query('SELECT count(*) FROM execution').get();
  const store = await openSqliteStore({ ...profile, mode: 'readonly' });
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    permissions: {
      authorize: async () => ({ allowed: false, revision: 'offline-model-evidence' }),
    },
  });
  try {
    const expectedStoreId = (await store.getMetadata()).storeId;
    const models = db
      .query<{ id: string; session_id: string }, []>(
        "select id,session_id from execution where kind='model' and dispatched=1 and run_id is not null",
      )
      .all();
    assert(models.length > 0);
    for (const model of models) {
      const snapshot = await runtime.readModelInput({
        expectedStoreId,
        subjectId: 'local-user',
        sessionId: model.session_id,
        executionId: model.id,
      });
      const info = snapshot.metadata.adapter;
      assert(info.availability === 'available' && info.provider.availability === 'available');
      assert.equal(info.provider.family, 'openai');
      assert.equal(info.provider.modelId, 'gpt-6-luna');
      assert.equal(info.settings.protocol, 'responses');
      assert.equal(info.settings.reasoningEffort, 'medium');
    }
    console.log('verified OpenAI Responses gpt-6-luna medium', models.length);
    const checks = db
      .query<
        { session: string; work: number; modelsFailed: number; sites: number; apps: number },
        []
      >(`
      SELECT r.session_id AS session,r.root_work_seq AS work,
        count(DISTINCT CASE WHEN e.kind='model' AND e.state='failed' THEN e.id END) AS modelsFailed,
        count(DISTINCT CASE WHEN e.adapter_id IN ('browser.open','browser.navigate') THEN e.id END) AS sites,
        count(DISTINCT CASE WHEN e.adapter_id='computer.execute' THEN e.id END) AS apps
      FROM run r LEFT JOIN execution e ON e.root_session_id=r.session_id AND e.root_work_seq=r.root_work_seq
      WHERE r.session_id IN ('access','other')
      GROUP BY r.session_id,r.root_work_seq ORDER BY r.session_id,r.root_work_seq`)
      .all();
    const scenarios = [
      ['calc', 0, 1],
      ['sites', 4, 0],
      ['again', 0, 1],
      ['appB', 0, 1],
      ['child', 1, 1],
      ['deny', 1, 0],
      ['recover', 1, 0],
      ['denyApp', 0, 1],
      ['retryApp', 0, 1],
    ] as const;
    for (const [index, [id, sites, apps]] of (recoveryOnly
      ? scenarios.slice(5, 7)
      : scenarios
    ).entries()) {
      const check = checks[index];
      if (!check || check.session !== (!recoveryOnly && index < 5 ? 'access' : 'other'))
        throw Error('incomplete: ' + id + ' missing run');

      if (check.sites < sites || check.apps < apps) {
        if (check.modelsFailed) throw Error('environment_limited: ' + id + ' model request failed');
        const failed = db
          .query(
            "SELECT 1 FROM execution WHERE root_session_id=? AND root_work_seq=? AND kind='tool' AND state='failed' LIMIT 1",
          )
          .get(check.session, check.work);
        if (failed) throw Error('incomplete: ' + id + ' inspect failed tool before grading');
        throw Error('not_covered: ' + id + ' model did not issue expected calls');
      }
    }
    const access = db
      .query<{ value: string }, []>(
        "SELECT json_extract(result_json,'$.content') AS value FROM execution WHERE session_id='access' AND adapter_id='computer.execute' AND state='succeeded' ORDER BY rowid LIMIT 1",
      )
      .get();
    if (access && JSON.parse(access.value).value?.accessibility !== 'granted')
      console.log(
        'environment_limited: macOS Accessibility unavailable for clicks and typing; verifying status only',
      );
    try {
      const cards = db
        .query<
          {
            session: string;
            answer: string;
            decision: string;
            source: string | null;
            target: string;
          },
          []
        >(`SELECT session_id AS session, json_extract(answer_json,'$.optionId') as answer,
 json_extract(answer_json,'$.decision') as decision,
 json_extract(request_json,'$.sessionGrantSource') as source,
 coalesce(json_extract(request_json,'$.options[0].scope.origin'),json_extract(request_json,'$.options[0].scope.app')) as target
 FROM interaction WHERE kind='approval' ORDER BY rowid`)
        .all();
      const calls = db
        .query<
          { session: string; tool: string; state: string; target: string },
          []
        >(`SELECT session_id AS session,adapter_id AS tool,state,
 coalesce(json_extract(intent_json,'$.url'),json_extract(intent_json,'$.app')) AS target
 FROM execution WHERE adapter_id IN ('browser.open','browser.navigate','computer.execute') ORDER BY rowid`)
        .all();
      if (recoveryOnly) {
        assert.deepEqual(
          calls.map((c) => [new URL(c.target).pathname, c.state]),
          [
            ['/denied', 'failed'],
            ['/recovered', 'succeeded'],
          ],
        );
        const origin = new URL(calls[0]!.target).origin;
        assert.equal(new URL(calls[1]!.target).origin, origin);
        assert.deepEqual(
          cards.map((c) => [c.target, c.decision]),
          [
            [origin, 'deny'],
            [origin, 'approve'],
          ],
        );
        console.log('passed: denied page, independent same-origin request');
        return;
      }
      const sites = calls.filter((c) => c.session === 'access' && c.tool.startsWith('browser.'));
      assert.deepEqual(
        sites.map((c) => new URL(c.target).pathname),
        ['/one', '/two', '/three', '/four'],
      );
      const first = new URL(sites[0]!.target).origin,
        second = new URL(sites[2]!.target).origin;
      assert.notEqual(first, second);
      assert.deepEqual(
        sites.map((c) => new URL(c.target).origin),
        [first, first, second, first],
      );
      assert.deepEqual(
        calls
          .filter((c) => c.session === 'access' && c.tool === 'computer.execute')
          .map((c) => c.target),
        ['Calculator', 'Calculator', 'TextEdit'],
      );
      assert.deepEqual(
        cards.filter((c) => c.session === 'access').map((c) => c.target),
        ['Calculator', first, second, 'TextEdit'],
      );
      const children = calls.filter((c) => !['access', 'other'].includes(c.session));
      assert.equal(new Set(children.map((c) => c.session)).size, 2);
      assert.deepEqual(
        children.map((c) => c.target).sort(),
        ['Calculator', first + '/child'].sort(),
      );
      for (const c of children) {
        const matches = cards.filter((card) => card.session === c.session);
        assert.equal(matches.length, 1);
        assert(matches[0]!.source && matches[0]!.answer === 'once');
      }
      assert(calls.filter((c) => c.session !== 'other').every((c) => c.state === 'succeeded'));
      assert.deepEqual(
        cards.filter((c) => c.session === 'other').map((c) => [c.target, c.decision]),
        [
          [first, 'deny'],
          [first, 'approve'],
          ['Calculator', 'deny'],
          ['Calculator', 'approve'],
        ],
      );
      assert.deepEqual(
        calls.filter((c) => c.session === 'other' && c.state === 'succeeded').map((c) => c.target),
        [first + '/recovered', 'Calculator'],
      );
    } catch (error) {
      if (error instanceof assert.AssertionError)
        throw new Error('product_failure: approval or execution mismatch', { cause: error });
      throw error;
    }
    console.log('passed: website, application, child reuse and separate session decisions');
  } finally {
    await runtime.close();
  }
}
if (import.meta.main)
  await verifyAccessRun(process.argv[2]!, process.argv.includes('--site-recovery'));

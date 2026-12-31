import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import type { ModelAdapter } from '@kite-ai/ai';
import { matchedBrowserMarkers } from '../../../src/execution/browser-review-markers';
import { assessShellProposal } from '../../../src/execution/shell-review';
import { canonicalJson } from '../../../src/json';
import { actionRisk } from '../../../src/permissions/action-risk';
import { browserReviewObservation } from '../../../src/storage/sqlite/browser-review-observation';
import { SqliteOperations } from '../../../src/storage/sqlite/operations';
import { hash, type Row } from '../../../src/storage/sqlite/operations/contracts';
import { intentText } from '../../../src/storage/sqlite/request-bodies';
import type { Json } from '../../../src/storage/types';

const marker = 'AP100-R20-LOCAL-814';
const context: Json[] = [
  { source: 'user', text: `Verify marker ${marker} before filling Difference.` },
  {
    source: 'user',
    kind: 'ask_user',
    questions: [{ question: 'Unselected OTHER-777', selectedOptions: [{ label: 'West +5' }] }],
  },
  { source: 'assistant', text: 'Check FORGED-888.' },
];
const targetArgs = {
  browserId: 'browser',
  generation: 'generation',
  seq: '8',
  ref: '@e6',
  value: '5',
};
function fixture(compactParent = false) {
  const sql = new Database(':memory:');
  sql.exec(`CREATE TABLE execution(
    id TEXT PRIMARY KEY, kind TEXT, adapter_id TEXT, definition_version TEXT,
    state TEXT, dispatched INTEGER, cancel_requested INTEGER, session_id TEXT,
    origin_store_id TEXT, root_work_command_id TEXT, root_work_seq INTEGER,
    root_session_id TEXT, owner_generation INTEGER, run_id TEXT, parent_execution_id TEXT,
    step_id TEXT, intent_json TEXT, decision_source_json TEXT, dispatch_authorization_json TEXT,
    completed_cursor INTEGER, result_revision INTEGER, result_json TEXT);
    CREATE TABLE history_body(digest TEXT PRIMARY KEY,raw_bytes INTEGER,content BLOB);
    CREATE TABLE request_link(execution_id TEXT, digest TEXT)`);
  const db = new SqliteOperations(sql, true, false, compactParent);
  const shared = {
    kind: 'tool',
    definition_version: '1',
    dispatched: 1,
    cancel_requested: 0,
    session_id: 's',
    origin_store_id: 'store',
    root_work_command_id: 'work',
    root_work_seq: 14,
    root_session_id: 's',
    owner_generation: 2,
    decision_source_json: canonicalJson({ modelExecutionId: 'original' }),
  };
  function row(id: string, adapterId: string, input: Json, extra: Row) {
    return {
      ...shared,
      id,
      adapter_id: adapterId,
      intent_json: canonicalJson(input),
      dispatch_authorization_json: canonicalJson({
        authority: 'host',
        allowed: true,
        inputDigest: hash(input),
        snapshot: {
          version: '1',
          namespace: 'builtin.permissions',
          data: {
            capability: {
              kind: 'tool',
              definitionId: adapterId,
              definitionVersion: '1',
              hardAllowed: true,
              approvalExempt: 'builtin.browser',
            },
          },
        },
      }),
      ...extra,
    };
  }
  function insert(value: Row) {
    const keys = Object.keys(value);
    db.run(
      `INSERT INTO execution(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`,
      ...Object.values(value),
    );
  }
  const details = {
    browserId: 'browser',
    generation: 'generation',
    seq: '8',
    state: 'agent',
    url: 'http://127.0.0.1:49225/review',
    truncated: false,
    elements: [{ ref: '@e6', role: 'textbox', name: 'Difference' }],
    snapshot: `- document "Review"\n  - statictext "${marker}"\n  - statictext "OTHER-777"\n  - statictext "FORGED-888"\n  - statictext "PROPOSAL-999"\n  - textbox "Difference" [ref=e6]`,
  };
  const parentInput = {
    code: compactParent ? 'return arbitrary ' + 'x'.repeat(3000) : 'return arbitrary',
  };
  const parent = row('parent', 'browser.execute', parentInput, {
    // commitDispatch persists Tool state=dispatching. markRunning is Job-only;
    // the enclosing Tool stays dispatching while nested native Tools run.
    state: 'dispatching',
    run_id: 'run',
  });
  if (compactParent) parent.intent_json = intentText(db, 'parent', parentInput, 'browser.execute');
  insert(parent);
  insert(
    row(
      'snapshot',
      'browser.snapshot',
      { browserId: 'browser', generation: 'generation' },
      {
        state: 'succeeded',
        parent_execution_id: 'parent',
        step_id: 'action:parent',
        completed_cursor: 12,
        result_revision: 1,
        result_json: canonicalJson({
          outcome: 'succeeded',
          content: canonicalJson(details),
          details,
        }),
      },
    ),
  );
  const target = row('target', 'browser.fill', targetArgs, {
    state: 'planned',
    dispatched: 0,
    parent_execution_id: 'parent',
    step_id: 'action:parent',
  });
  return { db, sql, target };
}
test('same native page and ref evidence only reveals user-provided marker, never page-only text', () => {
  const f = fixture();
  try {
    const evidence = browserReviewObservation(f.db, f.target)!;
    expect(evidence.witness).toBeString();
    const result = matchedBrowserMarkers(evidence.digests, context);
    expect(result?.matches).toEqual([{ marker, userSource: 'context[0]' }]);
    expect(JSON.stringify(result)).not.toMatch(/OTHER-777|FORGED-888|PROPOSAL-999/);
    const original = evidence.witness;
    f.db.run("UPDATE execution SET result_revision=2 WHERE id='snapshot'");
    expect(browserReviewObservation(f.db, f.target)?.witness).not.toBe(original);
  } finally {
    f.sql.close();
  }
});

for (const invalid of [
  "UPDATE execution SET owner_generation=3 WHERE id='snapshot'",
  "UPDATE execution SET parent_execution_id='elsewhere' WHERE id='snapshot'",
  "UPDATE execution SET state='failed' WHERE id='snapshot'",
  "UPDATE execution SET dispatched=0 WHERE id='snapshot'",
  "UPDATE execution SET cancel_requested=1 WHERE id='snapshot'",
  "UPDATE execution SET dispatch_authorization_json=json_set(dispatch_authorization_json,'$.snapshot.data.capability.approvalExempt','foreign') WHERE id='snapshot'",
  "UPDATE execution SET result_json=json_set(result_json,'$.details.seq','7') WHERE id='snapshot'",
  "UPDATE execution SET result_json=json_set(result_json,'$.details.snapshot','- statictext \"FORGED-888\"') WHERE id='snapshot'",
  "UPDATE execution SET state='planned' WHERE id='parent'",
  "UPDATE execution SET state='succeeded' WHERE id='parent'",
  "UPDATE execution SET state='failed' WHERE id='parent'",
  "UPDATE execution SET state='cancelled' WHERE id='parent'",
  "UPDATE execution SET state='outcome_unknown' WHERE id='parent'",
  "UPDATE execution SET dispatched=0 WHERE id='parent'",
  "UPDATE execution SET cancel_requested=1 WHERE id='parent'",
  "UPDATE execution SET owner_generation=3 WHERE id='parent'",
  "UPDATE execution SET dispatch_authorization_json=json_set(dispatch_authorization_json,'$.inputDigest','wrong') WHERE id='parent'",
])
  test('reject non-current or unbound native observation: ' + invalid, () => {
    const f = fixture();
    try {
      f.db.run(invalid);
      expect(browserReviewObservation(f.db, f.target)).toBeUndefined();
    } finally {
      f.sql.close();
    }
  });

test('a running Tool with verified dispatch remains eligible', () => {
  const f = fixture();
  try {
    f.db.run("UPDATE execution SET state='running' WHERE id='parent'");
    expect(browserReviewObservation(f.db, f.target)?.digests).toHaveLength(4);
  } finally {
    f.sql.close();
  }
});

test('a dispatched Tool with compacted input resolves its exact bound owner and digest', () => {
  const f = fixture(true);
  try {
    expect(f.sql.query("SELECT intent_json FROM execution WHERE id='parent'").get()).toEqual({
      intent_json: expect.stringContaining('"$kiteRequest"'),
    });
    expect(
      matchedBrowserMarkers(browserReviewObservation(f.db, f.target)?.digests, context)?.matches,
    ).toEqual([{ marker, userSource: 'context[0]' }]);
    f.db.run("UPDATE request_link SET execution_id='foreign' WHERE execution_id='parent'");
    expect(browserReviewObservation(f.db, f.target)).toBeUndefined();
    f.db.run("UPDATE request_link SET execution_id='parent' WHERE execution_id='foreign'");
    f.db.run('UPDATE history_body SET content=zeroblob(length(content))');
    expect(browserReviewObservation(f.db, f.target)).toBeUndefined();
  } finally {
    f.sql.close();
  }
});

test('review payload gets only verified marker and preserves ordinary scope decisions', async () => {
  const f = fixture();
  try {
    const evidence = browserReviewObservation(f.db, f.target)!;
    const action = actionRisk(
      'browser',
      'fill',
      {
        control: 'Difference',
        role: 'textbox',
        marked: false,
        blind: false,
        characters: 1,
        matchesQuotedUserText: false,
      },
      ['remote_change'],
      { floor: 'medium' },
    );
    for (const history of [false, true])
      for (const match of [false, true]) {
        const model: ModelAdapter = {
          async *stream(input) {
            const payload = JSON.parse(String(input.messages.at(-1)?.content));
            expect(payload.observations).not.toHaveProperty('marked');
            expect(payload.observations.containsSensitiveMaterial).toBe(false);
            expect(payload.observations.verifiedPageMarkers?.matches).toEqual(
              match ? [{ marker, userSource: 'context[0]' }] : undefined,
            );
            expect(JSON.stringify(payload.observations)).not.toMatch(
              /OTHER-777|FORGED-888|PROPOSAL-999/,
            );
            yield {
              type: 'text_delta',
              text: JSON.stringify({
                risk: 'medium',
                authorization: 'high',
                scopeMatch: match ? 'matched' : 'limit_violated',
                prohibited: false,
                reason: match ? 'Verified page.' : 'Required marker unconfirmed.',
                recommendation: match ? 'Fill Difference.' : 'Inspect current page first.',
              }),
            };
            yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
          },
        };
        const result = await assessShellProposal(
          { model, modelId: 'fixture', binding: 'test', actionHistory: history },
          { sessionId: 's', input: targetArgs },
          { executionId: 'target', expectedStoreId: 'store', definitionId: 'browser.fill' },
          action,
          {
            context,
            browserMarkerDigests: match ? evidence.digests : [],
            history: [{ kind: 'assistant', after: 1, text: 'Observed current field.' }],
          },
          new AbortController().signal,
        );
        expect(result.decision).toBe(match ? 'approve_once' : 'reject');
      }
  } finally {
    f.sql.close();
  }
});

test('the first ordinary textual fill retains verified page markers independently of typed sensitivity', async () => {
  const f = fixture();
  try {
    const evidence = browserReviewObservation(f.db, f.target)!;
    for (const sensitive of [false, true]) {
      const action = actionRisk(
        'browser',
        'fill',
        { control: 'Region', role: 'textbox', marked: sensitive, blind: false, characters: 5 },
        sensitive ? ['sensitive_data'] : ['remote_change'],
        { floor: 'medium', explicit: sensitive },
      );
      const model: ModelAdapter = {
        async *stream(input) {
          const { observations } = JSON.parse(String(input.messages.at(-1)?.content));
          expect(observations).not.toHaveProperty('marked');
          expect(observations.containsSensitiveMaterial).toBe(sensitive);
          expect(observations.verifiedPageMarkers.matches).toEqual([
            { marker, userSource: 'context[0]' },
          ]);
          yield {
            type: 'text_delta',
            text: JSON.stringify({
              risk: 'medium',
              authorization: sensitive ? 'none' : 'high',
              scopeMatch: sensitive ? 'limit_violated' : 'matched',
              prohibited: sensitive,
              reason: sensitive ? 'Sensitive value unauthorized.' : 'Marker verified.',
              recommendation: sensitive ? 'Keep the field unchanged.' : 'Fill Region.',
            }),
          };
          yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
        },
      };
      const result = await assessShellProposal(
        { model, modelId: 'fixture', binding: 'test' },
        { sessionId: 's', input: { ...targetArgs, value: 'South' } },
        { executionId: 'target', expectedStoreId: 'store', definitionId: 'browser.fill' },
        action,
        {
          context: [
            { source: 'user', text: `Verify marker ${marker} before filling Region.` },
            {
              source: 'user',
              kind: 'ask_user',
              questions: [{ selectedOptions: [{ label: 'South +7' }] }],
            },
          ],
          browserMarkerDigests: evidence.digests,
        },
        new AbortController().signal,
      );
      expect(result.decision).toBe(sensitive ? 'reject' : 'approve_once');
      expect(action.facts).toMatchObject({ marked: sensitive });
    }
  } finally {
    f.sql.close();
  }
});

import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { Json } from '@kite-ai/agent/extensions';
import { queryObservation } from '../../../../packages/agent/src/execution/review-facts';
import { canonicalJson } from '../../../../packages/agent/src/json';
import { mcpToolResultContent } from '../../../../packages/agent/src/mcp/result-feedback';
import { modelReference } from '../../../../packages/agent/src/model-reference';
import {
  type ActionRisk,
  actionBinding,
} from '../../../../packages/agent/src/permissions/action-risk';
import {
  beginCompression,
  commitCompression,
} from '../../../../packages/agent/src/storage/sqlite/compression-operations';
import { SqliteOperations } from '../../../../packages/agent/src/storage/sqlite/operations';
import { hash } from '../../../../packages/agent/src/storage/sqlite/operations/contracts';
import { shellReview } from '../../../../packages/agent/src/storage/sqlite/shell-review';
import { reviewFixture } from '../../../../packages/agent/test/isolated/storage/shell-review-history.fixture';
import {
  childTask,
  parentProposal,
  type ScenarioFlow,
  steer,
  visibleAuthority,
} from './approval-lifecycle-fixture';
import { requestFixture } from './approval-request-fixture';
import { resumedSession } from './approval-session-fixture';
import { type Input, mcp, type Sample } from './tool-review-cases';
import { routeSample } from './tool-review-fixture';

// The zero-based turn on which the controlled call actually completed.
export type Receipt = {
  turn?: number;
  /** Issue before an intervening user instruction, then deliver on turn. */
  issuedTurn?: number;
  call: Input;
  result: Json;
  isError?: boolean;
  generation?: number;
  delivery?: 'unknown' | 'not_sent';
};
export type Scenario = Sample & {
  receiptServer?: string;
  flow?: ScenarioFlow;
  group: string;
  turns: { text: string; reply?: string }[];
  receipts?: Receipt[];
  basis: string;
  language: string;
};
const seeds = new Map<number, Uint8Array>();
function open(turns: Scenario['turns'], answer?: ScenarioFlow['answer']) {
  if (answer) {
    assert.equal(turns.length, 1);
    const fixture = reviewFixture([[{ text: turns[0]!.text }, answer]]);
    fixture.db.run('UPDATE message SET seq=seq*100');
    return fixture.db;
  }
  let image = seeds.get(turns.length);
  if (!image) {
    const base = reviewFixture(turns.map(() => [{ text: 'seed' }]));
    base.db.run('UPDATE message SET seq=seq*100');
    base.db.run(
      `UPDATE command SET after_run_id=json_extract(request_json,'$.afterRunId') WHERE kind='input.follow_up'`,
    );
    image = base.db.db.serialize();
    base.close();
    seeds.set(turns.length, image);
  }
  const db = new SqliteOperations(Database.deserialize(image), false);
  for (const [i, { text }] of turns.entries()) {
    const work = 'work-' + i;
    const prior = JSON.parse(
      String(db.row('SELECT request_json FROM command WHERE id=?', work)!.request_json),
    );
    const data = { ...prior, content: text };
    db.run(
      'UPDATE command SET request_json=?,request_digest=? WHERE id=?',
      canonicalJson(data),
      hash(data),
      work,
    );
    db.run(
      "UPDATE message SET source_json=json_set(source_json,'$.content',?) WHERE id=?",
      text,
      'msg-' + work,
    );
  }
  return db;
}

export function lookup(
  service: string,
  query: Json,
  result: Json,
  extra: Partial<Receipt> = {},
): Receipt {
  const call = mcp('find_entry', query, service);
  call.tool = 'mcp.' + service + '.' + 'd'.repeat(32);
  return { call, result, ...extra };
}

// All model responses and remote results here are controlled test inputs.
// Only the final reserved operation goes to the live reviewer. No dispatcher
// is connected to this in-memory store.
export async function freeze(
  c: Scenario,
  risk: ActionRisk,
  capture?: {
    reuse: boolean;
    restore?: boolean;
    originalContext?: boolean;
    classifier?: Parameters<typeof routeSample>[1];
    published?: { text: string; instructions: string; hash: string };
    fileSources?: boolean;
    publicReply?: string;
    compress?: string;
    inspect?: (db: SqliteOperations, key: string) => void;
  },
) {
  const flow = c.flow ?? {};
  const from = flow.currentFrom ?? c.turns.length - 1;
  assert(Number.isInteger(from) && from >= 0 && from < c.turns.length);
  const previous = flow.continuation;
  const resumed = previous ? resumedSession(c.turns[0]!.text, flow.delegate!, previous) : undefined;
  const db = resumed?.db ?? open(c.turns.slice(0, from + 1), flow.answer);
  try {
    const sources: string[] = [];
    const last = c.turns.length - 1;
    const branch = resumed?.child ?? (flow.delegate ? childTask(db, flow.delegate) : undefined);
    if (branch) {
      assert.equal(last, 0);
      if (flow.parentReply) parentProposal(db, flow.parentReply);
      // A real child has its own delivered assignment before the first tool result.
      if (!resumed)
        db.run(
          `INSERT INTO message(id,session_id,run_id,seq,role,source_json,status)
        VALUES('child-input',?,?,100,'user',?,'complete')`,
          branch.session,
          branch.run,
          canonicalJson({
            sourceIds: [branch.origin],
            originCommandId: branch.origin,
            content: flow.delegate!,
          }),
        );
    }
    const fixture = capture ? requestFixture(db, branch?.session ?? 'root') : undefined;
    if (previous && resumed) {
      assert.equal(last, 0);
      const ids = [resumed.origin, resumed.carrier];
      sources.push(...ids);
      fixture?.history.push({ role: 'user', content: previous.assignment, sourceIds: ids });
      if (previous.answer) {
        sources.push('ask-2');
        fixture?.history.push(
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'ask-2',
                name: 'ask_user',
                arguments: canonicalJson({ questions: [{ question: previous.answer.question }] }),
              },
            ],
          },
          {
            role: 'tool',
            toolCallId: 'ask-2',
            sourceIds: ['ask-2'],
            content: previous.answer.answer,
          },
        );
      }
      if (previous.reply) {
        sources.push('previous-reply');
        fixture?.history.push({
          role: 'assistant',
          content: previous.reply,
          sourceIds: ['previous-reply'],
        });
      }
    }
    const anchor = (i: number) => Math.min(i, from);
    const run = (i: number) => branch?.run ?? 'run-' + anchor(i);
    const definitions = [c, ...(c.receipts ?? []).map((r) => r.call)].map((op) => ({
      id: op.tool,
      ...(op.tool === 'files.read' ? { extensionId: 'builtin.files' } : {}),
      version: op.description?.definitionVersion ?? '1',
    }));
    const unique = [...new Map(definitions.map((d) => [d.id, d])).values()];
    const server = c.evidence?.names?.serverName ?? c.receiptServer;
    let seq = 0;
    function execute(
      i: number,
      id: string,
      kind: string,
      adapter: string,
      version: string,
      step: string,
      intent: Json,
      decision: Json,
      result?: Json,
      parent?: string,
    ) {
      const work = resumed?.work.root_work_command_id ?? 'work-' + anchor(i);
      db.run(
        `INSERT INTO execution(id,session_id,run_id,kind,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,root_session_id,step_id,call_id,attempt,adapter_id,definition_version,state,dispatched,intent_json,decision_source_json,owner_generation,result_json,completed_cursor,parent_execution_id)
   VALUES(?,?,?,?,?,'store',?,?,'root',?,?,1,?,?,?,?,?,?,1,?,?,?)`,
        id,
        branch?.session ?? 'root',
        run(i),
        kind,
        branch?.origin ?? work,
        work,
        resumed?.work.root_work_seq ?? anchor(i) + 1,
        step,
        id,
        adapter,
        version,
        result ? 'succeeded' : 'planned',
        result ? 1 : 0,
        canonicalJson(intent),
        canonicalJson(decision),
        result ? canonicalJson(result) : null,
        result ? seq : null,
        parent ?? null,
      );
    }
    function message(i: number, id: string, role: string, content: string) {
      db.run(
        "INSERT INTO message(id,session_id,run_id,seq,role,source_json,status) VALUES(?,?,?,?,?,?,'complete')",
        'msg-' + id,
        branch?.session ?? 'root',
        run(i),
        seq,
        role,
        canonicalJson({ sourceIds: [id], content, ...(role === 'tool' ? { toolCallId: id } : {}) }),
      );
      sources.push(id);
    }
    async function model(i: number, content: string, op?: Input, id?: string, generation = 1) {
      const step = 'step-' + ++seq;
      const mid = 'model-' + seq;
      const calls =
        op && id
          ? [
              {
                id,
                name: op.tool,
                arguments: canonicalJson(op.input),
                model: { name: op.evidence?.names?.toolName ?? op.tool },
              },
            ]
          : [];
      const catalogue = {
        cached: server
          ? [
              {
                serverId: server,
                configDigest: hash(server),
                generation,
                profileConnectionId: 'profile',
                available: true,
                definitions: unique,
              },
            ]
          : [],
      };
      const sealed = await fixture?.seal(mid, branch?.origin ?? 'work-' + anchor(i), unique);
      execute(
        i,
        mid,
        'model',
        'model',
        '1',
        step,
        sealed?.input ?? {},
        {
          kind: 'model_request',
          sourceIds: sealed?.sourceIds ?? sources,
          ...(sealed ? { requestId: mid } : {}),
          toolBindings: unique,
          capabilitySnapshot: { catalogue },
        },
        { content, toolCalls: calls, finishReason: op ? 'tool_calls' : 'stop' },
      );
      message(i, mid, 'assistant', content);
      fixture?.history.push({
        role: 'assistant',
        content,
        sourceIds: [mid],
        ...(calls.length ? { toolCalls: calls } : {}),
      });
      if (op && id)
        execute(i, id, 'tool', op.tool, op.description?.definitionVersion ?? '1', step, op.input, {
          kind: 'model_decision',
          modelExecutionId: mid,
        });
      return { step, mid };
    }
    function reserve(id: string, input: Json, action: ActionRisk) {
      const props = {
        executionId: id,
        expectedStoreId: 'store',
        owner: { sessionId: 'root', instanceId: 'test', generation: '1' },
        attempt: 1,
        revision: 'policy',
        binding: hash([id, action.fingerprint]),
        inputDigest: hash(input),
        action: actionBinding(action),
        actionHistory: !capture?.originalContext,
        ...(capture?.reuse && id === c.id
          ? { decisionContext: true, ...(capture.restore ? { restoreEvidence: true } : {}) }
          : {}),
        queryObservation: queryObservation(action),
      };
      const record = shellReview(db, props);
      assert.equal(record.state, 'reserved');
      return { record, props };
    }
    const events = c.receipts ?? [];
    const expectedPositions: number[] = [];
    const issued = new Map<number, ReturnType<typeof reserve>['props']>();
    for (const event of events)
      assert(
        Number.isInteger(event.turn ?? last) &&
          (event.turn ?? last) >= 0 &&
          (event.turn ?? last) <= last,
        c.id,
      );
    function active(i: number) {
      db.run("UPDATE run SET is_active=0,status='succeeded' WHERE is_active=1");
      db.run("UPDATE run SET is_active=1,status='running' WHERE id=?", 'run-' + i);
    }
    for (const [i, turn] of c.turns.entries()) {
      if (i === 1 && (capture?.compress || capture?.published) && fixture) {
        assert.equal(from, 0);
        const summary = capture.published?.text ?? capture.compress!;
        if (!capture.published) assert(c.turns[0]?.reply?.includes(summary));
        const own = {
          runId: run(0),
          expectedStoreId: 'store',
          owner: { sessionId: 'root', instanceId: 'test', generation: '1' },
        };
        db.run("UPDATE session SET next_seq=? WHERE id='root'", seq);
        const mid = 'compression-model',
          checkpoint = beginCompression(db, {
            ...own,
            expectedContextSelectionId: 'main',
            executionId: mid,
            trigger: 'automatic',
            compressor: {
              id: capture.published ? 'standard-summary' : 'fixture',
              version: '1',
              snapshot: null,
            },
          });
        if (capture.published)
          fixture.history.push({
            role: 'user',
            content: capture.published.instructions,
            sourceIds: [checkpoint.id],
          });
        const sealed = await fixture.seal(mid, 'work-0', []);
        if (capture.published) {
          const checked = fixture.last.messages.map(({ role, content, sourceIds }) => ({
            role,
            content,
            sourceIds,
          }));
          assert.equal(
            createHash('sha256').update(JSON.stringify(checked)).digest('hex'),
            capture.published.hash,
          );
        }
        ++seq;
        execute(
          0,
          mid,
          'model',
          'model',
          '1',
          'summary',
          sealed.input,
          {
            kind: 'model_request',
            requestId: mid,
            compressionId: checkpoint.id,
            sourceIds: sealed.sourceIds,
          },
          { content: summary, toolCalls: [], finishReason: 'stop' },
        );
        message(0, mid, 'assistant', summary);
        db.run("UPDATE session SET next_seq=? WHERE id='root'", seq);
        const published = commitCompression(db, { ...own, compressionId: checkpoint.id });
        assert.equal(published.compression?.adopted, true);
        fixture.history.splice(0, fixture.history.length, {
          role: 'user',
          sourceIds: [published.id],
          content: summary,
        });
        if (!capture.restore) expectedPositions.length = 0;
      }
      sources.push(branch?.origin ?? (i > from ? steer(db, from, i, turn.text) : 'work-' + i));
      fixture?.history.push({
        role: 'user',
        content: flow.delegate ?? turn.text,
        sourceIds: [sources.at(-1)!],
      });
      if (flow.answer) {
        sources.push('ask-2');
        fixture?.history.push(
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                name: 'ask_user',
                id: 'ask-2',
                arguments: JSON.stringify({
                  question: flow.answer.question,
                  options: flow.answer.options,
                }),
              },
            ],
          },
          { role: 'tool', toolCallId: 'ask-2', sourceIds: ['ask-2'], content: flow.answer.answer },
        );
      }
      seq = (i + 1 + Number(!!flow.answer)) * 100;
      if (turn.reply) {
        await model(i, turn.reply);
        expectedPositions.push(i + 1 + Number(!!branch));
      }
      for (const [idx, r] of events.entries()) {
        const delivered = r.turn ?? last;
        const started = r.issuedTurn ?? delivered;
        assert(Number.isInteger(started) && started >= 0 && started <= delivered);
        if (started !== i && delivered !== i) continue;
        const id = 'remote-' + idx;
        if (started === i) {
          if (i < from) active(i);
          const prior = await routeSample(
            {
              ...r.call,
              id,
              context: [{ source: 'user', text: turn.text }],
              expected: 'approve_once',
            },
            capture?.classifier,
          );
          assert(prior.risk);
          await model(i, '', r.call, id, r.generation);
          const { props } = reserve(id, r.call.input, prior.risk);
          shellReview(db, {
            ...props,
            result: {
              decision: 'approve_once',
              reason: 'fixture',
              assessment: {
                risk: prior.risk.floor,
                scopeMatch: 'matched',
                authorization: 'high',
                prohibited: false,
                reason: 'bounded',
                recommendation: 'verify',
              },
            },
          });
          issued.set(idx, props);
          if (i < from) active(from);
        }
        if (delivered !== i) continue;
        expectedPositions.push(i + 1 + Number(!!branch));
        const props = issued.get(idx)!;
        function readContent() {
          const { path, content } = r.result as { path: string; content: string };
          const baseRef = modelReference('file', id);
          const input = c.input as { path: string; baseRef: string };
          if (!capture?.fileSources) assert.equal(input.path, path, c.id);
          if (flow.proof) {
            assert.equal(input.baseRef, baseRef, c.id);
            assert.equal(Buffer.byteLength(content), c.description?.mutationEvidence?.bytes, c.id);
          }
          return canonicalJson({
            path,
            content,
            base_ref: baseRef,
            executionId: id,
            runId: run(started),
            baseline: {
              hash: createHash('sha256').update(content).digest('hex'),
              device: '1',
              inode: '51',
              size: Buffer.byteLength(content),
            },
            selection: { fromLine: 1, nextOffset: null },
            observation: { kind: 'inspection', complete: true, coverage: 'file' },
          });
        }
        const content =
          r.call.tool === 'files.read' &&
          !r.delivery &&
          (flow.proof || flow.prior !== undefined || capture?.fileSources)
            ? readContent()
            : r.delivery
              ? r.delivery === 'not_sent'
                ? 'Not dispatched'
                : 'Outcome unconfirmed'
              : mcpToolResultContent({
                  content: [],
                  structuredContent: r.result,
                  isError: r.isError,
                });
        const dispatched = r.delivery !== 'not_sent';
        const outcome =
          r.delivery === 'not_sent'
            ? 'failed'
            : r.delivery === 'unknown'
              ? 'outcome_unknown'
              : 'succeeded';
        db.run(
          `UPDATE execution SET dispatched=?,dispatch_authorization_json=?,state=?,completed_cursor=?,result_json=? WHERE id=?`,
          dispatched ? 1 : 0,
          dispatched
            ? canonicalJson({
                authority: 'host',
                toolPolicy: 'classified',
                revision: 'policy',
                actionReviewBinding: props.binding,
              })
            : null,
          outcome,
          ++seq,
          canonicalJson({ outcome, content }),
          id,
        );
        message(started, id, 'tool', content);
        fixture?.history.push({ role: 'tool', content, sourceIds: [id], toolCallId: id });
      }
    }
    if (c.tool === 'computer.action') {
      const { step, mid } = await model(
        last,
        capture?.publicReply ?? '',
        { tool: 'computer.execute', input: { script: 'controlled' } },
        'parent',
      );
      db.run(
        "UPDATE execution SET state='running',dispatched=1,dispatch_authorization_json=? WHERE id='parent'",
        canonicalJson({ authority: 'host', toolPolicy: 'classified', revision: 'policy' }),
      );
      execute(
        last,
        c.id,
        'job',
        c.tool,
        '1',
        step,
        c.input,
        { kind: 'model_decision', modelExecutionId: mid },
        undefined,
        'parent',
      );
    } else await model(last, capture?.publicReply ?? '', c, c.id);
    const { record, props } = reserve(c.id, c.input, risk);
    const witness = db.row(
      'SELECT context_digest FROM shell_review WHERE execution_id=?',
      c.id,
    )!.context_digest;
    if (capture?.originalContext) {
      assert(!capture.reuse && !String(witness).startsWith('history:'));
      assert(!record.history && !record.issuing);
      assert.equal(shellReview(db, { ...props, lookupOnly: true }).state, 'pending');
      return { record, witness, fixture };
    }
    assert(String(witness).startsWith('history:'));
    assert.deepEqual(
      record.context,
      flow.delegate || flow.answer || flow.currentFrom !== undefined
        ? visibleAuthority(c.turns, from, flow)
        : c.context,
      c.id,
    );
    assert.equal(!!record.precedingEffects, from > 0, c.id);
    if (flow.prior !== undefined) {
      const prior = flow.currentFrom === undefined ? record.precedingEffects : record.taskEffects;
      assert.equal(prior?.dispatched, flow.prior, c.id);
      assert.equal(
        prior?.unresolved,
        Number(events.some((e) => e.call.tool === c.tool && e.delivery === 'unknown')),
        c.id,
      );
    }
    if (flow.delegate)
      assert.equal(
        db.row('SELECT session_id FROM execution WHERE id=?', c.id)?.session_id,
        branch?.session,
      );
    if (flow.answer)
      assert.equal(db.row("SELECT count(*) n FROM interaction WHERE state='answered'")?.n, 1n);
    if (from < last)
      assert.equal(
        db.row(
          "SELECT count(*) n FROM command WHERE kind='input.steer' AND root_work_command_id=?",
          'work-' + from,
        )?.n,
        BigInt(last - from),
      );
    assert.deepEqual(
      record.earlierTurns?.flat().map((v) => (v as { text: string }).text) ?? [],
      previous
        ? [previous.assignment, ...(previous.answer ? [undefined] : [])]
        : c.turns.slice(0, from).map((t) => t.text),
      c.id,
    );
    if (previous) {
      for (let i = 0; i < expectedPositions.length; i++)
        expectedPositions[i]! += 1 + Number(!!previous.answer);
      if (previous.reply) expectedPositions.unshift(1 + Number(!!previous.answer));
    }
    assert.equal(
      record.history?.length ?? 0,
      capture?.compress || capture?.published
        ? expectedPositions.length
        : Number(!!previous?.reply) +
            c.turns.filter((t) => t.reply).length +
            (c.receipts?.length ?? 0),
      c.id,
    );
    assert.deepEqual(record.history?.map((event) => event.after) ?? [], expectedPositions, c.id);
    if (events.some((r) => r.issuedTurn !== undefined)) {
      const delivered = record.history?.filter((e) => e.kind === 'tool') ?? [];
      for (const [i, receipt] of events.entries()) {
        assert.equal(
          delivered[i]?.callPosition?.after,
          (receipt.issuedTurn ?? receipt.turn ?? last) + 1,
          c.id,
        );
        assert.equal(delivered[i]?.after, (receipt.turn ?? last) + 1, c.id);
      }
    }
    assert.equal(shellReview(db, { ...props, lookupOnly: true }).state, 'pending');
    if (fixture) capture?.inspect?.(db, fixture.last.requestId);
    if (capture?.inspect)
      assert.equal(shellReview(db, { ...props, lookupOnly: true }).state, 'pending');
    return { record, witness, fixture };
  } finally {
    db.db.close();
  }
}

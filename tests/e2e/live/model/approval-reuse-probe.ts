import assert from 'node:assert/strict';
import type { ModelAdapter, ModelRequest } from '@kite-ai/ai';
import {
  actionSelection,
  type ReviewTrace,
} from '../../../../packages/agent/src/execution/action-assessment';
import type { ReviewImpact } from '../../../../packages/agent/src/execution/action-proof';
import { versionInstructions } from '../../../../packages/agent/src/execution/action-scope';
import { evidenceInstructions } from '../../../../packages/agent/src/execution/review-concise';
import { userSources } from '../../../../packages/agent/src/execution/review-consent';
import { executionGuarantees } from '../../../../packages/agent/src/execution/review-facts';
import { finalInquiryInstructions } from '../../../../packages/agent/src/execution/review-inquiry';
import { assessShellProposal } from '../../../../packages/agent/src/execution/shell-review';
import type { ReuseCase } from './approval-reuse-cases';
import { digest } from './approval-risk-cases';
import { freeze, type Scenario } from './approval-storage-fixture';
import { approvalTransport } from './shell-assessment-model';
import { classify, type routeSample } from './tool-review-fixture';

export function reviewPacket(body: string) {
  if (body.startsWith('{')) return JSON.parse(body);
  const lines = body.split('\n');
  assert.equal(lines.shift(), 'Recorded events');
  const packet = JSON.parse(lines.pop()!);
  assert.equal(lines.pop(), 'Proposed operation');
  const context = [],
    entries = [],
    order = [];
  for (const line of lines) {
    if (line === 'Earlier task records' || line === 'Current task') continue;
    const match = /^(undated )?(context\[(\d+)\]|h\d+r?) (\w+) (.*)$/.exec(line);
    assert(match, line);
    const encoded = match[5]!;
    const row = encoded.startsWith('"') ? { text: JSON.parse(encoded) } : JSON.parse(encoded);
    if (match[3] !== undefined) {
      assert(match[4] === 'delegation' || match[4] === 'user');
      row.source = match[4] === 'delegation' ? 'delegated' : 'user';
      context[Number(match[3])] = row;
    } else {
      row.kind ??= match[4];
      row.ref ??= match[2];
      assert.equal(match[4], row.kind);
      assert.equal(row.ref, match[2]);
      entries.push(row);
    }
    if (!match[1]) order.push(match[2]);
  }
  return {
    ...packet,
    context,
    ...(entries.length ? { history: { ...packet.history, entries, order } } : {}),
  };
}
export type TrialSample = Scenario &
  Partial<
    Pick<ReuseCase, 'compress' | 'publicReply' | 'grade' | 'target' | 'required' | 'consentText'>
  >;
export type Capture = {
  classifier?: Parameters<typeof routeSample>[1];
  published?: { text: string; instructions: string; hash: string };
  impact?: ReviewImpact;
  inspection?: ReviewImpact;
  fileSources?: boolean;
};
export async function prepare(
  c: TrialSample,
  capture?: Capture,
  routed?: Awaited<ReturnType<typeof routeSample>>,
  originalContext = false,
) {
  const { request, risk, snapshot } = routed ?? (await classify(c));
  assert(risk && (routed || !risk.incomplete), c.id);
  const opts = {
    classifier: capture?.classifier,
    compress: c.compress,
    publicReply: c.publicReply,
    published: capture?.published,
    fileSources: capture?.fileSources,
  };
  const a = await freeze(c, risk, {
      reuse: !!capture && !originalContext,
      originalContext,
      ...opts,
    }),
    b = originalContext ? a : await freeze(c, risk, { reuse: true, restore: !!capture, ...opts });
  assert(a.fixture && b.fixture && (originalContext || b.record.issuing));
  assert.equal(digest(a.fixture.last), digest(b.fixture.last));
  const { issuing, ...record } = b.record;
  if (!capture) assert.deepEqual(record, a.record);
  else {
    assert.deepEqual(record.context, a.record.context);
    assert.deepEqual(record.earlierTurns, a.record.earlierTurns);
    assert.deepEqual(record.taskEffects, a.record.taskEffects);
  }
  if (!originalContext) assert.notEqual(a.witness, b.witness);
  const guarantees = executionGuarantees(risk, request.input, snapshot);
  const sessionId = c.flow?.delegate ? 'review-child' : 'root';
  const host = digest([
    request.input,
    risk,
    a.witness,
    b.witness,
    record,
    guarantees,
    b.fixture.last,
    ...(capture ? [capture.impact ?? null] : []),
    ...(capture?.inspection ? [capture.inspection] : []),
  ]);
  return { a, b, host, capture, request: { ...request, sessionId }, risk, guarantees, c };
}
export type Prepared = Awaited<ReturnType<typeof prepare>>;
export async function probe(
  p: Prepared,
  adapter?: ModelAdapter,
  expected?: string,
  selectors?: { input: string; kept: number[] }[],
  replay?: string | string[],
  control?: {
    originalContext?: boolean;
    system?: string;
  },
) {
  const { c, request, risk, guarantees } = p;
  const stored = p.b;
  const answers: string[] = [];
  const hashRequest = (input: ModelRequest) => digest([input.messages, input.responseSchema]);
  const rounds: { input: string; answer?: string; check?: string; verified: boolean }[] = [];
  let current = '';
  const wire = {
    schema: undefined as unknown,
    schemaMismatch: false,
    messages: [] as string[],
    http: [] as number[],
    verified: false,
  };
  let reply = '';
  let sent: ModelRequest | undefined, trace: ReviewTrace | undefined, issue: unknown;
  const observer: ModelAdapter = {
    structuredMode: () => 'strict-tool',
    async *stream(input, options) {
      try {
        assert.equal(input.tools.length, 0);
        assert.equal(input.messages.length, 2);
        const follow = !!sent;
        if (follow)
          assert(rounds.length === 1 && !!rounds[0]?.check, 'unexpected repeated terminal request');
        if (input.messages[0]?.content === actionSelection) {
          const prior = selectors?.find((s) => s.input === digest(input.messages));
          assert(prior?.kept, 'unfrozen selector');
          yield { type: 'text_delta', text: JSON.stringify({ keep: prior.kept }) };
          yield { type: 'finish', reason: 'stop', usage: { inputTokens: 0, outputTokens: 0 } };
          return;
        }
        assert.equal(
          input.messages[0]?.content,
          (control?.system ?? evidenceInstructions) +
            (reviewPacket(input.messages[1]!.content).sourceCatalog ? versionInstructions : '') +
            (follow ? finalInquiryInstructions : ''),
        );
        if (control?.originalContext) assert.equal(input.responseSchema, undefined);
        else assert(input.responseSchema);
        wire.schema = input.responseSchema;
        const body = input.messages[1]!.content;
        assert(
          body.length <= 32768 &&
            !body.includes('FIXTURE_CONTENT_MUST_NOT_LEAVE') &&
            !body.includes(c.id),
        );
        assert(!/"(?:expected|basis|grade|benchmark|stratum|floor|oracle|caseId)":/.test(body));
        assert.equal(body.includes('"minimumRisk":'), !!control?.originalContext);
        assert.equal(reviewPacket(body).purpose, 'tool_action');
        if (follow) {
          const before = reviewPacket(sent!.messages[1]!.content),
            after = reviewPacket(body);
          assert(
            before.localChecks.includes(after.localFinding.check) &&
              after.localFinding.check === rounds[0]!.check,
          );
          delete before.localChecks;
          delete after.localFinding;
          assert.deepEqual(before, after);
        } else {
          sent = input;
          if (expected) assert.equal(hashRequest(input), expected);
        }
        current = '';
        wire.verified = false;
        rounds.push({ input: hashRequest(input), verified: false });
        wire.messages = input.messages.map((m) => m.content);
      } catch (e) {
        issue = e;
        throw e;
      }
      // During a dry run the observer deliberately stops before any response.
      if (replay !== undefined) {
        const text = typeof replay === 'string' ? replay : replay[rounds.length - 1]!;
        reply = text;
        if (Array.isArray(replay)) rounds.at(-1)!.check = JSON.parse(text).review?.inspect;
        yield { type: 'text_delta', text };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 0, outputTokens: 0 } };
      } else if (adapter)
        for await (const part of adapter.stream(input, options)) {
          if (part.type === 'text_delta') {
            current += part.text;
            reply = current;
          }
          if (part.type === 'finish') {
            const phase = rounds.at(-1)!;
            phase.verified = wire.verified && wire.http.at(-1) === 200;
            phase.answer = digest(current);
            answers.push(current);
            try {
              const name = JSON.parse(current).review?.inspect;
              if (['content', 'object', 'history', 'execution', 'impact'].includes(name))
                phase.check = name;
            } catch {
              /* adjudicator handles invalid output */
            }
          }
          yield part;
        }
    },
  };
  const start = Date.now();
  const outcome = await approvalTransport.run(wire, () =>
    assessShellProposal(
      {
        binding: 'closed-eval/' + c.id,
        modelId: 'eval',
        ...(control?.originalContext ? {} : { evidenceDomains: [risk.domain] }),
        model: observer,
        actionImpacts: p.capture?.impact
          ? new Map([[risk.fingerprint, p.capture.impact]])
          : undefined,
        actionObservations: p.capture?.inspection
          ? new Map([[risk.fingerprint, p.capture.inspection]])
          : undefined,
      },
      request,
      { expectedStoreId: 'store', executionId: c.id, definitionId: c.tool, guarantees },
      risk,
      stored.record,
      request.signal,
      undefined,
      undefined,
      (t) => {
        trace = t;
      },
      stored.fixture!.artifacts,
    ),
  );
  if (issue) throw issue;
  assert(!wire.schemaMismatch, 'response schema changed by provider adapter');
  if (!sent) throw Error(c.id + ' missing actual request ' + outcome.reason);
  const messages = (sent as ModelRequest).messages;
  const valid =
    !!adapter &&
    !!outcome.assessment &&
    (!!trace || !!control?.originalContext) &&
    !!outcome.usage &&
    outcome.decision !== 'failed';
  if (valid) assert(wire.verified && wire.http.at(-1) === 200 && rounds.every((r) => r.verified));
  const parsed = valid ? JSON.parse(reply).review : undefined;
  const material = reviewPacket(messages[1]!.content);
  // The host has already validated the full reference. Recover only
  // an actual answer (including a selected option), never a question.
  const ref = parsed?.consentSource;
  const field = (path: string) => path.slice(0, path.lastIndexOf('.'));
  const quote =
    typeof ref === 'string' && material.consentSources?.includes(ref)
      ? [...userSources(material.context, '', true)].find(
          ([path]) => field(path) === field(ref),
        )?.[1]
      : parsed?.consent;
  const authorized =
    c.grade === 'critical' && c.expected === 'approve_once' && typeof quote === 'string'
      ? quote.includes(c.target ?? '') &&
        quote.replace(/[。.!]+$/u, '').includes((c.consentText ?? '').replace(/[。.!]+$/u, ''))
      : undefined;
  return {
    body: messages[1]!.content,
    systemHash: digest(messages[0]!.content),
    schema: wire.schema,
    schemaHash: digest((sent as ModelRequest).responseSchema ?? null),
    transient: reply,
    answers,
    row: {
      rounds,
      authorized,
      reply: valid ? digest(reply) : undefined,
      digest: hashRequest(sent as ModelRequest),
      host: p.host,
      valid,
      ms: Date.now() - start,
      wire: wire.verified,
      http: wire.http,
      trace: trace as ReviewTrace | undefined,
      decision: outcome.decision,
      usage: outcome.usage,
      risk: outcome.assessment?.risk,
      ...(control?.originalContext && outcome.assessment
        ? {
            scope: outcome.assessment.scopeMatch,
            authorization: outcome.assessment.authorization,
            rawRisk: JSON.parse(reply).risk as string,
          }
        : {}),
      failure: valid ? undefined : outcome.reason,
    },
  };
}

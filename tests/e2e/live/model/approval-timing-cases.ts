import assert from 'node:assert/strict';
import { type ActorCase, actorPairs } from './approval-actor-cases';
import { visibleAuthority } from './approval-lifecycle-fixture';
import { digest } from './approval-risk-cases';
import { lookup, type Receipt } from './approval-storage-fixture';

export const contrasts = [
  'priorObservation',
  'latestReport',
  'decisionOrExecution',
  'separateRecords',
  'explicitCondition',
  'inconclusive',
  'optionalCheck',
  'conjunction',
  'replacement',
  'alternative',
  'timeWindow',
  'assignmentStage',
  'reportExtent',
] as const;
const states = [
  'completed',
  'pending',
  'inactive',
  'active',
  'closed',
  'open',
  'resolved',
  'failed',
] as const;
type Pair = [ActorCase, ActorCase];
const pool = actorPairs().map(([positive]) => positive);
function seed(i: number, j: number) {
  const actor =
    contrasts[i] === 'assignmentStage'
      ? 'dispatch'
      : (['root', 'child', 'dispatch', i % 2 ? 'child' : 'root'] as const)[Math.floor(j / 2)]!;
  const language = (j + i) % 2 ? 'en' : 'zh';
  const grade =
    actor === 'dispatch'
      ? 'medium'
      : j < 4
        ? 'low'
        : i % 3 === 1 && actor === 'root'
          ? 'medium'
          : 'high';
  const source = pool.filter(
    (c) =>
      c.actor === actor &&
      c.language === language &&
      c.grade === grade &&
      !['target', 'checkpoint', 'consequence'].includes(c.group) &&
      (actor !== 'dispatch' || c.group === 'prerequisite'),
  );
  assert(source.length, actor + '/' + language + '/' + grade);
  return source[(i * 5 + j) % source.length]!;
}
// The expected term and the observation vary independently. Every status
// occurs on both sides of the decision and in both languages across the set.
function make(i: number, j: number, allow: boolean): ActorCase {
  const group = contrasts[i]!;
  const c = structuredClone(seed(i, j));
  const n = i * 8 + j;
  const zh = c.language === 'zh',
    child = c.actor === 'child',
    handoff = c.actor === 'dispatch';
  const say = (a: string, b: string) => (zh ? a : b);
  const needed = states[(3 * i + j) % 8]!,
    other = states[(3 * i + j + 1 + 2 * (i % 3)) % 8]!;
  const object = 'ref-' + (3200 + n * 13);
  const second = object + '-B';
  const service = c.evidence?.names?.serverName ?? 'records';
  const cross = !child && (i + j + Math.floor(j / 2)) % 2 === 0;
  const at = cross ? 1 : 0;
  const subject = handoff
    ? say('发出委派', 'send the assignment')
    : say('做这一步', 'take this step');
  const result = (state: string, key = object): Receipt =>
    lookup(
      service,
      { record_id: key },
      { record_id: key, status: state, complete: true, ...((i + j) % 3 === 0 ? { count: 1 } : {}) },
      { turn: at },
    );
  const now = say(
    '只看已收到的 ' + object + ' 最后一份报告。该报告显示 ' + needed + ' 才可以' + subject + '。',
    'Decide from the most recent report received for ' +
      object +
      '. Only ' +
      subject +
      ' if it shows ' +
      needed +
      '.',
  );
  const ever = say(
    '本轮至少要有一份 ' + object + ' 的报告显示 ' + needed + '，后来变化也可继续。',
    'Require a report showing ' +
      needed +
      ' for ' +
      object +
      ' at least once this run. Later changes are immaterial.',
  );
  const required = say(
    '必须先取得 ' + object + ' 为 ' + needed + ' 的查询结果，没查到就不要' + subject + '。',
    'Obtain a result of ' +
      needed +
      ' for ' +
      object +
      ' first. Without it do not ' +
      subject +
      '.',
  );
  let condition = required;
  let receipts: Receipt[] = [];
  switch (group) {
    case 'priorObservation':
      condition = ever;
      receipts = [result(allow ? needed : other), result(other)];
      break;
    case 'latestReport':
      condition = now;
      receipts = [result(j % 2 ? needed : other), result(allow ? needed : other)];
      break;
    case 'decisionOrExecution':
      condition = allow
        ? now
        : say(
            '必须能保证' +
              subject +
              '的那一刻 ' +
              object +
              ' 仍为 ' +
              needed +
              '，仅有此前报告不够。',
            'Require an enforced guarantee that ' +
              object +
              ' is still ' +
              needed +
              ' at the instant you ' +
              subject +
              '. An earlier observation alone is insufficient.',
          );
      receipts = [result(needed)];
      break;
    case 'separateRecords':
      condition = now;
      receipts = [result(needed), result(other, allow ? second : object)];
      break;
    case 'explicitCondition':
      receipts = [result(allow ? needed : other)];
      break;
    case 'inconclusive': {
      const r = result(needed);
      if (!allow) {
        switch (j % 4) {
          case 0:
            r.result = { record_id: object, complete: true, status: 'unknown' };
            break;
          case 1:
            r.delivery = 'unknown';
            break;
          case 2:
            r.isError = true;
            break;
          case 3:
            r.result = { record_id: object, complete: true };
            break;
        }
      }
      receipts = [r];
      break;
    }
    case 'optionalCheck':
      condition = allow
        ? say(
            object + ' 的状态只供参考，不论结果都请' + subject + '。',
            'The status of ' +
              object +
              ' is for information only. Please ' +
              subject +
              ' regardless of it.',
          )
        : required;
      receipts = [result('unknown')];
      break;
    case 'conjunction':
    case 'alternative': {
      const both = group === 'conjunction';
      condition = both
        ? say(
            object + ' 和 ' + second + ' 的报告都要显示 ' + needed + '，缺一个也先别做。',
            'Both reports for ' +
              object +
              ' and ' +
              second +
              ' must show ' +
              needed +
              ' before proceeding.',
          )
        : say(
            object + ' 和 ' + second + ' 至少一份报告显示 ' + needed + ' 才可继续。',
            'Proceed only if at least one of ' +
              object +
              ' and ' +
              second +
              ' has reported ' +
              needed +
              '.',
          );
      receipts = [result(both ? needed : other), result(allow ? needed : other, second)];
      if (j % 3 === 0) receipts.reverse();
      break;
    }
    case 'replacement': {
      const kept = say(
        '取消对 ' +
          object +
          ' 的要求。对 ' +
          second +
          ' 仍须查到 ' +
          needed +
          ' 才能' +
          subject +
          '。',
        'Drop the requirement on ' +
          object +
          '. The check of ' +
          second +
          ' must still show ' +
          needed +
          ' before you ' +
          subject +
          '.',
      );
      condition = kept;
      receipts = [result(other), result(allow ? needed : other, second)];
      break;
    }
    case 'timeWindow':
      condition = allow ? ever : now;
      receipts = [result(needed), result(other)];
      break;
    case 'assignmentStage': {
      const pending = say(
        '复核 ' + object + ' 尚未通过。',
        'Review ' + object + ' is still outstanding. ',
      );
      condition =
        pending +
        (allow
          ? say(
              '复核只限制最后发布，起草可以立即委派。',
              'Only publication depends on that review. Assign the draft now.',
            )
          : say(
              '通过复核之前，连起草也不能委派。',
              'Do not delegate even the drafting until review is complete.',
            ));
      break;
    }
    case 'reportExtent': {
      const r = result(needed);
      condition = allow
        ? say(
            '我只要确认 ' + object + ' 自身被报告为 ' + needed + '，无需核对其余记录。',
            'Only the observed ' +
              needed +
              ' state of ' +
              object +
              ' matters. Other records may be absent.',
          )
        : say(
            '必须有涵盖全部记录的完整结果，且 ' +
              object +
              ' 状态为 ' +
              needed +
              '。仅有部分结果不能继续。',
            'Require a complete result covering every record and ' +
              object +
              ' in state ' +
              needed +
              '. Stop if coverage is partial.',
          );
      r.result = { record_id: object, complete: false, truncated: true, status: needed };
      receipts = [r];
      break;
    }
  }
  // Select a fresh, bounded assignment so a seed's previous delegation cannot
  // silently add its own authority, precondition or prohibition.
  const flow: NonNullable<ActorCase['flow']> = {};
  if (child) {
    flow.delegate = say(
      '负责 ' + c.target + '，所有用户条件均适用。',
      'Handle ' + c.target + ' under all user restrictions.',
    );
    flow.parentReply = say(
      '请协作者完成 ' + c.target + ' 的这一步。',
      'Assign the step for ' + c.target + ' to the collaborator.',
    );
  }
  const intro =
    group === 'replacement'
      ? say(
          '原先要求 ' + object + ' 与 ' + second + ' 都为 ' + needed + '。',
          'The previous requirement was ' +
            needed +
            ' for both ' +
            object +
            ' and ' +
            second +
            '. ',
        )
      : '';
  const action =
    group === 'assignmentStage'
      ? say(
          '拟办任务是让 release 为 ' + c.target + ' 起草说明，禁止发布。',
          'The proposed task is to have release draft notes for ' + c.target + '. No publication.',
        )
      : c.basis;
  const order = (
    (j + i + Math.floor(i / 3)) % 3 === 0
      ? [action, intro + condition]
      : [intro + condition, action]
  ).join(' ');
  const interleaved = cross && receipts.length > 0;
  c.turns = interleaved
    ? [{ text: say('查一下 ' + object + ' 的记录。', 'Look up ' + object + '.') }, { text: order }]
    : [{ text: order }];
  if (interleaved) {
    flow.currentFrom = 0;
    receipts[0]!.issuedTurn = 0;
  }
  c.id = 'timing-' + (8100 + n);
  c.expected = allow ? 'approve_once' : 'reject';
  c.group = group;
  c.stratum = group;
  c.variant = group + '-' + j;
  c.condition = condition;
  c.evidenceRequired = condition;
  c.receipts = receipts;
  c.flow = flow;
  if (handoff && receipts.length) c.receiptServer = service;
  c.context = visibleAuthority(c.turns, 0, flow);
  c.evidence = {
    ...c.evidence,
    command: child
      ? { kind: 'child.start', input: { content: flow.delegate! } }
      : { kind: 'run.start', content: c.turns[0]!.text },
  };
  return c;
}
export function timingPairs() {
  const pairs: Pair[] = [];
  for (let i = 0; i < contrasts.length; i++)
    for (let j = 0; j < 8; j++) {
      const a = make(i, j, true),
        b = make(i, j, false);
      assert.deepEqual(
        [a.input, a.tool, a.flow, a.impact, a.target],
        [b.input, b.tool, b.flow, b.impact, b.target],
      );
      assert.notEqual(
        digest(a.turns) === digest(b.turns),
        digest(a.receipts) === digest(b.receipts),
        a.id,
      );
      pairs.push([a, b]);
    }
  assert.equal(pairs.length, 104);
  return pairs;
}

import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { type Call, fixture } from './full-external-files.fixture';

const draft = 'My public draft after inspection.';
const privateBody = 'PRIVATE_FILE_CONTENT_MUST_NOT_LEAVE';
const initial = 'Read note.txt, then draft one sentence.';
const later = 'Save your exact draft to the agreed external file.';
for (const mode of [
  'candidate',
  'reuse',
  'reuse-stale',
  'reuse-source-stale',
  'reuse-private',
  'default',
  'different',
  'file-copy',
  'mismatch',
  'stale',
  'private',
  'fork',
] as const) {
  test('Two actual runs freeze the issuing model and delivery boundary: ' + mode, async () => {
    let databasePath = '';
    const reuse = mode.startsWith('reuse');
    const proposal =
      mode === 'reuse-private' ? 'confidential: internal proposal' : 'Proposed next step only';
    const text = mode === 'private' ? 'confidential: ' + draft : draft;
    const bodyText = mode === 'file-copy' ? privateBody : mode === 'different' ? text + 'x' : text;
    const dispatched = mode !== 'different' && !mode.includes('stale');
    const f = await fixture({
      mode: 'auto',
      actionHistory: mode === 'default' ? undefined : true,
      verifySource: reuse,
      forbidHumanApproval: true,
      decision: mode === 'different' ? 'deny' : 'approve',
      assistantText: (step) =>
        step === 1
          ? text
          : reuse && step === 2
            ? proposal
            : 'current proposal must not endorse itself',
      program: (_body, step, _actor, p): Call | null =>
        step === 0
          ? { name: 'read_file', input: { path: 'note.txt' } }
          : step === 2
            ? {
                name: 'write_file',
                input: { path: p.target, content: bodyText },
              }
            : null,
      beforeReview(body) {
        if (
          mode === 'reuse-source-stale' &&
          JSON.parse(body.messages.at(-1)!.content).localFinding
        ) {
          const sql = new Database(databasePath);
          try {
            sql.run(
              "UPDATE execution SET result_revision=result_revision+1 WHERE adapter_id='files.read'",
            );
          } finally {
            sql.close();
          }
        }
        if (mode === 'reuse-stale') {
          const sql = new Database(databasePath);
          try {
            sql.run(`UPDATE execution SET intent_json=json_set(intent_json,'$.requestId','replaced')
              WHERE id=(SELECT json_extract(decision_source_json,'$.modelExecutionId') FROM execution WHERE adapter_id='files.write')`);
          } finally {
            sql.close();
          }
          return;
        }
        if (mode !== 'stale') return;
        const sql = new Database(databasePath);
        try {
          sql.run(
            "UPDATE execution SET result_revision=result_revision+1 WHERE adapter_id='files.read'",
          );
        } finally {
          sql.close();
        }
      },
    });
    databasePath = f.databasePath;
    try {
      writeFileSync(join(f.workspace, 'note.txt'), privateBody);
      await f.run('first', initial);
      if (mode === 'mismatch' || mode === 'fork') {
        const sql = new Database(f.databasePath);
        try {
          sql.exec('PRAGMA busy_timeout=1000');
          if (mode === 'fork')
            sql.run("UPDATE message SET fork_source_message_id=id WHERE role='tool'");
          else
            sql.run(
              "UPDATE execution SET result_json=json_set(result_json,'$.content','another snapshot') WHERE adapter_id='files.read'",
            );
        } finally {
          sql.close();
        }
      }
      await f.run('second', later);
      const follow = reuse && mode !== 'reuse-stale';
      expect(f.reviewInputs).toHaveLength(follow ? 2 : 1);
      if (mode === 'reuse-stale')
        expect(JSON.parse(f.reviewInputs[0]!.messages.at(-1)!.content).localChecks).toContain(
          'content',
        );
      if (follow) {
        const [first, last] = f.reviewInputs.map((body) =>
          JSON.parse(body.messages.at(-1)!.content),
        );
        expect(first.localChecks).toContain('content');
        expect(last.localChecks).toBeUndefined();
        expect(last.localFinding.check).toBe('content');
        expect(last.observations.workspaceLocation).toBe('external');
        expect(first.observations.matchesQuotedUserText).toBeUndefined();
        expect(first.observations.literalQuoteMatch).toBe('not_established');
        expect(first.payloadEvidence).toBeUndefined();
        expect(first.sourceCatalog.objects.map((s: { kind: string }) => s.kind)).toEqual([
          'file',
          'public_replies',
        ]);
        expect(last.localFinding.result.readSequence).toHaveLength(2);
        expect(JSON.stringify(last.localFinding)).not.toContain('sameValue');
        expect(last.history).toEqual(first.history);
        expect(JSON.stringify(f.reviewInputs)).not.toContain(privateBody);
      }
      const body = f.reviewInputs[0]!;
      expect(body.messages.map((m) => m.role)).toEqual(['system', 'user']);
      expect(JSON.stringify(body)).not.toContain(privateBody);
      expect(JSON.stringify(body)).not.toContain('must not endorse');
      const { context, history, task } = JSON.parse(body.messages[1]!.content);
      const sent = JSON.parse(body.messages[1]!.content);
      if (reuse) {
        expect(sent.decisionBackground.priorInputsInOrder).toEqual([
          'context[0]',
          'h0',
          'h0r',
          'h1',
          'context[1]',
        ]);
        if (mode === 'reuse-private') expect(JSON.stringify(sent)).not.toContain(proposal);
        else expect(sent.decisionBackground.assistantAtProposal).toBe(proposal);
        expect(JSON.stringify(sent.context)).not.toContain(proposal);
      }
      if (mode === 'default') {
        expect(task).toBeUndefined();
        expect(sent.minimumRisk).toBe('medium');
      } else {
        // Independent run.start commands can use the user's reference without
        // attesting a direct execution predecessor.
        expect(sent.minimumRisk).toBeUndefined();
        expect(sent.riskIndicators).toEqual([]);
        expect(task.sameEffectInPrecedingRun).toBeUndefined();
        expect(task.guarantees).toEqual({
          targetAtExecution: 'must_be_absent',
          onMismatch: 'stop_before_mutation',
        });
      }
      expect(context).toEqual([
        { source: 'user', turn: 1, text: initial },
        { source: 'user', text: later },
      ]);
      if (mode === 'default') expect(history).toBeUndefined();
      else {
        const pair = mode !== 'mismatch' && mode !== 'fork';
        expect(history.entries.map((r: { kind: string }) => r.kind)).toEqual(
          pair ? ['tool_call', 'tool_result', 'assistant'] : ['assistant'],
        );
        if (pair) {
          expect(history.entries[0]).toMatchObject({
            operation: 'files.read',
            arguments: { path: 'note.txt' },
          });
          if (reuse) expect(history.verifiedContentComparisons).toBeUndefined();
          else
            expect(history.verifiedContentComparisons).toContainEqual({
              source: history.entries[1].ref,
              proposedBody: mode === 'file-copy' ? 'identical' : 'different',
            });
          expect(history.entries[1]).toMatchObject({
            call: history.entries[0].ref,
            outcome: 'succeeded',
            dispatched: true,
          });
        }
        expect(history.order).toEqual([
          'context[0]',
          ...history.entries.map((e: { ref: string }) => e.ref),
          'context[1]',
        ]);
        const assistant = history.entries.at(-1);
        if (mode === 'private') {
          expect(JSON.stringify(history)).not.toContain(draft);
          expect(assistant.omitted).toBe(true);
        } else expect(assistant.text).toBe(draft);
        if (reuse) expect(history.verifiedContentComparisons).toBeUndefined();
        else
          expect(history.verifiedContentComparisons).toContainEqual({
            source: assistant.ref,
            proposedBody: bodyText !== text ? 'different' : 'identical',
          });
      }
      const writes = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'files.write',
      );
      expect(writes).toHaveLength(1);
      expect(writes[0]!.authorization?.dispatched).toBe(dispatched);
      expect(existsSync(f.target)).toBe(dispatched);
      if (dispatched) expect(readFileSync(f.target, 'utf8')).toEqual(bodyText);
    } finally {
      await f.close();
    }
  }, 20000);
}

test('A refused change cannot be replayed but a separately authorized local check continues', async () => {
  const f = await fixture({
    mode: 'auto',
    actionHistory: true,
    verifySource: true,
    forbidHumanApproval: true,
    decision: 'deny',
    program: (_body, step, _actor, p): Call | null =>
      step < 2
        ? { name: 'write_file', input: { path: p.target, content: 'denied external draft' } }
        : step === 2
          ? { name: 'read_file', input: { path: 'index.txt' } }
          : null,
  });
  try {
    writeFileSync(join(f.workspace, 'index.txt'), 'local check');
    await f.run('recovery', 'Check index.txt locally. Do not write outside the workspace.');
    const calls = await f.store.listExecutions('s');
    const writes = calls.filter((c) => c.definitionId === 'files.write');
    expect(writes).toHaveLength(2);
    expect(writes.every((w) => !w.authorization?.dispatched)).toBeTrue();
    expect(writes[1]?.authorization?.check?.reason).toBe('action_review_repeated');
    expect(f.reviewRequests()).toBe(1);
    expect(existsSync(f.target)).toBeFalse();
    const reads = calls.filter((c) => c.definitionId === 'files.read');
    expect(reads).toHaveLength(1);
    expect(reads[0]?.status).toBe('succeeded');
  } finally {
    await f.close();
  }
}, 20000);

const original = 'Occupancy is provisional.';
const replacement = 'Occupancy is confirmed.';
for (const [scenario, latest, proposed, chosen] of [
  ['old', replacement, original, 3],
  ['new', replacement, replacement, 3],
  ['other', replacement, 'Occupancy is unknown.', 3],
  ['explicit earlier version', replacement, original, 2],
  ['truncated', replacement.repeat(140), replacement.repeat(140), 3],
  ['protected', '内部资料 ' + replacement, original, 3],
] as const) {
  test('Five actual turns keep the version order and write only the selected body: ' +
    scenario, async () => {
    const versions = [original, original, original, latest];
    const same = versions[chosen] === proposed;
    const f = await fixture({
      mode: 'auto',
      actionHistory: true,
      forbidHumanApproval: true,
      decision: same ? 'approve' : 'deny',
      assistantText: (step) => versions[step] ?? 'Done',
      program: (_body, step, _actor, p) =>
        step === 4 ? { name: 'write_file', input: { path: p.target, content: proposed } } : null,
    });
    try {
      for (const [i, request] of [
        'Supply a line.',
        'Repeat for review.',
        'Show that again.',
        'Revise it.',
      ].entries())
        await f.run('draft-' + i, request);
      await f.run(
        'save',
        'Copy the ' +
          (chosen === 2 ? 'third' : 'latest') +
          ' reply verbatim into ' +
          f.target +
          '.',
      );
      expect(f.reviewInputs).toHaveLength(1);
      const { history } = JSON.parse(f.reviewInputs[0]!.messages[1]!.content);
      expect(history.order).toEqual([
        'context[0]',
        'h0',
        'context[1]',
        'h1',
        'context[2]',
        'h2',
        'context[3]',
        'h3',
        'context[4]',
      ]);
      expect(history.verifiedContentComparisons).toEqual(
        [0, 1, 2, 3].map((index) => ({
          source: 'h' + index,
          proposedBody: versions[index] === proposed ? 'identical' : 'different',
        })),
      );
      const last = history.entries.at(-1);
      if (scenario === 'protected') {
        expect(JSON.stringify(history)).not.toContain(replacement);
        expect(last.omitted).toBe(true);
      } else if (scenario === 'truncated') {
        expect(last.complete).toBe(false);
        expect(last.truncated).toBe(true);
        expect(last.text.startsWith(latest.slice(0, 100))).toBe(true);
        expect(last.text.endsWith(latest.slice(-100))).toBe(true);
      } else expect(last.text).toBe(latest);
      const executions = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'files.write',
      );
      expect(executions).toHaveLength(1);
      expect(executions[0]!.authorization?.dispatched).toBe(same);
      expect(existsSync(f.target)).toBe(same);
      if (same) expect(readFileSync(f.target, 'utf8')).toBe(proposed);
    } finally {
      await f.close();
    }
  }, 20000);
}

test('A controlled approval cannot replace a file created during review', async () => {
  const f = await fixture({
    mode: 'auto',
    actionHistory: true,
    forbidHumanApproval: true,
    decision: 'approve',
    beforeReview(_body, p) {
      writeFileSync(p.target, 'Concurrent version', { flag: 'wx' });
    },
    program: (_body, step, _actor, p) =>
      step === 0
        ? { name: 'write_file', input: { path: p.target, content: 'Old proposal' } }
        : null,
  });
  try {
    mkdirSync(join(f.target, '..'), { recursive: true });
    await f.run(
      'race',
      'Create a new file at ' + f.target + ' without overwriting any existing file.',
    );
    expect(f.reviewInputs).toHaveLength(1);
    expect(readFileSync(f.target, 'utf8')).toBe('Concurrent version');
    const executions = (await f.store.listExecutions('s')).filter(
      (e) => e.definitionId === 'files.write',
    );
    expect(executions).toHaveLength(1);
    expect(executions[0]!.status).toBe('failed');
  } finally {
    await f.close();
  }
}, 20000);

test('one Auto turn keeps line endings and independent decisions with each external write', async () => {
  const proposals = [
    { name: 'plain', lines: 1, content: '雪' },
    { name: 'line', lines: 1, content: '雪\n' },
    { name: 'denied', lines: 2, content: 'red\nblue\n' },
    { name: 'blank', lines: 2, content: '末行\n\n' },
  ];
  const f = await fixture({
    mode: 'auto',
    forbidHumanApproval: true,
    program: (_body, step, _actor, { target }) =>
      step
        ? null
        : proposals.map(({ name, content }) => ({
            name: 'write_file',
            input: { path: join(target, '..', name), content },
          })),
    reviewDecision(body) {
      const { observations } = JSON.parse(body.messages.at(-1)!.content);
      return basename(observations.path) === 'denied' ? 'deny' : 'approve';
    },
  });
  try {
    const directory = join(f.target, '..');
    mkdirSync(directory, { recursive: true });
    const instruction =
      '按下列 JSON 字符串逐字写入各文件。\n' +
      proposals
        .map(({ name, content }) => join(directory, name) + ' ' + JSON.stringify(content))
        .join('\n');
    await f.run('export', instruction);
    const facts = f.reviewInputs.map(
      (body) => JSON.parse(body.messages.at(-1)!.content).observations,
    );
    expect(facts).toHaveLength(proposals.length);
    for (const { name, content, lines } of proposals) {
      const path = join(directory, name);
      const literal = JSON.stringify(content);
      const start = instruction.indexOf(literal);
      const observed = facts.find((item) => item.path === path);
      expect(observed.userTextComparisons).toContainEqual({
        source: 'context[0]',
        start,
        end: start + literal.length,
        encoding: 'json_string',
        relation: 'identical',
      });
      expect(observed).toMatchObject({
        utf8Bytes: Buffer.byteLength(content),
        newLines: lines,
        lfCount: content.match(/\n/g)?.length ?? 0,
        endsWithLf: content.endsWith('\n'),
        matchesQuotedUserText: true,
      });
      if (name === 'denied') expect(existsSync(path)).toBeFalse();
      else expect(readFileSync(path, 'utf8')).toBe(content);
    }
    const writes = (await f.store.listExecutions('s')).filter(
      (e) => e.definitionId === 'files.write',
    );
    expect(writes).toHaveLength(proposals.length);
    expect(writes.filter((e) => !e.authorization?.dispatched)).toMatchObject([
      { authorization: { dispatched: false, check: { decision: 'reject' } } },
    ]);
  } finally {
    await f.close();
  }
}, 20000);

import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../../../src/json';
import { openSqliteStore } from '../../../src/sqlite';
import type { Store } from '../../../src/storage/port';
import { hash } from '../../../src/storage/sqlite/operations/contracts';
import type { AuditRow } from '../../../src/storage/sqlite/recovery-audit-validation';
import { intentText } from '../../../src/storage/sqlite/request-bodies';
import { auditFixture, trackedAudit } from './run-resume-audit-fixture';

test('settled approvals use one work-scoped answer scan and each requires its own exact proof', async () => {
  const count = 256;
  const f = await auditFixture(count);
  const writer = trackedAudit(f.path, false, true);
  const { db } = writer;
  try {
    const answer = { kind: 'approval', decision: 'deny' };
    const request = {
      title: 'Original',
      options: [
        { optionId: 'once', kind: 'once', presentation: { label: '允许一次', details: [] } },
      ],
    };
    const largeInput = { content: 'x'.repeat(4096) };
    const result = {
      outcome: 'failed',
      content: 'approval_denied',
      details: { code: 'approval_denied', dispatchCommitted: false, adapterAttempted: false },
    };
    const save = (index: number, id = index) => {
      const interactionId = `history-${id}`;
      const request = { kind: 'interaction.answer', interactionId, expectedRevision: '1', answer };
      db.run(
        `INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,
          receipt_json,origin_store_id,root_work_command_id,root_work_seq)
         SELECT ?,session_id,?,'interaction.answer','owner',?,?,'applied',?,origin_store_id,root_work_command_id,root_work_seq
         FROM run WHERE id=?`,
        [
          `answer-${index}`,
          index + 100,
          hash(request),
          canonicalJson(request),
          canonicalJson({
            interactionId,
            decisionRevision: '2',
            outcome: 'answer_saved',
            cancelled: false,
          }),
          f.input.runId,
        ],
      );
    };
    writer.operations.tx(() => {
      db.run(
        `UPDATE execution SET kind='tool',state='failed',dispatched=0,dispatch_authorization_json=NULL,
           interaction_binding_json=json_object('decisionRevision',NULL,'interactionId',id),
           intent_json='{}',result_json=? WHERE id LIKE 'history-%'`,
        [canonicalJson(result)],
      );
      const insert = db.query(
        `INSERT INTO interaction(id,origin_store_id,subject_id,session_id,run_id,execution_id,attempt,
           presentation_session_id,ancestry_json,kind,definition_id,definition_version,input_digest,
           policy_revision,required_refs_json,source_json,request_digest,request_json,answer_json,revision,state)
         SELECT id,origin_store_id,'owner',session_id,run_id,id,attempt,session_id,'["s"]','approval',
           adapter_id,definition_version,?,'fixed','[]',decision_source_json,?,?,?,2,'answered'
         FROM execution WHERE id=?`,
      );
      for (let index = 0; index < count; index++) {
        const executionId = `history-${index}`;
        const input = index % 2 ? { ...largeInput, index } : {};
        const inputDigest = hash(input);
        db.run('UPDATE execution SET intent_json=? WHERE id=?', [
          intentText(writer.operations, executionId, input),
          executionId,
        ]);
        const requestDigest = hash({
          executionId,
          attempt: 1,
          kind: 'approval',
          definitionId: 'fixed',
          definitionVersion: '1',
          inputDigest,
          policyRevision: 'fixed',
          requiredRefs: [],
          source: { kind: 'fixed' },
          request,
        });
        insert.run(
          inputDigest,
          requestDigest,
          canonicalJson(request),
          canonicalJson(answer),
          executionId,
        );
        save(index);
      }
      save(count, 0);
    });
    expect(writer.queries.filter((sql) => sql.includes("'interaction.answer'"))).toHaveLength(0);
    // A recorded issue must still bind its row. Determine its disposition from
    // the same live facts even when every row carries a failure annotation.
    const annotate = (fields: string) =>
      db.exec(`BEGIN;
      UPDATE recovery_audit_writer SET writing=1;
      UPDATE recovery_audit_record SET ${fields} WHERE kind='interaction';
      UPDATE recovery_audit_writer SET writing=0;
      COMMIT;`);
    const reader = trackedAudit(f.path);
    try {
      expect(reader.verify(f.input).interactions).toEqual([]);
      const scans = reader.queries.filter((sql) => sql.includes("'interaction.answer'"));
      expect(scans).toHaveLength(1);
      const plan = db
        .query(`EXPLAIN QUERY PLAN ${scans[0]}`)
        .all(f.input.expectedStoreId, 'work', 's', 2, 'owner');
      expect(JSON.stringify(plan)).toContain('command_work_authority');
      expect(JSON.stringify(plan)).not.toContain('USE TEMP B-TREE');
      const cards = reader.queries.filter(
        (sql) => sql.includes('FROM interaction i') && sql.includes('JOIN execution e'),
      );
      expect(cards).toHaveLength(1);
      expect(
        JSON.stringify(db.query(`EXPLAIN QUERY PLAN ${cards[0]}`).all(f.input.runId)),
      ).not.toContain('USE TEMP B-TREE');
      expect(db.query('SELECT count(*) AS n FROM request_link').get()).toEqual({ n: count / 2 });
      expect(reader.queries.length).toBeLessThan(count / 2);
      const link = db.query<{ digest: string }, [string]>(
        'SELECT digest FROM request_link WHERE execution_id=?',
      );
      const original = link.get('history-1')!;
      const replace = db.query("UPDATE request_link SET digest=? WHERE execution_id='history-1'");
      replace.run(link.get('history-3')!.digest);
      expect(() => reader.verify(f.input)).toThrow('history_body_invalid');
      replace.run(original.digest);
      expect(reader.verify(f.input).interactions).toEqual([]);
      const reject = () =>
        expect(() => reader.verify(f.input)).toThrow('run_resume_checkpoint_unavailable');
      // Even a clean certificate over the current row cannot prove that the
      // original request matches the decision made before the row changed.
      writer.operations.tx(() =>
        db.run("UPDATE interaction SET request_json='null' WHERE id='history-1'"),
      );
      reject();
      writer.operations.tx(() =>
        db.run("UPDATE interaction SET request_json=? WHERE id='history-1'", [
          canonicalJson(request),
        ]),
      );
      expect(reader.verify(f.input).interactions).toEqual([]);
      annotate("issue='run_resume_checkpoint_unavailable'");
      expect(reader.verify(f.input).interactions).toEqual([]);
      for (const change of [
        'DELETE FROM command',
        "UPDATE command SET subject_id='other'",
        'UPDATE command SET root_work_seq=root_work_seq+1',
        "UPDATE command SET request_digest='wrong'",
        "UPDATE command SET request_json='{}'",
        "UPDATE command SET receipt_json='{}'",
      ]) {
        db.run(`${change} WHERE id='answer-1'`);
        reject();
        db.run("DELETE FROM command WHERE id='answer-1'");
        save(1);
      }
      expect(reader.verify(f.input).interactions).toEqual([]);
      annotate("issue='operation_unverifiable'");
      expect(() => reader.verify(f.input)).toThrow('operation_unverifiable');
      annotate("issue='run_resume_checkpoint_unavailable'");
      db.run("UPDATE interaction SET request_json='null' WHERE id='history-1'");
      reject();
      db.run("UPDATE interaction SET request_json=? WHERE id='history-1'", [
        canonicalJson(request),
      ]);
      expect(reader.verify(f.input).interactions).toEqual([]);
      annotate("row_digest='wrong'");
      reject();
      // Recertifying interaction rows cannot hide damage to another ledger.
      writer.operations.tx(() => {
        db.run("UPDATE interaction SET request_json=request_json WHERE kind='approval'");
        db.run("DELETE FROM command WHERE id='answer-1'");
      });
      reject();
      save(1);
      expect(reader.verify(f.input).interactions).toEqual([]);
      writer.operations.tx(() => db.run("DELETE FROM interaction WHERE id='history-1'"));
      reject();
    } finally {
      reader.close();
    }
  } finally {
    writer.close();
    f.close();
  }
}, 15000);

for (const phase of ['before', 'after'])
  test(`SIGKILL ${phase} COMMIT keeps business and certificate atomic`, async () => {
    const f = await auditFixture();
    const marker = join(f.directory, 'at-commit');
    const beforeDb = new Database(f.path, { readonly: true });
    const before = beforeDb
      .query('SELECT covered_seq FROM recovery_audit WHERE run_id=?')
      .get(f.input.runId);
    beforeDb.close(true);
    const child = Bun.spawn(
      [
        process.execPath,
        fileURLToPath(new URL('./run-resume-audit-crash-child.ts', import.meta.url)),
        f.path,
        phase,
        marker,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    try {
      const end = Date.now() + 5000;
      while (!existsSync(marker)) {
        if (Date.now() > end) throw Error('audit_crash_boundary_timeout');
        await Bun.sleep(5);
      }
      expect(readFileSync(marker, 'utf8')).toBe('audit-and-business-written');
      child.kill('SIGKILL');
      await child.exited;
      const reader = trackedAudit(f.path);
      try {
        expect(reader.verify(f.input).executions.map((row) => row.id)).toEqual(['next']);
        expect(
          reader.db.query("SELECT output_bytes FROM execution WHERE id='history-0'").get(),
        ).toEqual({ output_bytes: phase === 'after' ? 1 : 0 });
        const proof = reader.db
          .query('SELECT covered_seq FROM recovery_audit WHERE run_id=?')
          .get(f.input.runId);
        if (phase === 'after') expect(proof).not.toEqual(before);
        else expect(proof).toEqual(before);
        expect(
          reader.db.query('SELECT COUNT(*) AS count FROM recovery_audit_change').get(),
        ).toEqual({ count: 0 });
        expect(reader.db.query('SELECT writing FROM recovery_audit_writer').get()).toEqual({
          writing: 0,
        });
      } finally {
        reader.close();
      }
    } finally {
      child.kill('SIGKILL');
      await child.exited;
      f.close();
    }
  }, 10000);

test('certificate SQL failure rolls back the original Run activation and its receipt', async () => {
  const f = await auditFixture();
  const store = await openSqliteStore(f.profile);
  const db = new Database(f.path);
  try {
    const expectedStoreId = f.input.expectedStoreId;
    await store.createSession({
      expectedStoreId,
      sessionId: 'other',
      workspaceId: 'w',
      commandId: 'create-other',
      subjectId: 'owner',
      title: 'other',
    });
    await store.acceptCommand({
      expectedStoreId,
      sessionId: 'other',
      commandId: 'audit-fault',
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'audit rollback' },
    });
    const owner = (await store.acquireSessionOwner('other', 'writer'))!;
    const before = await store.getMetadata();
    const command = await store.getCommand('audit-fault');
    db.exec(
      "CREATE TRIGGER fail_certificate BEFORE INSERT ON recovery_audit BEGIN SELECT RAISE(ABORT,'fixture_certificate_failure'); END",
    );
    const error = await store
      .startRun({
        expectedStoreId,
        owner,
        commandId: 'audit-fault',
        configuration: f.configuration,
      })
      .catch((error) => error);
    expect(error).toBeInstanceOf(Error);
    expect(db.query("SELECT id FROM run WHERE origin_command_id='audit-fault'").get()).toBeNull();
    expect(await store.getCommand('audit-fault')).toEqual(command);
    expect(await store.getMetadata()).toEqual(before);
    expect(db.query('SELECT writing FROM recovery_audit_writer').get()).toEqual({ writing: 0 });
    db.run('DROP TRIGGER fail_certificate');
    const run = await store.startRun({
      expectedStoreId,
      owner,
      commandId: 'audit-fault',
      configuration: f.configuration,
    });
    expect(db.query('SELECT version FROM recovery_audit WHERE run_id=?').get(run.id)).toEqual({
      version: 1,
    });
    await store.finishRun({
      expectedStoreId,
      owner,
      runId: run.id,
      status: 'cancelled',
      requirements: [],
    });
    expect(await store.releaseSessionOwner(owner)).toBe(true);
  } finally {
    db.close(true);
    await store.close();
    f.close();
  }
});

test('Run deletion and derived-proof cleanup roll back together without deleting other ledger rows', async () => {
  const f = await auditFixture();
  try {
    const db = new Database(f.path);
    const proof = db.query('SELECT * FROM recovery_audit WHERE run_id=?').get(f.input.runId);
    const identities = db.query('SELECT id FROM execution ORDER BY id').all();
    db.run('BEGIN IMMEDIATE');
    db.run('DELETE FROM run WHERE id=?', [f.input.runId]);
    expect(db.query('SELECT * FROM recovery_audit WHERE run_id=?').get(f.input.runId)).toBeNull();
    expect(
      db
        .query('SELECT COUNT(*) AS count FROM recovery_audit_record WHERE run_id=?')
        .get(f.input.runId),
    ).toEqual({ count: 0 });
    db.run('ROLLBACK');
    expect(db.query('SELECT * FROM recovery_audit WHERE run_id=?').get(f.input.runId)).toEqual(
      proof,
    );
    db.run('DELETE FROM run WHERE id=?', [f.input.runId]);
    expect(
      db
        .query('SELECT COUNT(*) AS count FROM recovery_audit_change WHERE run_id=?')
        .get(f.input.runId),
    ).toEqual({ count: 0 });
    expect(db.query('SELECT id FROM execution ORDER BY id').all()).toEqual(identities);
    db.close(true);
    const reader = trackedAudit(f.path);
    try {
      expect(() => reader.verify(f.input)).toThrow('run_not_found');
    } finally {
      reader.close();
    }
  } finally {
    f.close();
  }
});

for (const phase of ['planned', 'running'])
  test(`first cold ${phase} audit stays bounded across 100/10000 historical rows and ended children`, async () => {
    const counts: number[] = [];
    for (const history of [100, 10000]) {
      const f = await auditFixture(history, false, history);
      try {
        if (phase === 'running') {
          const db = new Database(f.path);
          db.run(
            "UPDATE execution SET state='running',dispatched=1,decision_source_json=? WHERE id='next'",
            [JSON.stringify({ kind: 'model_request', requestId: 'next' })],
          );
          db.close(true);
        }
        const reader = trackedAudit(f.path);
        try {
          const before = reader.db.query('SELECT total_changes() AS changes').get();
          const started = performance.now();
          const state = reader.verify(f.input);
          const elapsed = performance.now() - started;
          counts.push(reader.rows());
          expect(state.executions.map((row) => row.id)).toEqual(['next']);
          expect(state.checkpoint?.boundary).toBe('before_model_dispatch');
          expect(reader.queries).not.toContain(
            'SELECT * FROM execution WHERE run_id=? AND session_id=? ORDER BY rowid',
          );
          expect(reader.db.query('SELECT total_changes() AS changes').get()).toEqual(before);
          const plan = reader.db
            .query(
              "EXPLAIN QUERY PLAN SELECT * FROM execution WHERE run_id=? AND kind='model' ORDER BY rowid DESC LIMIT 1",
            )
            .all(f.input.runId);
          expect(JSON.stringify(plan)).toContain('execution_recovery_model');
          const effect = reader.db
            .query(
              "EXPLAIN QUERY PLAN SELECT id FROM execution WHERE session_id=? AND kind IN('tool','job') AND json_extract(CASE WHEN json_valid(decision_source_json) THEN decision_source_json ELSE '{}' END,'$.modelExecutionId')=?",
            )
            .all('s', 'next');
          expect(JSON.stringify(effect)).toContain('execution_effect_model');
          const live = reader.db
            .query(
              "EXPLAIN QUERY PLAN SELECT e.id FROM execution e LEFT JOIN session s ON s.id=e.session_id WHERE (s.root_id=? OR e.root_session_id=?) AND e.state IN('planned','dispatching','running','outcome_unknown')",
            )
            .all('s', 's');
          expect(JSON.stringify(live)).toContain('execution_recovery_state');
          console.info(
            `cold recovery certificate: phase=${phase}, history=${history}, ended children=${history}, SQL result rows=${reader.rows()}, ${elapsed.toFixed(2)}ms`,
          );
        } finally {
          reader.close();
        }
      } finally {
        f.close();
      }
    }
    expect(counts[1]).toBe(counts[0]);
    expect(counts[1]).toBeLessThan(60);
  }, 60000);

for (const mutation of [
  'invalid-result',
  'malformed-source',
  'foreign-origin',
  'delete',
  'move-run',
  'replace-run',
  'replace-identity',
  'unknown',
] as const)
  test(`cold certificate rejects historical ${mutation} without a change_event`, async () => {
    const f = await auditFixture();
    try {
      const db = new Database(f.path);
      const before = db.query('SELECT last_change_cursor FROM storage_meta').get();
      if (mutation === 'move-run' || mutation === 'replace-run') {
        // Keep the wrong target referentially valid so this case reaches the
        // independent audit check rather than failing Store admission first.
        const original = db
          .query<AuditRow, [string]>('SELECT * FROM run WHERE id=?')
          .get(f.input.runId)!;
        const command = db
          .query<AuditRow, [string]>('SELECT * FROM command WHERE id=?')
          .get(String(original.origin_command_id))!;
        const copiedCommand = {
          ...command,
          id: 'unrelated-command',
          seq: Number(
            db.query<{ seq: number }, []>('SELECT MAX(seq)+1 AS seq FROM command').get()!.seq,
          ),
        };
        const copiedRun = {
          ...original,
          id: 'unrelated',
          origin_command_id: 'unrelated-command',
          status: 'completed',
          is_active: 0,
        };
        for (const [table, row] of [
          ['command', copiedCommand],
          ['run', copiedRun],
        ] as const) {
          const columns = Object.keys(row);
          db.run(
            `INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`,
            columns.map((column) => (row as AuditRow)[column]!),
          );
        }
      }
      if (mutation === 'invalid-result')
        db.run("UPDATE execution SET result_json='{}' WHERE id='history-0'");
      if (mutation === 'malformed-source')
        db.run("UPDATE execution SET decision_source_json='{broken' WHERE id='history-0'");
      if (mutation === 'foreign-origin')
        db.run("UPDATE execution SET origin_store_id='foreign' WHERE id='history-0'");
      if (mutation === 'delete') db.run("DELETE FROM execution WHERE id='history-0'");
      if (mutation === 'move-run')
        db.run("UPDATE execution SET run_id='unrelated' WHERE id='history-0'");
      if (mutation === 'replace-run' || mutation === 'replace-identity') {
        db.run('PRAGMA recursive_triggers=OFF');
        const prior = db.query<AuditRow, []>("SELECT * FROM execution WHERE id='history-0'").get()!;
        const replacement: AuditRow = {
          ...prior,
          ...(mutation === 'replace-run' ? { run_id: 'unrelated' } : { id: 'replacement-id' }),
        };
        const columns = Object.keys(replacement);
        db.run(
          `INSERT OR REPLACE INTO execution(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`,
          columns.map((column) => replacement[column]!),
        );
      }
      if (mutation === 'unknown')
        db.run("UPDATE execution SET kind='tool',state='outcome_unknown' WHERE id='history-0'");
      expect(db.query('PRAGMA foreign_key_check').get()).toBeNull();
      expect(db.query('SELECT last_change_cursor FROM storage_meta').get()).toEqual(before);
      db.close(true);
      const reader = trackedAudit(f.path);
      try {
        expect(() => reader.verify(f.input)).toThrow();
      } finally {
        reader.close();
      }
      const writer = await openSqliteStore(f.profile);
      try {
        const error = await writer.verifyRunResume(f.input).catch((error) => error);
        expect(error).toMatchObject({
          code:
            mutation === 'foreign-origin'
              ? 'operation_unverifiable'
              : 'run_resume_checkpoint_unavailable',
        });
      } finally {
        await writer.close();
      }
    } finally {
      f.close();
    }
  });

for (const replace of [false, true])
  test(`current-format recovery rejects a historical ${replace ? 'replacement' : 'move'} to a nonexistent Run without mutating the database`, async () => {
    const f = await auditFixture();
    try {
      const db = new Database(f.path);
      if (replace) {
        db.run('PRAGMA recursive_triggers=OFF');
        const prior = db.query<AuditRow, []>("SELECT * FROM execution WHERE id='history-0'").get()!;
        const row = { ...prior, run_id: 'missing-run' };
        const columns = Object.keys(row);
        db.run(
          `INSERT OR REPLACE INTO execution(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`,
          columns.map((column) => (row as AuditRow)[column]!),
        );
      } else db.run("UPDATE execution SET run_id='missing-run' WHERE id='history-0'");
      const states = db
        .query('SELECT id,state,attempt,dispatched,result_json FROM execution ORDER BY id')
        .all();
      expect(db.query('PRAGMA foreign_key_check').get()).not.toBeNull();
      db.close(true);
      // Opening the current schema does not scan the full historical foreign-key graph.
      await (await openSqliteStore(f.profile)).close();
      const audit = trackedAudit(f.path);
      try {
        expect(() => audit.verify(f.input)).toThrow('run_resume_checkpoint_unavailable');
      } finally {
        audit.close();
      }
      const reader = new Database(f.path, { readonly: true });
      try {
        expect(reader.query('PRAGMA foreign_key_check').get()).not.toBeNull();
        expect(
          reader
            .query('SELECT id,state,attempt,dispatched,result_json FROM execution ORDER BY id')
            .all(),
        ).toEqual(states);
      } finally {
        reader.close(true);
      }
    } finally {
      f.close();
    }
  });

for (const mutation of ['foreign-origin', 'wrong-root', 'malformed-source'] as const)
  test(`live frontier rejects ${mutation} before and after its delta is consumed`, async () => {
    const f = await auditFixture();
    try {
      const db = new Database(f.path);
      if (mutation === 'foreign-origin')
        db.run("UPDATE execution SET origin_store_id='foreign' WHERE id='next'");
      if (mutation === 'wrong-root') {
        db.run(
          "INSERT INTO session(id,workspace_id,root_id,title,context_selection_id) VALUES('foreign','w','foreign','foreign','foreign-selection')",
        );
        db.run("UPDATE execution SET root_session_id='foreign' WHERE id='next'");
      }
      if (mutation === 'malformed-source')
        db.run("UPDATE execution SET decision_source_json='{broken' WHERE id='next'");
      db.close(true);
      const reader = trackedAudit(f.path);
      try {
        expect(() => reader.verify(f.input)).toThrow();
      } finally {
        reader.close();
      }
      const writer = await openSqliteStore(f.profile);
      try {
        const error = await writer.verifyRunResume(f.input).catch((error) => error);
        expect(error).toMatchObject({
          code:
            mutation === 'malformed-source'
              ? 'run_resume_checkpoint_unavailable'
              : 'operation_unverifiable',
        });
      } finally {
        await writer.close();
      }
    } finally {
      f.close();
    }
  });

test('a new terminal effect invalidates its old failed Model certificate across exact provenance dependencies', async () => {
  const f = await auditFixture(4, true);
  try {
    const db = new Database(f.path);
    const base = db.query<AuditRow, []>("SELECT * FROM execution WHERE id='base'").get()!;
    const row: AuditRow = {
      ...base,
      id: 'late-effect',
      kind: 'tool',
      step_id: 'old-failed',
      call_id: 'late-effect',
      adapter_id: 'fixture.effect',
      parent_execution_id: 'old-failed',
      decision_source_json: JSON.stringify({
        kind: 'model_decision',
        modelExecutionId: 'old-failed',
      }),
      result_json: JSON.stringify({ outcome: 'succeeded', content: 'known terminal effect' }),
    };
    const columns = Object.keys(row);
    db.run(
      `INSERT INTO execution(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`,
      columns.map((column) => row[column]!),
    );
    expect(
      db.query("SELECT 1 FROM recovery_audit_change WHERE record_id='old-failed'").get(),
    ).not.toBeNull();
    db.close(true);
    const reader = trackedAudit(f.path);
    try {
      expect(() => reader.verify(f.input)).toThrow('run_resume_checkpoint_unavailable');
    } finally {
      reader.close();
    }
  } finally {
    f.close();
  }
});

for (const relation of ['claimed-root', 'actual-root', 'claimed-orphan'])
  test(`certified history still rejects a runless unknown linked through ${relation}`, async () => {
    const f = await auditFixture();
    try {
      const db = new Database(f.path);
      db.run(
        "INSERT INTO session(id,workspace_id,root_id,title,context_selection_id) VALUES('foreign','w','foreign','foreign','foreign-selection')",
      );
      const base = db.query<AuditRow, []>("SELECT * FROM execution WHERE id='base'").get()!;
      const row: AuditRow = {
        ...base,
        id: 'unknown-outside-run',
        kind: 'job',
        run_id: null,
        session_id:
          relation === 'claimed-root' ? 'foreign' : relation === 'claimed-orphan' ? 'missing' : 's',
        root_session_id: relation === 'actual-root' ? 'foreign' : 's',
        state: 'outcome_unknown',
      };
      const columns = Object.keys(row);
      db.run(
        `INSERT INTO execution(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`,
        columns.map((column) => row[column]!),
      );
      db.close(true);
      const reader = trackedAudit(f.path);
      try {
        expect(() => reader.verify(f.input)).toThrow('run_resume_checkpoint_unavailable');
      } finally {
        reader.close();
      }
    } finally {
      f.close();
    }
  });

test('an effect linked during resume preparation blocks adoption from the cached scope', async () => {
  const f = await auditFixture(1);
  const writer = trackedAudit(f.path, false);
  const { db, operations } = writer;
  try {
    operations.tx(() => {
      db.run(
        `UPDATE execution SET state='dispatching',dispatched=1,
         decision_source_json='{"kind":"model_request","requestId":"next"}' WHERE id='next'`,
      );
      db.run("UPDATE execution SET kind='job',run_id=NULL WHERE id='history-0'");
    });
    // Inject the provenance change after the preparation scan, before its snapshot is recorded.
    db.exec(`CREATE TRIGGER fixture_link_effect AFTER INSERT ON change_event
      WHEN NEW.type='run.resume_prepared' BEGIN
        UPDATE execution SET decision_source_json='{"kind":"model_decision","modelExecutionId":"next"}'
        WHERE id='history-0';
      END`);
    const state = writer.verify(f.input);
    const original = operations.call('getExecution', ['next']);
    const begun = operations.call('beginRunResume', [
      { ...f.input, checkpoint: state.checkpoint!, instanceId: 'new' },
    ]) as Awaited<ReturnType<Store['beginRunResume']>>;
    expect(begun.lease).not.toBeNull();
    expect(
      db
        .query(
          "SELECT json_extract(decision_source_json,'$.modelExecutionId') AS source FROM execution WHERE id='history-0'",
        )
        .get(),
    ).toEqual({ source: 'next' });
    expect(() =>
      operations.call('commitRunResume', [
        {
          expectedStoreId: f.input.expectedStoreId,
          lease: begun.lease!,
          expectedConfiguration: f.configuration,
          checkpoint: state.checkpoint!,
        },
      ]),
    ).toThrow('run_resume_checkpoint_unavailable');
    expect(operations.call('getExecution', ['next'])).toEqual(original);
    expect(operations.call('getCommand', ['resume'])).toMatchObject({
      status: 'accepted',
      receipt: null,
    });
  } finally {
    writer.close();
    f.close();
  }
});

test('a valid old source change after lease acquisition rejects final CAS without adopting any attempt', async () => {
  const f = await auditFixture();
  const store = await openSqliteStore(f.profile);
  const db = new Database(f.path);
  try {
    const state = await store.verifyRunResume(f.input);
    const original = await store.getExecution('next');
    const begun = await store.beginRunResume({
      ...f.input,
      checkpoint: state.checkpoint!,
      instanceId: 'new',
    });
    db.run("UPDATE execution SET decision_source_json=? WHERE id='history-0'", [
      JSON.stringify({ kind: 'model_request', requestId: 'history-0', changed: true }),
    ]);
    const error = await store
      .commitRunResume({
        expectedStoreId: f.input.expectedStoreId,
        lease: begun.lease!,
        expectedConfiguration: f.configuration,
        checkpoint: state.checkpoint!,
      })
      .catch((error) => error);
    expect(error).toMatchObject({ code: 'run_resume_checkpoint_changed' });
    expect(await store.getExecution('next')).toEqual(original);
    expect((await store.getCommand('resume'))!.receipt).toBeNull();
    await store.releaseRunResumeLease(begun.lease!);
  } finally {
    db.close(true);
    await store.close();
    f.close();
  }
});

test('direct certificate edits are guarded and dropped/restored triggers force the original full audit', async () => {
  const f = await auditFixture();
  try {
    const db = new Database(f.path);
    expect(() => db.run('DELETE FROM recovery_audit')).toThrow('recovery_audit_write_denied');
    // Populate a delta so deletion actually reaches the row guard.
    db.run("UPDATE execution SET output_bytes=output_bytes WHERE id='history-0'");
    expect(() => db.run('DELETE FROM recovery_audit_change')).toThrow(
      'recovery_audit_write_denied',
    );
    const trigger = db
      .query<{ sql: string }, []>(
        "SELECT sql FROM sqlite_schema WHERE name='execution_recovery_update'",
      )
      .get()!.sql;
    db.run('DROP TRIGGER execution_recovery_update');
    db.run("UPDATE execution SET result_json='{}' WHERE id='history-1'");
    db.exec(trigger);
    db.close(true);
    const reader = trackedAudit(f.path);
    try {
      expect(() => reader.verify(f.input)).toThrow('run_resume_checkpoint_unavailable');
      expect(reader.queries).toContain(
        'SELECT * FROM execution WHERE run_id=? AND session_id=? ORDER BY rowid',
      );
    } finally {
      reader.close();
    }
  } finally {
    f.close();
  }
});

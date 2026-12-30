import { strict as assert } from 'node:assert';
import { fork, spawnSync } from 'node:child_process';
import { existsSync, linkSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { selectProfile } from '@kite-ai/agent/profile';
import type { AgentClient, CallerCommandRequest, Command, SessionView } from '@kite-ai/client';
import { canonicalCallerCommandRequest } from '@kite-ai/client';
import {
  answerRequestDigest,
  NativeAnswerJournal,
  validateAnswerRecord,
} from '../electron/answer-journal';
import {
  callerDigest,
  callerTarget,
  callerTextDigest,
  nativeDraftProof,
  validateCallerRecord,
} from '../electron/caller-journal';
import { parseConfigurationRecord } from '../electron/configuration-journal';
import { openPrivateData } from '../electron/private-data';
import { acquireDesktopProfileAccess } from '../electron/profile-access';
import { composeBrowserDraft } from '../src/browser-annotation-content';
import { annotationFixture } from './browser-annotation.fixture';

const scope = {
  storeId: 'original-store',
  workspaceId: 'workspace',
  rootSessionId: 'root-session',
};
const [mode, profileJson, bunExecutable, bunSha256, helperPath, helperSha256] = process.argv.slice(
  2,
) as string[];
const profileInput = JSON.parse(profileJson!);
const profile = selectProfile(profileInput).profilePath;
const acquire = () =>
  acquireDesktopProfileAccess({
    profile: profileInput,
    bunExecutable: bunExecutable!,
    bunSha256: bunSha256!,
    helperPath: helperPath!,
    helperSha256: helperSha256!,
  });
const open = async () => openPrivateData(profile, await acquire());
const assertEmptyMcpTable = (db: DatabaseSync) => {
  assert.equal(
    db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='mcp_intents'").get()
      ?.sql,
    'CREATE TABLE mcp_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)',
  );
  assert.equal(db.prepare('SELECT count(*) AS count FROM mcp_intents').get()!.count, 0);
};
if (mode === 'denied') {
  await assert.rejects(acquire(), new RegExp(process.argv[8]!));
  console.log('private-lease-denied');
} else if (mode === 'crash') {
  const db = new DatabaseSync(join(profile, 'desktop-private/data.sqlite'));
  db.exec(
    'PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA cache_size=1; BEGIN IMMEDIATE;',
  );
  db.prepare('UPDATE drafts SET content=?').run(JSON.stringify('x'.repeat(512 * 1024)));
  process.kill(process.pid, 'SIGKILL');
} else if (mode === 'worker') {
  const data = await open();
  process.send!('ready');
  process.on('message', () => {
    try {
      data.save(scope, 1, process.pid.toString());
      process.send!('saved');
    } catch (error) {
      process.send!((error as Error).message);
    } finally {
      data.close();
      process.disconnect!();
    }
  });
} else {
  const root = join(profile, '..');
  try {
    assert.throws(
      () => openPrivateData(profile, Object.freeze({ close() {} })),
      /profile_access_unavailable/,
    );
    const protectedLease = await acquire();
    let data = openPrivateData(profile, protectedLease);
    assert.throws(() => protectedLease.close(), /profile_access_in_use/);
    const draft = data.save(scope, 0, '原文\n🙂\u0000exact');
    assert.equal(draft.revision, 1);
    const originalClose = DatabaseSync.prototype.close;
    DatabaseSync.prototype.close = () => {
      throw Error('actual_database_close_failure');
    };
    assert.throws(() => data.close(), /draft_storage_unavailable/);
    assert.throws(() => protectedLease.close(), /profile_access_in_use/);
    DatabaseSync.prototype.close = function () {
      assert.throws(() => protectedLease.close(), /profile_access_in_use/);
      return originalClose.call(this);
    };
    data.close();
    DatabaseSync.prototype.close = originalClose;
    assert.throws(() => openPrivateData(profile, protectedLease), /profile_access_unavailable/);
    protectedLease.close();
    data = await open();
    assert.deepEqual(data.read(scope), draft);
    assert.equal(lstatSync(join(profile, 'desktop-private/data.sqlite')).mode & 0o077, 0);
    data.close();
    const children = [0, 1].map(() =>
      fork(
        process.argv[1]!,
        ['worker', profileJson!, bunExecutable!, bunSha256!, helperPath!, helperSha256!],
        { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
      ),
    );
    await Promise.all(
      children.map(
        (child) =>
          new Promise<void>((resolve, reject) => {
            child.once('message', (value) => {
              assert.equal(value, 'ready');
              resolve();
            });
            child.once('error', reject);
          }),
      ),
    );
    const results = children.map(
      (child) =>
        new Promise<unknown>((resolve, reject) => {
          child.once('message', resolve);
          child.once('error', reject);
        }),
    );
    for (const child of children) child.send('go');
    assert.deepEqual((await Promise.all(results)).sort(), ['draft_revision_conflict', 'saved']);
    await Promise.all(
      children.map((child) =>
        child.exitCode !== null
          ? Promise.resolve()
          : new Promise<void>((r) => child.once('exit', () => r())),
      ),
    );
    data = await open();
    assert.equal(data.read(scope).revision, 2);
    for (let i = 0; i < 132; i++)
      data.save({ ...scope, rootSessionId: `root-${i}` }, 0, 'retained');
    const page = data.list();
    assert.equal(page.drafts.length, 100);
    assert.ok(page.nextId);
    assert.equal(data.list(page.nextId!).drafts.length, 33);
    const input = {
      expectedStoreId: 'original-store',
      workspaceId: 'workspace',
      commandId: 'create',
      sessionId: 'new',
      title: 'new',
    };
    assert.equal(data.begin(input).created, true);
    data.finish('create', 'unknown');
    data.close();
    data = await open();
    assert.equal(data.begin(input).created, false);
    assert.equal(data.creations()[0]!.phase, 'unknown');
    assert.throws(() => data.begin({ ...input, sessionId: 'another' }), /creation_intent_conflict/);
    data.finish('create', 'created');
    assert.equal(data.finish('create', 'unknown').phase, 'created');
    data.close();
    const recovery = {
      observationId: 1,
      storeId: 'original-store',
      sessionId: 'root-session',
      kind: 'run' as const,
      targetId: 'original-run',
      originalCommandId: 'original-work',
      commandId: 'recover-original',
      phase: 'submitting' as const,
    };
    data = await open();
    assert.equal(data.beginRecovery(recovery).created, true);
    data.close();
    data = await open();
    assert.equal(data.recoveries()[0]!.phase, 'submitting');
    data.finishRecovery(recovery.commandId, 'outcome_unknown');
    assert.equal(data.beginRecovery(recovery).created, false);
    assert.throws(
      () => data.beginRecovery({ ...recovery, targetId: 'other' }),
      /recovery_intent_conflict/,
    );
    assert.throws(
      () => data.beginRecovery({ ...recovery, commandId: 'new-command' }),
      /recovery_intent_pending/,
    );
    data.finishRecovery(recovery.commandId, 'resumed');
    assert.equal(data.finishRecovery(recovery.commandId, 'outcome_unknown').phase, 'resumed');
    assert.equal(data.recoveries().length, 0);
    data.close();
    const answerRow = (index: number, text = '原🙂é\r\ncomplete') => {
      const request = {
        expectedStoreId: scope.storeId,
        commandId: `answer-${index}`,
        expectedRevision: '9007199254740993',
        answer: { kind: 'question' as const, answers: { full: text } },
      };
      return validateAnswerRecord({
        intent: {
          scope: {
            storeId: scope.storeId,
            sessionId: scope.rootSessionId,
            workspaceId: scope.workspaceId,
            contextSelectionId: 'original-selection',
          },
          subjectId: 'local-user',
          interaction: {
            id: `question-${index}`,
            sessionId: scope.rootSessionId,
            executionId: `execution-${index}`,
            runId: 'original-run',
            revision: request.expectedRevision,
            kind: 'question',
            attempt: 1,
            definitionId: 'fixture.question',
            definitionVersion: '1',
            inputDigest: 'digest',
            policyRevision: 'policy',
          },
          observationDigest: '0'.repeat(64),
          request,
          bodyDigest: callerDigest(request),
          requestDigest: answerRequestDigest(`question-${index}`, request),
        },
        phase: 'submitting',
      });
    };
    data = await open();
    const answer = answerRow(0);
    assert.equal(data.beginAnswer(answer).created, true);
    data.close();
    data = await open();
    assert.deepEqual(data.answers(), [answer]);
    assert.equal(data.beginAnswer(answer).created, false);
    assert.throws(
      () => data.beginAnswer({ ...answer, intent: { ...answer.intent, subjectId: 'other' } }),
      /answer_intent_conflict/,
    );
    const duplicate = answerRow(1);
    duplicate.intent.interaction.id = answer.intent.interaction.id;
    duplicate.intent.requestDigest = answerRequestDigest(
      duplicate.intent.interaction.id,
      duplicate.intent.request,
    );
    assert.throws(() => data.beginAnswer(duplicate), /answer_intent_conflict/);
    assert.equal(data.finishAnswer('answer-0', 'unknown').phase, 'unknown');
    assert.equal(data.finishAnswer('answer-0', 'accepted').phase, 'accepted');
    for (let index = 1; index < 128; index++) {
      data.beginAnswer(answerRow(index));
      data.finishAnswer(`answer-${index}`, 'accepted');
    }
    data.close();
    data = await open();
    assert.equal(data.answers().length, 128);
    // Exactly 128 accepted answers formerly prevented this independent click.
    assert.equal(data.beginAnswer(answerRow(128)).created, true);
    assert.equal(data.beginAnswer(answerRow(129)).created, true);
    assert.equal(data.beginAnswer(answer).created, false);
    assert.equal(data.answers({ commandId: 'answer-0' })[0]?.phase, 'accepted');
    assert.throws(() => data.beginAnswer(duplicate), /answer_intent_conflict/);
    for (let index = 130; index < 260; index++) data.beginAnswer(answerRow(index));
    assert.equal(data.answers().length, 260);
    // More than the previous 16MiB entire-table cap; each row is within
    // the existing per-answer body bound. Only the exact query parses these.
    for (let index = 260; index < 278; index++) {
      data.beginAnswer(answerRow(index, '🙂'.repeat(250000)));
      data.finishAnswer(`answer-${index}`, 'accepted');
    }
    assert.equal(data.answers({ commandId: 'answer-277' })[0]?.phase, 'accepted');
    assert.equal(data.answers().length, 278);
    assert.equal(
      data.answers({ observation: { storeId: 'another-store', sessionId: 'other-session' } })
        .length,
      132,
    );
    assert.equal(
      data.answers({
        target: {
          storeId: scope.storeId,
          interactionId: answer.intent.interaction.id,
          revision: answer.intent.interaction.revision,
        },
      })[0]?.phase,
      'accepted',
    );
    const other = answerRow(278);
    other.intent.scope.storeId = 'another-store';
    other.intent.scope.sessionId = 'other-session';
    other.intent.interaction.sessionId = 'other-session';
    other.intent.interaction.id = answer.intent.interaction.id;
    other.intent.request.expectedStoreId = 'another-store';
    other.intent.bodyDigest = callerDigest(other.intent.request);
    other.intent.requestDigest = answerRequestDigest(
      other.intent.interaction.id,
      other.intent.request,
    );
    assert.equal(data.beginAnswer(other).created, true);
    data.finishAnswer(other.intent.request.commandId, 'accepted');
    assert.equal(
      data.answers({ observation: { storeId: 'another-store', sessionId: 'other-session' } })
        .length,
      133,
    );
    assert.equal(
      data.answers({
        target: {
          storeId: 'another-store',
          interactionId: answer.intent.interaction.id,
          revision: answer.intent.interaction.revision,
        },
      })[0]?.intent.request.commandId,
      'answer-278',
    );
    assert.equal(data.answers().length, 279);
    assert.deepEqual(
      data.answers().find((row) => row.intent.request.commandId === 'answer-0')!.intent,
      answer.intent,
    );
    assert.equal(data.finishAnswer('answer-0', 'accepted').phase, 'accepted');
    assert.equal(data.finishAnswer('answer-0', 'unknown').phase, 'accepted');
    assert.equal(data.finishAnswer('answer-129', 'failed').phase, 'failed');
    assert.equal(data.finishAnswer('answer-129', 'unknown').phase, 'unknown');
    assert.equal(data.finishAnswer('answer-129', 'failed', true).verifiedRejection, true);
    data.close();
    data = await open();
    assert.equal(data.finishAnswer('answer-129', 'unknown').phase, 'failed');
    assert.equal(data.finishAnswer('answer-129', 'accepted').verifiedRejection, true);
    const privatePath = join(profile, 'desktop-private/data.sqlite');
    const long = answerRow(279, '🙂'.repeat(250000));
    long.intent.interaction.definitionId = 'ask_user';
    assert.equal(data.beginAnswer(long).created, true);
    const stat = () => {
      const db = new DatabaseSync(privatePath, { readOnly: true });
      try {
        return {
          logical: Number(
            db
              .prepare(
                'SELECT length(CAST(state AS BLOB)) AS n FROM answer_intents WHERE command_id=?',
              )
              .get('answer-279')!.n,
          ),
          pageCount: Number(db.prepare('PRAGMA page_count').get()!.page_count),
          freePages: Number(db.prepare('PRAGMA freelist_count').get()!.freelist_count),
          pageSize: Number(db.prepare('PRAGMA page_size').get()!.page_size),
        };
      } finally {
        db.close();
      }
    };
    data.close();
    const beforeCompact = stat();
    data = await open();
    let gets = 0;
    const receipt = {
      id: long.intent.request.commandId,
      originStoreId: scope.storeId,
      sessionId: scope.rootSessionId,
      subjectId: long.intent.subjectId,
      kind: 'interaction.answer',
      status: 'applied',
      cancelRequestedAt: null,
      requestDigest: long.intent.requestDigest,
      receipt: {
        outcome: 'answer_saved',
        interactionId: long.intent.interaction.id,
        decisionRevision: '9007199254740994',
        cancelled: false,
      },
    } as Command;
    const client = {
      serverInfo: { storeId: scope.storeId, subjectId: long.intent.subjectId },
      getView: async () =>
        ({
          storeId: scope.storeId,
          session: {
            id: scope.rootSessionId,
            workspaceId: scope.workspaceId,
            contextSelectionId: long.intent.scope.contextSelectionId,
          },
        }) as SessionView,
      getCommand: async (id: string) => {
        gets++;
        assert.equal(id, receipt.id);
        return receipt;
      },
      answerInteraction: async () => {
        throw Error('unexpected cold POST');
      },
    } as unknown as AgentClient;
    assert.equal(
      (await new NativeAnswerJournal(client, data).lookup(receipt.id)).status,
      'applied',
    );
    const compact = data.answers({ commandId: receipt.id })[0]!;
    assert.equal(compact.receiptVersion, 1);
    assert.equal(Object.hasOwn(compact.intent.request, 'answer'), false);
    assert.equal(compact.intent.bodyDigest, long.intent.bodyDigest);
    assert.equal(compact.intent.requestDigest, long.intent.requestDigest);
    assert.equal(data.beginAnswer(long).created, false);
    const different = answerRow(279, 'different contents');
    different.intent.interaction.definitionId = 'ask_user';
    assert.throws(() => data.beginAnswer(different), /answer_intent_conflict/);
    data.close();
    const afterCompact = stat();
    assert.ok(afterCompact.logical < beforeCompact.logical / 100);
    assert.ok(afterCompact.freePages > beforeCompact.freePages);
    console.log(
      'answer receipt compact bytes/pages',
      JSON.stringify({ beforeCompact, afterCompact }),
    );
    data = await open();
    assert.equal(
      (await new NativeAnswerJournal(client, data).lookup(receipt.id)).status,
      'applied',
    );
    assert.equal(gets, 2);
    assert.equal(data.beginAnswer(long).created, false);
    assert.deepEqual(data.answers({ commandId: receipt.id })[0], compact);
    data.close();
    const crash = () => {
      const clean = readFileSync(privatePath);
      const writer = spawnSync(process.execPath, [process.argv[1]!, 'crash', profileJson!], {
        timeout: 5000,
      });
      assert.equal(writer.signal, 'SIGKILL', writer.stderr.toString());
      assert.equal(readFileSync(privatePath).equals(clean), false);
      assert.ok(existsSync(privatePath + '-journal'));
    };
    data = await open();
    const committedDraft = data.read(scope);
    const committedReceipt = data.answers({ commandId: receipt.id });
    data.close();
    crash();
    const readOnly = new DatabaseSync(privatePath, { readOnly: true });
    try {
      assert.throws(() => readOnly.prepare('PRAGMA user_version').get(), { errcode: 776 });
    } finally {
      readOnly.close();
    }
    data = await open();
    assert.deepEqual(data.read(scope), committedDraft);
    assert.deepEqual(data.answers({ commandId: receipt.id }), committedReceipt);
    data.close();
    assert.equal(existsSync(privatePath + '-journal'), false);
    const legacy = new DatabaseSync(privatePath);
    assertEmptyMcpTable(legacy);
    legacy.close();
    for (const version of [1, 2, 5, 7, 12, 14]) {
      const old = new DatabaseSync(privatePath);
      old.exec(`PRAGMA user_version=${version}`);
      old.close();
      if (version === 14) crash();
      const bytes = readFileSync(privatePath);
      const journal = version === 14 ? readFileSync(privatePath + '-journal') : undefined;
      data = await open();
      assert.throws(() => data.read(scope), /draft_storage_unavailable/);
      assert.throws(() => data.save(scope, 2, 'overwrite'), /draft_storage_unavailable/);
      data.close();
      assert.deepEqual(readFileSync(privatePath), bytes);
      if (journal) assert.ok(readFileSync(privatePath + '-journal').equals(journal));
    }
    const current = new DatabaseSync(privatePath);
    current.exec('PRAGMA user_version=15; CREATE TABLE unexpected(id TEXT);');
    current.close();
    const invalidSchema = readFileSync(privatePath);
    data = await open();
    assert.throws(() => data.read(scope), /draft_storage_unavailable/);
    assert.throws(() => data.save(scope, 2, 'overwrite'), /draft_storage_unavailable/);
    data.close();
    assert.deepEqual(readFileSync(privatePath), invalidSchema);
    const repaired = new DatabaseSync(privatePath);
    repaired.exec('DROP TABLE unexpected');
    repaired.close();
    data = await open();
    assert.equal(data.read(scope).revision, 2);
    assert.equal(data.begin(input).value.phase, 'created');
    assert.equal(data.beginRecovery(recovery).created, false);
    assert.deepEqual(data.recoveries(), []);
    const callerScope = {
      storeId: scope.storeId,
      workspaceId: scope.workspaceId,
      sessionId: scope.rootSessionId,
    };
    const callerRow = (commandId: string, extra = '') => {
      const request: CallerCommandRequest = {
        kind: 'run.start',
        commandId,
        expectedStoreId: scope.storeId,
        content: '原🙂é\r\n',
        ...(extra
          ? {
              extensionInputs: [
                {
                  extensionId: 'builtin.planning',
                  definitionVersion: '1',
                  input: { mode: 'plan', full: extra },
                },
              ],
            }
          : {}),
      };
      return validateCallerRecord({
        intent: {
          scope: callerScope,
          request,
          target: callerTarget(callerScope, request),
          subjectId: 'local-user',
          bodyDigest: callerDigest(request),
          requestDigest: callerTextDigest(canonicalCallerCommandRequest(request)),
        },
        phase: 'submitting',
      });
    };
    const caller = callerRow('caller-original');
    assert.equal(data.beginCaller(caller).created, true);
    data.close();
    data = await open();
    assert.equal(data.beginCaller(caller).created, false);
    assert.deepEqual(data.callers()[0]!.intent.request, caller.intent.request);
    assert.throws(() => data.clearCaller('caller-original'), /caller_clear_unconfirmed/);
    for (let i = 1; i < 128; i++) data.beginCaller(callerRow(`caller-${i}`));
    assert.equal(data.callers().length, 128);
    assert.equal(data.beginCaller(callerRow('caller-overflow')).created, true);
    assert.equal(data.callers().length, 129);
    data.finishCaller('caller-overflow', 'rejected');
    data.clearCaller('caller-overflow');
    assert.throws(
      () => data.beginCaller({ ...caller, intent: { ...caller.intent, subjectId: 'other' } }),
      /caller_intent_conflict/,
    );
    data.finishCaller('caller-original', 'applied');
    assert.equal(data.finishCaller('caller-original', 'unknown').phase, 'applied');
    data.clearCaller('caller-original');
    for (let i = 1; i < 128; i++) {
      data.finishCaller(`caller-${i}`, 'rejected');
      data.clearCaller(`caller-${i}`);
    }
    for (let i = 0; i < 128; i++) {
      data.beginCaller(callerRow(`applied-${i}`));
      data.finishCaller(`applied-${i}`, 'applied');
    }
    data.close();
    data = await open();
    assert.equal(data.beginCaller(callerRow('after-applied-capacity')).created, true);
    assert.equal(data.callers().length, 128);
    assert.equal(data.caller('applied-0')?.phase, 'applied');
    assert.equal(data.beginCaller(callerRow('applied-0')).created, false);
    for (let i = 0; i < 128; i++) data.clearCaller(`applied-${i}`);
    data.finishCaller('after-applied-capacity', 'rejected');
    data.clearCaller('after-applied-capacity');
    const legacyRejected = callerRow('legacy-rejected');
    const legacySuccess = callerRow('legacy-success');
    data.close();
    const legacyCallerDb = new DatabaseSync(join(profile, 'desktop-private', 'data.sqlite'));
    const insert = legacyCallerDb.prepare('INSERT INTO caller_intents VALUES (?,?)');
    insert.run('legacy-rejected', JSON.stringify({ ...legacyRejected, phase: 'rejected' }));
    insert.run('legacy-success', JSON.stringify({ ...legacySuccess, phase: 'applied' }));
    legacyCallerDb.close();
    data = await open();
    assert.equal(data.caller('legacy-rejected'), undefined);
    assert.equal(data.caller('legacy-success')?.phase, 'applied');
    data.beginCaller(callerRow('still-unknown'));
    data.finishCaller('still-unknown', 'unknown');
    data.beginCaller(callerRow('recent-rejected'));
    data.finishCaller('recent-rejected', 'rejected');
    assert.equal(data.caller('recent-rejected')?.phase, 'rejected');
    data.beginCaller(callerRow('later-success'));
    data.finishCaller('later-success', 'applied');
    assert.equal(data.caller('recent-rejected'), undefined);
    assert.equal(data.caller('still-unknown')?.phase, 'unknown');
    data.finishCaller('still-unknown', 'rejected');
    data.clearCaller('still-unknown');
    data.clearCaller('legacy-success');
    data.clearCaller('later-success');
    const large = '中'.repeat(400000);
    for (let i = 0; i < 14; i++) data.beginCaller(callerRow(`large-${i}`, large));
    assert.equal(data.callers().length, 14);
    const largeRequest = data.callers()[0]!.intent.request;
    if (largeRequest.kind !== 'run.start') throw Error('actual_large_kind');
    const fullInput = largeRequest.extensionInputs?.[0]?.input;
    if (
      !fullInput ||
      typeof fullInput !== 'object' ||
      Array.isArray(fullInput) ||
      !('full' in fullInput)
    )
      throw Error('actual_large_input');
    assert.equal(fullInput.full, large);
    for (const row of data.callers()) {
      data.finishCaller(row.intent.request.commandId, 'rejected');
      data.clearCaller(row.intent.request.commandId);
    }
    data.beginCaller(caller);
    data.close();
    let callerCorrupt = new DatabaseSync(privatePath);
    const intactCaller = String(
      callerCorrupt
        .prepare('SELECT state FROM caller_intents WHERE command_id=?')
        .get('caller-original')!.state,
    );
    callerCorrupt
      .prepare('UPDATE caller_intents SET state=? WHERE command_id=?')
      .run('{bad', 'caller-original');
    callerCorrupt.close();
    const badCallerBytes = readFileSync(privatePath);
    data = await open();
    assert.throws(() => data.callers(), /caller_storage_unavailable|draft_storage_unavailable/);
    assert.throws(
      () => data.beginCaller(callerRow('bad-replacement')),
      /caller_storage_unavailable|draft_storage_unavailable/,
    );
    data.close();
    assert.deepEqual(readFileSync(privatePath), badCallerBytes);
    callerCorrupt = new DatabaseSync(privatePath);
    callerCorrupt
      .prepare('UPDATE caller_intents SET state=? WHERE command_id=?')
      .run(intactCaller, 'caller-original');
    callerCorrupt.close();
    data = await open();
    const providerOriginal = parseConfigurationRecord({
      kind: 'provider',
      input: {
        expectedStoreId: scope.storeId,
        commandId: 'provider-original',
        expectedReadSet: {
          userEtag: 'a'.repeat(64),
          workspaceEtag: null,
          explicitDigest: 'b'.repeat(64),
          effectiveDigest: 'c'.repeat(64),
        },
        operation: {
          provider: 'openai',
          connectionId: null,
          baseURL: 'https://provider.invalid/v1',
          modelNames: ['模型雪🙂é'],
          credential: 'replace',
        },
      },
      state: {
        kind: 'settings.providers.submission',
        commandId: 'provider-original',
        storeId: scope.storeId,
        observationId: 1,
        operation: {
          provider: 'openai',
          connectionId: null,
          baseURL: 'https://provider.invalid/v1',
          modelNames: ['模型雪🙂é'],
          credential: 'replace',
        },
        phase: 'unknown',
      },
    });
    if (providerOriginal.kind !== 'provider') throw Error('actual_provider_record');
    data.saveConfiguration(providerOriginal);
    data.rememberModelRoute(scope.storeId, scope.rootSessionId, 'model-original');
    data.rememberModelRoute('other-store', scope.rootSessionId, 'model-other');
    assert.throws(
      () =>
        data.saveConfiguration({
          ...providerOriginal,
          input: { ...providerOriginal.input, secret: 'never-persist-key' },
        } as never),
      /draft_storage_unavailable/,
    );
    data.close();
    data = await open();
    assert.deepEqual(data.configurations(), [providerOriginal]);
    assert.equal(data.modelRoute(scope.storeId, scope.rootSessionId), 'model-original');
    assert.equal(data.modelRoute('other-store', scope.rootSessionId), 'model-other');
    assert.equal(data.modelRoute(scope.storeId, 'other-session'), undefined);
    assert.throws(
      () =>
        data.saveConfiguration({
          ...providerOriginal,
          input: {
            ...providerOriginal.input,
            expectedReadSet: {
              ...providerOriginal.input.expectedReadSet,
              effectiveDigest: 'd'.repeat(64),
            },
          },
        }),
      /configuration_storage_unavailable/,
    );
    data.saveConfiguration({
      ...providerOriginal,
      state: { ...providerOriginal.state, phase: 'applied' },
    });
    assert.deepEqual(data.configurations(), []);
    data.saveConfiguration(providerOriginal);
    data.close();
    let configurationDb = new DatabaseSync(privatePath);
    assert.equal(configurationDb.prepare('PRAGMA user_version').get()!.user_version, 15);
    assertEmptyMcpTable(configurationDb);
    const originalConfiguration = configurationDb
      .prepare('SELECT state FROM configuration_intents WHERE command_id=?')
      .get('provider-original')!.state as string;
    assert.equal(originalConfiguration.includes('"secret"'), false);
    assert.equal(originalConfiguration.includes('never-persist-key'), false);
    configurationDb
      .prepare('UPDATE configuration_intents SET state=? WHERE command_id=?')
      .run('{bad', 'provider-original');
    configurationDb.close();
    const brokenConfigurationBytes = readFileSync(privatePath);
    data = await open();
    assert.throws(() => data.configurations(), /draft_storage_unavailable/);
    assert.throws(
      () =>
        data.saveConfiguration({
          ...providerOriginal,
          input: { ...providerOriginal.input, commandId: 'replacement' },
          state: { ...providerOriginal.state, commandId: 'replacement' },
        }),
      /draft_storage_unavailable/,
    );
    data.close();
    assert.deepEqual(readFileSync(privatePath), brokenConfigurationBytes);
    configurationDb = new DatabaseSync(privatePath);
    configurationDb
      .prepare('UPDATE configuration_intents SET state=? WHERE command_id=?')
      .run(originalConfiguration, 'provider-original');
    configurationDb.close();
    // Annotation envelopes remain Native-only metadata; legacy JSON strings above are unchanged.
    data = await open();
    const { saved: note } = annotationFixture();
    const noteScope = { ...scope, rootSessionId: 'note-only' };
    let noteDraft = data.save(noteScope, 0, '', [note], 0);
    data.close();
    data = await open();
    assert.deepEqual(data.read(noteScope), noteDraft);
    assert(!JSON.stringify(noteDraft).includes('/9j/2Q=='));
    assert.throws(() => data.save(noteScope, 0, 'stale', [note]), /draft_revision_conflict/);
    assert.throws(
      () => data.save(noteScope, noteDraft.revision, 'older writer'),
      /browser_annotation_draft_required/,
    );
    const noteCaller = (commandId: string, original: typeof noteDraft) => {
      const request: CallerCommandRequest = {
        kind: 'run.start',
        commandId,
        expectedStoreId: original.storeId,
        content: composeBrowserDraft(original),
        images: (original.browserAnnotations ?? []).map((note) => ({
          name: 'snapshot.jpg',
          reference: {
            id: note.id,
            storeId: original.storeId,
            sessionId: original.rootSessionId,
            subjectId: 'local-user',
            scope: { kind: 'session' as const, id: original.rootSessionId },
            hash: note.imageHash,
            size: String(note.frame.byteLength),
            mediaType: note.frame.mimeType,
          },
        })),
      };
      const callerScope = {
        storeId: original.storeId,
        workspaceId: original.workspaceId,
        sessionId: original.rootSessionId,
      };
      return validateCallerRecord({
        intent: {
          scope: callerScope,
          request,
          subjectId: 'local-user',
          target: callerTarget(callerScope, request),
          bodyDigest: callerDigest(request),
          requestDigest: callerTextDigest(canonicalCallerCommandRequest(request)),
          draft: nativeDraftProof(original),
        },
        phase: 'submitting',
      });
    };
    data.beginCaller(noteCaller('notes-only-command', noteDraft));
    data.finishCaller('notes-only-command', 'unknown');
    data.close();
    data = await open();
    assert.deepEqual(data.read(noteScope), noteDraft); // Unknown does not consume or retry.
    data.finishCaller('notes-only-command', 'accepted');
    assert.equal(data.read(noteScope).content, '');
    assert.equal(data.read(noteScope).browserAnnotations, undefined);
    assert.equal(data.read(noteScope).revision, noteDraft.revision + 1);
    // A later prompt edit survives; only the exact submitted note version is consumed.
    const editScope = { ...scope, rootSessionId: 'note-new-edit' };
    noteDraft = data.save(editScope, 0, 'old prompt', [note], 0);
    data.beginCaller(noteCaller('old-note-command', noteDraft));
    const editedNote = { ...note, id: 'new-note', version: 2, note: 'new note' };
    data.save(editScope, noteDraft.revision, 'new prompt', [note, editedNote], 0);
    data.finishCaller('old-note-command', 'accepted');
    assert.equal(data.read(editScope).content, 'new prompt');
    assert.deepEqual(data.read(editScope).browserAnnotations, [editedNote]);
    const modifiedScope = { ...scope, rootSessionId: 'note-new-version' };
    noteDraft = data.save(modifiedScope, 0, 'original', [note], 0);
    data.beginCaller(noteCaller('old-version-command', noteDraft));
    const editedVersion = { ...note, version: 2, note: 'version two' };
    data.save(modifiedScope, noteDraft.revision, 'edited', [editedVersion], 0);
    data.finishCaller('old-version-command', 'accepted');
    assert.deepEqual(data.read(modifiedScope).browserAnnotations, [editedVersion]);
    data.close();
    data = await open();
    assert.equal(data.read(editScope).content, 'new prompt');
    assert.deepEqual(data.read(modifiedScope).browserAnnotations, [editedVersion]);
    const outputScope = { ...scope, rootSessionId: 'output-draft' };
    const outputFiles = [
      {
        id: 'stable-chip',
        name: '报告.docx',
        context: {
          sourceHash: 'a'.repeat(64),
          selection: {
            kind: 'word' as const,
            start: { path: '/body/p[1]', offset: 0 },
            end: { path: '/body/p[1]', offset: 4 },
            text: '报告文本',
          },
        },
        target: {
          storeId: scope.storeId,
          sessionId: outputScope.rootSessionId,
          fileId: 'immutable-file',
          locator: {
            kind: 'delivery' as const,
            key: 'delivery/00000000000000000001/job/immutable-file',
          },
        },
      },
    ];
    outputFiles.push({
      ...outputFiles[0]!,
      id: 'second-selection',
      context: {
        ...outputFiles[0]!.context,
        selection: {
          ...outputFiles[0]!.context.selection,
          start: { path: '/body/p[2]', offset: 2 },
          end: { path: '/body/p[2]', offset: 6 },
        },
      },
    });
    const outputDraft = data.save(outputScope, 0, 'please edit', [], 0, outputFiles);
    const proof = nativeDraftProof(outputDraft);
    assert.notEqual(proof.textDigest, callerTextDigest(outputDraft.content));
    assert.throws(
      () => data.save(outputScope, outputDraft.revision, 'unsafe omission'),
      /output_draft_required/,
    );
    data.close();
    data = await open();
    assert.deepEqual(data.read(outputScope).outputFiles, outputFiles);
    assert.deepEqual(nativeDraftProof(data.read(outputScope)), proof);
    data.beginCaller(noteCaller('output-edit-command', data.read(outputScope)));
    data.finishCaller('output-edit-command', 'unknown');
    assert.deepEqual(data.read(outputScope).outputFiles, outputFiles);
    data.finishCaller('output-edit-command', 'accepted');
    assert.equal(data.read(outputScope).outputFiles, undefined);
    assert.equal(data.read(outputScope).content, '');
    data.close();
    let corrupt = new DatabaseSync(privatePath);
    const intact = String(
      corrupt
        .prepare('SELECT state FROM recovery_intents WHERE command_id=?')
        .get(recovery.commandId)!.state,
    );
    corrupt
      .prepare('UPDATE recovery_intents SET state=? WHERE command_id=?')
      .run(JSON.stringify({ ...JSON.parse(intact), phase: 'invented' }), recovery.commandId);
    corrupt.close();
    const corruptBytes = readFileSync(privatePath);
    data = await open();
    assert.throws(() => data.recoveries(), /recovery_storage_unavailable/);
    data.close();
    assert.deepEqual(readFileSync(privatePath), corruptBytes);
    corrupt = new DatabaseSync(privatePath);
    corrupt
      .prepare('UPDATE recovery_intents SET state=? WHERE command_id=?')
      .run(intact, recovery.commandId);
    corrupt.close();
    let raw = new DatabaseSync(privatePath);
    raw.exec('PRAGMA user_version=157');
    raw.close();
    const unknownBytes = readFileSync(privatePath);
    data = await open();
    assert.throws(() => data.read(scope), /draft_storage_unavailable/);
    data.close();
    assert.deepEqual(readFileSync(privatePath), unknownBytes);
    raw = new DatabaseSync(privatePath);
    raw.exec('PRAGMA user_version=15');
    raw.prepare('UPDATE drafts SET content=? WHERE id=?').run('{}', draft.id);
    raw.close();
    const damagedRowBytes = readFileSync(privatePath);
    data = await open();
    assert.throws(
      () => data.save(scope, 2, 'overwrite corrupted row'),
      /draft_storage_unavailable/,
    );
    data.close();
    assert.deepEqual(readFileSync(privatePath), damagedRowBytes);
    const alias = join(root, 'db-hardlink');
    linkSync(privatePath, alias);
    data = await open();
    assert.throws(() => data.read(scope), /draft_storage_unavailable/);
    data.close();
    unlinkSync(alias);
    const path = join(profile, 'desktop-private/data.sqlite'),
      bad = Buffer.from('not sqlite: preserve original bytes');
    writeFileSync(path, bad);
    data = await open();
    assert.throws(() => data.read(scope), /draft_storage_unavailable/);
    assert.throws(() => data.save(scope, 0, ''), /draft_storage_unavailable/);
    assert.deepEqual(readFileSync(path), bad);
    data.close();
    console.log('private-node-qualified');
  } finally {
    // The invoking qualification owns and removes the isolated profile root.
  }
}

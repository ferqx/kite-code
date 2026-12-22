import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { selectProfile } from '@kite-ai/agent/profile';
import type { StartCommandRequest } from '@kite-ai/client';
import { canonicalCallerCommandRequest } from '@kite-ai/client';
import { callerDigest, callerTarget, callerTextDigest } from '../electron/caller-journal';
import { openPrivateData } from '../electron/private-data';
import { acquireDesktopProfileAccess } from '../electron/profile-access';
import {
  browserDraftMatches,
  browserDraftProofText,
  composeBrowserDraft,
} from '../src/browser-annotation-content';
import type { NativeCallerRecord } from '../src/native-bridge';
import {
  isOfficeEditContext,
  outputDraftLabel,
  readOutputDraftFiles,
} from '../src/output-files-bridge';

const input = JSON.parse(process.argv[2]!);
let access: Awaited<ReturnType<typeof acquireDesktopProfileAccess>>;
const open = async () => {
  access = await acquireDesktopProfileAccess(input);
  return openPrivateData(selectProfile(input.profile).profilePath, access);
};
let data = await open();
const close = () => {
  data.close();
  access.close();
};
const checked: string[] = [];
try {
  for (const phase of ['accepted', 'applied', 'unknown', 'rejected'] as const) {
    const scope = { storeId: 'store', workspaceId: 'workspace', rootSessionId: phase };
    const content = `原提示词 ${phase} 雪🙂  `;
    const saved = data.save(scope, 0, `${content}\r\n\n\r\n`);
    assert.equal(saved.consumedFrom, undefined);
    const request: StartCommandRequest = {
      kind: 'run.start',
      expectedStoreId: scope.storeId,
      commandId: phase,
      content,
    };
    const callerScope = {
      storeId: scope.storeId,
      workspaceId: scope.workspaceId,
      sessionId: scope.rootSessionId,
    };
    const record: NativeCallerRecord = {
      intent: {
        scope: callerScope,
        subjectId: 'local-user',
        request,
        target: callerTarget(callerScope, request),
        bodyDigest: callerDigest(request),
        requestDigest: callerTextDigest(canonicalCallerCommandRequest(request)),
        draft: {
          id: saved.id,
          revision: String(saved.revision),
          textDigest: callerTextDigest(saved.content),
        },
      },
      phase: 'submitting',
    };
    data.beginCaller(record);
    data.finishCaller(phase, phase);
    const sent = phase === 'accepted' || phase === 'applied';
    assert.equal(data.readId(saved.id).content, sent ? '' : saved.content);
    assert.equal(data.read(scope).content, sent ? '' : saved.content);
    assert.equal(data.read(scope).revision, sent ? 2 : 1);
    assert.deepEqual(
      data.read(scope).consumedFrom,
      sent ? { commandId: phase, revision: 1 } : undefined,
    );
    assert.equal(
      data.confirmedDraftConsumption!(scope, saved.id, phase, '1'),
      sent ? 2 : undefined,
    );
    assert.equal(data.confirmedDraftConsumption!(scope, saved.id, 'other', '1'), undefined);
    assert.equal(data.confirmedDraftConsumption!(scope, saved.id, phase, '0'), undefined);
    assert.equal(
      data.confirmedDraftConsumption!({ ...scope, rootSessionId: 'other' }, saved.id, phase, '1'),
      undefined,
    );
    close();
    data = await open();
    assert.equal(data.read(scope).content, sent ? '' : saved.content);
    assert.equal(data.read(scope).consumedFrom, undefined);
    checked.push(`cold-${phase}`);
  }
  const scope = { storeId: 'store', workspaceId: 'workspace', rootSessionId: 'new-edit' };
  const saved = data.save(scope, 0, '原提示词');
  const original = data.callers().find((r) => r.intent.request.commandId === 'accepted')!;
  const request: StartCommandRequest = {
    kind: 'run.start',
    expectedStoreId: 'store',
    commandId: 'new-edit',
    content: saved.content,
  };
  const record: NativeCallerRecord = {
    intent: {
      ...original.intent,
      scope: { ...original.intent.scope, sessionId: scope.rootSessionId },
      request,
      target: { kind: 'session', id: scope.rootSessionId },
      bodyDigest: callerDigest(request),
      requestDigest: callerTextDigest(canonicalCallerCommandRequest(request)),
      draft: {
        id: saved.id,
        revision: String(saved.revision),
        textDigest: callerTextDigest(saved.content),
      },
    },
    phase: 'submitting',
  };
  data.beginCaller(record);
  data.save(scope, saved.revision, '发送期间新输入');
  data.finishCaller('new-edit', 'accepted');
  assert.equal(data.read(scope).content, '发送期间新输入');
  assert.equal(data.confirmedDraftConsumption!(scope, saved.id, 'new-edit', '1'), undefined);
  checked.push('new-revision-preserved');

  // Model the old on-disk layout: an accepted caller and its unchanged saved prompt.
  const path = join(selectProfile(input.profile).profilePath, 'desktop-private/data.sqlite');
  const db = new DatabaseSync(path);
  try {
    db.prepare('UPDATE drafts SET content=?,revision=? WHERE id=?').run(
      JSON.stringify('原提示词'),
      1,
      saved.id,
    );
  } finally {
    db.close();
  }
  close();
  data = await open();
  assert.equal(data.read(scope).content, '');
  assert.equal(data.read(scope).revision, 2);
  assert.equal(data.read(scope).revision, 2);
  assert.deepEqual(data.read(scope).consumedFrom, { commandId: 'new-edit', revision: 1 });
  assert.equal(data.confirmedDraftConsumption!(scope, saved.id, 'new-edit', '1'), undefined);
  assert.equal(
    data.callers().find((r) => r.intent.request.commandId === 'new-edit')!.phase,
    'accepted',
  );
  checked.push('legacy-accepted-reconciled-once');

  // Saving identical text again is a new draft; an old receipt cannot consume it.
  data.save(scope, 2, '原提示词');
  data.finishCaller('new-edit', 'applied');
  close();
  data = await open();
  assert.equal(data.read(scope).content, '原提示词');
  assert.equal(data.read(scope).revision, 3);
  checked.push('identical-new-draft-preserved');

  // Storage failure cannot commit an accepted receipt while leaving its draft unconsumed.
  const rollbackScope = { ...scope, rootSessionId: 'rollback' };
  const rollbackDraft = data.save(rollbackScope, 0, '事务失败时保留原文');
  const rollbackRequest = { ...request, commandId: 'rollback', content: rollbackDraft.content };
  data.beginCaller({
    intent: {
      ...record.intent,
      scope: { ...record.intent.scope, sessionId: 'rollback' },
      target: { kind: 'session', id: 'rollback' },
      request: rollbackRequest,
      bodyDigest: callerDigest(rollbackRequest),
      requestDigest: callerTextDigest(canonicalCallerCommandRequest(rollbackRequest)),
      draft: {
        id: rollbackDraft.id,
        revision: '1',
        textDigest: callerTextDigest(rollbackDraft.content),
      },
    },
    phase: 'submitting',
  });
  const blocked = new DatabaseSync(path);
  try {
    blocked.exec(
      "CREATE TRIGGER owned_draft_failure BEFORE UPDATE ON drafts BEGIN SELECT RAISE(ABORT,'owned_failure'); END",
    );
    assert.throws(() => data.finishCaller('rollback', 'accepted'), /draft_storage_unavailable/);
    assert.equal(
      data.callers().find((r) => r.intent.request.commandId === 'rollback')!.phase,
      'submitting',
    );
    assert.equal(data.read(rollbackScope).content, rollbackDraft.content);
  } finally {
    blocked.exec('DROP TRIGGER owned_draft_failure');
    blocked.close();
  }
  checked.push('receipt-and-draft-atomic');

  const preparePrompt = (sessionId: string) => {
    const promptScope = { ...scope, rootSessionId: sessionId };
    const prompt = data.save(promptScope, 0, `original ${sessionId}`);
    const promptRequest = { ...request, commandId: sessionId, content: prompt.content };
    data.beginCaller({
      intent: {
        ...record.intent,
        scope: { ...record.intent.scope, sessionId },
        target: { kind: 'session', id: sessionId },
        request: promptRequest,
        bodyDigest: callerDigest(promptRequest),
        requestDigest: callerTextDigest(canonicalCallerCommandRequest(promptRequest)),
        draft: {
          id: prompt.id,
          revision: String(prompt.revision),
          textDigest: callerTextDigest(prompt.content),
        },
      },
      phase: 'submitting',
    });
    return { scope: promptScope, draft: prompt };
  };

  const consumed = preparePrompt('consumption-proof');
  data.finishCaller('consumption-proof', 'accepted');
  const proof = { commandId: 'consumption-proof', revision: 1 };
  assert.deepEqual(data.read(consumed.scope).consumedFrom, proof);
  assert.deepEqual(data.read(consumed.scope).consumedFrom, proof);
  assert.equal(data.readId(consumed.draft.id).consumedFrom, undefined);
  assert.equal(
    data.list().drafts.find((value) => value.id === consumed.draft.id)!.consumedFrom,
    undefined,
  );
  const next = data.save(consumed.scope, 2, 'next unsent draft');
  assert.equal(next.revision, 3);
  assert.equal(next.consumedFrom, undefined);
  assert.equal(data.read(consumed.scope).consumedFrom, undefined);
  data.finishCaller('consumption-proof', 'applied');
  close();
  data = await open();
  assert.equal(data.read(consumed.scope).content, 'next unsent draft');
  assert.equal(data.read(consumed.scope).revision, 3);
  assert.equal(data.read(consumed.scope).consumedFrom, undefined);
  checked.push('committed-consumption-proof-and-save-invalidation');

  const cleared = preparePrompt('independent-clear');
  data.save(cleared.scope, 1, '');
  data.finishCaller('independent-clear', 'accepted');
  assert.equal(data.read(cleared.scope).revision, 2);
  assert.equal(data.read(cleared.scope).content, '');
  assert.equal(data.read(cleared.scope).consumedFrom, undefined);
  assert.throws(() => data.save(cleared.scope, 1, 'later edit'), /draft_revision_conflict/);
  checked.push('independent-empty-clear-keeps-cas-conflict');

  // DELETE journaling permits the UPDATE under a RESERVED lock, but a second
  // reader's SHARED lock blocks COMMIT. No hot consumption proof may leak.
  const commitFailure = preparePrompt('commit-failure');
  const reader = new DatabaseSync(path);
  try {
    reader.exec('BEGIN');
    reader.prepare('SELECT revision FROM drafts WHERE id=?').get(commitFailure.draft.id);
    assert.throws(
      () => data.finishCaller('commit-failure', 'accepted'),
      /draft_storage_unavailable/,
    );
    assert.equal(
      data.callers().find((value) => value.intent.request.commandId === 'commit-failure')!.phase,
      'submitting',
    );
    assert.equal(data.read(commitFailure.scope).revision, 1);
    assert.equal(data.read(commitFailure.scope).content, commitFailure.draft.content);
  } finally {
    reader.exec('ROLLBACK');
    reader.close();
  }
  const independentWriter = new DatabaseSync(path);
  try {
    independentWriter
      .prepare('UPDATE drafts SET revision=2,content=? WHERE id=?')
      .run(JSON.stringify(''), commitFailure.draft.id);
  } finally {
    independentWriter.close();
  }
  assert.equal(data.read(commitFailure.scope).revision, 2);
  assert.equal(data.read(commitFailure.scope).content, '');
  assert.equal(data.read(commitFailure.scope).consumedFrom, undefined);
  checked.push('commit-rollback-cannot-publish-consumption-proof');

  let firstConsumed: ReturnType<typeof preparePrompt> | undefined;
  let lastConsumed: ReturnType<typeof preparePrompt> | undefined;
  for (let index = 0; index < 129; index++) {
    const sessionId = `bounded-consumption-${index}`;
    lastConsumed = preparePrompt(sessionId);
    firstConsumed ??= lastConsumed;
    data.finishCaller(sessionId, 'applied');
    data.clearCaller(sessionId);
  }
  assert.equal(data.read(firstConsumed!.scope).consumedFrom, undefined);
  assert.deepEqual(data.read(lastConsumed!.scope).consumedFrom, {
    commandId: 'bounded-consumption-128',
    revision: 1,
  });
  checked.push('bounded-hot-consumption-proof');

  const referenceScope = { storeId: 'store', workspaceId: 'workspace', rootSessionId: 'quoted' };
  const references = [
    {
      id: 'ref',
      comment: '',
      source: {
        kind: 'message' as const,
        messageId: 'msg',
        quote: '引用',
        start: 0,
        end: 2,
        before: '',
        after: '',
      },
    },
  ];
  const largeScope = { ...referenceScope, rootSessionId: 'many-quotes' };
  const many = Array.from({ length: 150 }, (_, i) => ({
    ...references[0]!,
    id: 'quote-' + i,
    comment: i === 149 ? '长评论'.repeat(6000) : '',
  }));
  data.save(largeScope, 0, '提问', [], 0, [], many);
  const quoted = data.save(referenceScope, 0, '', [], 0, [], references);
  close();
  data = await open();
  assert.deepEqual(data.read(referenceScope).references, references);
  assert.deepEqual(data.read(largeScope).references, many);
  assert.throws(() => data.save(referenceScope, quoted.revision, 'overwrite'));
  const quotedIntent: StartCommandRequest = {
    kind: 'run.start',
    expectedStoreId: 'store',
    commandId: 'quoted',
    content: composeBrowserDraft(quoted),
  };
  const quotedScope = { storeId: 'store', workspaceId: 'workspace', sessionId: 'quoted' };
  data.beginCaller({
    phase: 'submitting',
    intent: {
      request: quotedIntent,
      scope: quotedScope,
      subjectId: 'local-user',
      target: callerTarget(quotedScope, quotedIntent),
      referenceSpan: [0, quotedIntent.content.length],
      bodyDigest: callerDigest(quotedIntent),
      requestDigest: callerTextDigest(canonicalCallerCommandRequest(quotedIntent)),
      draft: {
        id: quoted.id,
        revision: '1',
        textDigest: callerTextDigest(browserDraftProofText(quoted)),
      },
    },
  });
  data.finishCaller('quoted', 'accepted');
  assert.equal(data.read(referenceScope).references, undefined);
  assert.equal(data.read(referenceScope).revision, 2);
  data.finishCaller('quoted', 'applied');
  data.clearCaller('quoted');
  close();
  data = await open();
  assert.deepEqual(
    data.referenceSpan?.('store', 'local-user', 'quoted', 'quoted', quotedIntent.content),
    [0, quotedIntent.content.length],
  );
  assert.equal(
    data.referenceSpan?.('store', 'local-user', 'other', 'quoted', quotedIntent.content),
    undefined,
  );
  assert.equal(
    data.referenceSpan?.('store', 'local-user', 'quoted', 'quoted', `${quotedIntent.content}!`),
    undefined,
  );

  // An actual historical envelope bypasses the new writer: cold read must not
  // rewrite or discard its sparse range, ordinary prompt, or other attachment.
  const legacyScope = { storeId: 'store', workspaceId: 'workspace', rootSessionId: 'legacy-excel' };
  const legacySaved = data.save(legacyScope, 0, 'seed');
  const legacyFile = {
    id: 'legacy-excel',
    name: 'budget.xlsx',
    target: {
      storeId: 'store',
      sessionId: 'legacy-excel',
      fileId: 'file',
      locator: { kind: 'delivery' as const, key: 'delivery/excel' },
    },
    context: {
      sourceHash: 'a'.repeat(64),
      selection: {
        kind: 'excel' as const,
        sheet: '预算',
        range: 'A1:C3',
        cells: [{ address: 'A1', path: '/预算/A1', value: '12' }],
      },
    },
  };
  const plainFile = {
    id: 'ordinary-file',
    name: 'notes.txt',
    target: {
      ...legacyFile.target,
      fileId: 'plain',
      locator: { kind: 'delivery' as const, key: 'delivery/plain' },
    },
  };
  const originalContent = '普通草稿文字保留：雪🙂';
  const envelope = JSON.stringify({
    kind: 'browser_annotation_draft',
    content: originalContent,
    browserAnnotations: [],
    annotationImageOffset: 0,
    outputFiles: [legacyFile, plainFile],
  });
  const legacyDb = new DatabaseSync(path);
  legacyDb.prepare('UPDATE drafts SET content=? WHERE id=?').run(envelope, legacySaved.id);
  const before = legacyDb.prepare('SELECT * FROM drafts WHERE id=?').get(legacySaved.id);
  legacyDb.close();
  close();
  data = await open();
  const recovered = data.read(legacyScope);
  assert.equal(recovered.content, originalContent);
  assert.equal(recovered.revision, legacySaved.revision);
  assert.deepEqual(recovered.outputFiles, [legacyFile, plainFile]);
  assert.deepEqual(data.readId(legacySaved.id), recovered);
  assert.match(outputDraftLabel(recovered.outputFiles![0]!), /范围需重选/);
  assert.equal(isOfficeEditContext(legacyFile.context), false);
  assert.throws(() => readOutputDraftFiles(recovered.outputFiles));
  assert.throws(() => composeBrowserDraft(recovered));
  assert.equal(browserDraftMatches(recovered, originalContent), false);
  assert.equal(
    JSON.parse(browserDraftProofText(recovered)).outputFiles[0].context.selection.range,
    'A1:C3',
  );
  const afterDb = new DatabaseSync(path);
  assert.deepEqual(afterDb.prepare('SELECT * FROM drafts WHERE id=?').get(legacySaved.id), before);
  afterDb.close();
  // Explicit later edits preserve the legacy metadata exactly, until the user
  // removes that attachment. Both writes obey the existing revision CAS.
  const edited = data.save(
    legacyScope,
    recovered.revision,
    `${originalContent} edited`,
    [],
    0,
    recovered.outputFiles,
  );
  assert.deepEqual(edited.outputFiles, [legacyFile, plainFile]);
  assert.equal(edited.revision, recovered.revision + 1);
  assert.throws(
    () => data.save(legacyScope, recovered.revision, 'stale', [], 0, []),
    /draft_revision_conflict/,
  );
  const removed = data.save(legacyScope, edited.revision, edited.content, [], 0, [plainFile]);
  assert.deepEqual(removed.outputFiles, [plainFile]);
  assert.equal(removed.revision, edited.revision + 1);
  assert.equal(composeBrowserDraft(removed), edited.content);
  checked.push('legacy-excel-draft-read-preserve-and-explicit-remove');
  const preparationScope = {
    storeId: 'store',
    workspaceId: 'new-conversation',
    rootSessionId: 'new-conversation',
  };
  const preparedText = '准备正文 雪🙂\r\n\n';
  const preparation = data.save(preparationScope, 0, preparedText);
  close();
  data = await open();
  assert.equal(data.read(preparationScope).content, preparedText);
  assert.equal(data.read({ ...preparationScope, storeId: 'other-store' }).content, '');
  checked.push('preparation-cold-single-composer-store-isolation');
  const preparationTarget = data.save(
    { ...preparationScope, workspaceId: 'actual-workspace', rootSessionId: 'preparation-target' },
    0,
    preparedText,
  );
  data.consumePreparation!(preparation.revision, preparationTarget, 'prepare-first');
  assert.equal(data.read(preparationScope).content, '');
  assert.deepEqual(data.read(preparationScope).consumedFrom, {
    commandId: 'prepare-first',
    revision: preparation.revision,
  });
  assert.equal(data.readId(preparationTarget.id).content, preparedText);
  close();
  data = await open();
  assert.equal(data.read(preparationScope).content, '');
  assert.equal(data.readId(preparationTarget.id).content, preparedText);
  checked.push('preparation-exact-handoff-cold');
  const nextPreparation = data.save(
    preparationScope,
    data.read(preparationScope).revision,
    preparedText,
  );
  const laterPreparation = data.save(
    preparationScope,
    nextPreparation.revision,
    'newer unsent edit',
  );
  data.consumePreparation!(nextPreparation.revision, preparationTarget, 'prepare-late');
  assert.equal(data.read(preparationScope).content, laterPreparation.content);
  assert.equal(data.read(preparationScope).revision, laterPreparation.revision);
  checked.push('preparation-newer-edit-not-consumed');
  const changedTarget = data.save(
    { ...preparationScope, workspaceId: 'actual-workspace', rootSessionId: 'preparation-target' },
    preparationTarget.revision,
    'new target edit',
  );
  assert.throws(
    () =>
      data.consumePreparation!(
        laterPreparation.revision,
        preparationTarget,
        'prepare-stale-target',
      ),
    /draft_revision_conflict/,
  );
  assert.equal(data.read(preparationScope).content, laterPreparation.content);
  assert.equal(data.readId(changedTarget.id).content, changedTarget.content);
  checked.push('preparation-stale-target-fails-without-clearing');
  assert.throws(
    () =>
      data.consumePreparation!(laterPreparation.revision, changedTarget, 'prepare-wrong-content'),
    /draft_content_mismatch/,
  );
  assert.equal(data.read(preparationScope).content, laterPreparation.content);
  checked.push('preparation-content-mismatch-retains-source');
  console.log(JSON.stringify({ checked }));
} finally {
  close();
}

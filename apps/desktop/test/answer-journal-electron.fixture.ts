import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron } from 'playwright';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeAnswerRecord } from '../electron/answer-journal';
import type { NativeRequest, NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage, selectNativeFixtureSession } from './native-root-page.fixture';

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

const [outdir, root, storeId, executablePath, serviceEntry] = process.argv.slice(2) as string[];
const launch = () =>
  _electron.launch({
    executablePath,
    args: [outdir!, `--user-data-dir=${join(root!, 'electron-data')}`],
    cwd: outdir,
    env: { HOME: root!, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    timeout: 10000,
  });
let app = await launch();
let main = app.process();
const firstMainPid = main.pid;
const watchdog = setTimeout(() => main.kill('SIGKILL'), 35000);
const full = '原答复🙂é\r\n完整原文';
const privatePath = join(root!, 'data/owned/desktop-private/data.sqlite');
function servicePid() {
  const children = nativeServicePids(main.pid!, executablePath!, serviceEntry!);
  assert.equal(children.length, 1);
  return children[0]!;
}
async function waitForServiceExit(pid: number) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
      throw error;
    }
    if (Date.now() >= deadline) throw Error(`owned_service_not_stopped:${pid}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
try {
  let page = await nativeRootPage(app, 10000);
  page.setDefaultTimeout(10000);
  const request = (input: NativeRequest) =>
    page.evaluate((text) => window.kiteNative!.request(JSON.parse(text)), JSON.stringify(input));
  const state = async () => (await request({ method: 'state', generation: 1 })) as NativeState;
  const until = async (predicate: (state: NativeState) => boolean) => {
    const end = Date.now() + 10000;
    let current = await state();
    while (!predicate(current)) {
      if (Date.now() > end) throw Error('answer_state_timeout');
      await new Promise((r) => setTimeout(r, 10));
      current = await state();
    }
    return current;
  };
  const row = async () =>
    app.evaluate((_electron, path) => {
      const { DatabaseSync } = process.getBuiltinModule(
        'node:sqlite',
      ) as typeof import('node:sqlite');
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        return JSON.parse(
          (db.prepare('SELECT state FROM answer_intents').get() as { state: string }).state,
        );
      } finally {
        db.close();
      }
    }, privatePath);
  await selectNativeFixtureSession(page, 's', 's');
  await selectNativeFixtureModel(page, 'fixed');
  await page.getByRole('textbox', { name: '当前会话私有草稿' }).fill('one original question');
  await page.getByRole('button', { name: '发送明确的新轮次' }).click();
  await app.evaluate((_electron, path) => {
    const proof = globalThis as typeof globalThis & {
      __answerPosts: number;
      __beforePost: NativeAnswerRecord;
      __wireBody?: NativeAnswerRecord['intent']['request'];
      __warmBlockedGets: number;
    };
    const original = globalThis.fetch;
    proof.__answerPosts = 0;
    proof.__warmBlockedGets = 0;
    globalThis.fetch = Object.assign(
      async (...args: Parameters<typeof fetch>) => {
        const request = new Request(...args);
        const pathname = new URL(request.url).pathname;
        const commandId = proof.__wireBody?.commandId;
        if (
          request.method === 'GET' &&
          commandId &&
          pathname === `/v1/commands/${encodeURIComponent(commandId)}`
        ) {
          // Keep the original receipt unobservable until this Main dies, even if
          // the live renderer automatically reconciles its unknown answer.
          proof.__warmBlockedGets++;
          throw new TypeError('owned_original_warm_get_unavailable');
        }
        if (request.method === 'POST' && pathname.endsWith('/answer')) {
          const { DatabaseSync } = process.getBuiltinModule(
            'node:sqlite',
          ) as typeof import('node:sqlite');
          const db = new DatabaseSync(path, { readOnly: true });
          try {
            proof.__beforePost = JSON.parse(
              (db.prepare('SELECT state FROM answer_intents').get() as { state: string }).state,
            );
          } finally {
            db.close();
          }
          proof.__wireBody = JSON.parse(await request.clone().text());
          proof.__answerPosts++;
          const response = await original(...args);
          await response.arrayBuffer();
          throw new TypeError('owned_original_answer_response_lost');
        }
        return original(...args);
      },
      { preconnect: original.preconnect },
    );
  }, privatePath);
  // A cached question is still readable while Main refreshes its write scope.
  const shown = await until(
    ({ selection }) =>
      selection?.session.id === 's' &&
      selection.storeId === storeId &&
      !selection.viewLoading &&
      !selection.permissionUnavailable &&
      selection.interactions.length === 1,
  );
  const card = shown.selection!.interactions[0]!,
    runId = card.runId!;
  assert.equal(card.state, 'pending');
  console.error('answer_stage', 'original question');
  await assert.rejects(
    request({
      method: 'interaction.answer',
      generation: 1,
      expectedStoreId: shown.selection!.storeId,
      sessionId: shown.selection!.session.id,
      commandId: crypto.randomUUID(),
      interactionId: card.id,
      revision: card.revision,
      answer: { kind: 'question', answers: { full } },
    }),
    /network_outcome_unknown/,
  );
  console.error('answer_stage', 'lost POST returned');
  const original = await row(),
    commandId = original.intent.request.commandId;
  assert.equal(original.phase, 'unknown');
  const before = (await app.evaluate('globalThis.__beforePost')) as NativeAnswerRecord;
  assert.equal(before.phase, 'submitting');
  assert.deepEqual(before.intent, original.intent);
  assert.deepEqual(await app.evaluate('globalThis.__wireBody'), original.intent.request);
  assert.deepEqual(original.intent.request.answer, { kind: 'question', answers: { full } });
  assert.equal(original.intent.scope.storeId, storeId);
  assert.equal(original.intent.scope.sessionId, 's');
  assert.equal(original.intent.interaction.id, card.id);
  assert.equal(await app.evaluate('globalThis.__answerPosts'), 1);
  await until(
    (s) => s.selection?.runs.some((r) => r.id === runId && r.status === 'completed') === true,
  );
  assert.deepEqual(JSON.parse(readFileSync(join(root!, 'ledger'), 'utf8').trim()), {
    executionId: card.executionId,
    answer: { full },
  });
  const beforeCrash = (await row()) as NativeAnswerRecord;
  assert.equal(beforeCrash.phase, 'unknown');
  assert.deepEqual(beforeCrash.intent, original.intent);
  assert.equal(await app.evaluate('globalThis.__answerPosts'), 1);
  const warmBlockedGets = await app.evaluate('globalThis.__warmBlockedGets');
  const firstServicePid = servicePid();
  console.error('answer_stage', 'original applied, response lost, effect once');
  // Kill the actual Main; the Service's lifetime pipe releases its owned profile lock.
  const firstExit = new Promise<void>((resolve) => main.once('exit', () => resolve()));
  assert.ok(main.kill('SIGKILL'));
  await firstExit;
  assert.equal(main.signalCode, 'SIGKILL');
  await waitForServiceExit(firstServicePid);
  app = await launch();
  main = app.process();
  const coldMainPid = main.pid;
  assert.notEqual(coldMainPid, firstMainPid);
  const coldExit = new Promise<void>((resolve) => main.once('exit', () => resolve()));
  page = await nativeRootPage(app, 10000);
  page.setDefaultTimeout(10000);
  await app.evaluate(
    `(()=>{const original=globalThis.fetch;globalThis.__coldPosts=0;globalThis.__coldGets=[];globalThis.__coldLose=true;globalThis.fetch=async(input,init)=>{const r=new Request(input,init);const path=new URL(r.url).pathname;if(r.method==='POST'&&path.endsWith('/answer'))globalThis.__coldPosts++;if(r.method==='GET'&&path==='/v1/commands/${encodeURIComponent(commandId)}'){globalThis.__coldGets.push(path);const result=await original(input,init);if(globalThis.__coldLose){globalThis.__coldLose=false;await result.arrayBuffer();throw new TypeError('owned_original_get_lost');}return result;}return original(input,init);};})()`,
  );
  await selectNativeFixtureSession(page, 'other', 'other');
  const coldServicePid = servicePid();
  assert.notEqual(coldServicePid, firstServicePid);
  await openSessionTools(page);
  console.error('answer_stage', 'cold Main');
  let cold = await state();
  assert.equal(cold.selection?.session.id, 'other');
  assert.equal(cold.interactionSubmissions.length, 0);
  let metadata = cold.answerSubmissions!.find((r) => r.request.commandId === commandId)!;
  assert.equal(metadata.phase, 'unknown');
  assert.equal(metadata.association, 'unavailable');
  assert.deepEqual((await row()).intent, original.intent);
  assert.equal(await app.evaluate('globalThis.__coldGets.length'), 0);
  await assert.rejects(
    request({ method: 'lookupInteraction', generation: 1, commandId }),
    /network_outcome_unknown/,
  );
  assert.equal((await row()).phase, 'unknown');
  assert.deepEqual((await row()).intent, original.intent);
  // The renderer's saved-intent control also queries precisely the original command.
  await page.getByRole('button', { name: `只查原答复 · ${commandId}`, exact: true }).click();
  cold = await until(
    (s) =>
      s.answerSubmissions?.find((r) => r.request.commandId === commandId)?.phase === 'accepted',
  );
  metadata = cold.answerSubmissions!.find((r) => r.request.commandId === commandId)!;
  assert.equal(cold.selection!.session.id, 'other');
  assert.equal(metadata.association, 'unavailable');
  const compact = await row();
  const { answer: _answer, ...header } = original.intent.request;
  assert.deepEqual(compact.intent, { ...original.intent, request: header });
  assert.equal(compact.receiptVersion, 1);
  assert.equal(compact.phase, 'accepted');
  assert.equal(await app.evaluate('globalThis.__coldPosts'), 0);
  const exactCommandPath = `/v1/commands/${encodeURIComponent(commandId)}`;
  assert.deepEqual(await app.evaluate('globalThis.__coldGets'), [
    exactCommandPath,
    exactCommandPath,
  ]);
  const final = (await request({ method: 'select', generation: 1, sessionId: 's' })) as NativeState;
  assert.equal(final.selection!.runs.find((r) => r.id === runId)!.status, 'completed');
  const lines = readFileSync(join(root!, 'ledger'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]!).executionId, card.executionId);
  await app.close();
  await coldExit;
  assert.equal(main.exitCode, 0);
  await waitForServiceExit(coldServicePid);
  console.info(
    JSON.stringify({
      originalStoreId: storeId,
      originalSessionId: 's',
      originalInteractionId: card.id,
      originalRevision: card.revision,
      originalCommandId: commandId,
      originalExecutionId: card.executionId,
      originalRunId: runId,
      originalRunStatus: 'completed',
      bodyDigest: original.intent.bodyDigest,
      requestDigest: original.intent.requestDigest,
      firstMainPid,
      coldMainPid,
      firstServicePid,
      coldServicePid,
      warmBlockedGets,
      coldOriginalGets: 2,
      coldAnswerPosts: 0,
      originalEffects: 1,
    }),
  );
  console.log(
    'Native cold answer assertions: original identity/body/digests retained while unresolved across SIGKILL and compacted after exact verified receipt; original Run completed; original execution effect once; cold lost GET then exact original GET; zero cold POST; selection unchanged',
  );
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  if (main.exitCode === null && main.signalCode === null) main.kill('SIGKILL');
  process.exit(process.exitCode ?? 0);
}

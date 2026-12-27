import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { _electron } from 'playwright';
import type { NativeState } from '../src/native-bridge';
import { nativeRootPage, selectNativeFixtureSession } from './native-root-page.fixture';

async function observedState(
  page: import('playwright').Page,
  accepts: (state: NativeState) => boolean,
): Promise<NativeState> {
  const deadline = Date.now() + 15000;
  for (;;) {
    const value = (await page.evaluate(async () =>
      window.kiteNative!.request({ method: 'state', generation: 1 }),
    )) as NativeState;
    if (accepts(value)) return value;
    if (Date.now() >= deadline) throw Error('native_recovery_observation_timeout');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

const [outdir, root, electronExecutable, kind] = process.argv.slice(2);
const title = kind === 'report' ? 'Original report' : 'Original recovery';
let application: Awaited<ReturnType<typeof _electron.launch>> | undefined;
async function launch() {
  console.error('native checkpoint launch');
  const app = await _electron.launch({
    executablePath: electronExecutable,
    args: [outdir!, `--user-data-dir=${join(root!, 'electron-data')}`],
    cwd: outdir,
    env: { ...process.env, HOME: process.env.HOME!, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    timeout: 15000,
  });
  application = app;
  const page = await nativeRootPage(app, 15000);
  page.setDefaultTimeout(15000);
  await page.evaluate(() => {
    localStorage.setItem('kite.ui.language', 'zh-CN');
    window.dispatchEvent(new Event('kite:languagechange'));
  });
  return { app, page };
}
async function quit(app: Awaited<ReturnType<typeof _electron.launch>>) {
  const exit = new Promise<void>((r) => app.process().once('exit', () => r()));
  await app.evaluate(({ app }) => app.quit());
  await exit;
  application = undefined;
}
try {
  let { app, page } = await launch();
  if (kind !== 'report') {
    await page.getByRole('button', { name: title, exact: true }).waitFor();
    writeFileSync(join(root!, 'recovery-observer-ready'), '', { flag: 'wx' });
  }
  const { runId, cardId, revision, ledger, workspace } = JSON.parse(await text(process.stdin)) as {
    runId: string;
    cardId?: string;
    revision?: string;
    ledger: string;
    workspace: string;
  };
  await selectNativeFixtureSession(page, title, 's');
  await openSessionTools(page);
  await app.evaluate(
    `(()=>{const original=globalThis.fetch,http=process.getBuiltinModule('node:http');globalThis.__recoveryPosts=0;
    globalThis.fetch=async(input,init)=>{
      const path=new URL(String(input)).pathname;
      if(init?.method!=='POST'||!(path==='/v1/sessions/s/commands'&&['run.resume','session.recover'].includes(JSON.parse(init.body).kind)||path.endsWith('/resume')))return original(input,init);
      globalThis.__recoveryPosts++;globalThis.__originalRecoveryTransport={url:String(input),headers:init.headers};
      if(JSON.parse(init.body).kind==='session.recover'){const actual=await original(input,init);await actual.text();return new Response('{}',{status:actual.status,headers:{'content-type':'application/json'}});}
      return new Promise((resolve,reject)=>{const request=http.request(String(input),{method:'POST',headers:init.headers},response=>{const socket=response.socket;const body=new ReadableStream({start(controller){response.on('data',()=>{socket.destroy();controller.error(Error('owned_physical_response_loss'));});response.on('error',error=>controller.error(error));}});resolve(new Response(body,{status:response.statusCode,headers:{'content-type':'application/json'}}));});request.on('error',reject);request.end(init.body);});
    };})()`,
  );
  await page.getByLabel('恢复操作', { exact: true }).selectOption(kind!);
  if (kind === 'report') {
    await page.getByLabel('选择待处理报告', { exact: true }).selectOption({ index: 1 });
    assert.equal(await page.getByLabel('原恢复 ID', { exact: true }).inputValue(), runId);
  } else if (kind === 'run') {
    await page.getByLabel('选择原执行', { exact: true }).selectOption(runId!);
    assert.equal(await page.getByLabel('原恢复 ID', { exact: true }).inputValue(), runId);
  }
  console.error('native checkpoint prepare');
  await page.getByRole('button', { name: '准备恢复原操作', exact: true }).click();
  const submit = page.getByRole('button', { name: '仅提交一次原恢复请求', exact: true });
  if (kind === 'interrupt') {
    assert.equal(await submit.isDisabled(), true);
    await page.getByLabel('确认中断孤立执行组', { exact: true }).check();
  }
  console.error('native checkpoint submit');
  await submit.click();
  await page.getByText(/恢复：(原执行|原报告命令|中断孤立执行组) · 结果未知/).waitFor();
  assert.equal(await app.evaluate('globalThis.__recoveryPosts'), 1);
  const before = (await page.evaluate(async () =>
    window.kiteNative!.request({ method: 'state', generation: 1 }),
  )) as unknown as { recoverySubmissions: { commandId: string; phase: string }[] };
  const original = before.recoverySubmissions[0]!.commandId;
  await page.evaluate(async () => {
    const bridge = window.kiteNative!,
      state = (await bridge.request({ method: 'state', generation: 1 })) as unknown as {
        recoverySubmissions: { observationId: number }[];
      };
    await Promise.all(
      [false, true].map((confirm) =>
        bridge.request({
          method: 'recovery.submit',
          generation: 1,
          observationId: state.recoverySubmissions[0]!.observationId,
          confirm,
        }),
      ),
    );
  });
  assert.equal(await app.evaluate('globalThis.__recoveryPosts'), 1);
  if (kind === 'run') {
    // The lost receipt case crashes after the real original command is applied.
    // An accepted resume can still be applying; killing it there tests a different boundary.
    await app.evaluate(async (_, commandId) => {
      const fixture = globalThis as typeof globalThis & {
        __originalRecoveryTransport: { url: string; headers: Record<string, string> };
      };
      const transport = fixture.__originalRecoveryTransport;
      const deadline = Date.now() + 10000;
      for (;;) {
        const response = await fetch(new URL(`/v1/commands/${commandId}`, transport.url), {
          headers: transport.headers,
        });
        if (!response.ok)
          throw Error(
            `owned_original_resume_read_failed_${response.status}_${await response.text()}`,
          );
        const command = await response.json();
        if (command.status === 'applied') return;
        if (command.status !== 'accepted' || Date.now() > deadline)
          throw Error('owned_original_resume_not_applied');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }, original);
  }
  if (kind === 'report') {
    // Crash at the completed original report boundary. A cold GET observes that
    // exact effect; it cannot resume a report Model interrupted by a second crash.
    await page.getByText('REPORT_ORIGINAL_CHILD_DONE', { exact: true }).waitFor();
    await observedState(
      page,
      (state) =>
        state.selection?.session.id === 's' &&
        state.selection.runs.some(
          (run) => run.originCommandId === runId && run.status === 'completed' && !run.isActive,
        ),
    );
  }
  const children = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(
      (fields) =>
        Number(fields[1]) === app.process().pid &&
        /\/bun(?:\.exe)?$/.test(fields.slice(2).join(' ')),
    );
  assert.equal(children.length, 1);
  const exited = new Promise<void>((resolve) => app.process().once('exit', () => resolve()));
  process.kill(Number(children[0]![0]), 'SIGKILL');
  app.process().kill('SIGKILL');
  await exited;
  application = undefined;
  console.error('native checkpoint cold crash');
  ({ app, page } = await launch());
  await selectNativeFixtureSession(page, title, 's');
  await openSessionTools(page);
  await page.getByText(/恢复：(原执行|原报告命令|中断孤立执行组) · 结果未知/).waitFor();
  const cold = (await page.evaluate(async () =>
    window.kiteNative!.request({ method: 'state', generation: 1 }),
  )) as unknown as { recoverySubmissions: { commandId: string; phase: string }[] };
  assert.equal(cold.recoverySubmissions[0]!.commandId, original);
  await app.evaluate(
    `(()=>{const original=globalThis.fetch;globalThis.__coldPosts=0;globalThis.__coldGets=[];globalThis.fetch=(input,init)=>{if(init?.method==='POST')globalThis.__coldPosts++;else globalThis.__coldGets.push(new URL(String(input)).pathname);return original(input,init);};})()`,
  );
  await app.evaluate(
    `(()=>{const original=globalThis.fetch;globalThis.__held=false;globalThis.__hold=new Promise(resolve=>globalThis.__releaseHold=resolve);globalThis.__holdOnce=true;globalThis.fetch=async(input,init)=>{if(globalThis.__holdOnce&&new URL(String(input)).pathname.startsWith('/v1/commands/')){globalThis.__holdOnce=false;globalThis.__held=true;await globalThis.__hold;}return original(input,init);};})()`,
  );
  await page.getByRole('button', { name: '查询原恢复请求', exact: true }).click();
  await page.getByRole('button', { name: '停止读取恢复信息', exact: true }).click();
  await app.evaluate('globalThis.__releaseHold()');
  const stopped = (await page.evaluate(async () =>
    window.kiteNative!.request({ method: 'state', generation: 1 }),
  )) as unknown as { recoverySubmissions: { phase: string }[] };
  assert.equal(stopped.recoverySubmissions[0]!.phase, 'outcome_unknown');
  await page.getByRole('button', { name: '查询原恢复请求', exact: true }).click();
  await page
    .getByText(
      kind === 'interrupt'
        ? /恢复：中断孤立执行组 · 已中断/
        : new RegExp(`恢复：${kind === 'run' ? '原执行' : '原报告命令'} · 已恢复`),
    )
    .waitFor();
  assert.equal(await app.evaluate('globalThis.__coldPosts'), 0);
  assert.ok(
    ((await app.evaluate('globalThis.__coldGets')) as string[]).includes(
      `/v1/commands/${original}`,
    ),
  );
  if (kind === 'run') {
    assert.ok(cardId && revision);
    // The paired Service now owns cold resumption. The journal keeps the first manual intent.
    const fresh = await observedState(
      page,
      (state) => state.selection?.runs.some((run) => run.id === runId && run.isActive) === true,
    );
    assert.ok(fresh.recoverySubmissions);
    assert.equal(fresh.recoverySubmissions.length, 1);
    assert.equal(fresh.recoverySubmissions[0]!.commandId, original);
    // A resumed receipt precedes the refreshed interaction observation. Keep the
    // original card identity and revision; answer only after Main has observed it.
    await observedState(
      page,
      (state) =>
        state.selection?.session.id === 's' &&
        state.selection.interactions.some(
          (card) => card.id === cardId && card.revision === revision && card.state === 'pending',
        ),
    );
    await page.evaluate(
      async ({ cardId, revision }) => {
        const bridge = window.kiteNative!,
          state = (await bridge.request({ method: 'state', generation: 1 })) as unknown as {
            generation: number;
          };
        await bridge.request({
          method: 'interaction.answer',
          generation: state.generation,
          interactionId: cardId!,
          revision: revision!,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
      },
      { cardId, revision },
    );
    await page.getByText('RECOVERED_ORIGINAL_DONE', { exact: true }).waitFor();
    assert.equal(readFileSync(join(workspace!, 'effect'), 'utf8'), 'ORIGINAL_EFFECT_ONCE');
    assert.equal(readFileSync(ledger!, 'utf8'), 'decision\ncompletion\n');
  } else if (kind === 'interrupt') {
    assert.equal(existsSync(join(workspace!, 'effect')), false);
    assert.equal(readFileSync(ledger!, 'utf8'), 'decision\n');
  } else {
    await page.getByText('REPORT_ORIGINAL_CHILD_DONE', { exact: true }).waitFor();
    assert.ok(readFileSync(ledger!, 'utf8').includes('report'));
  }
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  await quit(app);
  console.log('native-recovery-real-qualified', kind, original);
} catch (error) {
  console.error(error);
  if (application) {
    console.error(
      (await (await application.firstWindow()).locator('body').innerText()).slice(0, 6000),
    );
    application.process().kill('SIGKILL');
    application = undefined;
  }
  throw error;
} finally {
  if (application) await application.close();
}

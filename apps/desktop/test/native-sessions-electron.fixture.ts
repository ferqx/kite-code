import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { _electron } from 'playwright';
import type { NativeState } from '../src/native-bridge';
import { assertCompleteOutput, outputTail } from './native-large-output.fixture';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage, selectNativeFixtureSession } from './native-root-page.fixture';
import { nextNativeRun } from './native-run-state.fixture';

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

const [outdir, root, _dataRoot, storeId, _endpoint, electronExecutable, control, bunExecutable] =
  process.argv.slice(2) as string[];
const observationStarted = performance.now();
let lastPhase = 'launch_begin';
function phase(name: string) {
  lastPhase = name;
  console.error(
    'NATIVE_SESSION_PHASE ' +
      JSON.stringify({
        phase: name,
        elapsedMs: Math.round(performance.now() - observationStarted),
      }),
  );
}
phase('launch_begin');
const app = await _electron.launch({
  executablePath: electronExecutable,
  args: [outdir!, `--user-data-dir=${join(root!, 'electron-data')}`],
  cwd: outdir,
  env: { HOME: root!, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
  timeout: 10000,
});
phase('launch_completed');
let pid = 0;
const count = async () => Number(await (await fetch(`${control}/count`)).text());
try {
  const page = await nativeRootPage(app, 10000);
  await app.evaluate(
    `(()=>{const original=globalThis.fetch;globalThis.__nativeRequests={};globalThis.fetch=(input,init)=>{const request=new Request(input,init);const key=request.method+' '+new URL(request.url).pathname;globalThis.__nativeRequests[key]=(globalThis.__nativeRequests[key]??0)+1;return original(input,init);};})()`,
  );
  page.setDefaultTimeout(10000);
  await selectNativeFixtureSession(page, 'Native A', 's');
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native A', { exact: true })
    .waitFor();
  await openSessionTools(page);
  const permissions = page.getByRole('region', { name: '权限与工作区信任', exact: true });
  await permissions
    .getByRole('checkbox', { name: '我已核对所显示的工作区与读取范围', exact: true })
    .check();
  await permissions.getByRole('button', { name: '信任所显示的范围', exact: true }).click();
  await permissions.getByText(/^工作区：w；信任状态：trusted；版本：/).waitFor();
  await permissions.locator('input[name="permission-mode"][value="full"]').check();
  await permissions.getByRole('button', { name: '保存模式选择', exact: true }).click();
  await permissions.getByText('当前模式：full；默认模式：auto', { exact: true }).waitFor();
  phase('run_begin');
  await page.getByRole('textbox', { name: '当前会话私有草稿' }).fill('one harmless local Model');
  await selectNativeFixtureModel(page, 'local');
  const submittedRun = await nextNativeRun(page, 's');
  await page.getByRole('button', { name: '发送明确的新轮次' }).press('Enter');
  await fetch(`${control}/entered`);
  await fetch(`${control}/release`);
  // Use the same full-output window as the Model output fixture for the original Run.
  await submittedRun.completed(30000);
  phase('run_completed');
  assert.equal(await count(), 1);
  phase('fork_begin');
  const panel = page.getByRole('region', { name: '会话管理' });
  await panel.getByRole('button', { name: '读取当前会话管理事实' }).click();
  await panel.getByRole('textbox', { name: '会话管理名称' }).fill('Forked original');
  await app.evaluate(
    `(()=>{const original=globalThis.fetch;globalThis.__sessionOriginal=original;globalThis.__forkPosts=0;globalThis.fetch=async(input,init)=>{const request=new Request(input,init);if(request.method!=='POST'||!new URL(request.url).pathname.endsWith('/sessions/s/fork'))return original(input,init);globalThis.__forkPosts++;const body=Buffer.from(await request.arrayBuffer());const http=process.getBuiltinModule('node:http');return await new Promise((resolve,reject)=>{const outgoing=http.request(request.url,{method:'POST',headers:Object.fromEntries(request.headers)},response=>{response.destroy();outgoing.destroy();reject(new TypeError('owned_fork_response_lost'));});outgoing.on('error',reject);outgoing.end(body);});};})()`,
  );
  await panel.getByRole('button', { name: '从当前所选上下文分叉' }).press('Enter');
  await panel.getByText(/fork：unknown/).waitFor();
  phase('fork_unknown');
  assert.equal(await app.evaluate('globalThis.__forkPosts'), 1);
  await page.getByRole('button', { name: 'Native B', exact: true }).click();
  await panel.getByRole('button', { name: '查询原会话操作' }).press('Enter');
  await panel.getByRole('button', { name: '打开已确认分叉' }).waitFor();
  phase('fork_confirmed');
  const confirmed = await page.evaluate(async () => {
    const state = (await window.kiteNative!.request({
      method: 'state',
      generation: 1,
    })) as NativeState;
    return state.sessionSubmissions?.find((entry) => entry.kind === 'fork');
  });
  assert.ok(confirmed);
  assert.equal(confirmed.phase, 'applied');
  assert.equal(typeof confirmed.omittedExtensionState, 'boolean');
  assert.ok(confirmed.newSessionId);
  assert.equal(await app.evaluate('globalThis.__forkPosts'), 1);
  await app.evaluate('globalThis.fetch=globalThis.__sessionOriginal');
  await panel.getByRole('button', { name: '打开已确认分叉' }).press('Enter');
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Forked original', { exact: true })
    .waitFor();
  await page.waitForFunction(async (sessionId) => {
    const state = (await window.kiteNative!.request({
      method: 'state',
      generation: 1,
    })) as NativeState;
    return (
      state.selection?.session.id === sessionId &&
      !state.selection.viewLoading &&
      document.querySelector(
        'textarea[aria-label="当前会话私有草稿"]:not([readonly]):not([disabled])',
      ) !== null
    );
  }, confirmed.newSessionId);
  phase('fork_opened');
  await openSessionTools(page);
  phase('full_read_begin');
  const tail = page.getByText(outputTail, { exact: false });
  await tail.waitFor({ timeout: 30000 });
  phase('full_tail_visible');
  const forked = await page.evaluate(async () => {
    const state = (await window.kiteNative!.request({
      method: 'state',
      generation: 1,
    })) as NativeState;
    return state.selection!.session.id;
  });
  assert.equal(forked, confirmed.newSessionId);
  assert.notEqual(forked, 's');
  const source = await page.evaluate(async (id) => {
    const value = await window.kiteNative!.request({
      method: 'messages',
      generation: 1,
      sessionId: id,
      limit: 50,
    });
    return value && 'messages' in value
      ? value.messages.find((message) => message.outputBody)
      : undefined;
  }, forked);
  assert.equal(source?.originMessage?.sessionId, 's');
  assert.equal(source?.originMessage?.storeId, storeId);
  assert.equal(source?.runId, null);
  await assertCompleteOutput(page);
  assert.equal(await count(), 1);
  await panel.getByRole('button', { name: '读取当前会话管理事实' }).click();
  phase('cas_begin');
  await panel.getByRole('textbox', { name: '会话管理名称' }).fill('CAS rejected name');
  await app.evaluate(
    `(()=>{const original=globalThis.fetch;globalThis.__renameOriginal=original;globalThis.__renamePosts=0;globalThis.fetch=async(input,init)=>{const request=new Request(input,init);if(request.method!=='POST'||!new URL(request.url).pathname.endsWith('/rename'))return original(input,init);globalThis.__renamePosts++;const body=await request.clone().json();await original(request.url,{method:'POST',headers:request.headers,body:JSON.stringify({...body,commandId:'trusted-drift',title:'Actual concurrent name'})});globalThis.fetch=original;return original(request.url,{method:'POST',headers:request.headers,body:JSON.stringify(body)});};})()`,
  );
  await panel.getByRole('button', { name: '保存当前会话名称' }).press('Enter');
  await panel.getByText(/rename：failed/).waitFor();
  phase('cas_failed');
  assert.equal(await app.evaluate('globalThis.__renamePosts'), 1);
  await panel.getByRole('button', { name: '读取当前会话管理事实' }).click();
  phase('rename_begin');
  await panel.getByRole('textbox', { name: '会话管理名称' }).fill('Renamed fork');
  await panel.getByRole('button', { name: '保存当前会话名称' }).press('Enter');
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Renamed fork', { exact: true })
    .waitFor();
  phase('rename_applied');
  await openSessionTools(page);
  assert.equal(await count(), 1);
  assert.equal(await tail.isVisible(), true);
  assert.equal(await page.getByRole('button', { name: '查看完整回复', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '收起完整回复', exact: true }).count(), 0);
  const forkDivider = page.getByRole('button', { name: '从聊天中继续', exact: true });
  await forkDivider.click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native A', { exact: true })
    .waitFor();
  await forkDivider.waitFor({ state: 'hidden' });
  await selectNativeFixtureSession(page, 'Renamed fork', forked);
  await forkDivider.waitFor();
  await openSessionTools(page);
  assert.equal(await count(), 1);
  phase('fork_source_returned');
  phase('delete_begin');
  await panel.getByRole('button', { name: '读取当前会话管理事实' }).click();
  await app.evaluate(
    `(()=>{const original=globalThis.fetch;globalThis.__deleteOriginal=original;globalThis.__deletePosts=0;globalThis.fetch=async(input,init)=>{const request=new Request(input,init);if(request.method!=='POST'||!new URL(request.url).pathname.endsWith('/delete'))return original(input,init);globalThis.__deletePosts++;const body=Buffer.from(await request.arrayBuffer());const http=process.getBuiltinModule('node:http');return await new Promise((resolve,reject)=>{const outgoing=http.request(request.url,{method:'POST',headers:Object.fromEntries(request.headers)},response=>{response.destroy();outgoing.destroy();reject(new TypeError('owned_delete_response_lost'));});outgoing.on('error',reject);outgoing.end(body);});};})()`,
  );
  await panel
    .getByRole('checkbox', { name: '我确认删除此会话；服务请求取消并继续收尾，工作区文件不受影响' })
    .check();
  await panel.getByRole('button', { name: '删除当前会话' }).press('Enter');
  await page.locator('.new-conversation-page').waitFor();
  assert.equal(await tail.count(), 0);
  await page.getByRole('button', { name: 'Native B', exact: true }).click();
  await openSessionTools(page);
  await panel.getByText(/delete：unknown/).waitFor();
  phase('delete_unknown');
  assert.equal(await app.evaluate('globalThis.__deletePosts'), 1);
  await panel.getByRole('button', { name: '查询原会话操作' }).press('Enter');
  await panel.getByText('已请求删除；尚未确认所有执行资源停止。', { exact: true }).waitFor();
  phase('delete_confirmed');
  assert.equal(await app.evaluate('globalThis.__deletePosts'), 1);
  assert.equal(
    await page
      .getByRole('region', { name: '工作区与会话' })
      .getByRole('button', { name: 'Renamed fork', exact: true })
      .count(),
    0,
  );
  await page.reload();
  await page.getByRole('button', { name: 'Native A', exact: true }).click();
  assert.equal(await count(), 1);
  console.log(
    'Native Session finite HTTP reads',
    JSON.stringify(await app.evaluate('globalThis.__nativeRequests')),
  );
  phase('quit_begin');
  const parent = await app.evaluate(() => process.pid),
    line = String(execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,comm=']))
      .split('\n')
      .find((line) => {
        const parts = line.trim().split(/\s+/);
        return Number(parts[1]) === parent && parts.slice(2).join(' ') === bunExecutable;
      });
  pid = line ? Number(line.trim().split(/\s+/)[0]) : 0;
  assert.ok(pid > 0);
  const exited = new Promise<void>((resolve) => app.process().once('exit', () => resolve()));
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  phase('quit_requested');
  await exited;
  phase('quit_exited');
  let stopped = false;
  try {
    process.kill(pid, 0);
  } catch {
    stopped = true;
  }
  assert.equal(stopped, true);
  console.log('Native Session Node assertions: 18', JSON.stringify({ pid, stopped, storeId }));
} catch (error) {
  console.error(
    'NATIVE_SESSION_ERROR ' +
      JSON.stringify({
        lastPhase,
        name: error instanceof Error ? error.name : typeof error,
        code:
          error instanceof Error && /^[A-Za-z0-9_]+$/.test(error.message)
            ? error.message.slice(0, 256)
            : undefined,
      }),
  );
  console.error(`NATIVE_SESSION_LAST_PHASE ${lastPhase}`);
  console.error(error);
  console.error(
    'native_requests',
    await app.evaluate('globalThis.__nativeRequests').catch(() => null),
  );
  const page = await nativeRootPage(app, 1000).catch(() => undefined);
  console.error(
    'native_session_panel',
    await page
      ?.getByRole('region', { name: '会话管理' })
      .innerText()
      .catch(() => ''),
  );
  console.error(
    (
      await page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(0, 7000),
  );
  app.process().kill('SIGKILL');
  throw error;
} finally {
  await fetch(`${control}/release`);
  await app.close().catch(() => {});
}

import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { _electron } from 'playwright';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import { nativeRootPage, selectNativeFixtureSession } from './native-root-page.fixture';

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

const [outdir, root, storeId, electronExecutable, control, serviceEntry] = process.argv.slice(
  2,
) as string[];
const app = await _electron.launch({
  executablePath: electronExecutable,
  args: [outdir!, `--user-data-dir=${join(root!, 'electron-data')}`],
  cwd: outdir,
  env: { HOME: root!, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
  timeout: 10000,
});
const count = async () => Number(await (await fetch(`${control}/count`)).text());
try {
  const page = await nativeRootPage(app, 10000);
  page.setDefaultTimeout(10000);
  async function select(title: string, id: string) {
    const state = await selectNativeFixtureSession(page, title, id);
    assert.equal(state.selection!.storeId, storeId);
    assert.equal(state.selection!.canReadPermissionGrants, true);
    await openSessionTools(page);
  }
  await select('Native A', 's');
  const panel = page.getByRole('region', { name: '当前会话授权目录' });
  await panel.getByRole('button', { name: '读取当前会话授权' }).press('Enter');
  await panel.getByText(/实际会话：s；授权版本：/).waitFor();
  assert.ok((await panel.innerText()).includes('fixture.command@1'));
  assert.ok((await panel.innerText()).includes(storeId!));
  await app.evaluate(
    `(()=>{const original=globalThis.fetch;globalThis.__grantOriginal=original;globalThis.__grantPosts=0;globalThis.fetch=async(input,init)=>{const request=new Request(input,init);if(request.method!=='POST'||!new URL(request.url).pathname.endsWith('/sessions/s/permission-grants'))return original(input,init);globalThis.__grantPosts++;const body=Buffer.from(await request.arrayBuffer());const http=process.getBuiltinModule('node:http');return await new Promise((resolve,reject)=>{const outgoing=http.request(request.url,{method:'POST',headers:Object.fromEntries(request.headers)},response=>{response.destroy();outgoing.destroy();reject(new TypeError('owned_fixture_response_lost'));});outgoing.on('error',reject);outgoing.end(body);});};})()`,
  );
  await panel.getByRole('checkbox', { name: '我已核对清除范围和授权版本' }).check();
  await panel.getByRole('button', { name: '清除会话和工作区前缀授权' }).press('Enter');
  await page.getByRole('button', { name: '查询原授权清除选择' }).waitFor();
  assert.equal(await app.evaluate('globalThis.__grantPosts'), 1);
  await select('Native B', 'other');
  await panel.getByRole('button', { name: '读取当前会话授权' }).press('Enter');
  await panel.getByText(/实际会话：other；授权版本：/).waitFor();
  assert.ok((await panel.innerText()).includes('fixture.command@1'));
  assert.equal(
    await panel.getByRole('button', { name: '清除会话和工作区前缀授权' }).isEnabled(),
    false,
  );
  await page.getByRole('button', { name: '查询原授权清除选择' }).press('Enter');
  await page.getByRole('button', { name: '查询原授权清除选择' }).waitFor({ state: 'hidden' });
  assert.equal(await app.evaluate('globalThis.__grantPosts'), 1);
  assert.ok((await panel.innerText()).includes('实际会话：other'));
  await app.evaluate('globalThis.fetch=globalThis.__grantOriginal');
  await select('Native A', 's');
  await panel.getByRole('button', { name: '读取当前会话授权' }).press('Enter');
  await panel.getByText('此页没有授权记录。', { exact: true }).waitFor();
  assert.equal(await count(), 0);
  await select('Native B', 'other');
  await panel.getByRole('button', { name: '读取当前会话授权' }).press('Enter');
  await panel.getByText(/实际会话：other；授权版本：/).waitFor();
  // The exact observed epoch drifts in a different actual host command before this POST.
  await app.evaluate(
    `(()=>{const original=globalThis.fetch;globalThis.__driftPosts=0;globalThis.fetch=async(input,init)=>{const request=new Request(input,init);if(request.method!=='POST'||!new URL(request.url).pathname.endsWith('/sessions/other/permission-grants'))return original(input,init);globalThis.__driftPosts++;const body=await request.clone().json();await original(request.url,{method:'POST',headers:request.headers,body:JSON.stringify({...body,commandId:'competing-clear'})});return original(request);};})()`,
  );
  await panel.getByRole('checkbox', { name: '我已核对清除范围和授权版本' }).check();
  await panel.getByRole('button', { name: '清除会话和工作区前缀授权' }).press('Enter');
  await page
    .getByText(/host_control_conflict/)
    .first()
    .waitFor();
  assert.equal(await app.evaluate('globalThis.__driftPosts'), 1);
  await app.evaluate('globalThis.fetch=globalThis.__grantOriginal');
  await panel.getByRole('button', { name: '读取当前会话授权' }).press('Enter');
  await panel.getByText('此页没有授权记录。', { exact: true }).waitFor();
  // Failed fresh read removes the previous writable projection, but not saved intent facts.
  await app.evaluate(
    `(()=>{const original=globalThis.fetch;globalThis.fetch=(input,init)=>{const request=new Request(input,init);return request.method==='GET'&&new URL(request.url).pathname.endsWith('/permission-grants')?Promise.reject(new TypeError('owned_read_lost')):original(input,init);};})()`,
  );
  await panel.getByRole('button', { name: '读取当前会话授权' }).press('Enter');
  await panel.getByText('授权目录尚未核实；当前只读。', { exact: true }).waitFor();
  assert.equal(await panel.getByRole('button', { name: '清除会话和工作区前缀授权' }).count(), 0);
  assert.equal(await count(), 0);
  const children = nativeServicePids(app.process().pid!, electronExecutable!, serviceEntry!);
  assert.equal(children.length, 1);
  const servicePid = children[0]!;
  await app.evaluate('globalThis.fetch=globalThis.__grantOriginal');
  const exited = new Promise<void>((resolve) => app.process().once('exit', () => resolve()));
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  await exited;
  let stopped = false;
  try {
    process.kill(servicePid, 0);
  } catch {
    stopped = true;
  }
  assert.equal(stopped, true);
  console.log('Native grants actual assertions: 13', JSON.stringify({ servicePid, stopped }));
} catch (error) {
  console.error(error);
  app.process().kill('SIGKILL');
  throw error;
} finally {
  await app.close().catch(() => {});
}

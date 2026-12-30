import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { _electron } from 'playwright';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeState } from '../src/native-bridge';
import { isNativeRead, type ObservedNativeRequest } from './native-request-observation.fixture';
import { nativeRootPage, selectNativeFixtureSession } from './native-root-page.fixture';
import { reopenPluginTab } from './native-settings-page.fixture';

type Physical = ObservedNativeRequest & {
  query: string;
  bytes?: number;
  entries?: number;
  complete?: boolean;
  revision?: string;
};
type FixtureGlobals = typeof globalThis & { skillsPhysical: Physical[] };
const [candidate, home, storeId, userConfiguration, electronExecutable, serviceEntry] =
  process.argv.slice(2) as [string, string, string, string, string, string];
const started = Date.now(),
  pids: number[] = [],
  physical: Physical[] = [];
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined, childPid: number | undefined;
let observedPage: import('playwright').Page | undefined;
const stage = (name: string, facts = {}) =>
  console.log(JSON.stringify({ stage: name, elapsedMs: Date.now() - started, ...facts }));
const workspace = join(home!, 'workspace');
const userRoot = dirname(userConfiguration);
const originalUser = readFileSync(userConfiguration, 'utf8');
const originalProject = readFileSync(join(workspace, '.kite-code', 'kite-code.jsonc'), 'utf8');
async function launch() {
  app = await _electron.launch({
    executablePath: electronExecutable,
    args: [join(candidate!, 'app'), `--user-data-dir=${join(home!, 'electron-data')}`],
    cwd: home,
    env: { HOME: home!, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    timeout: 15000,
  });
  const page = await nativeRootPage(app, 15000);
  page.setDefaultTimeout(15000);
  observedPage = page;
  const firstProject = page.getByRole('button', { name: 'Skills', exact: true }).first();
  await firstProject.waitFor();
  if ((await firstProject.getAttribute('aria-expanded')) === 'false') await firstProject.click();
  await page.getByRole('button', { name: 'Skills Window', exact: true }).waitFor();
  const children = nativeServicePids(app.process().pid!, electronExecutable, serviceEntry);
  assert.equal(children.length, 1);
  childPid = children[0]!;
  assert.ok(childPid);
  pids.push(childPid);
  stage('owned_service', { childPid, electronPid: app.process().pid });
  await page.context().tracing.start({ screenshots: true, snapshots: true });
  await app.evaluate(() => {
    const t = globalThis as FixtureGlobals;
    t.skillsPhysical = [];
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (...args: Parameters<typeof fetch>) => {
        const url = new URL(String(args[0]));
        const row: Physical = {
          path: url.pathname,
          query: url.search,
          method: args[1]?.method ?? 'GET',
        };
        if (row.method === 'POST' && row.path === '/internal/desktop/startup-worktree') {
          const { operation, expectedStoreId } = await new Request(...args).json();
          row.startup = { operation, expectedStoreId };
        }
        t.skillsPhysical.push(row);
        const response = await original(...args);
        if (/\/skills$/.test(url.pathname) && response.ok) {
          const body = await response.clone().text();
          const dto = JSON.parse(body);
          Object.assign(row, {
            bytes: Buffer.byteLength(body),
            entries: dto.entries?.length,
            complete: dto.complete,
            revision: dto.revision,
          });
        }
        return response;
      },
      { preconnect: original.preconnect },
    );
  });
  return page;
}
async function close() {
  if (!app) return;
  const owned = app,
    exit = new Promise<void>((resolve) => owned.process().once('exit', () => resolve()));
  await owned.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  await owned.evaluate(({ app }) => app.quit());
  await exit;
  app = undefined;
  assert.throws(() => process.kill(childPid!, 0));
  stage('ordinary_exit_service_absent', { childPid });
  childPid = undefined;
}
try {
  let page = await launch();
  const state = () =>
    page.evaluate(
      async () =>
        (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
    );
  async function skills() {
    observedPage = page;
    await page.getByRole('button', { name: '插件', exact: true }).click();
    await page.getByRole('tab', { name: '技能', exact: true }).click();
  }
  assert.equal((await state()).selection, undefined);
  await skills();
  const panel = () => page.getByRole('region', { name: 'Skills 目录', exact: true });
  async function select(name: string, sessionId: string, workspaceId: string) {
    const workspace = page.getByRole('button', {
      name: workspaceId === 'w' ? 'Skills' : 'Second Skills',
      exact: true,
    });
    if ((await workspace.getAttribute('aria-expanded')) !== 'true') await workspace.click();
    await selectNativeFixtureSession(page, name, sessionId);
    await page
      .getByText('历史已完整读取至固定高水位；当前执行事实仍须核实。', { exact: true })
      .waitFor();
    const observed = await state();
    assert.equal(observed.selection?.storeId, storeId);
    assert.equal(observed.selection?.session.workspaceId, workspaceId);
    assert.equal(observed.selection?.runs.length, 0);
    assert.equal(observed.selection?.executions.length, 0);
  }
  const builtinSource = '内置技能';
  const builtinRows = () =>
    panel().locator('.kite-marketplace-card-meta').filter({ hasText: builtinSource });
  const userRows = () =>
    panel().locator('.kite-marketplace-card-meta').filter({ hasText: '个人技能' });
  async function complete(count: number) {
    await page.waitForFunction(
      ({ expected, builtinSource }) => {
        const catalogue = document.querySelector('[aria-label="Skills 目录"]');
        const rows = [...(catalogue?.querySelectorAll('.kite-marketplace-card-meta') ?? [])];
        return (
          catalogue?.getAttribute('aria-busy') !== 'true' &&
          rows.some((row) => row.textContent?.includes(builtinSource)) &&
          rows.filter((row) => row.textContent?.includes('个人技能')).length === expected
        );
      },
      { expected: count, builtinSource },
    );
    assert.equal(await userRows().count(), count);
  }
  async function refresh(count: number) {
    await reopenPluginTab(page, '技能');
    await complete(count);
  }
  async function details(name: string, expected: string[], status?: '已禁用' | '需处理') {
    const row = panel().getByRole('button', { name: `查看 ${name} 详情`, exact: true });
    assert.equal(await row.count(), 1);
    assert.equal(await row.getByText('可用', { exact: true }).count(), 0);
    assert.equal(await row.getByText('不可用', { exact: true }).count(), 0);
    if (status) await row.getByText(status).waitFor();
    await row.click();
    const entry = page
      .locator('.plugin-page-editor')
      .getByRole('article', { name: `${name} 详情`, exact: true });
    await entry.waitFor();
    assert.equal(await entry.locator('details').count(), 0);
    if (!status)
      await entry
        .getByRole('region', { name: '技能正文', exact: true })
        .getByText('PRIVATE_SKILL_BODY', { exact: true })
        .waitFor();
    if (status === '需处理') await entry.locator('.skill-detail-notice').waitFor();
    const text = await entry.innerText();
    for (const value of expected)
      assert.ok(text.includes(value), JSON.stringify({ name, value, text }));
    for (const hidden of ['技术详情', '配置 ID：', '版本：', '只读目录信息'])
      assert.ok(!text.includes(hidden), JSON.stringify({ name, hidden, text }));
    assert.ok(!text.includes(home!));
    await page.getByRole('link', { name: '返回技能', exact: true }).click();
    await entry.waitFor({ state: 'hidden' });
  }
  await complete(306);
  await details('Skill 000', ['Skill 000', 'LONG_DESCRIPTION_TAIL_000', '来源：个人 · .agents']);
  await details('Kite metadata', ['Kite metadata', '来源：个人 · .kite-code']);
  await details('Profile metadata', ['Profile metadata', '来源：个人 · Profile Skills']);
  await details('Configured metadata', ['Configured metadata', '来源：个人 · 自定义位置']);
  await details('disabled', ['disabled', '无描述', '来源：个人 · .agents'], '已禁用');
  await details('missing', ['missing', '来源：个人 · 自定义位置'], '需处理');
  const first = await app!.evaluate(() =>
    (globalThis as FixtureGlobals).skillsPhysical.filter(
      (row) => row.path === '/v1/config/user/skills' && row.bytes !== undefined,
    ),
  );
  assert.ok(first.length > 1, JSON.stringify(first));
  const builtinCount = await builtinRows().count();
  assert.equal(
    first.reduce((sum, row) => sum + row.entries!, 0),
    306 + builtinCount,
  );
  assert.equal(new Set(first.map((row) => row.revision)).size, 1);
  assert.equal(first.at(-1)!.complete, true);
  assert.ok(
    first.some((row) => row.entries! < 256 && row.complete === false),
    'real byte-budget paging',
  );
  assert.ok(
    first.some((row) => row.query.includes('afterId=')),
    'real cursor GETs',
  );
  stage('complete_byte_paged_directory', { count: 306, pages: first.length, pagesEvidence: first });
  writeFileSync(
    join(userRoot, '.agents/skills/skill-000/SKILL.md'),
    '---\nname: Refreshed metadata\ndescription: OWNED_FILE_REFRESH_TAIL\n---\nPRIVATE_SKILL_BODY',
  );
  await refresh(306);
  await panel()
    .getByRole('button', { name: '查看 Refreshed metadata 详情', exact: true })
    .waitFor();
  await details('Refreshed metadata', ['OWNED_FILE_REFRESH_TAIL']);
  const edited = JSON.parse(originalUser);
  edited.skillSources.push({ id: 'config-refresh', path: 'absent-refresh' });
  writeFileSync(userConfiguration, JSON.stringify(edited));
  await refresh(307);
  await details('config-refresh', ['config-refresh'], '需处理');
  stage('owned_file_and_configuration_refresh');
  writeFileSync(userConfiguration, '{ malformed');
  await reopenPluginTab(page, '技能');
  const retry = panel().getByRole('button', { name: '重试读取技能', exact: true });
  await retry.waitFor();
  await page
    .getByText(/无法读取技能目录|无法刷新技能|无法加载技能列表/)
    .first()
    .waitFor();
  assert.equal(await userRows().count(), 307);
  await panel()
    .getByRole('button', { name: '查看 Refreshed metadata 详情', exact: true })
    .waitFor();
  writeFileSync(
    join(workspace, '.kite-code', 'kite-code.jsonc'),
    JSON.stringify({ skillSources: [] }),
  );
  writeFileSync(userConfiguration, JSON.stringify({ skillSources: [] }));
  await retry.click();
  await complete(0);
  assert.equal(await builtinRows().count(), builtinCount);
  assert.equal(
    await panel()
      .getByText(/Skills 目录当前不可用/)
      .count(),
    0,
  );
  stage('configuration_unavailable_and_true_empty_distinguished');
  writeFileSync(join(workspace, '.kite-code', 'kite-code.jsonc'), originalProject);
  writeFileSync(userConfiguration, originalUser);
  await refresh(306);
  // Project JSONC is deliberately broken while the user directory stays readable.
  writeFileSync(join(workspace, '.kite-code', 'kite-code.jsonc'), '{ malformed project config');
  await refresh(306);
  const beforeSelection = await app!.evaluate(() => (globalThis as FixtureGlobals).skillsPhysical);
  assert.ok(
    beforeSelection.every((row) => row.method === 'GET'),
    JSON.stringify(beforeSelection),
  );
  stage('global_settings_gets_only', { requests: beforeSelection.length });
  await select('Second Skills Window', 'second-skills-window', 'w2');
  await skills();
  await complete(306);
  await details('Refreshed metadata', ['OWNED_FILE_REFRESH_TAIL']);
  const secondSkill = () =>
    panel().getByRole('button', {
      name: '查看 Second workspace 详情，来源：Second Skills 项目',
      exact: true,
    });
  await secondSkill().waitFor();
  assert.equal(await secondSkill().count(), 1);
  await select('Skills Window', 'skills-window', 'w');
  await skills();
  await complete(306);
  await panel()
    .getByRole('button', { name: '查看 Refreshed metadata 详情', exact: true })
    .waitFor();
  await page.getByRole('tab', { name: '应用', exact: true }).click();
  assert.equal(await panel().count(), 0);
  await skills();
  await complete(306);
  assert.equal(await secondSkill().count(), 1, 'project attribution survives a workspace switch');
  stage('user_scope_survives_session_and_workspace_switches');
  physical.push(...(await app!.evaluate(() => (globalThis as FixtureGlobals).skillsPhysical)));
  assert.deepEqual(
    physical.filter((row) => !isNativeRead(row, storeId)).map(({ method, path }) => [method, path]),
    [
      ['POST', '/v1/sessions/second-skills-window/reconcile'],
      ['POST', '/v1/sessions/skills-window/reconcile'],
    ],
  );
  await page.context().tracing.stop({ path: join(home!, 'window-trace.zip') });
  await close();
  writeFileSync(join(workspace, '.kite-code', 'kite-code.jsonc'), originalProject);
  page = await launch();
  await skills();
  await complete(306);
  await panel()
    .getByRole('button', { name: '查看 Refreshed metadata 详情', exact: true })
    .waitFor();
  const coldPhysical = await app!.evaluate(() => (globalThis as FixtureGlobals).skillsPhysical);
  assert.equal(coldPhysical.filter((row) => row.method !== 'GET').length, 0);
  const persisted = await app!.evaluate((_, home) => {
    const { DatabaseSync } = process.getBuiltinModule(
      'node:sqlite',
    ) as typeof import('node:sqlite');
    const privateDb = new DatabaseSync(
      `${home}/.kite-code/unified-agent/default/desktop-private/data.sqlite`,
      { readOnly: true },
    );
    const core = new DatabaseSync(`${home}/.kite-code/unified-agent/default/core.db`, {
      readOnly: true,
    });
    try {
      return {
        version: privateDb.prepare('PRAGMA user_version').get()!.user_version,
        modelRoutes: privateDb.prepare('SELECT count(*) AS n FROM model_routes').get()!.n,
        configurationIntents: privateDb
          .prepare('SELECT count(*) AS n FROM configuration_intents')
          .get()!.n,
        runs: core.prepare('SELECT count(*) AS n FROM run').get()!.n,
        executions: core.prepare('SELECT count(*) AS n FROM execution').get()!.n,
      };
    } finally {
      privateDb.close();
      core.close();
    }
  }, home!);
  assert.deepEqual(persisted, {
    version: 15,
    modelRoutes: 0,
    configurationIntents: 0,
    runs: 0,
    executions: 0,
  });
  assert.deepEqual(JSON.parse(readFileSync(userConfiguration, 'utf8')), JSON.parse(originalUser));
  await page.context().tracing.stop({ path: join(home!, 'cold-trace.zip') });
  await close();
  writeFileSync(
    join(home!, 'skills-report.json'),
    JSON.stringify({
      pids,
      physical,
      coldPhysical,
      persisted,
      count: 306,
      builtinCount,
      bytePages: first,
    }),
  );
  stage('complete', {
    coldDatabase: persisted,
    ordinaryServiceExits: pids.length,
    skillCataloguePosts: 0,
    sessionReconciliations: 2,
  });
} catch (error) {
  if (app) {
    if (observedPage && !observedPage.isClosed()) {
      await observedPage
        .locator('body')
        .innerText({ timeout: 1000 })
        .then((text) => writeFileSync(join(home!, 'settings-window-failure.txt'), text))
        .catch(() => {});
      await observedPage
        .screenshot({ path: join(home!, 'settings-window-failure.png'), timeout: 1000 })
        .catch(() => {});
    }
    try {
      const page = await nativeRootPage(app, 1000);
      writeFileSync(join(home!, 'window-failure.txt'), await page.locator('body').innerText());
      await page.screenshot({ path: join(home!, 'window-failure.png'), fullPage: true });
      await page.context().tracing.stop({ path: join(home!, 'window-failure-trace.zip') });
      stage('failure', {
        error: String(error),
        state: await page.evaluate(
          async () => await window.kiteNative!.request({ method: 'state', generation: 1 }),
        ),
      });
    } catch {}
    try {
      await close();
    } catch {}
  }
  throw error;
} finally {
  writeFileSync(join(home!, 'skills-owned-pids.json'), JSON.stringify(pids));
  if (childPid)
    try {
      process.kill(childPid, 'SIGKILL');
    } catch {}
  if (app) {
    const owned = app,
      timer = setTimeout(() => owned.process().kill('SIGKILL'), 2000);
    try {
      await owned.close();
    } finally {
      clearTimeout(timer);
    }
  }
}

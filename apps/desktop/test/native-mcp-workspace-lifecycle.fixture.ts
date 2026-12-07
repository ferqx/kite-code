import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Page } from 'playwright';
import { _electron } from 'playwright';
import type { NativeMcpFacts, NativeMcpOperation, NativeMcpSubmission } from '../src/mcp-bridge';
import type { NativeState } from '../src/native-bridge';
import { nativeRootPage } from './native-root-page.fixture';

const [candidate, home, control, , serverId] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
];
const pids: number[] = [];
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined, servicePid: number | undefined;
const stage = (name: string, facts = {}) => console.log(JSON.stringify({ stage: name, ...facts }));
const counts = async () =>
  (await (await fetch(`${control}/counts`)).json()) as Record<string, number>;
async function launch() {
  app = await _electron.launch({
    executablePath: join(candidate, 'electron/Electron.app/Contents/MacOS/Electron'),
    args: [join(candidate, 'app'), `--user-data-dir=${join(home, 'electron-data')}`],
    cwd: home,
    env: {
      HOME: home,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      CODEX_HOME: process.env.CODEX_HOME!,
    },
    timeout: 15000,
  });
  const page = await nativeRootPage(app, 15000);
  page.setDefaultTimeout(15000);
  await page.getByRole('button', { name: '打开设置', exact: true }).waitFor();
  servicePid = Number(
    String(execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,comm=']))
      .trim()
      .split('\n')
      .map((line) => line.trim().split(/\s+/))
      .find(
        (parts) =>
          Number(parts[1]) === app!.process().pid &&
          parts.slice(2).join(' ') === join(candidate, 'terminal/runtime/bun'),
      )?.[0],
  );
  assert.ok(servicePid);
  pids.push(servicePid);
  return page;
}
async function close() {
  if (!app) return;
  const owned = app,
    pid = servicePid!;
  const exit = new Promise<void>((resolve) => owned.process().once('exit', () => resolve()));
  await owned.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  await owned
    .evaluate(({ app }) => {
      setTimeout(() => app.quit(), 0);
    })
    .catch(() => {});
  await exit;
  app = undefined;
  servicePid = undefined;
  assert.throws(() => process.kill(pid, 0));
}

const db = new DatabaseSync(process.env.KITE_PROOF_DB!, { readOnly: true });
let page: Page,
  sid = 'mcp-browser',
  login = 0,
  phase = 'A',
  mentioned = false;
const latest = db.prepare(
  'select id,status from run where session_id=? order by rowid desc limit 1',
);
const listPending = db.prepare(
  "select id, definition_id, kind, request_json from interaction where session_id=? and state='pending' order by rowid",
);
const ops = db.prepare(
  "select adapter_id,state from execution where session_id=? and kind='tool' order by rowid",
);
const done = new Set<string>();
const attempts = new Map<string, number>();
const root = join(home, 'workspace');
const alias = 'owned-oauth-cold';
const config = join(root, '.kite-code/mcp.json');
const installed = join(home, '.kite-code/skills/cold-check/SKILL.md');
const skillPrefix = process.env.KITE_SKILL_PREFIX!;
const wirePrefix = process.env.KITE_MCP_CARD_RESULT!;
const calls = async () => (await (await fetch(control + '/calls')).json()) as string[];
const editor = () => page.getByRole('textbox', { name: '当前会话私有草稿', exact: true });
const last = () => latest.get(sid) as { id: string; status: string } | undefined;
const screenshot = (name: string) => page.screenshot({ path: join(home, name + '.png') });
const normalAllowed = new Set([
  'mcp.sources.list',
  'mcp.connect',
  'mcp.source.connection',
  'mcp.tools.search',
  'builtin.mcp.sources/mcp.source.add',
  'builtin.mcp.sources/mcp.source.approve',
  'builtin.mcp.sources/mcp.auth.login',
  'skills.load',
  'files.write',
  'files.read',
]);
async function select(name: string, id: string) {
  sid = id;
  await page.getByRole('button', { name, exact: true }).click();
  await editor().waitFor();
  await page.waitForFunction(async (id) => {
    const s = (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState;
    return s.selection?.session.id === id && !!s.selection.permissions;
  }, id);
  const ok = await page.evaluate(async () => {
    const s = (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState;
    if (s.selection?.permissions?.trust.trusted) return true;
    const id = s.selection?.permissions?.observationId;
    if (!id) return false;
    await window.kiteNative!.request({
      method: 'permission.trust',
      generation: s.generation,
      observationId: id,
      trusted: true,
    });
    return true;
  });
  assert(ok);
  await page.waitForFunction(async (id) => {
    const s = (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState;
    return s.selection?.session.id === id && s.selection.permissions?.trust.trusted === true;
  }, id);
  const trigger = page.locator('[data-model-picker] [data-model-trigger]').first();
  if (!/gpt-6-luna/.test(await trigger.innerText())) {
    await trigger.click();
    const popup = page.getByRole('dialog', { name: '模型与思考程度', exact: true });
    await popup.getByRole('button', { name: /^选择模型，当前/ }).click();
    await popup.getByRole('tab', { name: /ChatGPT \/ Codex/ }).click();
    await page
      .getByRole('option')
      .filter({ has: page.locator('span[title="gpt-6-luna"]') })
      .click();
    await page.keyboard.press('Escape');
  }
  assert.match(await trigger.innerText(), /gpt-6-luna/);
  const perm = page.locator('[data-permission-trigger]').first();
  if (!/工作区内修改|Request Approval/i.test((await perm.getAttribute('aria-label')) ?? '')) {
    await perm.click();
    await page.getByRole('menuitemradio', { name: /工作区内修改|Request Approval/ }).click();
    await page.waitForFunction(() =>
      /工作区内修改|Request Approval/i.test(
        document.querySelector('[data-permission-trigger]')?.getAttribute('aria-label') ?? '',
      ),
    );
  }
  stage('actual_luna_session_selected', { phase, sid });
}
async function submit() {
  await page
    .locator('form.composer')
    .filter({ has: editor() })
    .locator('button.composer-action[type="submit"]')
    .click();
}
async function send(text: string) {
  await editor().fill(text);
  await submit();
}
function pending(id: string) {
  return listPending.all(sid).some((x) => x.id === id);
}
async function choose(text: string | RegExp, within?: ReturnType<Page['locator']>) {
  const scope = within ?? page;
  const option = scope.getByText(text, { exact: typeof text === 'string' }).last();
  if (!(await option.isVisible())) return false;
  await option.click();
  const button = scope
    .getByRole('button', { name: /^(提交回答|提交|Submit Answer|Submit)$/ })
    .last();
  if (await button.isVisible()) await button.click();
  return true;
}
async function watch(f: () => boolean | Promise<boolean>, timeout = 115000) {
  const deadline = Date.now() + timeout;
  while (!(await f())) {
    if (Date.now() > deadline)
      throw Error(
        'cold_watch_timeout:' +
          JSON.stringify({
            phase,
            run: last(),
            pending: listPending
              .all(sid)
              .map((x) => [x.kind, x.definition_id, JSON.parse(String(x.request_json)).kind]),
            wire: await counts(),
            ops: ops.all(sid),
          }),
      );
    for (const item of listPending.all(sid)) {
      const id = String(item.id),
        def = String(item.definition_id),
        request = JSON.parse(String(item.request_json));
      if (done.has(id)) continue;
      const used = attempts.get(id) ?? 0;
      if (used >= 3) continue;
      let acted = false;
      if (item.kind === 'question' && request.kind === 'mcp_source_approval') {
        assert.equal(phase, 'A');
        assert.equal(def, 'builtin.mcp.sources/mcp.source.approve');
        const card = page.getByRole('region', { name: 'MCP Source Review' }).last();
        const approve = card.getByRole('button', { name: 'approved', exact: true });
        if (await approve.isVisible()) {
          await approve.click();
          acted = true;
        }
      } else if (item.kind === 'question' && request.kind === 'mcp_credential_binding') {
        throw Error('unexpected_source_credential_binding');
      } else if (item.kind === 'question' && def.startsWith('mcp.mcp-')) {
        if (phase !== 'A') throw Error('unexpected_interactive_reauthentication_after_cold_start');
        if (login === 0 && (await choose(/Run login|去登录/))) {
          login++;
          acted = true;
        }
      } else if (
        item.kind === 'approval' &&
        (normalAllowed.has(def) || def.startsWith('mcp.mcp-'))
      ) {
        if (phase === 'C' && def.startsWith('mcp.mcp-'))
          throw Error('outside workspace exposed concrete MCP tool');
        const button = page
          .getByRole('button', {
            name: /^(允许|允许一次|仅此次|允许本次|允许调用|允许连接|允许登录|Approve|Allow|Allow Once)$/,
          })
          .last();
        if (await button.isVisible()) {
          await page.waitForTimeout(400);
          if (pending(id)) {
            await button.click();
            acted = true;
          }
        }
      }
      if (acted) {
        attempts.set(id, used + 1);
        const end = Date.now() + 3000;
        while (pending(id) && Date.now() < end) await page.waitForTimeout(120);
        if (!pending(id)) done.add(id);
      }
    }
    await page.waitForTimeout(220);
  }
}
async function completed(previous?: string) {
  await watch(() => last()?.id !== previous && last()?.status === 'completed');
  return last()!.id;
}
async function mcpFacts() {
  return page.evaluate(async () => {
    const state = (await window.kiteNative!.request({
      method: 'state',
      generation: 1,
    })) as NativeState;
    return (await window.kiteNative!.request({
      method: 'settings.mcp.read',
      generation: state.generation,
    })) as NativeMcpFacts;
  });
}
async function submitMcpSettings(operation: NativeMcpOperation) {
  const facts = await mcpFacts();
  assert.equal(facts.sessionId, sid);
  assert(facts.canWrite);
  const submission = await page.evaluate(
    async ({ observationId, operation }) => {
      const state = (await window.kiteNative!.request({
        method: 'state',
        generation: 1,
      })) as NativeState;
      return (await window.kiteNative!.request({
        method: 'settings.mcp.submit',
        generation: state.generation,
        observationId,
        operation,
      })) as NativeMcpSubmission;
    },
    { observationId: facts.observationId, operation },
  );
  await watch(async () => {
    const current = await page.evaluate(async (commandId) => {
      const state = (await window.kiteNative!.request({
        method: 'state',
        generation: 1,
      })) as NativeState;
      return (await window.kiteNative!.request({
        method: 'settings.mcp.lookup',
        generation: state.generation,
        commandId,
      })) as NativeMcpSubmission;
    }, submission.commandId);
    if (current.phase === 'submitting' || current.phase === 'pending') return false;
    assert.equal(current.phase, 'completed', JSON.stringify(current));
    return true;
  });
}
async function verifySettings(present: boolean) {
  const facts = await mcpFacts();
  assert.equal(facts.sessionId, sid);
  assert.equal(
    facts.sources.some((source) => source.name === alias && source.source.kind === 'workspace'),
    present,
  );
  stage('workspace_settings_verified', { phase, present });
}
function verifyFile(phase: 'a' | 'b') {
  const file = join(root, 'cold-' + phase + '.txt');
  const expected = skillPrefix + '|' + wirePrefix + '-cold-' + phase + '\n';
  assert.equal(
    readFileSync(file, 'utf8'),
    expected,
    'entire artifact on disk must match independently known values',
  );
  return createHash('sha256').update(expected).digest('hex');
}
try {
  mkdirSync(dirname(installed), { recursive: true });
  const skill = readFileSync(join(root, 'fixtures/cold-check/SKILL.md'), 'utf8');
  if (!existsSync(installed)) writeFileSync(installed, skill, { flag: 'wx' });
  assert.equal(readFileSync(installed, 'utf8'), skill);
  page = await launch();
  await select('MCP Browser', 'mcp-browser');
  await send(
    '请用 load_skill 加载已安装的 cold-check 技能。从正文读取模板的 SKILL 前缀，在回复里原样给出。不要调用 shell 或运行技能脚本。',
  );
  let prev = await completed();
  assert.equal(readFileSync(installed, 'utf8'), skill);
  await page.getByText(new RegExp(skillPrefix)).last().waitFor();
  await screenshot('A-skill-loaded');
  stage('A_skill_loaded');
  const beforeRegistration = await counts();
  assert(!existsSync(config));
  await submitMcpSettings({
    kind: 'add',
    scope: 'workspace',
    name: alias,
    entry: { type: 'http', url: serverId },
  });
  assert.equal(JSON.parse(readFileSync(config, 'utf8')).mcpServers[alias].url, serverId);
  const added = (await mcpFacts()).sources.find((source) => source.name === alias);
  assert(added && added.source.kind === 'workspace');
  await submitMcpSettings({ kind: 'approve', serverId: added.id });
  await verifySettings(true);
  assert.deepEqual(
    await counts(),
    beforeRegistration,
    'Registration and Settings read must not contact the service',
  );
  stage('A_mcp_registered_without_connection');
  await send(
    '请查找并连接当前工作区刚注册的 ' +
      alias +
      '（我自己的只读本机测试服务）。不需要再次确认来源。如果需要查询目录可查询一次。此轮只建立连接，不调用工具。',
  );
  prev = await completed(prev);
  assert.equal((await counts()).initialize, 1, 'workspace connection actually initialized');
  await send(
    '请在已连接的 ' +
      alias +
      ' 查找 owned_browser_tool 并调用一次，value 为 cold-a。如果返回需要认证，我明确授权你发起独立的 MCP OAuth 登录并打开授权页面，我会确认；登录后别重放、别再调用工具或资源，先结束本轮。',
  );
  await watch(async () => last()?.id !== prev && (await counts()).codeExchange === 1);
  assert.equal(login, 1);
  assert.equal((await counts()).toolDenied, 1);
  assert.equal((await counts()).toolSucceeded, 0);
  const failedRun = last()!.id;
  const end = Date.now() + 9000;
  while (
    last()?.id === failedRun &&
    !['completed', 'cancelled'].includes(String(last()?.status)) &&
    Date.now() < end
  )
    await page.waitForTimeout(150);
  if (!['completed', 'cancelled'].includes(String(last()?.status))) {
    await page.getByRole('button', { name: '停止任务', exact: true }).click();
    await watch(() => ['completed', 'cancelled'].includes(String(last()?.status)), 15000);
  }
  assert.equal((await counts()).toolSucceeded, 0);
  stage('A_oauth_one_exchange_no_replay');
  const tool = ops
    .all(sid)
    .filter((x) => String(x.adapter_id).startsWith('mcp.mcp-'))
    .at(-1)?.adapter_id;
  assert(tool);
  await send(
    '现在请实际调用刚才的 ' +
      alias +
      ' 工具 ' +
      tool +
      ' 一次，参数 value 为 cold-a。仅使用我自己的隔离本机回显工具。按前面已加载的 cold-check 技能模板，把实际工具返回写入当前工作区 cold-a.txt。使用文件写入工具，不用 shell。最后告诉我路径。',
  );
  await completed(failedRun);
  const a = verifyFile('a');
  assert.deepEqual(await calls(), ['cold-a']);
  stage('A_real_rpc_artifact_verified', { sha256: a });
  await screenshot('A-result');
  const preCold = await counts();
  await close();
  stage('cold_process_exit_verified', { servicePid: pids[0] });
  phase = 'B';
  page = await launch();
  assert.notEqual(pids[0], pids[1]);
  await select('Cold QA B', 'mcp-b');
  await verifySettings(true);
  assert.equal(last(), undefined);
  await editor().focus();
  const demandMention = process.env.KITE_LIVE_REQUIRE_SKILL_MENTION === '1';
  await page.keyboard.insertText('@cold-check');
  const candidate = page
    .getByRole('listbox', { name: '引用到这条消息', exact: true })
    .getByRole('option')
    .filter({ has: page.getByText('cold-check', { exact: true }) });
  const hasMention = await candidate.waitFor({ state: 'visible', timeout: 4500 }).then(
    () => true,
    () => false,
  );
  assert.ok(hasMention || !demandMention, 'The registered Skill is missing from the picker');
  const plainOutcome = ` 请在当前工作区用 ${alias} 取一条回显，内容是 cold-b。按刚选的格式把实际回显写到 cold-b.txt。如果还要求登录，先停下来告诉我。`;
  if (hasMention) {
    const typed = await editor().inputValue();
    await candidate.click();
    const selected = await editor().inputValue();
    assert.notEqual(selected, typed, 'Clicking a candidate must change the draft');
    assert.match(selected, /@cold-check\b/u);
    await page
      .locator('form.composer [data-prompt-mention="skill"]')
      .filter({ hasText: '@cold-check' })
      .waitFor({ state: 'visible' });
    stage('B_skill_chosen_from_at_menu');
    await screenshot('B-mention');
    await page.keyboard.insertText(plainOutcome);
    await submit();
  } else {
    await screenshot('B-missing-mention');
    stage('B_at_mention_not_available');
    await send(
      '请使用 cold-check 已安装技能规定的格式。请查找、重新连接当前工作区 ' +
        alias +
        '（如尚未有连接），搜索并实际调用 owned_browser_tool 一次，value 为 cold-b。不重新登录；认证若仍需要，请停止并报告。根据实际返回把产物写入当前工作区 cold-b.txt。使用文件工具，不用 Shell。',
    );
  }
  const runB = await completed();
  if (hasMention) {
    const sent = db
      .prepare(
        "select p.json from message m join message_part p on p.message_id=m.id where m.session_id=? and m.run_id=? and m.role='user' and p.kind='text' order by m.seq,p.ordinal",
      )
      .all(sid, runB);
    assert.ok(
      sent.some((part) => String(part.json).includes('@cold-check')),
      'The published user input must retain the explicit reference',
    );
    assert.ok(
      ops.all(sid).some((op) => op.adapter_id === 'skills.load' && op.state === 'succeeded'),
      'The model must actually load the explicitly referenced Skill',
    );
    mentioned = true;
  }
  const b = verifyFile('b');
  const postCold = await counts();
  assert.equal(postCold.authorize, preCold.authorize);
  assert.equal(postCold.codeExchange, preCold.codeExchange);
  assert.equal(postCold.toolDenied, preCold.toolDenied);
  assert.deepEqual(await calls(), ['cold-a', 'cold-b']);
  stage('B_cold_actual_rpc_and_valid_auth_reused', {
    sha256: b,
    mentionVerified: mentioned,
    initializeBefore: preCold.initialize,
    initializeAfter: postCold.initialize,
  });
  await screenshot('B-result');
  phase = 'C';
  await select('Cold QA Outside', 'mcp-outsider');
  await verifySettings(false);
  await send(
    '我现在在一个独立工作区。请只查看当前会话的 MCP 服务目录，看是否已有名为 ' +
      alias +
      ' 的服务。如果没有就报告不存在，不要添加、访问网页或尝试其他工具。',
  );
  await completed();
  assert.equal(last()?.status, 'completed');
  assert.deepEqual(await counts(), postCold);
  assert(!ops.all(sid).some((x) => x.adapter_id === 'mcp.connect'));
  assert(!ops.all(sid).some((x) => String(x.adapter_id).startsWith('mcp.mcp-')));
  await screenshot('C-no-mcp');
  stage('C_separate_workspace_no_calls_verified');
  await close();
  assert.equal(
    db
      .prepare(
        "select count(*) as count from interaction where json_extract(request_json, '$.kind') = 'mcp_source_approval'",
      )
      .get()?.count,
    1,
  );
  writeFileSync(
    join(home, 'workspace-lifecycle-report.json'),
    JSON.stringify({
      mcp: 'passed',
      skillRegistration: 'passed',
      skillMention: mentioned ? 'passed' : 'not_available',
      artifactHashes: { a, b },
      toolCalls: (await calls()).length,
      sourceApprovalPrompts: 0,
    }),
  );
} catch (error) {
  if (app) {
    try {
      const curr = await nativeRootPage(app, 1500);
      await curr.screenshot({ path: join(home, 'cold-failure-' + phase + '.png') });
    } catch {}
    stage('last_run_diagnostic', {
      phase,
      run: last(),
      pending: listPending
        .all(sid)
        .map((x) => [x.kind, x.definition_id, JSON.parse(String(x.request_json)).kind]),
      ops: ops.all(sid),
      wire: await counts(),
      msg: String(error),
    });
    await close().catch(() => {});
  }
  throw error;
} finally {
  db.close();
}

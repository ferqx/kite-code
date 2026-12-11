import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  resolveDefaultWorktreeTarget,
  tryAcquireStartupWorktreeLease,
  worktreeDigest,
} from '@kite-ai/agent/permissions/shell';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { type Browser, chromium, type Locator, type Page } from 'playwright';
import { sessionTitleInstructions } from '../../../packages/agent/src/business/session-title/title';
import { runDevelopmentDesktop } from '../../../scripts/development/unified-desktop';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../tests/fixtures/test-filesystem';
import {
  persistentWorktreeDirectory,
  worktreeFixtureGitEnvironment,
  worktreeFixtureHome,
} from '../../../tests/fixtures/worktree-filesystem';
import { userConfigurationPath } from '../../service/test/fixtures/user-configuration-fixture';
import { selectNativeFixtureModel } from './native-model-selection.fixture';

const projectName = 'First Worktree';
const ordinaryProjectName = 'Ordinary directory';
const emptyProjectName = 'Empty Git repository';
const currentBranch = 'feature/keep-long-branch-names-on-one-line';
const currentBranchOption = new RegExp(`^${currentBranch}\\s*（当前分支）$`);
const prompt = 'Send this after checkout';
const cancelRetryPrompt = 'Send a fresh input after cancelling checkout';
const reply = 'Reply after checkout';
const independentPrompt = 'Independent new conversation draft';
const independentReply = 'Reply while worktree cleanup is pending';
const independentWorktreePrompt = 'Cancel this separate checkout';
const relatedFollowupPrompt = 'Keep running while I switch sessions';
const relatedFollowupReply = 'Finished in the original worktree';
const failurePrompt = 'Keep this input when worktree creation fails';
const failureRetryPrompt = 'Send this different input when worktree creation succeeds';
const failureRetryReply = 'Reply after recovering from a failed checkout';
const laterDraft = 'Keep this new draft after switching conversations';
const failedSessionTitle = 'Recovered';
const cancelledLabel = '已取消创建工作树';
const createdLabel = '已创建工作树';
const failedLabel = '工作树创建失败';
const subjectId = 'local-user';
const windows = process.platform === 'win32' && process.arch === 'x64';
const operationTimeout = windows ? 40_000 : 30_000;
const mainStages = [
  'fixture_entered',
  'main_loaded',
  'electron_ready',
  'startup_dialog',
  'startup_dialog_inspection_failed',
  'startup_dialog_issue_unrepairable',
  'startup_dialog_issue_repairable',
  'startup_dialog_unclassified',
  'window_created',
  'renderer_loaded',
] as const;

function installMainStageProbe(outdir: string, stageFile: string) {
  const manifest = join(outdir, 'package.json');
  const metadata = JSON.parse(readFileSync(manifest, 'utf8'));
  assert.equal(metadata.main, 'main.cjs');
  // Instrument only the disposable fixture copy. Do not change startup
  // dialog choices or capture their potentially private details.
  writeFileSync(
    join(outdir, 'worktree-fixture-main.cjs'),
    `
const { appendFileSync } = require('node:fs');
const { app, dialog } = require('electron');
const seen = new Set();
const stage = (value) => {
  if (seen.has(value)) return;
  seen.add(value);
  try { appendFileSync(${JSON.stringify(stageFile)}, value + '\\n'); } catch {}
};
stage('fixture_entered');
app.once('ready', () => stage('electron_ready'));
app.once('browser-window-created', (_, window) => {
  stage('window_created');
  window.webContents.once('did-finish-load', () => stage('renderer_loaded'));
});
const showMessageBox = dialog.showMessageBox;
let sawStartupDialog = false;
dialog.showMessageBox = function (...args) {
  if (!sawStartupDialog && !seen.has('window_created')) {
    sawStartupDialog = true;
    stage('startup_dialog');
    const options = args[0];
    const actionCount = Array.isArray(options?.buttons) ? options.buttons.length : 0;
    // This startup call has no parent window. Report only a fixed class from
    // the first inspection prompt, not its text, paths or permission details.
    stage(options?.type === 'error' && actionCount === 2
      ? 'startup_dialog_inspection_failed'
      : options?.type === 'warning' && actionCount === 2
        ? 'startup_dialog_issue_unrepairable'
        : options?.type === 'warning' && actionCount === 3
          ? 'startup_dialog_issue_repairable'
          : 'startup_dialog_unclassified');
  }
  return Reflect.apply(showMessageBox, this, args);
};
require('./main.cjs');
stage('main_loaded');
`,
  );
  writeFileSync(manifest, JSON.stringify({ ...metadata, main: 'worktree-fixture-main.cjs' }));
}

function readMainStages(stageFile: string): string[] {
  try {
    return readFileSync(stageFile, 'utf8')
      .slice(0, 1024)
      .split('\n')
      .filter((value) => mainStages.some((stage) => stage === value));
  } catch {
    return [];
  }
}

async function waitFor<T>(read: () => Promise<T | undefined>, label: string): Promise<T> {
  const deadline = Date.now() + operationTimeout;
  do {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(100);
  } while (Date.now() < deadline);
  throw Error(`Timed out waiting for ${label}`);
}

async function nativeWindow(
  userData: string,
  signal: AbortSignal,
): Promise<{ browser: Browser; page: Page }> {
  const deadline = Date.now() + operationTimeout;
  let browser: Browser | undefined;
  let maxPageCount = 0;
  try {
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      if (!browser) {
        try {
          const port = readFileSync(join(userData, 'DevToolsActivePort'), 'utf8').split('\n')[0];
          browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1200 });
        } catch {
          await Bun.sleep(100);
          continue;
        }
      }
      const pages = browser.contexts()[0]?.pages() ?? [];
      maxPageCount = Math.max(maxPageCount, pages.length);
      for (const page of pages) {
        const locator = page.getByText(projectName, { exact: true });
        if (await locator.first().isVisible()) {
          signal.throwIfAborted();
          return { browser, page };
        }
      }
      await Bun.sleep(100);
    }
    signal.throwIfAborted();
    console.error(
      JSON.stringify({
        stage: 'startup_worktree_window_timeout',
        devtoolsAttached: browser !== undefined,
        maxPageCount,
      }),
    );
    throw Error('isolated_native_window_unavailable');
  } catch (error) {
    await browser?.close();
    throw error;
  }
}

async function verifyRelatedChanges(
  page: Page,
  root: string,
  project: string,
  retryTarget: string,
  ordinarySession: Locator,
  git: (path: string, ...args: string[]) => string,
) {
  await page.setViewportSize({ width: 2320, height: 900 });
  const worktreeSessionName = await page
    .locator('.session-row[aria-current="page"]')
    .getAttribute('aria-label');
  assert.ok(worktreeSessionName);
  const summaryChanges = page.locator('.summary-change-row');
  const targetChanges = summaryChanges.filter({ hasText: '会话工作树' });
  const sourceChanges = summaryChanges.filter({ hasText: '来源工作树' });
  const changes = page.locator('.session-changes-content .workspace-changes').first();
  const openSummary = async () => {
    const showSummary = page.getByRole('button', { name: '显示会话摘要', exact: true });
    if (await showSummary.isVisible()) await showSummary.click();
  };
  const openChanges = async (row: Locator) => {
    await waitFor(async () => {
      if (
        (await row.count()) === 1 &&
        (await row.isVisible()) &&
        (await row.evaluate((node) => node.tagName === 'BUTTON'))
      )
        return true;
      await openSummary();
      return undefined;
    }, 'the selected session summary can open changes');
    await row.click();
    await changes.waitFor();
    assert.equal(await page.locator('#session-changes-panel').count(), 1);
  };
  const editedFile = changes.getByRole('treeitem', { name: /^test\.txt/ });
  writeFileSync(join(retryTarget, 'test.txt'), 'local worktree edit\n');
  await openSummary();
  await targetChanges.locator('.summary-change-branch').filter({ hasText: '分离 HEAD' }).waitFor();
  await sourceChanges
    .locator('.summary-change-branch')
    .filter({ hasText: currentBranch })
    .waitFor();
  assert.equal(await changes.count(), 0);
  await openChanges(targetChanges);
  assert.equal(await changes.getByRole('group', { name: '关联工作树' }).count(), 0);
  await editedFile.getByText('两边均有修改', { exact: true }).waitFor();
  assert.equal(await targetChanges.getAttribute('aria-pressed'), 'true');
  await editedFile.click();
  await changes.locator('.file-diff').getByText('local worktree edit', { exact: true }).waitFor();
  const openedDiff = await changes.locator('.file-diff').elementHandle();
  await openChanges(targetChanges);
  assert.equal(await openedDiff?.evaluate((node) => node.isConnected), true);
  await openChanges(sourceChanges);
  assert.equal(await sourceChanges.getAttribute('aria-pressed'), 'true');
  assert.equal(await targetChanges.getAttribute('aria-pressed'), 'false');
  await editedFile.click();
  await changes.locator('.file-diff').getByText('local edit', { exact: true }).waitFor();
  assert.match((await targetChanges.textContent()) ?? '', /分离 HEAD/);
  await openSummary();
  await sourceChanges.waitFor();
  assert.equal(
    await targetChanges
      .locator('.summary-change-branch')
      .evaluate((text) => text.scrollWidth <= text.clientWidth),
    true,
  );
  await page.screenshot({ path: join(root, 'related-worktree-changes.png') });

  await openChanges(targetChanges);
  const comparison = changes.getByRole('button', { name: /^变更范围：/ });
  await comparison.press('Enter');
  await page.getByRole('menuitem', { name: /^比较基准/ }).press('ArrowRight');
  await page.getByRole('menuitemradio', { name: 'topic', exact: true }).click();
  await changes.getByRole('button', { name: '变更范围：全部变更 · topic' }).waitFor();
  await editedFile.waitFor();
  git(project, 'branch', '-D', 'topic');
  await changes.getByRole('alert').filter({ hasText: '所选分支在当前仓库中不可用' }).waitFor();
  assert.equal(await changes.locator('.file-diff').count(), 0);
  await changes.getByRole('button', { name: '查看未提交变更' }).click();
  await editedFile.waitFor();
  await openSummary();
  await targetChanges.locator('.summary-change-branch').filter({ hasText: '分离 HEAD' }).waitFor();

  const parkedCheckout = `${retryTarget}-parked`;
  renameSync(retryTarget, parkedCheckout);
  try {
    await changes.getByRole('alert').filter({ hasText: '工作树目录不存在' }).waitFor();
    await openSummary();
    await targetChanges.getByText('工作树目录不存在', { exact: true }).waitFor();
    assert.equal(await targetChanges.getAttribute('aria-pressed'), 'true');
    assert.equal(await changes.locator('.file-diff').count(), 0);
    await openChanges(sourceChanges);
    await editedFile.click();
    await changes.locator('.file-diff').getByText('local edit', { exact: true }).waitFor();
    await openSummary();
    await targetChanges.getByText('工作树目录不存在', { exact: true }).waitFor();
    await page.screenshot({ path: join(root, 'related-worktree-unavailable.png') });
  } finally {
    renameSync(parkedCheckout, retryTarget);
  }
  await openSummary();
  await targetChanges.locator('.summary-change-branch').filter({ hasText: '分离 HEAD' }).waitFor();
  await ordinarySession.evaluate((row) => {
    const name = row.getAttribute('aria-label');
    let showedWorktreeLabel = false;
    const sample = () => {
      const selected = document.querySelector('.session-row[aria-current="page"]');
      if (selected?.getAttribute('aria-label') !== name) return;
      for (const label of document.querySelectorAll('.summary-change-branch')) {
        if (/会话工作树|来源工作树/.test(label.textContent ?? '')) showedWorktreeLabel = true;
      }
    };
    const observer = new MutationObserver(sample);
    observer.observe(document.body, {
      attributeFilter: ['aria-current'],
      characterData: true,
      childList: true,
      subtree: true,
    });
    Reflect.set(window, 'kitetestFinishOrdinarySummaryObservation', () => {
      sample();
      observer.disconnect();
      return showedWorktreeLabel;
    });
  });
  await ordinarySession.click();
  await page.getByText(independentReply, { exact: true }).waitFor();
  await openSummary();
  const ordinaryBranch = summaryChanges.locator('.summary-change-branch');
  await ordinaryBranch.and(page.getByText(currentBranch, { exact: true })).waitFor();
  assert.equal(await summaryChanges.count(), 1);
  assert.equal(await summaryChanges.getAttribute('aria-pressed'), null);
  await summaryChanges.getByText('1 个变更文件', { exact: true }).waitFor();
  await openChanges(summaryChanges);
  await editedFile.waitFor();
  for (const label of ['会话工作树', '来源工作树']) {
    assert.equal(await summaryChanges.filter({ hasText: label }).count(), 0);
    assert.equal(await changes.getByText(label, { exact: false }).count(), 0);
  }
  writeFileSync(join(project, 'test.txt'), 'source\n');
  try {
    await editedFile.waitFor({ state: 'hidden' });
    await ordinaryBranch.and(page.getByText(currentBranch, { exact: true })).waitFor();
    await summaryChanges.getByText('1 个变更文件', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await summaryChanges.count(), 1);
    assert.equal(await ordinaryBranch.textContent(), currentBranch);
  } finally {
    writeFileSync(join(project, 'test.txt'), 'local edit\n');
  }
  const showedWorktreeLabel = await page.evaluate(() => {
    const finish = Reflect.get(window, 'kitetestFinishOrdinarySummaryObservation') as () => boolean;
    Reflect.deleteProperty(window, 'kitetestFinishOrdinarySummaryObservation');
    return finish();
  });
  assert.equal(showedWorktreeLabel, false);

  await page.getByRole('button', { name: worktreeSessionName, exact: true }).click();
  await openChanges(targetChanges);
  await targetChanges.locator('.summary-change-branch').filter({ hasText: '分离 HEAD' }).waitFor();
  assert.equal(await targetChanges.getAttribute('aria-pressed'), 'true');
  writeFileSync(join(retryTarget, 'test.txt'), 'topic\n');
  git(project, 'worktree', 'remove', '--', retryTarget);
  assert.equal(existsSync(retryTarget), false);
  await targetChanges.getByText('工作树目录不存在', { exact: true }).waitFor();
  await openChanges(sourceChanges);
  await editedFile.click();
  await changes.locator('.file-diff').getByText('local edit', { exact: true }).waitFor();
  console.log(
    'Native related changes passed summary entry switching, one-panel reuse, comparison ref deletion, checkout recovery and removal, and branch-only labels in the ordinary Git session.',
  );
}

async function verifyWindow(root: string, ordinaryProject: string) {
  const fixtureHome = join(root, 'home');
  const defaultPlaceholder = windows
    ? join(fixtureHome, '.kite-code', 'worktrees')
    : '~/.kite-code/worktrees';
  const customWorktreeDirectory = join(root, 'Custom Worktrees');
  assert.equal(realpathSync.native(homedir()), fixtureHome);
  const project = join(root, 'project');
  const emptyProject = join(root, 'empty-project');
  privateDirectory(project);
  privateDirectory(emptyProject);
  const gitExecutable = windows ? Bun.which('git.exe') : '/usr/bin/git';
  assert.ok(gitExecutable, 'fixture_git_executable_required');
  const gitEnvironment = {
    ...worktreeFixtureGitEnvironment(fixtureHome),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (path: string, ...args: string[]) =>
    execFileSync(gitExecutable, ['-C', path, ...args], {
      env: gitEnvironment,
      encoding: 'utf8',
    }).trim();
  git(project, 'init', '-q', '-b', currentBranch);
  git(emptyProject, 'init', '-q', '-b', 'main');
  git(project, 'config', 'user.name', 'Kite Test');
  git(project, 'config', 'user.email', 'kite@example.invalid');
  git(project, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(project, 'test.txt'), 'source\n');
  git(project, 'add', '.');
  git(project, 'commit', '-qm', 'source');
  git(project, 'switch', '-qc', 'topic');
  writeFileSync(join(project, 'test.txt'), 'topic\n');
  git(project, 'commit', '-qam', 'topic');
  git(project, 'switch', '-q', currentBranch);
  writeFileSync(join(project, 'test.txt'), 'local edit\n');
  const topic = git(project, 'rev-parse', 'topic');
  const worktrees = () =>
    git(project, 'worktree', 'list', '--porcelain', '-z')
      .split('\0')
      .filter((line) => line.startsWith('worktree '))
      .map((line) => realpathSync.native(line.slice('worktree '.length)));

  const profile = selectProfile({
    dataRoot: join(fixtureHome, '.kite-code'),
    profile: 'development',
  });
  const store = await openSqliteStore(profile);
  let storeId: string;
  try {
    ({ storeId } = await store.getMetadata());
    await store.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: projectName,
      rootUri: pathToFileURL(project).href,
    });
    await store.createWorkspace({
      expectedStoreId: storeId,
      id: 'ordinary',
      name: ordinaryProjectName,
      rootUri: pathToFileURL(ordinaryProject).href,
    });
    await store.createWorkspace({
      expectedStoreId: storeId,
      id: 'empty',
      name: emptyProjectName,
      rootUri: pathToFileURL(emptyProject).href,
    });
  } finally {
    await store.close();
  }

  const calls: {
    title: boolean;
    ordinary: boolean;
    cancelledInput: boolean;
    cancelRetry: boolean;
    failureInput: boolean;
    failureRetry: boolean;
    roots: string[];
  }[] = [];
  const finishFailureReply = Promise.withResolvers<void>();
  const finishRelatedFollowup = Promise.withResolvers<void>();
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { messages: { content: unknown }[] };
      const title = body.messages.some((message) => message.content === sessionTitleInstructions);
      const content = JSON.stringify(body.messages);
      const ordinary = content.includes(independentPrompt);
      const failureRetry = content.includes(failureRetryPrompt);
      const relatedFollowup = content.includes(relatedFollowupPrompt);
      calls.push({
        title,
        ordinary,
        cancelledInput: content.includes(prompt) || content.includes(independentWorktreePrompt),
        cancelRetry: content.includes(cancelRetryPrompt),
        failureInput: content.includes(failurePrompt),
        failureRetry,
        roots: worktrees(),
      });
      if (!title && failureRetry) await finishFailureReply.promise;
      if (!title && relatedFollowup) await finishRelatedFollowup.promise;
      const event = (delta: object, finish_reason: string | null) =>
        `data: ${JSON.stringify({
          id: 'worktree-smoke',
          object: 'chat.completion.chunk',
          model: 'fixed',
          choices: [{ index: 0, delta, finish_reason }],
        })}\n\n`;
      return new Response(
        event(
          {
            content: ordinary
              ? title
                ? 'Ordinary'
                : independentReply
              : title
                ? failureRetry
                  ? failedSessionTitle
                  : 'Worktree'
                : failureRetry
                  ? failureRetryReply
                  : relatedFollowup
                    ? relatedFollowupReply
                    : reply,
          },
          null,
        ) +
          event({}, 'stop') +
          'data: [DONE]\n\n',
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    },
  });
  writeFileSync(
    userConfigurationPath(fixtureHome),
    JSON.stringify({
      modelId: 'fixed',
      models: [
        { id: 'fixed', provider: 'compatible', model: 'fixed', baseURL: `${provider.url.href}v1` },
      ],
    }),
  );
  Object.assign(process.env, loopbackModelEnvironment(provider.url));
  // Hold only the recovery/dispatch lease in this disposable profile. Desktop can still
  // reserve, admit, read and cancel the original attempt through its ordinary ports.
  let lease = tryAcquireStartupWorktreeLease(
    profile.coordinationPath,
    worktreeDigest([storeId, subjectId]),
  );
  assert.ok(lease, 'fixture_startup_worktree_lease_unavailable');
  const userData = join(fixtureHome, 'electron-data');
  const stageFile = join(root, 'main-stages.log');
  const launched = Promise.withResolvers<Bun.Subprocess<'pipe', 'pipe', 'inherit'>>();
  const desktop = runDevelopmentDesktop({
    argv: [],
    spawnElectron(executable, outdir, env) {
      if (windows) installMainStageProbe(outdir, stageFile);
      const child = Bun.spawn(
        [executable, outdir, '--remote-debugging-port=0', `--user-data-dir=${userData}`],
        { env, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
      );
      launched.resolve(child);
      void new Response(child.stdout).text().catch(() => {});
      return child;
    },
  });
  const earlyDesktopExit = desktop.then((exitCode) => {
    throw Error(`isolated_native_startup_exited_${exitCode}`);
  });
  const windowProbeAbort = new AbortController();
  let windowProbe: ReturnType<typeof nativeWindow> | undefined;
  let child: Awaited<typeof launched.promise> | undefined;
  let window: Awaited<ReturnType<typeof nativeWindow>> | undefined;
  let reader: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  try {
    child = await Promise.race([launched.promise, earlyDesktopExit]);
    windowProbe = nativeWindow(userData, windowProbeAbort.signal);
    // Prefer the dev control channel's startup rejection or early exit over a misleading
    // missing-window timeout. Once the window wins, the normal UI assertions are unchanged.
    window = await Promise.race([windowProbe, earlyDesktopExit]);
    const { page } = window;
    page.setDefaultTimeout(operationTimeout);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.locator('html[data-theme="dark"]').waitFor();
    const history = await openSqliteStore({ ...profile, mode: 'readonly' });
    reader = history;
    const attempts = () => history.listStartupWorktrees({ expectedStoreId: storeId, subjectId });
    async function openWorktreeSettings() {
      await page.bringToFront();
      await page.getByRole('button', { name: '打开设置', exact: true }).press('Enter');
      const settingsPage = await waitFor(
        async () =>
          window?.browser
            .contexts()[0]
            ?.pages()
            .find((candidate) => /\/settings\.html(?:$|[?#])/u.test(candidate.url())),
        'native settings page',
      );
      const dialog = settingsPage.getByRole('dialog', { name: '设置', exact: true });
      await dialog.waitFor();
      await dialog.getByRole('button', { name: '常规', exact: true }).click();
      const directory = dialog.getByRole('textbox', { name: '默认工作树目录', exact: true });
      await directory.waitFor();
      await waitFor(
        async () => (await directory.isEditable()) || undefined,
        'worktree settings read',
      );
      return { dialog, directory, settingsPage };
    }
    const { dialog, directory, settingsPage } = await openWorktreeSettings();
    assert.equal(await directory.inputValue(), '');
    assert.equal(await directory.getAttribute('placeholder'), defaultPlaceholder);
    await dialog.getByRole('button', { name: '浏览', exact: true }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: '恢复默认', exact: true }).count(), 0);
    const saveDirectory = dialog.getByRole('button', { name: '保存', exact: true });
    await directory.fill('relative');
    const beforeError = await saveDirectory.boundingBox();
    await directory.press('Enter');
    await dialog.getByText('请选择可写的本机私有目录，或在已有目录下指定一个新目录。').waitFor();
    assert.equal(await directory.inputValue(), 'relative');
    assert.equal(await directory.getAttribute('aria-invalid'), 'true');
    assert.deepEqual(await saveDirectory.boundingBox(), beforeError);
    assert.equal(await history.readDesktopWorktreeDirectory(storeId), null);
    await directory.fill(customWorktreeDirectory);
    assert.equal(await directory.getAttribute('aria-invalid'), 'false');
    await directory.press('Enter');
    await waitFor(
      async () =>
        (await history.readDesktopWorktreeDirectory(storeId)) === customWorktreeDirectory ||
        undefined,
      'custom worktree directory save',
    );
    await waitFor(async () => (await directory.isEditable()) || undefined, 'save to settle');
    assert.equal(existsSync(customWorktreeDirectory), false);
    await settingsPage.screenshot({ path: join(root, 'worktree-settings.png') });
    await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });

    const reopened = await openWorktreeSettings();
    assert.equal(await reopened.directory.inputValue(), customWorktreeDirectory);
    await reopened.directory.clear();
    assert.equal(await reopened.directory.getAttribute('placeholder'), defaultPlaceholder);
    assert.equal(await history.readDesktopWorktreeDirectory(storeId), customWorktreeDirectory);
    await reopened.dialog.getByRole('button', { name: '保存', exact: true }).click();
    await waitFor(
      async () =>
        ((await reopened.directory.isEditable()) &&
          (await history.readDesktopWorktreeDirectory(storeId)) === null) ||
        undefined,
      'settings restore the default worktree directory',
    );
    assert.equal(await reopened.directory.inputValue(), '');
    await reopened.directory.fill(customWorktreeDirectory);
    await reopened.directory.press('Enter');
    await waitFor(
      async () =>
        (await history.readDesktopWorktreeDirectory(storeId)) === customWorktreeDirectory ||
        undefined,
      'custom worktree directory restored',
    );
    await reopened.dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
    await reopened.dialog.waitFor({ state: 'hidden' });
    const draft = page.getByRole('textbox', { name: '新对话草稿' });
    if (!(await draft.isVisible()))
      await page.getByRole('button', { name: '新对话', exact: true }).click();
    const projectSelector = page.getByRole('button', { name: '项目', exact: true });
    const settings = page.getByRole('button', { name: '更多设置', exact: true });
    const chooseProject = async (name: string) => {
      await projectSelector.click();
      await page.getByRole('menuitemradio', { name, exact: true }).click();
      await projectSelector.getByText(name, { exact: true }).waitFor();
    };
    if (!(await projectSelector.getByText(projectName, { exact: true }).count()))
      await chooseProject(projectName);
    const verifyTruncatedBranch = async (item: Locator) => {
      assert.equal(await item.getAttribute('title'), currentBranch);
      assert.ok(
        await item.locator('.context-menu-option-name').evaluate((label) => {
          const { whiteSpace, textOverflow, lineHeight } = getComputedStyle(label);
          return (
            whiteSpace === 'nowrap' &&
            textOverflow === 'ellipsis' &&
            label.clientWidth > 0 &&
            label.scrollWidth > label.clientWidth &&
            Math.abs(label.getBoundingClientRect().height - Number.parseFloat(lineHeight)) < 1
          );
        }),
        'the long branch name overflows a single line with an ellipsis',
      );
    };
    const branchMenu = page.getByRole('menu', { name: '分支', exact: true });
    await page.getByRole('button', { name: '分支', exact: true }).press('Enter');
    await verifyTruncatedBranch(
      branchMenu.getByRole('menuitemradio', { name: currentBranch, exact: true }),
    );
    await page.keyboard.press('Escape');
    await branchMenu.waitFor({ state: 'hidden' });
    await settings.click();
    const settingsPopover = page.getByRole('dialog', { name: '更多设置', exact: true });
    const branch = settingsPopover.getByRole('button', { name: '分支', exact: true });
    const chooseBranch = async (trigger: Locator, menu: Locator, name: string | RegExp) => {
      await trigger.click();
      await menu.getByRole('menuitemradio', { name, exact: true }).click();
      await menu.waitFor({ state: 'hidden' });
    };
    const background = (element: Element) => getComputedStyle(element).backgroundColor;
    const transparent = 'rgba(0, 0, 0, 0)';
    const waitForTriggerBackground = (trigger: Locator, hovered: boolean) =>
      waitFor(
        async () => ((await trigger.evaluate(background)) !== transparent) === hovered || undefined,
        hovered ? 'branch trigger has a hover background' : 'branch trigger is transparent',
      );
    await page.mouse.move(0, 0);
    assert.equal(await branch.evaluate(background), transparent);
    await page.screenshot({ path: join(root, 'worktree-branch-default.png') });
    await branch.hover();
    await waitForTriggerBackground(branch, true);
    await page.screenshot({ path: join(root, 'worktree-branch-hover.png') });
    const enabled = page.getByRole('switch', { name: '新建工作树' });
    assert.equal(await enabled.getAttribute('aria-checked'), 'false');
    await chooseBranch(branch, branchMenu, 'topic');
    await branch.getByText('topic', { exact: true }).waitFor();
    await enabled.click();
    const startBranch = settingsPopover.getByRole('button', { name: '起始分支', exact: true });
    const startBranchMenu = page.getByRole('menu', { name: '起始分支', exact: true });
    const defaultStart = startBranchMenu.getByRole('menuitemradio', {
      name: currentBranchOption,
    });
    const topicStart = startBranchMenu.getByRole('menuitemradio', { name: 'topic', exact: true });
    const settingsRows = settingsPopover.locator('.new-conversation-settings-row');
    const toggleRow = settingsRows.filter({ has: enabled });
    const branchRow = settingsRows.filter({
      has: page.getByRole('button', { name: '起始分支', exact: true }),
    });
    await enabled.hover();
    assert.equal(await toggleRow.evaluate(background), transparent);
    await waitForTriggerBackground(startBranch, false);
    await startBranch.hover();
    assert.equal(await toggleRow.evaluate(background), transparent);
    assert.equal(await branchRow.evaluate(background), transparent);
    await waitForTriggerBackground(startBranch, true);
    await page.screenshot({ path: join(root, 'worktree-start-branch-hover.png') });
    await page.mouse.move(0, 0);
    await waitForTriggerBackground(startBranch, false);
    await startBranch.press('Enter');
    await startBranchMenu.waitFor();
    assert.deepEqual(await startBranchMenu.getByRole('menuitemradio').allTextContents(), [
      `${currentBranch}（当前分支）`,
      'topic',
    ]);
    await verifyTruncatedBranch(defaultStart);
    assert.ok(await defaultStart.getByText('（当前分支）', { exact: true }).isVisible());
    assert.ok(await defaultStart.locator('.selection-option-indicator svg').isVisible());
    assert.equal(await defaultStart.getAttribute('aria-checked'), 'true');
    await page.screenshot({ path: join(root, 'worktree-start-branch-menu.png') });
    await page.keyboard.press('Escape');
    await startBranchMenu.waitFor({ state: 'hidden' });
    assert.equal(await settingsPopover.isVisible(), true);
    await waitFor(
      async () =>
        (await startBranch.evaluate((element) => element === document.activeElement)) || undefined,
      'branch menu returns focus to its trigger',
    );
    await startBranch.press('Enter');
    await defaultStart.press('ArrowDown');
    await waitFor(
      async () =>
        (await topicStart.evaluate((element) => element === document.activeElement)) || undefined,
      'ArrowDown focuses the topic branch',
    );
    await page.keyboard.press('Enter');
    await startBranchMenu.waitFor({ state: 'hidden' });
    await startBranch.getByText('topic', { exact: true }).waitFor();
    await chooseBranch(startBranch, startBranchMenu, currentBranchOption);
    await startBranch.getByText(currentBranch, { exact: true }).waitFor();
    await startBranch.press('Enter');
    assert.equal(await defaultStart.getAttribute('aria-checked'), 'true');
    await page.keyboard.press('Escape');
    await startBranchMenu.waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await draft.fill(prompt);
    await selectNativeFixtureModel(page, 'fixed');
    const send = page.getByRole('button', { name: '发送首条消息' });
    if (process.argv.includes('--related-changes')) {
      await settings.click();
      await chooseBranch(startBranch, startBranchMenu, 'topic');
      await page.keyboard.press('Escape');
      lease?.release();
      lease = undefined;
      await send.click();
      await page.getByText(reply, { exact: true }).waitFor();
      const accepted = await waitFor(
        async () => (await attempts()).find(({ state }) => state === 'accepted'),
        'accepted worktree',
      );
      assert.ok(accepted.targetUri);
      const worktreeSession = page.getByRole('button', { name: 'Worktree', exact: true });
      await worktreeSession.waitFor();
      await page.locator('.space-row').getByText(projectName, { exact: true }).hover();
      await page
        .getByRole('button', { name: `在 ${projectName} 中新建对话`, exact: true })
        .press('Enter');
      await draft.fill(independentPrompt);
      await selectNativeFixtureModel(page, 'fixed');
      await send.click();
      await page.getByText(independentReply, { exact: true }).waitFor();
      const ordinarySession = page.getByRole('button', { name: 'Ordinary', exact: true });
      await ordinarySession.waitFor();
      await worktreeSession.click();
      await page.getByText(reply, { exact: true }).waitFor();
      await page.getByRole('textbox', { name: '当前会话私有草稿' }).fill(relatedFollowupPrompt);
      await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
      const running = async () =>
        (await history.getView(accepted.sessionId)).runs.some(({ isActive }) => isActive);
      await waitFor(async () => (await running()) || undefined, 'worktree follow-up is running');
      await ordinarySession.click();
      await page.getByText(independentReply, { exact: true }).waitFor();
      assert.equal(await running(), true);
      await worktreeSession.click();
      finishRelatedFollowup.resolve();
      await page.getByText(relatedFollowupReply, { exact: true }).waitFor();
      await verifyRelatedChanges(
        page,
        root,
        project,
        fileURLToPath(accepted.targetUri),
        ordinarySession,
        git,
      );
      return;
    }
    await chooseProject(ordinaryProjectName);
    assert.equal(await settings.count(), 0);
    assert.equal(await enabled.count(), 0);
    assert.equal(await page.locator('.new-conversation-worktree-summary').count(), 0);
    assert.equal(await draft.inputValue(), prompt);
    await waitFor(async () => (await send.isEnabled()) || undefined, 'ordinary project can send');
    await page.screenshot({ path: join(root, 'ordinary-project.png') });
    await chooseProject(emptyProjectName);
    await settings.click();
    assert.equal(await enabled.isDisabled(), true);
    await page.getByText('项目还没有可用于创建工作树的提交。', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await chooseProject(projectName);
    assert.equal(await enabled.count(), 0);
    await settings.click();
    assert.equal(await enabled.getAttribute('aria-checked'), 'false');
    await enabled.click();
    await chooseBranch(startBranch, startBranchMenu, 'topic');
    await page.keyboard.press('Escape');
    await send.click();
    const original = await waitFor(async () => {
      const [attempt] = await attempts();
      return attempt;
    }, 'the original attempt to be reserved');
    const creation = await history.getCommand(original.creationCommandId);
    assert.equal(creation?.kind, 'session.create');
    assert.equal(creation.sessionId, original.sessionId);
    assert.equal(creation.status, 'applied');
    const [staged] = await history.listMessages(original.sessionId);
    assert.equal(staged?.content, prompt, 'the authored message is already in session history');
    assert.equal(staged.role, 'user');
    assert.equal(staged.status, 'complete');
    assert.equal(staged.originCommandId, original.commandId);
    assert.equal(staged.runId, null);
    assert.deepEqual((await history.getView(original.sessionId)).runs, []);
    assert.equal(calls.length, 0);
    assert.deepEqual(worktrees(), [project]);

    const selectedSession = page.locator('.session-row[aria-current="page"]');
    const sessionSpinner = '[data-slot="spinner"]';
    const message = page.locator(`article.message.user[data-message-id="${staged.id}"]`);
    const activity = page.locator('.worktree-preparation');
    const historyOrder = () =>
      page
        .locator('article.message.user, article.worktree-preparation')
        .evaluateAll((entries) =>
          entries.map(
            (entry) =>
              entry.getAttribute('data-message-id') ??
              entry.querySelector('.tool-label')?.textContent,
          ),
        );
    const preparationOptions = page.locator('.new-conversation-context');
    const stop = page
      .locator('.composer-actions')
      .getByRole('button', { name: '停止任务', exact: true });
    const userMessageFrames = () =>
      page.evaluate(
        () => Reflect.get(globalThis.window, 'kitetestWorktreeInputFrames') as (string | null)[][],
      );
    async function observeUserMessageFrames() {
      await page.evaluate(() => {
        const frames: (string | null)[][] = [];
        Reflect.set(globalThis.window, 'kitetestWorktreeInputFrames', frames);
        const sample = () => {
          const ids = [...document.querySelectorAll('article.message.user')].map((row) =>
            row.getAttribute('data-message-id'),
          );
          const previous = frames.at(-1);
          if (
            !previous ||
            ids.length !== previous.length ||
            ids.some((id, i) => id !== previous[i])
          )
            frames.push(ids);
        };
        sample();
        new MutationObserver(sample).observe(document.body, {
          attributes: true,
          attributeFilter: ['data-message-id'],
          childList: true,
          subtree: true,
        });
      });
    }
    async function verifyPendingHistory() {
      await selectedSession.waitFor();
      // Hovering the selected row shows its actions in the spinner's place.
      await page.mouse.move(0, 0);
      await message.getByText(prompt, { exact: true }).waitFor();
      const disclosure = activity.getByRole('button', { name: '正在创建工作树', exact: true });
      await disclosure.waitFor();
      assert.equal(await disclosure.getAttribute('aria-expanded'), 'true');
      await activity.getByRole('region', { name: 'Git 执行日志' }).waitFor();
      await selectedSession.locator(`${sessionSpinner}[aria-label="正在创建工作树"]`).waitFor();
      assert.equal(await selectedSession.locator(sessionSpinner).count(), 1);
      await stop.waitFor();
      assert.equal(await preparationOptions.count(), 0);
      assert.equal(await page.getByText('新对话草稿尚未确认读取。', { exact: false }).count(), 0);
      assert.equal(await page.locator('article.message.user').count(), 1);
      assert.equal(await message.locator('.delivery-status').count(), 0);
      assert.equal(await activity.getByRole('button').count(), 1);
      assert.equal(await page.getByRole('button', { name: '停止任务', exact: true }).count(), 1);
      assert.ok(await stop.isEnabled());
      assert.ok(
        await message.evaluate((node) => {
          const tool = document.querySelector('.worktree-preparation');
          return (
            tool && (node.compareDocumentPosition(tool) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
          );
        }),
      );
    }
    await verifyPendingHistory();
    await page.screenshot({ path: join(root, 'before-worktree.png') });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await verifyPendingHistory();
    await page.screenshot({ path: join(root, 'reopened-before-worktree.png') });
    await waitFor(async () => {
      const [attempt] = await attempts();
      return attempt?.state === 'queued' ? attempt : undefined;
    }, 'the original attempt to be queued while dispatch is held');
    assert.equal((await history.listMessages(original.sessionId))[0]?.id, staged.id);
    const originalSession = await selectedSession.elementHandle();
    assert.ok(originalSession);
    async function openProjectDraft() {
      await page.locator('.space-row').getByText(projectName, { exact: true }).hover();
      await page.getByRole('button', { name: `在 ${projectName} 中新建对话`, exact: true }).click();
      await draft.waitFor();
    }
    await openProjectDraft();
    assert.equal(await draft.inputValue(), '');
    assert.equal(await activity.count(), 0);
    assert.equal(await message.count(), 0);
    assert.ok(await originalSession.$(`${sessionSpinner}[aria-label="正在创建工作树"]`));
    await settings.waitFor();
    await draft.fill(independentPrompt);
    await page.screenshot({ path: join(root, 'independent-draft-during-worktree.png') });
    await originalSession.click();
    // Hovering a session row swaps its spinner for the row actions.
    await page.mouse.move(0, 0);
    await verifyPendingHistory();

    const sessionDraft = page.getByRole('textbox', { name: '当前会话私有草稿' });
    await page.bringToFront();
    await stop.focus();
    await stop.click();
    const originalCleaning = await waitFor(async () => {
      const attempt = (await attempts()).find(({ commandId }) => commandId === original.commandId);
      return attempt?.state === 'cleaning' && attempt.cancellationCommandId ? attempt : undefined;
    }, 'the original cancellation to enter held cleanup');
    const cancelled = page.getByText(cancelledLabel, { exact: true });
    await cancelled.waitFor();
    await selectedSession.locator(sessionSpinner).waitFor({ state: 'detached' });
    await message.waitFor({ state: 'detached' });
    assert.equal(await preparationOptions.count(), 0);
    assert.equal(calls.length, 0);
    assert.deepEqual(worktrees(), [project]);
    assert.deepEqual(
      (await history.listMessages(original.sessionId)).filter(({ role }) => role === 'user'),
      [],
    );
    assert.equal(await sessionDraft.inputValue(), prompt);
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === '当前会话私有草稿',
    );

    await openProjectDraft();
    await waitFor(
      async () => (await draft.inputValue()) === independentPrompt || undefined,
      'the separate draft',
    );
    await selectNativeFixtureModel(page, 'fixed');
    await send.click();
    await page.getByText(independentReply, { exact: true }).waitFor();
    await page.locator('.session-row[aria-current="page"][aria-label="Ordinary"]').waitFor();
    const ordinarySession = page.getByRole('button', { name: 'Ordinary', exact: true });
    const otherSession = (await history.listSessions({ limit: 10 })).find(
      ({ id, workspaceId }) => id !== original.sessionId && workspaceId === original.workspaceId,
    );
    assert.ok(otherSession);
    const ordinaryHistory = await history.getView(otherSession.id);
    assert.equal(ordinaryHistory.runs.length, 1);
    assert.deepEqual(
      ordinaryHistory.messages.filter(({ role }) => role === 'user').map(({ content }) => content),
      [independentPrompt],
    );
    assert.deepEqual(calls.map(({ title }) => title).sort(), [false, true]);
    assert.ok(calls.every(({ ordinary, roots }) => ordinary && roots.length === 1));
    assert.equal(
      (await attempts()).find(({ commandId }) => commandId === original.commandId)?.state,
      'cleaning',
    );
    await page.screenshot({ path: join(root, 'ordinary-session-during-worktree-cleanup.png') });

    await openProjectDraft();
    await selectNativeFixtureModel(page, 'fixed');
    await draft.fill(independentWorktreePrompt);
    await settings.click();
    assert.equal(await enabled.getAttribute('aria-checked'), 'false');
    await enabled.click();
    await chooseBranch(startBranch, startBranchMenu, 'topic');
    await page.keyboard.press('Escape');
    await send.click();
    const parallel = await waitFor(async () => {
      const attempt = (await attempts()).find(({ commandId }) => commandId !== original.commandId);
      return attempt?.state === 'queued' ? attempt : undefined;
    }, 'a second worktree to be queued while original cleanup remains held');
    assert.notEqual(parallel.sessionId, original.sessionId);
    assert.notEqual(parallel.sessionId, otherSession.id);
    const [parallelMessage] = await history.listMessages(parallel.sessionId);
    assert.equal(parallelMessage?.content, independentWorktreePrompt);
    assert.equal(parallelMessage.originCommandId, parallel.commandId);
    await page
      .locator(`article.message.user[data-message-id="${parallelMessage.id}"]`)
      .getByText(independentWorktreePrompt, { exact: true })
      .waitFor();
    await selectedSession.waitFor();
    assert.equal(await message.count(), 0);
    await stop.click();
    const parallelCleaning = await waitFor(async () => {
      const attempt = (await attempts()).find(({ commandId }) => commandId === parallel.commandId);
      return attempt?.state === 'cleaning' && attempt.cancellationCommandId ? attempt : undefined;
    }, 'the second worktree to cancel independently');
    assert.notEqual(parallelCleaning.cancellationCommandId, originalCleaning.cancellationCommandId);
    assert.equal(
      (await attempts()).find(({ commandId }) => commandId === original.commandId)
        ?.cancellationCommandId,
      originalCleaning.cancellationCommandId,
    );
    await cancelled.waitFor();
    await waitFor(
      async () => (await sessionDraft.inputValue()) === independentWorktreePrompt || undefined,
      'the second private draft',
    );
    await originalSession.click();
    await cancelled.waitFor();
    await waitFor(
      async () => (await sessionDraft.inputValue()) === prompt || undefined,
      'the original private draft',
    );
    await page.reload({ waitUntil: 'domcontentloaded' });
    await cancelled.waitFor();
    await waitFor(
      async () => (await sessionDraft.inputValue()) === prompt || undefined,
      'the cancelled session draft after reopening during cleanup',
    );
    assert.equal(await preparationOptions.count(), 0);
    assert.equal(await stop.count(), 0);
    assert.deepEqual(await historyOrder(), [cancelledLabel]);
    await page.screenshot({ path: join(root, 'cancelled-before-retry.png') });

    const cancelledSession = await selectedSession.elementHandle();
    assert.ok(cancelledSession);

    await openProjectDraft();
    await selectNativeFixtureModel(page, 'fixed');
    await draft.fill(failurePrompt);
    await settings.click();
    await enabled.click();
    await chooseBranch(startBranch, startBranchMenu, 'topic');
    await page.keyboard.press('Escape');
    await waitFor(
      async () => (await send.isEnabled()) || undefined,
      'the failed test input can send',
    );
    await observeUserMessageFrames();
    // Git preflight runs before taking the dispatch lease. Invalidate the selected
    // start branch to get a real failure while this fixture still holds cleanup.
    const startRef = 'refs/heads/topic';
    git(project, 'update-ref', '-d', startRef, topic);
    const failure = await (async () => {
      try {
        await send.click();
        return await waitFor(async () => {
          const attempt = (await attempts()).find(
            ({ sessionId }) => sessionId !== original.sessionId && sessionId !== parallel.sessionId,
          );
          return attempt?.state === 'cleaning' && attempt.code ? attempt : undefined;
        }, 'Git preflight to fail while cleanup is held');
      } finally {
        git(project, 'update-ref', startRef, topic);
      }
    })();
    assert.equal(failure.code, 'invalid_base_ref');
    assert.equal(failure.cancellationCommandId, null);
    assert.equal(failure.targetUri, null);
    const [failedInput] = await history.listMessages(failure.sessionId);
    assert.equal(failedInput?.content, failurePrompt);
    assert.equal(failedInput.originCommandId, failure.commandId);
    assert.equal(failedInput.runId, null);
    const failedBubble = page.locator(`article.message.user[data-message-id="${failedInput.id}"]`);
    const failureResult = activity.getByText(failedLabel, { exact: true });
    await failedBubble.getByText(failurePrompt, { exact: true }).waitFor();
    await failureResult.waitFor();
    await selectedSession.locator(sessionSpinner).waitFor({ state: 'detached' });
    assert.deepEqual(await historyOrder(), [failedInput.id, failedLabel]);
    assert.equal(await failedBubble.locator('.delivery-status').count(), 0);
    assert.equal(await stop.count(), 0);
    assert.equal(await preparationOptions.count(), 0);
    assert.deepEqual((await history.getView(failure.sessionId)).runs, []);
    const failureFrames = await userMessageFrames();
    const canonicalFailure = failureFrames.findIndex(([id]) => id === failedInput.id);
    assert.ok(canonicalFailure >= 0);
    assert.ok(failureFrames.slice(canonicalFailure).every(([id]) => id === failedInput.id));
    assert.equal(calls.length, 2, 'the failed attempt must not call the model');
    assert.deepEqual(worktrees(), [project]);
    const failedSession = await selectedSession.elementHandle();
    assert.ok(failedSession);
    await page.screenshot({ path: join(root, 'worktree-failure-retained-message.png') });

    await cancelledSession.click();
    await cancelled.waitFor();
    await waitFor(
      async () => (await sessionDraft.inputValue()) === prompt || undefined,
      'the original private draft after returning from another worktree failure',
    );
    await observeUserMessageFrames();
    await sessionDraft.fill(cancelRetryPrompt);
    await waitFor(
      async () => (await send.isEnabled()) || undefined,
      'same-session send after cancellation becomes enabled with the old cleanup held',
    );
    await send.click();
    const queuedCancelRetry = await waitFor(async () => {
      assert.deepEqual(
        await page.locator('.native-toast-card').allTextContents(),
        [],
        'cancellation retry errors',
      );
      const attempt = (await attempts()).find(
        ({ sessionId, commandId }) =>
          sessionId === original.sessionId && commandId !== original.commandId,
      );
      return attempt?.state === 'queued' ? attempt : undefined;
    }, 'a new worktree to queue in the cancelled session while old cleanup is held');
    assert.equal(queuedCancelRetry.creationCommandId, original.creationCommandId);
    assert.ok(originalCleaning.targetUri);
    assert.ok(queuedCancelRetry.targetUri);
    assert.notEqual(queuedCancelRetry.targetUri, originalCleaning.targetUri);
    const cancelledTarget = fileURLToPath(originalCleaning.targetUri);
    const originalRetryTarget = fileURLToPath(queuedCancelRetry.targetUri);
    assert.equal(existsSync(cancelledTarget), false);
    const queuedCancellationView = await history.getView(original.sessionId);
    assert.deepEqual(queuedCancellationView.runs, []);
    const [queuedCancelInput, ...extraCancelMessages] = queuedCancellationView.messages;
    assert.deepEqual(extraCancelMessages, []);
    assert.equal(queuedCancelInput?.role, 'user');
    assert.equal(queuedCancelInput.content, cancelRetryPrompt);
    assert.equal(queuedCancelInput.originCommandId, queuedCancelRetry.commandId);
    assert.equal(queuedCancelInput.runId, null);
    const cancelRetryBubble = page.locator(
      `article.message.user[data-message-id="${queuedCancelInput.id}"]`,
    );
    await cancelRetryBubble.getByText(cancelRetryPrompt, { exact: true }).waitFor();
    await activity.getByText('正在创建工作树', { exact: true }).waitFor();
    await stop.waitFor();
    assert.deepEqual(await historyOrder(), [
      cancelledLabel,
      queuedCancelInput.id,
      '正在创建工作树',
    ]);
    const stillCleaning = (await attempts()).find(
      ({ commandId }) => commandId === original.commandId,
    );
    assert.equal(stillCleaning?.state, 'cleaning');
    assert.equal(stillCleaning.cancellationCommandId, originalCleaning.cancellationCommandId);
    assert.equal(stillCleaning.targetUri, originalCleaning.targetUri);
    assert.equal(calls.length, 2, 'neither cancelled attempt nor its retry may call the model yet');
    assert.ok(
      (await userMessageFrames()).every((ids) => ids.length <= 1 && !ids.includes(staged.id)),
      'submitting again after cancellation must never restore the withdrawn bubble or duplicate input',
    );
    await page.screenshot({ path: join(root, 'worktree-cancel-retry-while-cleaning.png') });

    await failedSession.click();
    await failedBubble.waitFor();
    await waitFor(
      async () => (await sessionDraft.inputValue()) === failurePrompt || undefined,
      'the separate private draft while cancellation retry remains pending',
    );
    await cancelledSession.click();
    await cancelRetryBubble.waitFor();
    await activity.getByText('正在创建工作树', { exact: true }).waitFor();
    await stop.waitFor();
    assert.equal(await sessionDraft.inputValue(), '');
    assert.equal(calls.length, 2);
    await observeUserMessageFrames();
    await page.screenshot({ path: join(root, 'returned-during-worktree-retry.png') });

    lease.release();
    lease = undefined;
    await waitFor(async () => {
      const rows = (await attempts()).filter(
        ({ commandId }) => commandId === original.commandId || commandId === parallel.commandId,
      );
      return (rows.length === 2 && rows.every(({ state }) => state === 'cancelled')) || undefined;
    }, 'both attempts to finish their respective cleanup');
    assert.deepEqual(
      (await history.listMessages(parallel.sessionId)).filter(({ role }) => role === 'user'),
      [],
    );
    assert.equal((await history.getView(parallel.sessionId)).runs.length, 0);
    await page.getByText(createdLabel, { exact: true }).waitFor();
    await page.getByText(reply, { exact: true }).waitFor();
    assert.equal(await preparationOptions.count(), 0);
    const followup = page.getByRole('button', { name: '发送明确的新轮次', exact: true });
    await followup.waitFor();
    await waitFor(
      async () => (await sessionDraft.inputValue()) === '' || undefined,
      'the accepted cancellation retry draft to clear after returning to its session',
    );
    await page.locator('.session-row[aria-current="page"][aria-label="Worktree"]').waitFor();
    await cancelled.scrollIntoViewIfNeeded();
    assert.deepEqual(await historyOrder(), [cancelledLabel, queuedCancelInput.id, createdLabel]);
    assert.equal(await activity.getByRole('button').count(), 2);
    assert.equal(await page.getByText(prompt, { exact: true }).count(), 0);
    assert.equal(await cancelRetryBubble.count(), 1);
    const [cancelledAttempt, retry] = (await attempts()).filter(
      ({ sessionId }) => sessionId === original.sessionId,
    );
    assert.equal(cancelledAttempt?.state, 'cancelled');
    assert.equal(retry?.state, 'accepted');
    assert.equal(retry.sessionId, original.sessionId);
    assert.equal(retry.creationCommandId, original.creationCommandId);
    assert.equal(retry.commandId, queuedCancelRetry.commandId);
    assert.equal(retry.targetUri, queuedCancelRetry.targetUri);
    assert.equal(
      (await history.getSessionExecutionRoot({ sessionId: original.sessionId })).effectiveRootUri,
      queuedCancelRetry.targetUri,
    );
    const completed = await history.getView(original.sessionId);
    assert.equal(completed.runs.length, 1);
    const submitted = completed.messages.filter(({ role }) => role === 'user');
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0]?.id, queuedCancelInput.id);
    assert.equal(submitted[0]?.content, cancelRetryPrompt);
    assert.equal(submitted[0]?.originCommandId, retry.commandId);
    assert.equal(submitted[0]?.runId, completed.runs[0]?.id);
    const frames = await userMessageFrames();
    const canonicalFrame = frames.findIndex(([id]) => id === submitted[0]?.id);
    assert.ok(canonicalFrame >= 0);
    assert.ok(
      frames.every((ids) => ids.length <= 1),
      'retry must never show duplicate messages',
    );
    assert.ok(
      frames.slice(canonicalFrame).every(([id]) => id === submitted[0]?.id),
      'the stored user message must stay visible through the first reply',
    );
    const { events } = await history.getChanges({ after: '0', sessionIds: [original.sessionId] });
    const createdAt = events.findIndex(({ type }) => type === 'session.created');
    const submittedAt = events.findIndex(
      ({ type, objectId }) => type === 'message.updated' && objectId === submitted[0]?.id,
    );
    const bindingAt = events.findIndex(({ type }) => type === 'session.execution_root.changed');
    const runAt = events.findIndex(({ type }) => type === 'run.started');
    assert.ok(
      createdAt >= 0 && createdAt < submittedAt && submittedAt < bindingAt && bindingAt < runAt,
    );
    const worktreeCalls = calls.filter(({ cancelRetry }) => cancelRetry);
    assert.deepEqual(worktreeCalls.map(({ title }) => title).sort(), [false, true]);
    assert.ok(
      calls.every(({ cancelledInput }) => !cancelledInput),
      'withdrawn cancellation inputs must stay out of model requests',
    );
    for (const { roots } of worktreeCalls) {
      assert.ok(roots.includes(realpathSync.native(originalRetryTarget)));
    }
    await ordinarySession.click();
    await page.getByText(independentReply, { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Worktree', exact: true }).click();
    await page.getByText(reply, { exact: true }).waitFor();
    await followup.waitFor();
    assert.equal(await sessionDraft.inputValue(), '');
    await page.screenshot({ path: join(root, 'after-worktree-retry.png') });
    await selectNativeFixtureModel(page, 'fixed');
    await sessionDraft.fill('Ordinary follow-up draft');
    await waitFor(async () => ((await followup.isEnabled()) ? true : undefined), 'follow-up send');
    await sessionDraft.fill('');

    await failedSession.click();
    await failedBubble.waitFor();
    await failureResult.waitFor();
    await waitFor(
      async () => (await sessionDraft.inputValue()) === failurePrompt || undefined,
      'the editable failed-session draft',
    );
    const failureToggle = page.getByRole('button', { name: failedLabel, exact: true });
    const failedPreparation = activity.filter({ has: failureToggle });
    const retryBubble = page.locator('.message.user .user-message-body').filter({
      hasText: failureRetryPrompt,
    });
    const assertRetrySpacing = async () => {
      await failedPreparation.scrollIntoViewIfNeeded();
      const [tool, bubble] = await Promise.all([
        failedPreparation.boundingBox(),
        retryBubble.boundingBox(),
      ]);
      assert.ok(tool && bubble);
      const gap = bubble.y - (tool.y + tool.height);
      assert.ok(Math.abs(gap - 32) < 0.5, `Expected 32px after the failed worktree, got ${gap}px`);
      assert.equal(await failedPreparation.locator('.message-meta').count(), 0);
    };
    await observeUserMessageFrames();
    await sessionDraft.fill(failureRetryPrompt);
    await waitFor(
      async () => (await send.isEnabled()) || undefined,
      'same-session send becomes enabled after failure',
    );
    await send.click();
    await retryBubble.waitFor();
    const failureDetails = failedPreparation.getByRole('region', { name: 'Git 执行日志' });
    await failureDetails.waitFor();
    await assertRetrySpacing();
    await failureToggle.click();
    await failureDetails.waitFor({ state: 'hidden' });
    await assertRetrySpacing();
    await failureToggle.click();
    await failureDetails.waitFor();
    await assertRetrySpacing();
    await page.screenshot({ path: join(root, 'worktree-failure-spacing.png') });
    await activity.getByText(createdLabel, { exact: true }).waitFor();
    await waitFor(
      async () => calls.some(({ title, failureRetry }) => !title && failureRetry) || undefined,
      'the retried first run to request the held model reply',
    );
    await selectedSession.locator(`${sessionSpinner}[aria-label="会话运行中"]`).waitFor();
    assert.equal(await selectedSession.locator(sessionSpinner).count(), 1);
    await waitFor(
      async () =>
        ((await sessionDraft.isEditable()) && (await sessionDraft.inputValue()) === '') ||
        undefined,
      'the retried first run to open a fresh, editable draft',
    );
    await assertRetrySpacing();
    const failureRetryFrames = await userMessageFrames();
    await sessionDraft.fill(laterDraft);
    await ordinarySession.click();
    await page.getByText(independentReply, { exact: true }).waitFor();
    assert.equal(await sessionDraft.inputValue(), '');
    finishFailureReply.resolve();
    finishRelatedFollowup.resolve();
    await waitFor(async () => {
      const messages = await history.listMessages(failure.sessionId);
      return messages.some(({ content }) => content === failureRetryReply) || undefined;
    }, 'the retried reply to be stored while its session is in the background');
    await page.getByRole('button', { name: failedSessionTitle, exact: true }).click();
    await page.getByText(failureRetryReply, { exact: true }).waitFor();
    await selectedSession.locator(sessionSpinner).waitFor({ state: 'detached' });
    const [failureHistory, failureRetry] = (await attempts()).filter(
      ({ sessionId }) => sessionId === failure.sessionId,
    );
    assert.equal(failureHistory?.state, 'failed');
    assert.equal(failureHistory.code, 'invalid_base_ref');
    assert.equal(failureHistory.cancellationCommandId, null);
    assert.equal(failureRetry?.state, 'accepted');
    assert.notEqual(failureRetry.commandId, failure.commandId);
    assert.equal(failureRetry.creationCommandId, failure.creationCommandId);
    assert.ok(failureRetry.targetUri);
    assert.ok(failureRetry.source);
    const failedPath = resolveDefaultWorktreeTarget({
      defaultRoot: customWorktreeDirectory,
      sourceCwd: fileURLToPath(failureRetry.source.rootUri),
      sessionId: failure.sessionId,
      key: worktreeDigest([storeId, failure.commandId]),
    });
    const retryTarget = fileURLToPath(failureRetry.targetUri);
    assert.notEqual(retryTarget, failedPath);
    assert.notEqual(retryTarget, originalRetryTarget);
    assert.equal(existsSync(failedPath), false);
    const retried = await history.getView(failure.sessionId);
    const userMessages = retried.messages.filter(({ role }) => role === 'user');
    assert.equal(retried.runs.length, 1);
    assert.deepEqual(
      userMessages.map(({ originCommandId, content, runId }) => ({
        originCommandId,
        content,
        runId,
      })),
      [
        { originCommandId: failure.commandId, content: failurePrompt, runId: null },
        {
          originCommandId: failureRetry.commandId,
          content: failureRetryPrompt,
          runId: retried.runs[0]?.id,
        },
      ],
    );
    assert.equal(userMessages[0]?.id, failedInput.id);
    const retriedInput = userMessages[1];
    assert.ok(retriedInput);
    const expectedHistory = [failedInput.id, failedLabel, retriedInput.id, createdLabel];
    assert.deepEqual(await historyOrder(), expectedHistory);
    assert.ok(
      failureRetryFrames.every((ids) => ids[0] === failedInput.id && ids.length <= 2),
      'the failed bubble stays first while the new send is published',
    );
    const retryCalls = calls.filter(({ title, failureRetry }) => !title && failureRetry);
    assert.equal(retryCalls.length, 1);
    assert.ok(retryCalls[0]?.roots.includes(realpathSync.native(retryTarget)));
    assert.ok(
      calls.every(({ failureInput }) => !failureInput),
      'the failed input must stay out of model requests',
    );
    assert.equal(existsSync(cancelledTarget), false);
    assert.deepEqual(
      worktrees().sort(),
      [project, originalRetryTarget, retryTarget].map((path) => realpathSync.native(path)).sort(),
    );
    for (const target of [originalRetryTarget, retryTarget]) {
      assert.equal(dirname(target), customWorktreeDirectory);
      assert.equal(git(target, 'rev-parse', 'HEAD'), topic);
      assert.equal(readFileSync(join(target, 'test.txt'), 'utf8'), 'topic\n');
    }
    assert.equal(git(project, 'branch', '--show-current'), currentBranch);
    assert.equal(readFileSync(join(project, 'test.txt'), 'utf8'), 'local edit\n');
    await followup.waitFor();
    await waitFor(
      async () => (await sessionDraft.inputValue()) === laterDraft || undefined,
      'the later draft to be restored after returning to its session',
    );
    await assertRetrySpacing();
    await page.screenshot({ path: join(root, 'after-worktree-failure-retry.png') });
    const modelCallCount = calls.length;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText(failureRetryReply, { exact: true }).waitFor();
    await followup.waitFor();
    assert.deepEqual(await historyOrder(), expectedHistory);
    await assertRetrySpacing();
    assert.equal(await sessionDraft.inputValue(), laterDraft);
    assert.equal(calls.length, modelCallCount);
    console.log(
      'Native startup worktree passed cancellation retry before cleanup, sent draft removal after switching, and later draft preservation after switching and reload.',
    );
  } catch (error) {
    if (windows && !window)
      console.error(
        JSON.stringify({
          stage: 'startup_worktree_main_stages',
          observed: readMainStages(stageFile),
        }),
      );
    if (window) {
      const { page } = window;
      await page
        .screenshot({ path: join(root, 'failed-window.png'), timeout: 2000 })
        .catch(() => {});
      const screen = await page
        .evaluate(() => ({
          text: document.body.innerText,
          userMessages: [...document.querySelectorAll('article.message.user')].map((item) =>
            item.getAttribute('data-message-id'),
          ),
        }))
        .catch(() => undefined);
      console.error('Native startup worktree failed window', screen);
    }
    throw error;
  } finally {
    lease?.release();
    finishFailureReply.resolve();
    windowProbeAbort.abort();
    child?.kill();
    const probedWindow = window ?? (await windowProbe?.catch(() => undefined));
    await probedWindow?.browser.close().catch(() => {});
    await reader?.close();
    await desktop.catch(() => {});
    provider.stop(true);
  }
}

if (import.meta.main) {
  assert.ok(process.platform === 'darwin' || windows, 'native_worktree_fixture_host_unsupported');
  const root = process.env.KITE_NATIVE_WORKTREE_FIXTURE;
  if (root) {
    const ordinaryProject = process.env.KITE_NATIVE_WORKTREE_ORDINARY_PROJECT;
    assert.ok(ordinaryProject, 'fixture_ordinary_project_required');
    await verifyWindow(root, ordinaryProject);
  } else {
    const isolated = persistentWorktreeDirectory('native-startup-worktree-');
    const ordinaryProject = temporaryDirectory('kite-worktree-ordinary-');
    const { env } = worktreeFixtureHome(isolated);
    console.log('Native startup worktree evidence', isolated);
    try {
      const child = Bun.spawn([process.execPath, import.meta.path, ...process.argv.slice(2)], {
        env: {
          ...env,
          KITE_NATIVE_WORKTREE_FIXTURE: isolated,
          KITE_NATIVE_WORKTREE_ORDINARY_PROJECT: ordinaryProject,
        },
        stdin: 'ignore',
        stdout: 'inherit',
        stderr: 'inherit',
      });
      process.exitCode = await child.exited;
    } finally {
      removeTemporaryDirectory(ordinaryProject);
    }
  }
}

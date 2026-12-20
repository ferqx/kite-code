import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { NativeState } from '../../../../apps/desktop/src/native-bridge';
import { selectNativeFixtureModel } from '../../../../apps/desktop/test/native-model-selection.fixture';
import { nativeRootPage } from '../../../../apps/desktop/test/native-root-page.fixture';
import { nativeServicePids } from '../../../fixtures/unified-agent/native-service-process';

export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function until<T>(
  read: () => T | undefined | Promise<T | undefined>,
  timeout: number,
) {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (value !== undefined) return value;
    await pause(100);
  } while (Date.now() < deadline);
  return undefined;
}

export type NativeCodexCandidate = {
  moved: string;
  electron: string;
  serviceEntry: string;
  serviceExecutable?: string;
  digest: string;
};
type Row = Record<string, string | number | null>;
type ReceiptFrame = { source: string; title: string; time: number };
type WorkRowFrame = {
  time: number;
  rows: { id: string; title: string; status: string }[];
};
type ReceiptScope = typeof globalThis & {
  collaborationReceiptFrames?: ReceiptFrame[];
  collaborationWorkRowFrames?: WorkRowFrame[];
};
type NativePage = Awaited<ReturnType<typeof nativeRootPage>>;
type NativeApplication = Parameters<typeof nativeRootPage>[0];
type WindowOptions = {
  repository: string;
  candidate: NativeCodexCandidate;
  home: string;
  evidence: string;
  database: string;
  storeId: string;
  codexHome: string;
};

export class CodexCollaborationWindow {
  page!: NativePage;
  app?: NativeApplication;
  errors: string[] = [];
  readonly frames: { file: string; time: number; phase: string }[] = [];
  readonly receiptFrames: ReceiptFrame[] = [];
  readonly workRowFrames: WorkRowFrame[] = [];
  phase = 'launch';
  private imagePending?: Promise<unknown>;
  private frameTimer?: ReturnType<typeof setInterval>;
  private servicePid?: number;

  constructor(options: WindowOptions) {
    this.options = options;
  }

  readonly options: WindowOptions;

  query<T = Row>(sql: string, ...args: string[]): T[] {
    const db = new DatabaseSync(this.options.database, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout=1000');
      return db.prepare(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  }

  assertUnreviewedAgentMail() {
    const rows = this.query<{ tool: string; humanApprovals: number; automaticChecks: number }>(
      `SELECT mail.id AS tool,
        (SELECT count(*) FROM interaction i WHERE i.execution_id=mail.id AND i.kind='approval') AS humanApprovals,
        (SELECT count(*) FROM execution e JOIN command c ON c.id=e.origin_command_id
          WHERE e.parent_execution_id=mail.id AND c.kind='authorization.check') AS automaticChecks
        FROM execution mail WHERE mail.kind='tool' AND mail.adapter_id='task.message' ORDER BY mail.rowid`,
    );
    for (const { tool, humanApprovals, automaticChecks } of rows) {
      assert.equal(humanApprovals, 0, `ordinary mail ${tool} created an approval`);
      assert.equal(automaticChecks, 0, `ordinary mail ${tool} started an automatic review`);
    }
    return rows;
  }

  async launch() {
    const { repository, candidate, home, codexHome, evidence } = this.options;
    const require = createRequire(join(repository, 'apps/desktop/package.json'));
    const { _electron } = require('playwright') as {
      _electron: {
        launch(options: {
          executablePath: string;
          args: string[];
          cwd: string;
          env: Record<string, string>;
          timeout: number;
        }): Promise<NativeApplication>;
      };
    };
    this.app = await _electron.launch({
      executablePath: candidate.electron,
      args: [join(candidate.moved, 'app'), `--user-data-dir=${join(home, 'electron-data')}`],
      cwd: home,
      env: { HOME: home, CODEX_HOME: codexHome, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      timeout: 20_000,
    });
    this.page = await nativeRootPage(this.app, 20_000);
    this.page.setDefaultTimeout(12_000);
    this.page.on('pageerror', (error) => this.errors.push(error.name));
    await this.page.emulateMedia({ colorScheme: 'dark' });
    await this.page.evaluate(() => {
      const scope = globalThis as ReceiptScope;
      const seen = new Map<string, string>();
      const frames: ReceiptFrame[] = [];
      const workFrames: WorkRowFrame[] = [];
      let lastRows = '';
      scope.collaborationReceiptFrames = frames;
      scope.collaborationWorkRowFrames = workFrames;
      const observe = () => {
        for (const node of document.querySelectorAll('article[data-agent-result-source]')) {
          const source = node.getAttribute('data-agent-result-source');
          const title = node.getAttribute('aria-label');
          if (!source || !title || seen.get(source) === title) continue;
          seen.set(source, title);
          frames.push({ source, title, time: Date.now() });
        }
        const rows = Array.from(document.querySelectorAll('button.child-agent-creation-link'))
          .filter((node) => !node.closest('.native-child-detail') && node.getClientRects().length)
          .flatMap((node) => {
            const id = node.closest('[data-dispatch-id]')?.getAttribute('data-dispatch-id');
            return id
              ? [
                  {
                    id,
                    title: node.getAttribute('aria-label') ?? '',
                    status: node.getAttribute('aria-description') ?? '',
                  },
                ]
              : [];
          });
        const digest = JSON.stringify(rows);
        if (digest !== lastRows) workFrames.push({ time: Date.now(), rows });
        lastRows = digest;
      };
      new MutationObserver(observe).observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-label', 'aria-description', 'aria-expanded', 'data-dispatch-id'],
      });
      observe();
    });
    mkdirSync(join(evidence, 'frames'), { recursive: true, mode: 0o700 });
    this.frameTimer = setInterval(() => {
      if (this.imagePending) return;
      const phase = this.phase;
      const file = `${String(this.frames.length).padStart(5, '0')}.jpg`;
      this.imagePending = this.page
        .screenshot({ path: join(evidence, 'frames', file), quality: 65, timeout: 3_000 })
        .then(() => this.frames.push({ file, time: Date.now(), phase }))
        .catch(() => {})
        .finally(() => {
          this.imagePending = undefined;
        });
    }, 700);
  }

  async state() {
    return (await this.page.evaluate(() =>
      window.kiteNative!.request({ method: 'state', generation: 1 }),
    )) as NativeState;
  }

  async select(id: string, title: string) {
    await this.page.locator('button.session-row').filter({ hasText: title }).click();
    assert(
      await until(async () => {
        const { selection } = await this.state();
        return selection?.session.id === id &&
          !selection.viewLoading &&
          selection.storeId === this.options.storeId
          ? selection
          : undefined;
      }, 15_000),
      `ordinary workspace selection ${id}`,
    );
    if (!this.servicePid) {
      const processes = nativeServicePids(
        this.app!.process().pid!,
        this.options.candidate.serviceExecutable ?? this.options.candidate.electron,
        this.options.candidate.serviceEntry,
      );
      assert.equal(processes.length, 1);
      this.servicePid = processes[0];
    }
  }

  get input() {
    return this.page.getByRole('textbox', { name: '当前会话私有草稿', exact: true });
  }

  async selectLuna() {
    await selectNativeFixtureModel(this.page, 'gpt-6-luna');
  }

  async send(message: string, steer = false) {
    await this.input.fill(message);
    await this.page.getByRole('button', { name: /^(发送明确的新轮次|排队后续输入)$/u }).click();
    if (steer) await this.page.getByRole('button', { name: '引导发送排队消息' }).last().click();
  }

  async screenshot(name: string) {
    await this.page.screenshot({ path: join(this.options.evidence, `${name}.png`) });
  }

  async showWorkRow(dispatchId: string) {
    const work = `[data-dispatch-id="${dispatchId}"]`;
    const row = this.page.locator(
      `button.child-agent-creation-link${work}, ${work} button.child-agent-creation-link`,
    );
    const collapsed = this.page.locator(
      '.conversation-trace-turn button.agent-turn-summary[aria-expanded="false"], ' +
        '.child-agent-creation-group > button.conversation-trace-trigger[aria-expanded="false"]',
    );
    assert(
      await until(async () => {
        if (await row.first().isVisible()) return true;
        const next = collapsed.first();
        if (await next.isVisible()) await next.click();
        return undefined;
      }, 12_000),
      `original work row for ${dispatchId} is visible`,
    );
    assert.equal(await row.count(), 1, `one visible work row for ${dispatchId}`);
    await row.scrollIntoViewIfNeeded();
    return row;
  }

  async openWorkReport(dispatchId: string) {
    const [original] = this.query<{ runId: string; messageId: string }>(
      `SELECT m.run_id AS runId,m.id AS messageId FROM execution e
      JOIN message m ON m.run_id=json_extract(e.reference_json,'$.runId')
      WHERE e.id=? AND e.state='succeeded' AND m.session_id=e.child_session_id
        AND m.role='assistant' AND length(json_extract(m.source_json,'$.content'))>0
      ORDER BY m.seq DESC LIMIT 1`,
      dispatchId,
    );
    assert(original, `original completed reply for ${dispatchId}`);
    const row = await this.showWorkRow(dispatchId);
    const status = await row.getAttribute('aria-description');
    assert.equal(status, '已完成');
    const draft = await this.input.inputValue();
    await row.click();
    const pane = this.page.locator(
      '.session-tab-content[data-state="active"] .native-child-detail',
    );
    const report = pane.locator(
      `article[data-message-id="${original.messageId}"][data-final-reply="true"]`,
    );
    await report.waitFor();
    assert.equal(await report.count(), 1);
    assert(
      await until(async () => {
        const inViewport = await report.evaluate((element) => {
          const viewport = element.closest('.conversation-viewport');
          if (!viewport) return false;
          const { top, bottom } = element.getBoundingClientRect();
          const bounds = viewport.getBoundingClientRect();
          return Math.min(bottom, bounds.bottom) - Math.max(top, bounds.top) > 20;
        });
        return inViewport ? true : undefined;
      }, 5_000),
      `the work row scrolled to original reply ${original.messageId}`,
    );
    assert.equal(await this.input.inputValue(), draft, 'main draft remained in the composer');
    return { dispatchId, status, ...original };
  }

  async close() {
    if (this.frameTimer) clearInterval(this.frameTimer);
    await this.imagePending;
    const app = this.app;
    if (!app) return;
    this.app = undefined;
    const owned = app.process();
    this.receiptFrames.push(
      ...(await this.page
        .evaluate(() => (globalThis as ReceiptScope).collaborationReceiptFrames ?? [])
        .catch(() => [])),
    );
    this.workRowFrames.push(
      ...(await this.page
        .evaluate(() => (globalThis as ReceiptScope).collaborationWorkRowFrames ?? [])
        .catch(() => [])),
    );
    await app.close();
    assert.equal(owned.exitCode, 0);
    if (this.servicePid) {
      const servicePid = this.servicePid;
      assert(
        await until(() => {
          try {
            process.kill(servicePid, 0);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
            throw error;
          }
          return undefined;
        }, 8_000),
        'owned Service exited',
      );
      this.servicePid = undefined;
    }
    writeFileSync(
      join(this.options.evidence, 'frames.json'),
      JSON.stringify(this.frames, null, 2),
      { mode: 0o600 },
    );
    writeFileSync(
      join(this.options.evidence, 'receipt-frames.json'),
      JSON.stringify(this.receiptFrames, null, 2),
      { mode: 0o600 },
    );
    writeFileSync(
      join(this.options.evidence, 'work-row-frames.json'),
      JSON.stringify(this.workRowFrames, null, 2),
      { mode: 0o600 },
    );
  }
}

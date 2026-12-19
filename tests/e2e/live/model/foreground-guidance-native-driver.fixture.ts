import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CodexCollaborationWindow, until } from './collaboration-codex-native-window.fixture';

const config = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as ConstructorParameters<
  typeof CodexCollaborationWindow
>[0] & { incoming: string };
const desktop = new CodexCollaborationWindow(config);
const followUp = '当前核对完成后，给我一条通知仓库同事的短消息。';
const guidance = '现在核对到哪一步？请先回复实际进度，再把这次备货差额核对完。';
const draft = '下班前再补一份收货明细';
type Command = { id: string; kind: string; status: string; original: string | null };
type Run = { id: string; command: string; status: string; active: number };
type GuidanceSample = {
  phase: string;
  guide: number;
  queue: number;
  followUp: number;
  time: number;
};
type GuidanceFrameProbe = { phase: string; stopped: boolean; sample: GuidanceSample[] };
const command = (text: string, kind: string) =>
  desktop.query<Command>(
    `
  SELECT id,kind,status,json_extract(request_json,'$.queuedInputCommandId') AS original
  FROM command WHERE session_id='root' AND json_extract(request_json,'$.content')=? AND kind=?
`,
    text,
    kind,
  );
const runs = () =>
  desktop.query<Run>(`
  SELECT id,origin_command_id AS command,status,is_active AS active FROM run
  WHERE session_id='root' ORDER BY rowid
`);
const modelCount = () =>
  desktop.query<{ count: number }>(
    "SELECT COUNT(*) AS count FROM execution WHERE kind='model' AND dispatched=1 AND session_id='root'",
  )[0]!.count;
const mark = (phase: string) => {
  desktop.phase = phase;
  console.log('GUIDANCE_WINDOW', phase);
};

try {
  await desktop.launch();
  await desktop.select('root', '备货复核');
  await desktop.selectLuna();
  await desktop.send(
    `月底备货复核。用 read_file 分别读取项目里的 warehouse.txt 和供应商刚发来的 ${config.incoming} 这两份纯文本。按 SKU 给出订货、到货和差额。请使用只读文件工具，不要用 Shell 或更改文件。遇到应用的批准请求时等我批准。`,
  );
  mark('waiting-for-read-approval');
  const approval = await until(
    () =>
      desktop.query<{ id: string; tool: string; path: string }>(`
    SELECT i.execution_id AS id,e.adapter_id AS tool,json_extract(e.intent_json,'$.path') AS path FROM interaction i
    JOIN execution e ON e.id=i.execution_id WHERE i.session_id='root' AND i.state='pending'
      AND i.kind='approval' ORDER BY i.rowid LIMIT 1
  `)[0],
    70_000,
  );
  assert(approval, 'the real model requested foreground approval');
  assert.ok(
    ['files.read', 'files.read_path'].includes(approval.tool),
    `exact read-only target: ${approval.tool}`,
  );
  assert.equal(approval.path, config.incoming);
  const original = runs()[0]!;
  const holdCount = modelCount();
  const queued = (text: string) =>
    desktop.page.locator('[data-queued-prompt]').filter({ hasText: text });
  const message = (text: string) => desktop.page.locator('.message.user').filter({ hasText: text });
  const startFrames = (phase: string) =>
    desktop.page.evaluate(
      ({ followUp, guidance, phase }) => {
        const held: GuidanceSample[] = [];
        const session = () => document.querySelector('.conversation-viewport');
        const capture = (phase: string) =>
          held.push({
            phase,
            guide: [...(session()?.querySelectorAll('.message.user') ?? [])].filter((row) =>
              row.textContent?.includes(guidance),
            ).length,
            queue: [...document.querySelectorAll('[data-queued-prompt]')].filter((row) =>
              row.textContent?.includes(guidance),
            ).length,
            followUp: [...(session()?.querySelectorAll('.message.user') ?? [])].filter((row) =>
              row.textContent?.includes(followUp),
            ).length,
            time: Date.now(),
          });
        const probe = { phase, sample: held, stopped: false };
        Object.assign(window, { guidanceFrameProbe: probe });
        const frame = () => {
          capture(probe.phase);
          if (!probe.stopped) requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      },
      { followUp, guidance, phase },
    );
  const phase = (phase: string) =>
    desktop.page.evaluate((value) => {
      (window as unknown as { guidanceFrameProbe: GuidanceFrameProbe }).guidanceFrameProbe.phase =
        value;
    }, phase);
  const stopFrames = () =>
    desktop.page.evaluate(() => {
      const probe = (window as unknown as { guidanceFrameProbe: GuidanceFrameProbe })
        .guidanceFrameProbe;
      probe.stopped = true;
      return probe.sample;
    });
  await startFrames('queuing');
  mark('button-and-enter-queue-inputs');
  await desktop.send(followUp);
  await queued(followUp).waitFor();
  await desktop.input.fill(guidance);
  await desktop.input.press('Enter');
  await queued(guidance).waitFor();
  assert.equal(await message(followUp).count(), 0);
  assert.equal(await message(guidance).count(), 0);
  const originalGuide = command(guidance, 'input.follow_up');
  assert.equal(originalGuide.length, 1);
  await desktop.input.fill(draft);
  await desktop.screenshot('01-queue');
  mark('guide-during-approval');
  await phase('steer-waiting');
  await queued(guidance).getByRole('button', { name: '引导发送排队消息' }).click();
  await message(guidance).waitFor();
  assert.equal(await queued(guidance).count(), 0);
  assert.equal(modelCount(), holdCount);
  const guide = await until(() => command(guidance, 'input.steer')[0], 12_000);
  assert(guide);
  assert.equal(guide.original, originalGuide[0]!.id);
  assert.equal(guide.status, 'accepted');
  assert.equal(await desktop.input.inputValue(), draft);
  await desktop.screenshot('02-guidance-waiting');
  await phase('switch');
  await desktop.select('aside', '待办草稿');
  assert.equal(await message(guidance).count(), 0);
  await desktop.select('root', '备货复核');
  await message(guidance).waitFor();
  await queued(followUp).waitFor();
  assert.equal(await desktop.input.inputValue(), draft);
  assert.equal(modelCount(), holdCount);
  const beforeReload = await stopFrames();
  mark('reload-while-guidance-is-accepted');
  await desktop.page.reload({ waitUntil: 'domcontentloaded' });
  await desktop.page.locator('button.session-row').filter({ hasText: '备货复核' }).click();
  await message(guidance).waitFor();
  await queued(followUp).waitFor();
  assert.equal(await message(guidance).count(), 1);
  assert.equal(await queued(guidance).count(), 0);
  assert.equal(await desktop.input.inputValue(), draft);
  assert.equal(modelCount(), holdCount);
  assert.equal(runs().find(({ active }) => active)?.id, original.id);
  assert.equal(command(guidance, 'input.steer').length, 1);
  await desktop.screenshot('02-guidance-after-pending-reload');
  await startFrames('receiving');
  mark('approve-original-tool');
  await desktop.page.getByRole('button', { name: '允许读取', exact: true }).click();
  const settled = await until(() => {
    const snapshot = runs();
    return snapshot.length === 2 &&
      snapshot.every(({ active, status }) => !active && status === 'completed')
      ? snapshot
      : undefined;
  }, 130_000);
  assert(settled, 'the two real Runs completed');
  await message(followUp).waitFor();
  const [follow] = command(followUp, 'input.follow_up');
  assert.equal(follow?.status, 'applied');
  assert.equal(settled[1]?.command, follow.id);
  const visible = {
    guide: await message(guidance).count(),
    followUp: await message(followUp).count(),
  };
  assert.deepEqual(visible, { guide: 1, followUp: 1 });
  const durable = desktop.query<{ role: string; run: string; source: string }>(
    `
    SELECT role,run,source FROM (
      SELECT role,run_id AS run,seq,COALESCE(json_extract(source_json,'$.humanInput.publicCommandId'),
        json_extract(source_json,'$.originCommandId')) AS source FROM message WHERE session_id='root'
    ) WHERE role='user' AND source IN(?,?) ORDER BY seq
  `,
    guide.id,
    follow.id,
  );
  assert.deepEqual(
    durable.map((row) => ({ ...row })),
    [
      { role: 'user', run: original.id, source: guide.id },
      { role: 'user', run: settled[1]!.id, source: follow.id },
    ],
  );
  const samples = [...beforeReload, ...(await stopFrames())];
  const firstAppearance = samples.findIndex(({ guide }) => guide === 1);
  assert(firstAppearance > 0);
  assert(
    samples.slice(0, firstAppearance).every(({ guide, followUp }) => guide === 0 && followUp === 0),
  );
  assert(
    samples
      .slice(firstAppearance)
      .filter(({ phase }) => phase !== 'switch')
      .every(({ guide, queue }) => guide === 1 && queue === 0),
  );
  assert(samples.some(({ queue }) => queue === 1));
  await desktop.screenshot('03-completed');
  const beforeCold = modelCount();
  const outcome = {
    guideId: guide.id,
    guideRun: original.id,
    followUpId: follow.id,
    followUpRun: settled[1]!.id,
    toolId: approval.id,
    samples,
    visible,
    durable,
    requestsAfterPendingReload: holdCount,
    requestsBeforeCold: beforeCold,
  };
  const writeOutcome = (cold?: { requestsAfterCold: number; expandedOriginal: boolean }) =>
    writeFileSync(
      join(config.evidence, 'window.json'),
      JSON.stringify({ ...outcome, ...cold }, null, 2),
      { mode: 0o600 },
    );
  writeOutcome();
  mark('cold-reopen');
  await desktop.close();
  await desktop.launch();
  await desktop.select('root', '备货复核');
  await desktop.page.locator('.message.user').filter({ hasText: followUp }).waitFor();
  const coldGuide = desktop.page.locator('.message.user').filter({ hasText: guidance });
  const viewport = desktop.page.locator('.conversation-viewport');
  await viewport.evaluate((element) => {
    element.scrollTop = 0;
  });
  let expandedOriginal = false;
  if (!(await coldGuide.count())) {
    const closedTrace = desktop.page
      .locator('button.agent-turn-summary[aria-expanded="false"]')
      .first();
    await closedTrace.click();
    expandedOriginal = true;
  }
  await coldGuide.waitFor();
  assert.equal(await coldGuide.count(), 1);
  assert.equal(await desktop.input.inputValue(), draft);
  assert.equal(modelCount(), beforeCold);
  await desktop.screenshot('04-cold');
  assert.deepEqual(desktop.errors, []);
  writeOutcome({ requestsAfterCold: modelCount(), expandedOriginal });
} finally {
  if (desktop.app) await desktop.screenshot('last').catch(() => {});
  await desktop.close();
}

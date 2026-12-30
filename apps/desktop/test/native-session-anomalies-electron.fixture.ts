import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { ElectronApplication, Locator, Page } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage } from './native-root-page.fixture';
import {
  installNativeAnomalyNetwork,
  loseNativeAnomalyReceipt,
  readNativeAnomalyNetwork,
  setNativeAnomalyOffline,
} from './native-session-anomaly-network.fixture';

const [
  outdir,
  home,
  executablePath,
  control,
  evidence,
  serviceEntry,
  serviceRuntime,
  packagePath,
  mode,
] = process.argv.slice(2) as string[];
const disconnectedLabel = '连接暂不可用，当前状态待核实。';
const sendUnknownLabel = '发送结果尚未确认，稍后将自动核对原提交。';
const { _electron } = createRequire(packagePath!)('playwright') as typeof import('playwright');
const live = mode === 'live';
const scenario = live
  ? ((await (await fetch(`${control}/scenario`)).json()) as {
      kind: 'live';
      prompts: Record<string, string>;
      responseTimeoutMs: number;
      codex?: boolean;
      model?: string;
      reopenOnly?: boolean;
    })
  : undefined;
const realCodex = scenario?.codex === true;
const fullCrashCoverage = !live || realCodex;
const reopenOnly = scenario?.reopenOnly === true;
const disconnectSession = fullCrashCoverage ? '工具中断验证' : '断线验证';
if (live) {
  assert.equal(scenario?.kind, 'live');
  assert.ok(Number.isSafeInteger(scenario.responseTimeoutMs) && scenario.responseTimeoutMs > 0);
  for (const marker of [
    'ANOMALY_DISCONNECT',
    'ANOMALY_DISCONNECT_CONTINUE',
    'ANOMALY_RECEIPT',
    'ANOMALY_RECEIPT_CONTINUE',
    'ANOMALY_CRASH',
    'ANOMALY_CRASH_CONTINUE',
  ])
    assert.equal(scenario.prompts[marker]?.split(/\r?\n/)[0], marker);
}
type CommandRow = {
  id: string;
  session_id: string;
  kind: string;
  status: string;
  request_json: string;
  request_digest: string;
};
type RunRow = {
  id: string;
  session_id: string;
  origin_command_id: string;
  status: string;
  is_active: number;
};
type ExecutionRow = {
  id: string;
  run_id: string;
  kind: string;
  state: string;
  adapter_id: string;
  dispatched?: number;
};
type MessageRow = { id: string; run_id: string; role: string; source_json: string };
type Facts = {
  commands: CommandRow[];
  runs: RunRow[];
  executions: ExecutionRow[];
  messages: MessageRow[];
  provider: {
    calls: {
      marker: string;
      phase: string;
      ordinal: number;
      runId?: string;
      executionId?: string;
      upstreamStatus?: number;
      receivedBytes?: number;
      forwardedBytes?: number;
      cancelled?: boolean;
      cancelRequested?: boolean;
    }[];
    counts: Record<string, number>;
  };
  journal: { caller: { command_id: string; state: string }[] };
  effects: Record<string, string>;
  failures: string[];
};
type Probe = {
  active: boolean;
  allowDisconnected: boolean;
  allowSendUnknown: boolean;
  allowedTurnFailure: string | null;
  sendUnknownNotices: number;
  scans: number;
  hits: unknown[];
  frames: unknown[];
  scan: () => void;
};
declare global {
  interface Window {
    __sessionAnomalyProbe?: Probe;
  }
}
let application: ElectronApplication | undefined;
let stage = 'launch';
let boot = 0;
let screenFrames = 0;
const screenTimeline: { boot: number; index: number; at: number; timestamp?: number }[] = [];
const rendererErrors: string[] = [];
const snapshots: unknown[] = [];
type OwnedProcessIdentity = {
  kind: 'main' | 'service';
  boot: number;
  pid: number;
  birth: string;
  executable: string;
  events: { event: string; at: number }[];
};
const processEvidence: OwnedProcessIdentity[] = [];
const mainIdentities = new Map<number, OwnedProcessIdentity>();
const completedBaselines = new Map<
  string,
  {
    command: CommandRow;
    runId: string;
    executionIds: string[];
    providerCalls: Facts['provider']['calls'];
  }
>();
const ownedServices = new Map<
  number,
  { pid: number; birth: string; identity: OwnedProcessIdentity }
>();
function writeProcessEvidence() {
  writeFileSync(
    join(evidence!, 'owned-processes.json'),
    JSON.stringify({ processes: processEvidence }, null, 2),
    { mode: 0o600 },
  );
}
function observeOwnedProcess(kind: 'main' | 'service', pid: number, event: string) {
  const birth = String(execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='])).trim();
  const executable = String(execFileSync('/bin/ps', ['-p', String(pid), '-o', 'comm='])).trim();
  const after = String(execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='])).trim();
  assert.ok(birth && executable && birth === after, 'owned process identity remains exact');
  let identity = processEvidence.find(
    (entry) =>
      entry.kind === kind &&
      entry.boot === boot &&
      entry.pid === pid &&
      entry.birth === birth &&
      entry.executable === executable,
  );
  if (!identity) {
    identity = { kind, boot, pid, birth, executable, events: [] };
    processEvidence.push(identity);
  }
  identity.events.push({ event, at: Date.now() });
  writeProcessEvidence();
  return identity;
}
function noteOwnedProcess(identity: OwnedProcessIdentity | undefined, event: string) {
  if (!identity) return;
  identity.events.push({ event, at: Date.now() });
  writeProcessEvidence();
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let factReadRetries = 0;
const readFacts = async (stopped = false): Promise<Facts> => {
  const url = `${control}/facts${stopped ? '?cold=1' : ''}`;
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await fetch(url);
    if (response.status === 503) {
      factReadRetries++;
      await wait(50);
      continue;
    }
    if (!response.ok) assert.fail(`facts HTTP ${response.status}: ${await response.text()}`);
    return (await response.json()) as Facts;
  }
  throw Error('facts remained locked after bounded read-only retries');
};
const markerText = (text: string) => text.replaceAll('\\_', '_');
const promptFor = (marker: string) => (live ? scenario!.prompts[marker]! : marker);
const contentMarker = (text: string) =>
  live ? markerText(text).split(/\r?\n/)[0]!.trim() : markerText(text);
const visibleInputMarker = (text: string) => {
  const marker = markerText(text)
    .trim()
    .match(/^ANOMALY_[A-Z_]+(?=\s|$)/)?.[0];
  return marker && Object.hasOwn(scenario?.prompts ?? {}, marker) ? marker : undefined;
};
async function until(
  check: () => Promise<boolean>,
  label: string,
  timeout = scenario?.responseTimeoutMs ?? 30000,
) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    assert.ok(Date.now() < end, `session_anomaly_deadline:${stage}:${label}`);
    await wait(40);
  }
}
async function launch() {
  application = await _electron.launch({
    executablePath,
    args: [outdir!, `--user-data-dir=${join(home!, 'electron-data')}`],
    cwd: outdir,
    env: {
      HOME: home!,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      ...(realCodex && process.env.CODEX_HOME ? { CODEX_HOME: process.env.CODEX_HOME } : {}),
      ...(!live ? loopbackModelEnvironment(new URL(control!)) : {}),
    },
    timeout: 20000,
  });
  boot++;
  const mainIdentity = observeOwnedProcess('main', application.process().pid!, 'launch_observed');
  mainIdentities.set(mainIdentity.pid, mainIdentity);
  const page = await nativeRootPage(application, 20000);
  page.setDefaultTimeout(scenario?.responseTimeoutMs ?? 20000);
  page.on('pageerror', (error) => {
    rendererErrors.push(error.message);
    console.error('renderer error', error.message);
  });
  const frameDirectory = join(evidence!, `boot-${boot}-frames`);
  mkdirSync(frameDirectory, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  let lastFrame = 0;
  let frameIndex = 0;
  cdp.on('Page.screencastFrame', (frame) => {
    void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
    if (Date.now() - lastFrame < 100 || frameIndex >= (live ? 6000 : 1000)) return;
    lastFrame = Date.now();
    frameIndex++;
    screenFrames++;
    screenTimeline.push({
      boot,
      index: frameIndex,
      at: Date.now(),
      timestamp: frame.metadata.timestamp,
    });
    writeFileSync(join(evidence!, 'screen-timeline.json'), JSON.stringify(screenTimeline));
    writeFileSync(
      join(frameDirectory, `${String(frameIndex).padStart(4, '0')}.jpg`),
      Buffer.from(frame.data, 'base64'),
    );
  });
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 65,
    maxWidth: 1100,
    maxHeight: 780,
    everyNthFrame: 1,
  });
  await installNativeAnomalyNetwork(application);
  await page.evaluate(
    ({ live, markers, disconnectedLabel, sendUnknownLabel }) => {
      const probe: Probe = {
        active: false,
        allowDisconnected: false,
        allowSendUnknown: false,
        allowedTurnFailure: null,
        sendUnknownNotices: 0,
        scans: 0,
        hits: [],
        frames: [],
        scan: () => {},
      };
      const sendUnknownNotices = new Set<Element>();
      const hit = (entry: unknown) => {
        if (probe.hits.length < 100) probe.hits.push(entry);
      };
      let previousSequence = '';
      let lastSample = 0;
      const allowed = '.message.user,.message.assistant';
      const forbidden =
        /执行状态待核实|上次确认状态|状态待核对|历史尚未完整校准|历史已完整读取至固定高水位|历史暂不可用|操作未完成|操作提交结果未知|提交结果未知|权限事实暂不可核实|队列操作结果尚未确认|上次状态.*待核实|等待重连刷新|原执行者已释放|无法核实原执行者|重新加载会话|重新读取队列|核对并取回原文|核对原队列操作|查询原首次提交|查询原输入|查询原权限申请|会话工具/;
      const inspect = (node: Node, context?: Node) => {
        if (!probe.active || probe.hits.length >= 100) return;
        const element = node instanceof Element ? node : node.parentElement;
        if (element?.closest(allowed)) return;
        if (context instanceof Element && context.closest(allowed)) return;
        const text = node.textContent?.trim() ?? '';
        if (text && forbidden.test(text))
          hit({ time: performance.now(), text: text.slice(0, 500) });
      };
      probe.scan = () => {
        if (!probe.active) return;
        probe.scans++;
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) inspect(walker.currentNode);
        for (const dialog of document.querySelectorAll('[role="alertdialog"]'))
          hit({ time: performance.now(), unexpectedDialog: dialog.textContent });
        let disconnected = 0;
        for (const notice of document.querySelectorAll('[role="alert"],[role="status"]')) {
          const expectedTurnFailure =
            notice.matches('.agent-turn .turn-failure') &&
            notice.getAttribute('aria-label') === probe.allowedTurnFailure;
          const terminalStatus =
            notice.matches('.agent-turn .conversation-turn-terminal') &&
            /^(本轮执行已中断|本轮异常结束|你已停止)$/.test(notice.textContent?.trim() ?? '');
          const preparingReply =
            notice.matches('.agent-turn .conversation-turn-notice') &&
            notice.textContent?.trim() === '正在准备回复…';
          if (
            probe.allowDisconnected &&
            notice.matches('.session-header [role="status"]') &&
            notice.textContent?.trim() === disconnectedLabel &&
            notice.getBoundingClientRect().height > 0 &&
            ++disconnected === 1
          )
            continue;
          if (
            probe.allowSendUnknown &&
            notice.matches('.native-toast-card') &&
            notice.textContent?.trim() === sendUnknownLabel &&
            notice.getBoundingClientRect().height > 0
          ) {
            sendUnknownNotices.add(notice);
            probe.sendUnknownNotices = sendUnknownNotices.size;
            if (probe.sendUnknownNotices === 1) continue;
          }
          if (
            !expectedTurnFailure &&
            !terminalStatus &&
            !preparingReply &&
            !notice.closest(
              `${allowed},.tool-activity,[data-tool-call-id],.response-status,.agent-turn-summary,.agent-turn-status-label`,
            ) &&
            notice.textContent?.trim() &&
            notice.getBoundingClientRect().height > 0
          )
            hit({ time: performance.now(), unexpectedNotice: notice.textContent });
        }
        const sequence = [
          ...document.querySelectorAll('.message.user,.agent-turn,.message.assistant'),
        ]
          .filter(
            (element) =>
              !(element.matches('.message.assistant') && element.closest('.agent-turn')) &&
              element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }) &&
              element.getBoundingClientRect().height > 0,
          )
          .map((element) => {
            const user = element.matches('.message.user');
            const body = user ? (element.querySelector('.typeset') ?? element) : element;
            const text = (
              live && body instanceof HTMLElement
                ? body.innerText || (user ? (body.textContent ?? '') : '')
                : (body.textContent ?? '')
            ).trim();
            return {
              role: user ? 'user' : 'agent',
              kind: user ? 'user' : element.matches('.agent-turn') ? 'turn' : 'assistant',
              marker: user
                ? markers.find(
                    (marker) =>
                      text
                        .replaceAll('\\_', '_')
                        .trim()
                        .match(/^ANOMALY_[A-Z_]+(?=\s|$)/)?.[0] === marker,
                  )
                : undefined,
              text: text.slice(0, 250),
              textLength: text.length,
              top: element.getBoundingClientRect().top,
            };
          });
        const signature = JSON.stringify(
          sequence.map(({ role, kind, marker, text }) =>
            live ? { role, kind, marker } : { role, text },
          ),
        );
        // Geometry is checked on every scan, including painted streaming/reflow frames.
        if (live)
          for (let index = 1; index < sequence.length; index++)
            if (sequence[index]!.top < sequence[index - 1]!.top - 1)
              hit({ time: performance.now(), sequence, visualOrderDiffersFromDOM: true });
        if (signature !== previousSequence || (live && performance.now() - lastSample >= 1000)) {
          previousSequence = signature;
          lastSample = performance.now();
          const frame = { time: performance.now(), at: Date.now(), sequence };
          if (probe.frames.length < 2000) probe.frames.push(frame);
          else if (probe.hits.length < 100) hit({ sequenceRecordingOverflow: true });
          if (live) {
            // This driver issues one explicit new root Round at a time, with no steer.
            // Count the owning Turn, not each streamed assistant segment inside it.
            const inputSlots = sequence.flatMap((entry, index) =>
              entry.kind === 'user' ? [{ marker: entry.marker, index }] : [],
            );
            let turn = 0;
            for (let index = 0; index < sequence.length; index++) {
              const entry = sequence[index]!;
              if (entry.kind === 'turn') {
                const owner = inputSlots[turn++];
                if (!owner?.marker || owner.index >= index)
                  hit({ ...frame, responseBeforeOriginalInput: true });
              } else if (
                entry.kind === 'assistant' &&
                !inputSlots.some((slot) => slot.marker && slot.index < index)
              )
                hit({ ...frame, responseBeforeOriginalInput: true });
            }
          } else {
            let inputs = 0;
            let responses = 0;
            for (const entry of sequence) {
              if (entry.role === 'user') inputs++;
              else responses++;
              if (responses > inputs) {
                hit({ ...frame, responseBeforeOriginalInput: true });
                break;
              }
            }
          }
          const inputsByMarker = new Set<string>();
          for (let index = 0; index < sequence.length; index++) {
            const entry = sequence[index]!;
            if (entry.role === 'user') {
              const identity = live ? entry.marker : entry.text;
              if (live && !identity) hit({ ...frame, originalInputSlotUnidentified: entry.text });
              if (identity && inputsByMarker.has(identity))
                hit({ ...frame, duplicateInput: entry.text });
              if (identity) inputsByMarker.add(identity);
            } else if (!live) {
              for (const match of entry.text.matchAll(/DONE (ANOMALY_[A-Z_]+)/g))
                if (!inputsByMarker.has(match[1]!))
                  hit({ ...frame, replyBeforeMatchingInput: match[1] });
            }
            if (index && entry.top < sequence[index - 1]!.top - 1)
              hit({ ...frame, visualOrderDiffersFromDOM: true });
          }
        }
      };
      new MutationObserver((records) => {
        probe.scan();
        for (const record of records)
          for (const node of record.addedNodes) {
            if (node.nodeType === Node.TEXT_NODE) inspect(node, record.target);
            else if (node instanceof Element) {
              const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
              while (walker.nextNode()) inspect(walker.currentNode, record.target);
            }
          }
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
      if (live) {
        const paint = () => {
          probe.scan();
          requestAnimationFrame(paint);
        };
        requestAnimationFrame(paint);
      }
      window.__sessionAnomalyProbe = probe;
    },
    {
      live,
      disconnectedLabel,
      sendUnknownLabel,
      markers: Object.keys(scenario?.prompts ?? {}).sort((a, b) => b.length - a.length),
    },
  );
  return page;
}
async function probe(page: Page) {
  const result = await page.evaluate(() => {
    const state = window.__sessionAnomalyProbe!;
    state.scan();
    return { scans: state.scans, hits: state.hits, frames: state.frames };
  });
  writeFileSync(join(evidence!, `boot-${boot}-probe.json`), JSON.stringify(result, null, 2));
  assert.deepEqual(result.hits, [], `causal message order and no extra anomaly UI during ${stage}`);
  return result;
}
async function select(page: Page, title: string) {
  await page.getByRole('button', { name: title, exact: true }).click();
  await page.locator('.session-header .breadcrumb strong').filter({ hasText: title }).waitFor();
  await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).waitFor();
  const mode = page.locator('[data-permission-trigger]');
  await until(async () => (await mode.getAttribute('aria-busy')) !== 'true', 'mode readable');
  await mode.getByText('完全访问', { exact: true }).waitFor();
  assert.ok((await mode.innerText()).includes('完全访问'), 'actual persisted Full mode');
  assert.equal(await page.getByRole('button', { name: '会话工具', exact: true }).count(), 0);
  await page.evaluate(() => {
    window.__sessionAnomalyProbe!.active = true;
    window.__sessionAnomalyProbe!.scan();
  });
  await probe(page);
}
async function send(page: Page, marker: string) {
  await page
    .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
    .fill(promptFor(marker));
  await selectNativeFixtureModel(
    page,
    scenario?.model ?? 'local',
    realCodex ? 'live-native' : undefined,
  );
  await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
}
function original(facts: Facts, marker: string) {
  const commands = facts.commands.filter(
    (row) => contentMarker(JSON.parse(row.request_json).content ?? '') === marker,
  );
  assert.equal(commands.length, 1, `${marker} has one original Command`);
  const command = commands[0]!;
  const runs = facts.runs.filter((row) => row.origin_command_id === command.id);
  assert.equal(runs.length, 1, `${marker} has one original Run`);
  return { command, run: runs[0]! };
}
function realHeld(facts: Facts, marker: string, afterText = false) {
  const calls = facts.provider.calls.filter((call) => call.marker === marker);
  const held = calls.find(
    (call) =>
      call.phase === 'held' &&
      call.upstreamStatus === 200 &&
      (call.receivedBytes ?? 0) > 0 &&
      (afterText ? (call.forwardedBytes ?? 0) > 0 : call.forwardedBytes === 0),
  );
  if (!held) return false;
  const { run } = original(facts, marker);
  return (
    run.is_active === 1 &&
    held.runId === run.id &&
    (!afterText ||
      facts.messages.some(
        (message) =>
          message.id === `partial_${held.executionId}` &&
          Boolean(JSON.parse(message.source_json).content),
      )) &&
    facts.executions.some(
      (execution) =>
        execution.id === held.executionId &&
        execution.run_id === run.id &&
        execution.kind === 'model' &&
        execution.dispatched === 1 &&
        ['dispatching', 'running'].includes(execution.state),
    )
  );
}
function assertCompleted(facts: Facts, marker: string) {
  assert.deepEqual(facts.failures, []);
  const { command, run } = original(facts, marker);
  assert.equal(command.status, 'applied');
  assert.equal(run.status, 'completed');
  assert.equal(run.is_active, 0);
  const executions = facts.executions.filter((row) => row.run_id === run.id);
  if (live) assert.ok(executions.some((row) => row.kind === 'model'));
  else
    assert.equal(
      executions.filter((row) => row.kind === 'model').length,
      ['ANOMALY_CRASH', 'ANOMALY_PARENT_CRASH'].includes(marker) ? 3 : 2,
    );
  const tools = executions.filter((row) => row.kind === 'tool');
  assert.equal(tools.length, 1, `${marker} tool execution is not duplicated`);
  assert.equal(tools[0]!.adapter_id, 'files.write');
  assert.equal(tools[0]!.state, 'succeeded');
  if (live) {
    const physical = facts.provider.calls.filter((call) => call.marker === marker);
    assert.ok(physical.length > 0, `${marker} made real upstream requests`);
    assert.equal(facts.provider.counts[marker], physical.length);
    for (const call of physical) {
      assert.equal(call.runId, run.id, 'physical request retains its exact original Run');
      assert.ok(
        executions.some(
          (execution) =>
            execution.id === call.executionId &&
            execution.kind === 'model' &&
            execution.dispatched === 1,
        ),
        'physical request belongs to a dispatched Model Execution',
      );
    }
    assert.equal(
      new Set(physical.map((call) => call.executionId)).size,
      physical.length,
      'each dispatched Model Execution creates one physical upstream request',
    );
    const baseline = {
      command,
      runId: run.id,
      executionIds: executions.map((execution) => execution.id).sort(),
      providerCalls: physical,
    };
    const previous = completedBaselines.get(marker);
    if (previous)
      assert.deepEqual(
        baseline,
        previous,
        'continuation and cold reading never replay completed work',
      );
    else completedBaselines.set(marker, baseline);
  } else
    assert.equal(
      facts.provider.counts[marker],
      ['ANOMALY_CRASH', 'ANOMALY_PARENT_CRASH'].includes(marker) ? 3 : 2,
      `${marker} Provider has exactly the expected attempts`,
    );
  assert.equal(facts.effects[`${marker}.txt`], marker);
  const user = facts.messages.filter(
    (row) =>
      row.run_id === run.id &&
      row.role === 'user' &&
      contentMarker(JSON.parse(row.source_json).content ?? '') === marker,
  );
  assert.equal(user.length, 1, `${marker} has one persisted user message`);
  if (live)
    assert.ok(
      JSON.parse(user[0]!.source_json).sourceIds?.includes(command.id),
      'persisted original input retains the original Command source identity',
    );
  return {
    commandId: command.id,
    runId: run.id,
    executionIds: executions.map((row) => row.id).sort(),
  };
}
async function completed(page: Page, marker: string, expectedPosts = 1) {
  await until(async () => {
    const facts = await readFacts();
    const command = facts.commands.find(
      (row) => contentMarker(JSON.parse(row.request_json).content ?? '') === marker,
    );
    return (
      !!command &&
      facts.runs.some((run) => run.origin_command_id === command.id && run.status === 'completed')
    );
  }, `${marker} durable completion`);
  if (live)
    await until(async () => {
      const facts = await readFacts();
      const { run } = original(facts, marker);
      const replies = facts.messages.filter((message) => {
        if (message.run_id !== run.id || message.role !== 'assistant') return false;
        return !!String(JSON.parse(message.source_json).content ?? '').trim();
      });
      return (
        replies.length > 0 &&
        (await page.evaluate((marker) => {
          const sequence = [...document.querySelectorAll('.message.user,.agent-turn')];
          const slots = sequence.filter(
            (element) =>
              element.matches('.message.user') &&
              (element as HTMLElement).innerText
                .replaceAll('\\_', '_')
                .trim()
                .match(/^ANOMALY_[A-Z_]+(?=\s|$)/)?.[0] === marker,
          );
          if (slots.length !== 1 || !slots[0]!.querySelector('.typeset')) return false;
          // .typeset is the real persisted Message reader; the original local
          // input slot uses plain text until verified history owns it.
          const index = sequence.indexOf(slots[0]!);
          for (const element of sequence.slice(index + 1)) {
            if (element.matches('.message.user')) return false;
            if (
              element.matches('.agent-turn') &&
              [...element.querySelectorAll<HTMLElement>('.message.assistant')].some((reply) =>
                reply.innerText.trim(),
              )
            )
              return true;
          }
          return false;
        }, marker))
      );
    }, `${marker} real assistant body and original input slot visible`);
  else await page.getByText(`DONE ${marker}`, { exact: true }).waitFor();
  await until(
    async () => (await page.locator('.agent-turn-running').count()) === 0,
    'no active turn',
  );
  const facts = await readFacts();
  const identity = assertCompleted(facts, marker);
  const network = await readNativeAnomalyNetwork(application!);
  assert.equal(
    network.requests.filter((row) => row.method === 'POST' && row.commandId === identity.commandId)
      .length,
    expectedPosts,
  );
  await probe(page);
  const users = await page.locator('.message.user .typeset').allInnerTexts();
  assert.equal(
    users.filter(
      (text) => (live ? visibleInputMarker(text) : contentMarker(text.trim())) === marker,
    ).length,
    1,
    `${marker} has one visible user bubble after durable history takes over`,
  );
  return { facts, identity, network };
}
async function capture(page: Page, name: string) {
  if (live) console.log('native-session-anomaly-checkpoint', stage, name);
  const value = {
    stage,
    boot,
    facts: await readFacts(),
    network: await readNativeAnomalyNetwork(application!),
    probe: await probe(page),
  };
  snapshots.push(value);
  await page.screenshot({ path: join(evidence!, `${name}.png`) });
  writeFileSync(join(evidence!, 'snapshots.json'), JSON.stringify(snapshots, null, 2));
  if (live) {
    const response = await fetch(`${control}/checkpoint?name=${encodeURIComponent(name)}`);
    assert.ok(response.ok, `live checkpoint ${name} acknowledged`);
  }
}
function ownedService(app: ElectronApplication) {
  const rows = nativeServicePids(app.process().pid!, serviceRuntime!, serviceEntry!);
  assert.equal(rows.length, 1, 'one exact owned paired Service executable and entrypoint');
  const pid = rows[0]!;
  const identity = observeOwnedProcess('service', pid, 'owned_service_observed');
  ownedServices.set(app.process().pid!, {
    pid,
    birth: identity.birth,
    identity,
  });
  return pid;
}
async function forceOwnedCleanup() {
  const app = application;
  if (!app) return;
  const main = app.process();
  let service = ownedServices.get(main.pid!);
  if (!service) {
    try {
      ownedService(app);
      service = ownedServices.get(main.pid!);
    } catch {}
  }
  if (service) {
    try {
      const birth = String(
        execFileSync('/bin/ps', ['-p', String(service.pid), '-o', 'lstart=']),
      ).trim();
      const executable = String(
        execFileSync('/bin/ps', ['-p', String(service.pid), '-o', 'comm=']),
      ).trim();
      if (birth === service.birth && executable === serviceRuntime) {
        process.kill(service.pid, 'SIGKILL');
        noteOwnedProcess(service.identity, 'sigkill_sent');
      }
    } catch {}
  }
  if (main.exitCode === null && main.signalCode === null) {
    const exited = new Promise<void>((resolve) => main.once('exit', () => resolve()));
    main.kill('SIGKILL');
    noteOwnedProcess(mainIdentities.get(main.pid!), 'sigkill_sent');
    await Promise.race([exited, wait(5000)]);
    if (main.exitCode !== null || main.signalCode !== null)
      noteOwnedProcess(mainIdentities.get(main.pid!), 'exit_observed');
  }
  application = undefined;
}
process.once('SIGTERM', () => {
  void forceOwnedCleanup().finally(() => process.exit(143));
});
async function close() {
  if (!application) return;
  const app = application;
  const service = ownedService(app);
  const child = app.process();
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  await app.evaluate(({ app }) => app.quit());
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      exited,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('anomaly_normal_quit_deadline')), 25000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  assert.equal(child.exitCode, 0);
  noteOwnedProcess(mainIdentities.get(child.pid!), 'normal_exit_observed');
  application = undefined;
  assert.throws(() => process.kill(service, 0), { code: 'ESRCH' }, 'owned Service really exited');
  noteOwnedProcess(ownedServices.get(child.pid!)?.identity, 'normal_exit_observed');
}
function businessIdentity(facts: Facts) {
  return {
    commands: facts.commands.filter(
      (row) =>
        typeof JSON.parse(row.request_json).content === 'string' &&
        contentMarker(JSON.parse(row.request_json).content).startsWith('ANOMALY_'),
    ),
    runs: facts.runs,
    executions: facts.executions,
    messages: facts.messages,
    provider: live
      ? {
          counts: facts.provider.counts,
          calls: facts.provider.calls.map(({ marker, ordinal, runId, executionId }) => ({
            marker,
            ordinal,
            runId,
            executionId,
          })),
        }
      : facts.provider,
    effects: facts.effects,
  };
}
async function startInterruptedTool(page: Page) {
  await select(page, '工具中断验证');
  await send(page, 'ANOMALY_TOOL_CRASH');
  await until(async () => {
    const facts = await readFacts();
    const command = facts.commands.find(
      (row) => contentMarker(JSON.parse(row.request_json).content ?? '') === 'ANOMALY_TOOL_CRASH',
    );
    const run = facts.runs.find((row) => row.origin_command_id === command?.id);
    return (
      !!run?.is_active &&
      facts.effects['ANOMALY_TOOL_CRASH.txt'] === 'ANOMALY_TOOL_CRASH\n' &&
      facts.executions.some(
        (row) =>
          row.run_id === run.id &&
          row.adapter_id === 'shell.execute' &&
          ['dispatching', 'running'].includes(row.state),
      )
    );
  }, 'real Shell side effect before its final receipt');
}

async function killPairedWindow() {
  const app = application!;
  const service = ownedService(app);
  const main = app.process();
  const exited = new Promise<void>((resolve) => main.once('exit', () => resolve()));
  process.kill(service, 'SIGKILL');
  noteOwnedProcess(ownedServices.get(main.pid!)?.identity, 'sigkill_sent');
  main.kill('SIGKILL');
  noteOwnedProcess(mainIdentities.get(main.pid!), 'sigkill_sent');
  await exited;
  assert.equal(main.signalCode, 'SIGKILL');
  noteOwnedProcess(mainIdentities.get(main.pid!), 'exit_observed');
  application = undefined;
  await until(async () => {
    try {
      process.kill(service, 0);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
      throw error;
    }
  }, 'killed paired Service exited');
  noteOwnedProcess(ownedServices.get(main.pid!)?.identity, 'exit_observed');
  return { mainPid: main.pid, servicePid: service };
}

async function openSavedProcess(turn: Locator) {
  // Interrupted turns have a static summary and keep their process visible.
  const summary = turn.locator('.agent-turn-summary');
  await summary.waitFor();
  if ((await summary.getAttribute('aria-expanded')) === 'false') await summary.click();
  await turn.locator('.conversation-trace').first().waitFor();
  for (const trigger of await turn
    .locator('.conversation-trace-trigger[aria-expanded="false"]')
    .all())
    await trigger.click();
}

async function verifyInterruptedReceipt(page: Page) {
  const turn = page.locator('.agent-turn[data-turn-status="aborted"]');
  await openSavedProcess(turn);
  const shell = turn.locator('.shell-activity');
  await shell.waitFor();
  const summary = shell.locator('button[aria-expanded="false"]').first();
  if (await summary.count()) await summary.click();
  await shell.getByText('结果未知', { exact: true }).waitFor({ state: 'visible' });
  assert.equal(await turn.locator('.turn-failure').count(), 0);
}

async function verifyReloadedTerminal(page: Page, status: 'failed' | 'aborted') {
  const turn = page.locator(`.agent-turn[data-turn-status="${status}"]`);
  await turn.waitFor({ state: 'attached' });
  if (status === 'aborted') {
    const elapsed = turn.locator('.agent-turn-summary-static');
    await elapsed.waitFor();
    assert.match(await elapsed.innerText(), /^用时 \d/);
  } else {
    // The authentication failure produced no output, so it owns no duration.
    assert.equal(await turn.locator('.agent-turn-summary').count(), 0);
    assert.equal(await turn.locator('.message.assistant').count(), 0);
  }
  assert.equal(await turn.locator('.turn-failure').count(), 0);
}

async function reopenInterruptedTool(page: Page) {
  // Recovery has settled the previous owner's operation before this reading starts.
  await until(
    async () => original(await readFacts(), 'ANOMALY_TOOL_CRASH').run.status === 'interrupted',
    'original Shell interruption settled before selection',
  );
  await select(page, '工具中断验证');
  const toolCrash = original(await readFacts(), 'ANOMALY_TOOL_CRASH');
  assert.equal(toolCrash.run.status, 'interrupted');
  const preserved = (await readFacts()).executions.filter((row) => row.run_id === toolCrash.run.id);
  const unknown = preserved.filter(
    (row) => row.adapter_id === 'shell.execute' && row.state === 'outcome_unknown',
  );
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0]!.dispatched, 1);
  await verifyReloadedTerminal(page, 'aborted');
  const selection = await page.evaluate(async () => {
    const state = (await window.kiteNative!.request({
      method: 'state',
      generation: 1,
    })) as NativeState;
    return state.selection;
  });
  assert.equal(selection?.session.id, toolCrash.run.session_id);
  const shell = selection?.executions.find((row) => row.id === unknown[0]!.id);
  assert.equal(shell?.runId, toolCrash.run.id);
  assert.equal(shell?.status, 'outcome_unknown');
  assert.equal(shell?.authorization?.dispatched, true);
  await capture(page, '11-tool-outcome-unknown');
  stage = 'tool_cold_reopen';
  await close();
  const beforeReopen = await readFacts(true);
  page = await launch();
  await select(page, '工具中断验证');
  const history = await completed(page, 'ANOMALY_DISCONNECT_CONTINUE', 0);
  assert.equal(
    original(history.facts, 'ANOMALY_DISCONNECT_CONTINUE').run.session_id,
    toolCrash.run.session_id,
  );
  const savedTurn = page.locator('.agent-turn[data-turn-status="completed"]').last();
  await openSavedProcess(savedTurn);
  const savedTool = savedTurn.locator('.tool-activity').first();
  await savedTool.waitFor();
  const toolSummary = savedTool.locator('button[aria-expanded="false"]').first();
  if (await toolSummary.count()) await toolSummary.click();
  await savedTool.getByText('ANOMALY_DISCONNECT_CONTINUE.txt', { exact: false }).first().waitFor();
  await verifyReloadedTerminal(page, 'aborted');
  assert.deepEqual(businessIdentity(await readFacts()), businessIdentity(beforeReopen));
  await capture(page, '11-cold-reopen-preserves-history');
  await send(page, 'ANOMALY_TOOL_CRASH_CONTINUE');
  const after = await completed(page, 'ANOMALY_TOOL_CRASH_CONTINUE');
  assert.equal(
    original(after.facts, 'ANOMALY_TOOL_CRASH_CONTINUE').run.session_id,
    toolCrash.run.session_id,
  );
  assert.equal(after.facts.effects['ANOMALY_TOOL_CRASH.txt'], 'ANOMALY_TOOL_CRASH\n');
  assert.equal(after.facts.provider.counts.ANOMALY_TOOL_CRASH, 1);
  assert.deepEqual(
    after.facts.executions.filter((row) => row.run_id === toolCrash.run.id),
    preserved,
  );
  await page.locator('.agent-turn-final').last().scrollIntoViewIfNeeded();
  await capture(page, '12-tool-new-message-completed');
  return page;
}

async function verifyColdToolReceipt(page: Page) {
  await select(page, '工具中断验证');
  await completed(page, 'ANOMALY_TOOL_CRASH_CONTINUE', 0);
  await verifyInterruptedReceipt(page);
  await capture(page, '13-tool-unknown-receipt-preserved');
}

async function verifyReopenOnly() {
  stage = 'save_history';
  let page = await launch();
  await select(page, '工具中断验证');
  await send(page, 'ANOMALY_DISCONNECT_CONTINUE');
  await completed(page, 'ANOMALY_DISCONNECT_CONTINUE');
  await capture(page, '04-history-saved');
  stage = 'paired_SIGKILL';
  await startInterruptedTool(page);
  await capture(page, '08-before-SIGKILL');
  await killPairedWindow();
  stage = 'read_recovered_interruption';
  page = await reopenInterruptedTool(await launch());
  stage = 'read_saved_unknown_receipt';
  const before = await readFacts();
  await close();
  page = await launch();
  await verifyColdToolReceipt(page);
  assert.deepEqual(businessIdentity(await readFacts()), businessIdentity(before));
}

async function verifyAnomalies() {
  let page = await launch();
  stage = 'disconnect';
  await select(page, disconnectSession);
  await send(page, 'ANOMALY_DISCONNECT');
  await until(async () => {
    const facts = await readFacts();
    return live
      ? realHeld(facts, 'ANOMALY_DISCONNECT')
      : facts.provider.counts.ANOMALY_DISCONNECT === 1;
  }, 'original Model held');
  const disconnectedRun = original(await readFacts(), 'ANOMALY_DISCONNECT').run;
  const liveService = ownedService(application!);
  const disconnected = page.locator('.session-header').getByRole('status').filter({
    hasText: disconnectedLabel,
  });
  await page.evaluate(() => {
    window.__sessionAnomalyProbe!.allowDisconnected = true;
  });
  assert.ok(
    (await setNativeAnomalyOffline(application!, true)) > 0,
    'existing real Service socket disconnected',
  );
  await disconnected.waitFor();
  assert.equal(await disconnected.count(), 1);
  assert.equal(await page.locator('.agent-turn-running').count(), 0);
  await capture(page, '01-disconnected-held');
  assert.equal(
    (await (await fetch(`${control}/release?marker=ANOMALY_DISCONNECT`)).json()).released,
    true,
  );
  await until(async () => {
    const facts = await readFacts();
    return facts.runs.some((row) => row.id === disconnectedRun.id && row.status === 'completed');
  }, 'Service completes during outage');
  await wait(1500);
  process.kill(liveService, 0);
  assert.ok((await readNativeAnomalyNetwork(application!)).offlineAttempts > 0);
  await capture(page, '02-disconnected-completed-backend');
  await setNativeAnomalyOffline(application!, false);
  await completed(page, 'ANOMALY_DISCONNECT');
  await disconnected.waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    window.__sessionAnomalyProbe!.allowDisconnected = false;
  });
  await capture(page, '03-reconnected');
  await send(page, 'ANOMALY_DISCONNECT_CONTINUE');
  await completed(page, 'ANOMALY_DISCONNECT_CONTINUE');
  await capture(page, '04-disconnect-continued');

  stage = 'receipt_loss';
  await select(page, '回执验证');
  await page.evaluate(() => {
    window.__sessionAnomalyProbe!.allowSendUnknown = true;
  });
  await loseNativeAnomalyReceipt(
    application!,
    promptFor('ANOMALY_RECEIPT'),
    live ? { sessionId: 'receipt', firstLineMarker: 'ANOMALY_RECEIPT' } : undefined,
  );
  await send(page, 'ANOMALY_RECEIPT');
  await until(
    async () => (await readNativeAnomalyNetwork(application!)).lostReceipts.length === 1,
    'physical receipt socket lost',
  );
  await until(
    () => page.evaluate(() => window.__sessionAnomalyProbe!.sendUnknownNotices === 1),
    'one send confirmation pending notice',
  );
  await capture(page, '05-receipt-lost');
  const receipt = await completed(page, 'ANOMALY_RECEIPT');
  const lost = receipt.network.lostReceipts[0]!;
  assert.equal(lost.commandId, receipt.identity.commandId);
  assert.equal(lost.responseStatus, 202);
  assert.ok(lost.receivedBytes > 0);
  await until(
    async () =>
      (await readNativeAnomalyNetwork(application!)).requests.some(
        (row) => row.method === 'GET' && row.path === `/v1/commands/${lost.commandId}`,
      ),
    'automatic original receipt lookup',
  );
  await until(async () => {
    const row = (await readFacts()).journal.caller.find(
      (entry) => entry.command_id === lost.commandId,
    );
    return !!row && JSON.parse(row.state).phase === 'applied';
  }, 'original caller journal confirms applied');
  await until(
    async () =>
      !(
        await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).innerText()
      ).trim(),
    'original acknowledged draft consumed without resending',
  );
  await page.locator('.native-toast-card').filter({ hasText: sendUnknownLabel }).waitFor({
    state: 'hidden',
  });
  await page.evaluate(() => {
    window.__sessionAnomalyProbe!.allowSendUnknown = false;
  });
  await capture(page, '06-receipt-confirmed');
  await send(page, 'ANOMALY_RECEIPT_CONTINUE');
  await completed(page, 'ANOMALY_RECEIPT_CONTINUE');
  await capture(page, '07-receipt-continued');

  stage = 'paired_SIGKILL';
  if (fullCrashCoverage) await startInterruptedTool(page);
  await select(page, '强杀验证');
  await send(page, 'ANOMALY_CRASH');
  await until(async () => {
    const facts = await readFacts();
    return live
      ? realHeld(facts, 'ANOMALY_CRASH', realCodex)
      : facts.provider.counts.ANOMALY_CRASH === 1 &&
          facts.messages.some(
            (row) =>
              row.id.startsWith('partial_') &&
              JSON.parse(row.source_json).content === 'BEFORE CRASH TEXT',
          );
  }, 'crash Model held');
  await capture(page, '08-before-SIGKILL');
  const before = await readFacts();
  const originalCrash = original(before, 'ANOMALY_CRASH');
  assert.equal(originalCrash.run.is_active, 1);
  assert.equal(before.effects['ANOMALY_CRASH.txt'], realCodex ? 'ANOMALY_CRASH' : undefined);
  const heldModel = live
    ? before.provider.calls.find((call) => call.marker === 'ANOMALY_CRASH' && call.phase === 'held')
    : undefined;
  const killedNetwork = await readNativeAnomalyNetwork(application!);
  const { mainPid, servicePid } = await killPairedWindow();
  let coldKilled = await readFacts(true);
  assert.equal(
    coldKilled.provider.counts.ANOMALY_CRASH,
    live ? before.provider.counts.ANOMALY_CRASH : 1,
  );
  if (live)
    await until(async () => {
      const old = (await readFacts(true)).provider.calls.filter(
        (call) => call.executionId === heldModel?.executionId && call.marker === 'ANOMALY_CRASH',
      );
      return (
        old.length > 0 &&
        old.every(
          (call) =>
            (call.cancelled === true || call.cancelRequested === true) &&
            call.forwardedBytes === heldModel?.forwardedBytes,
        )
      );
    }, 'real held upstream response was cancelled without forwarding the gated remainder');
  if (live) coldKilled = await readFacts(true);
  writeFileSync(
    join(evidence!, 'killed-cold.json'),
    JSON.stringify({ mainPid, servicePid, before, coldKilled, network: killedNetwork }, null, 2),
  );
  page = await launch();
  stage = 'cold_reopen_after_SIGKILL';
  await until(async () => {
    const facts = await readFacts();
    return facts.runs.some((row) => row.id === originalCrash.run.id && row.status === 'completed');
  }, 'original Run completed without opening or submitting its conversation');
  await select(page, '强杀验证');
  const resumed = await completed(page, 'ANOMALY_CRASH', 0);
  assert.equal(resumed.identity.runId, originalCrash.run.id);
  assert.deepEqual(original(resumed.facts, 'ANOMALY_CRASH').command, originalCrash.command);
  const initialModel = before.executions.find(
    (row) =>
      row.run_id === originalCrash.run.id &&
      row.kind === 'model' &&
      (!heldModel || row.id === heldModel.executionId),
  );
  assert.ok(initialModel);
  assert.equal(resumed.facts.executions.find((row) => row.id === initialModel.id)?.state, 'failed');
  if (!live)
    assert.ok(
      resumed.facts.messages.some(
        (row) =>
          row.id === `partial_${initialModel.id}` &&
          JSON.parse(row.source_json).content === 'BEFORE CRASH TEXT',
      ),
    );
  if (!live || realCodex) {
    const fragment = page.locator(
      `.message.assistant[data-message-id="partial_${initialModel.id}"]`,
    );
    if (!live) {
      const finalReply = page.getByText('DONE ANOMALY_CRASH', { exact: true });
      const turn = page.locator('.conversation-trace-turn').filter({ has: finalReply });
      const activity = turn.locator('button.agent-turn-summary');
      if ((await activity.getAttribute('aria-expanded')) === 'false') await activity.click();
      await turn
        .locator('.agent-turn-content')
        .locator(`.message.assistant[data-message-id="partial_${initialModel.id}"]`)
        .getByText('BEFORE CRASH TEXT', { exact: true })
        .waitFor();
      assert.equal(await fragment.count(), 1);
      assert.equal(
        await turn
          .locator('.agent-turn-final')
          .getByText('DONE ANOMALY_CRASH', { exact: true })
          .count(),
        1,
      );
    }
    await fragment.waitFor();
    assert.equal(await page.getByText('已中断的回复片段', { exact: true }).count(), 0);
    assert.equal(await fragment.getByText('DONE ANOMALY_CRASH', { exact: true }).count(), 0);
  }
  await capture(page, '09-reopened-resumed');
  await send(page, 'ANOMALY_CRASH_CONTINUE');
  await completed(page, 'ANOMALY_CRASH_CONTINUE');
  await capture(page, '10-crash-continued');
  if (fullCrashCoverage) {
    page = await reopenInterruptedTool(page);

    stage = 'desktop_parent_SIGKILL';
    await select(page, '客户端崩溃验证');
    await send(page, 'ANOMALY_PARENT_CRASH');
    await until(async () => {
      const facts = await readFacts();
      return realCodex
        ? realHeld(facts, 'ANOMALY_PARENT_CRASH')
        : facts.provider.counts.ANOMALY_PARENT_CRASH === 1;
    }, 'model awaits reply before Main-only SIGKILL');
    const originalParentCrash = original(await readFacts(), 'ANOMALY_PARENT_CRASH');
    const oldMain = application!.process();
    const pairedService = ownedService(application!);
    const mainExited = new Promise<void>((resolve) => oldMain.once('exit', () => resolve()));
    oldMain.kill('SIGKILL');
    noteOwnedProcess(mainIdentities.get(oldMain.pid!), 'sigkill_sent');
    await mainExited;
    noteOwnedProcess(mainIdentities.get(oldMain.pid!), 'exit_observed');
    application = undefined;
    await until(async () => {
      try {
        process.kill(pairedService, 0);
        return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
        throw error;
      }
    }, 'Service drained after unexpected Desktop EOF');
    noteOwnedProcess(ownedServices.get(oldMain.pid!)?.identity, 'exit_observed');
    const drained = await readFacts(true);
    assert.equal(original(drained, 'ANOMALY_PARENT_CRASH').run.is_active, 1);
    page = await launch();
    await page.getByText('客户端崩溃验证', { exact: true }).first().waitFor();
    await until(
      async () =>
        (await readFacts()).runs.some(
          (row) => row.id === originalParentCrash.run.id && row.status === 'completed',
        ),
      'startup resumes the original Run after Desktop-only SIGKILL',
    );
    await select(page, '客户端崩溃验证');
    assert.equal(
      (await completed(page, 'ANOMALY_PARENT_CRASH', 0)).identity.runId,
      originalParentCrash.run.id,
    );
    await capture(page, '13-desktop-only-crash-resumed');
    await verifyColdToolReceipt(page);
  }
  if (!live) {
    stage = 'temporary_turn_failure';
    await select(page, '回执验证');
    await page.evaluate(() => {
      window.__sessionAnomalyProbe!.allowedTurnFailure = '模型服务认证失败';
    });
    await send(page, 'ANOMALY_TEMP_FAILURE');
    const notice = page.locator('.turn-failure[aria-label="模型服务认证失败"]');
    await notice.waitFor({ state: 'visible' });
    assert.equal(await notice.count(), 1);
    assert.equal(original(await readFacts(), 'ANOMALY_TEMP_FAILURE').run.status, 'failed');
    await capture(page, '13-current-client-failure-notice');
    await select(page, '强杀验证');
    await page.evaluate(() => {
      window.__sessionAnomalyProbe!.allowedTurnFailure = null;
    });
    await select(page, '回执验证');
    await verifyReloadedTerminal(page, 'failed');
    await capture(page, '13-reselected-failure-terminal');
  }
  const stable = await readFacts();
  for (const marker of [
    'ANOMALY_DISCONNECT',
    'ANOMALY_DISCONNECT_CONTINUE',
    'ANOMALY_RECEIPT',
    'ANOMALY_RECEIPT_CONTINUE',
    'ANOMALY_CRASH_CONTINUE',
  ])
    assertCompleted(stable, marker);
  stage = 'normal_exit_snapshot';
  await close();
  const afterClose = await readFacts(true);
  assert.deepEqual(businessIdentity(afterClose), businessIdentity(stable));
  page = await launch();
  stage = 'final_cold_read';
  await page.evaluate(() => {
    window.__sessionAnomalyProbe!.active = true;
  });
  for (const title of [disconnectSession, '强杀验证', '回执验证']) {
    await select(page, title);
    await probe(page);
  }
  if (live) await completed(page, 'ANOMALY_RECEIPT_CONTINUE', 0);
  else {
    await page.getByText('DONE ANOMALY_RECEIPT_CONTINUE', { exact: true }).waitFor();
    await page
      .locator('.message.user')
      .getByText('ANOMALY_TEMP_FAILURE', { exact: true })
      .waitFor();
    await verifyReloadedTerminal(page, 'failed');
    assert.equal(await page.locator('.turn-failure[aria-label="模型服务认证失败"]').count(), 0);
  }
  const final = await readFacts();
  const originalCommandIds = new Set(businessIdentity(stable).commands.map((row) => row.id));
  assert.equal(
    (await readNativeAnomalyNetwork(application!)).requests.filter(
      (row) => row.method === 'POST' && !!row.commandId && originalCommandIds.has(row.commandId),
    ).length,
    0,
    'final cold reading never resubmits any original Command',
  );
  assert.deepEqual(
    businessIdentity(final),
    businessIdentity(stable),
    'cold reading changes no original work, model calls or effects',
  );
  await capture(page, '14-final-cold-read');
  if (fullCrashCoverage) {
    stage = 'intentional_exit';
    await select(page, '客户端崩溃验证');
    await send(page, 'ANOMALY_QUIT');
    await until(async () => {
      const facts = await readFacts();
      return realCodex ? realHeld(facts, 'ANOMALY_QUIT') : facts.provider.counts.ANOMALY_QUIT === 1;
    }, 'live Run before deliberate quit');
    const quittingRun = original(await readFacts(), 'ANOMALY_QUIT').run;
    await close();
    const cancelled = original(await readFacts(true), 'ANOMALY_QUIT').run;
    assert.equal(cancelled.id, quittingRun.id);
    assert.equal(cancelled.status, 'cancelled');
    page = await launch();
    await select(page, '客户端崩溃验证');
    const afterQuit = await readFacts();
    assert.equal(afterQuit.provider.counts.ANOMALY_QUIT, 1);
    assert.deepEqual(original(afterQuit, 'ANOMALY_QUIT').run, cancelled);
    await page.locator('.agent-turn[data-turn-status="aborted"]').waitFor({ state: 'attached' });
    assert.equal(await page.locator('.turn-failure[aria-label="Kite 服务已退出"]').count(), 0);
    await capture(page, '15-deliberate-quit-remains-cancelled');
  }
}

mkdirSync(evidence!, { recursive: true });
try {
  if (reopenOnly) await verifyReopenOnly();
  else await verifyAnomalies();
  await close();
  assert.deepEqual(rendererErrors, [], 'no renderer exception throughout the real window process');
  for (let recordedBoot = 1; recordedBoot <= boot; recordedBoot++)
    assert.ok(
      screenTimeline.some((frame) => frame.boot === recordedBoot),
      `real screen frames captured for boot ${recordedBoot}`,
    );
  writeFileSync(
    join(evidence!, 'qualification.json'),
    JSON.stringify(
      {
        status: 'passed',
        ...(live
          ? { providerMode: 'live', modelStepPolicy: 'observed dispatched Execution identities' }
          : {}),
        sourceCommit: JSON.parse(readFileSync(join(evidence!, 'metadata.json'), 'utf8'))
          .sourceCommit,
        sourceFiles: JSON.parse(readFileSync(join(evidence!, 'metadata.json'), 'utf8')).sourceFiles,
        scenarios: reopenOnly
          ? [
              'cold launches preserve the interrupted Shell receipt and history without redisplaying a transient warning, new input completes in the same session',
            ]
          : [
              'Main-Service physical disconnect and automatic reconnect',
              'physical POST receipt loss and original-ID automatic GET',
              'active Model with owned Service/Main SIGKILL and automatic same-Run recovery at startup',
              ...(fullCrashCoverage
                ? [
                    'dispatched Shell with owned Service/Main SIGKILL, cold launches retain the unknown outcome and earlier tool results without a stale warning, then a new input completes in the same session',
                    'owned Main SIGKILL with paired Service EOF drain and startup same-Run recovery',
                    'deliberate quit cancels the original active Run and cold launch retains the status without the old warning',
                  ]
                : []),
              ...(!live
                ? [
                    'model failure notice belongs to the original reading, reselect and cold launch retain the failed turn and elapsed time',
                  ]
                : []),
            ],
        completedInputs: reopenOnly ? 2 : fullCrashCoverage ? 8 : 6,
        interruptedInputs: fullCrashCoverage ? 1 : 0,
        snapshots: snapshots.length,
        noExtraAnomalyUI: true,
        observedCausalMessageOrder: true,
        capturedScreenFrames: screenFrames,
        factReadRetries,
        noReplayedCommandRunModelOrTool: true,
        normalOwnedExit: true,
      },
      null,
      2,
    ),
  );
  console.log('native-session-anomalies-qualified', evidence);
} catch (error) {
  writeFileSync(
    join(evidence!, 'failure-facts.json'),
    JSON.stringify(
      {
        stage,
        facts: await readFacts().catch((readError) => ({ readError: String(readError) })),
        snapshots,
      },
      null,
      2,
    ),
  );
  console.error(stage, error);
  if (application) {
    const page = await nativeRootPage(application, 20000).catch(() => undefined);
    if (page) await probe(page).catch(() => {});
    console.error(
      await page
        ?.locator('body')
        .innerText()
        .catch(() => ''),
    );
    await page?.screenshot({ path: join(evidence!, 'failure.png') }).catch(() => {});
    await application
      .evaluate(({ dialog }) => {
        dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      })
      .catch(() => {});
  }
  throw error;
} finally {
  try {
    await close();
  } catch (error) {
    await forceOwnedCleanup();
    console.error('isolated failure cleanup', error);
    process.exitCode = 1;
  }
}

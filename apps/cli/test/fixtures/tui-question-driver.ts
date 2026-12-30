import assert from 'node:assert/strict';
import { closeSync, constants, fsyncSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ptyDeadline, spawnTuiPTY, terminateTuiTree } from './tui-pty';

const [controlUrl, executable, host, root, evidence, detail, _custom] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];
const abort = new AbortController();
const interrupted = () => abort.abort(Error('owned_question_driver_interrupted'));
const stop = (message: unknown) => {
  if (message === 'owned-question-driver-stop') interrupted();
};
process.once('SIGINT', interrupted);
process.once('SIGTERM', interrupted);
if (process.platform === 'win32') process.on('message', stop);
const output: Uint8Array[] = [];
const decoder = new TextDecoder('utf-8', { fatal: true });
let utf8Failure: unknown;
let ptyExit: { at: number; code: number; signal: string | null } | undefined;
const owned = spawnTuiPTY({
  // The bundled Electron executable must use the terminal launcher's Node mode.
  cmd: [executable, host],
  cwd: root,
  env: {
    ELECTRON_RUN_AS_NODE: '1',
    HOME: root,
    KITE_CODE_HOME: join(root, 'owned-home'),
    ...(process.platform === 'win32' ? { USERPROFILE: root } : {}),
  },
  onExit(code, signal) {
    ptyExit = { at: Date.now(), code, signal };
  },
  onData(bytes) {
    output.push(bytes.slice());
    try {
      decoder.decode(bytes, { stream: true });
    } catch (error) {
      utf8Failure = error;
    }
  },
});
const trace: Record<string, unknown>[] = [];
let failure: unknown;
let retainedFrame = false;
let latestCompleteFrame = '';
let normalComplete = false;
let normalCtrlQ = false;
let exitCode: number | null = null;
let ctrlQAt: number | undefined;
let hostExit: { at: number; code: number } | undefined;
let ptyEOFAt: number | undefined;
let fallbackAt: number | undefined;
void owned.host.exited.then((code) => {
  hostExit = { at: Date.now(), code };
});
void owned.eof.then(() => {
  ptyEOFAt = Date.now();
});
const exitObservations = () => ({
  ctrlQAt: ctrlQAt ?? null,
  hostExit: hostExit ?? null,
  ptyEOFAt: ptyEOFAt ?? null,
  ptyExit: ptyExit ?? null,
  fallbackAt: fallbackAt ?? null,
});
const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, 'g');
const normalized = (value: string) => value.replace(ansi, '').replace(/\s+/g, ' ');
const current = () => normalized(owned.viewport());
const material = () => normalized(owned.sinceAction());
const note = (kind: string, values: Record<string, unknown>) =>
  trace.push({ kind, time: performance.now() / 1000, ...values });
const healthy = () => {
  abort.signal.throwIfAborted();
  if (utf8Failure) throw utf8Failure;
};
const wait = async (text: string, input: { material?: boolean; ready?: boolean } = {}) => {
  const end = Date.now() + 10000;
  for (;;) {
    healthy();
    const frame = await owned.projection();
    const actual = input.material ? material() : current();
    if (
      (frame.fresh || retainedFrame) &&
      actual.includes(text) &&
      (!input.ready || !current().includes('· Loading'))
    ) {
      note('matched', { text, material: !!input.material, frame: current() });
      return;
    }
    if (owned.ended || Date.now() > end)
      throw Error(`owned_question_frame_deadline:${text} tail=${actual.slice(-6000)}`);
    await Bun.sleep(50);
  }
};
const key = async (value: string, retain = false) => {
  healthy();
  await owned.drain();
  note('key', { hex: Buffer.from(value).toString('hex'), retain, frame: current() });
  retainedFrame = retain;
  await owned.key(value);
};
const check = async (stage: string) => {
  note('observe', { stage, frame: current() });
  return ptyDeadline(
    (async () => {
      const response = await fetch(controlUrl + stage, {
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12000)]),
      });
      assert.ok(response.ok, `${stage}: ${await response.clone().text()}`);
      const result = (await response.json()) as { checked: boolean; cardIds?: string[] };
      assert.equal(result.checked, true);
      return result;
    })(),
    12000,
    `owned_question_control_deadline:${stage}`,
  );
};
const waitExit = async () => {
  const end = Date.now() + 6000;
  while (!owned.ended && Date.now() < end) await Bun.sleep(50);
  try {
    const [code] = await ptyDeadline(
      Promise.all([owned.host.exited, owned.eof]),
      3000,
      'owned_question_exit_unconfirmed',
    );
    return code;
  } catch (error) {
    note('exit-deadline', exitObservations());
    throw error;
  }
};
try {
  // A new physical Workspace must be admitted through the real first-run gate.
  await wait('› Exit Kite Code');
  await key('\x1b[B');
  await wait('› Trust this workspace and continue');
  await key('\r');
  await wait('Choose an existing model or configure a provider');
  await wait('› local');
  await key('\r');
  await wait('New Run >');
  await key('/permissions');
  await wait('New Run > /permissions');
  await key('\r');
  await wait('T review trust');
  await wait('trusted, revision 1');
  await wait('D toggle · Enter review mode choice');
  await key('\r');
  await wait('Confirm original');
  await key('\r');
  await wait('permission.mode: applied');
  await key('\x1b');
  await wait('New Run >');
  await key('Ask the production default question');
  await wait('New Run > Ask the production default question');
  await key('\r');
  await wait('ask_user [', { material: true });
  const { cardIds } = await check('initial');
  assert.equal(cardIds?.length, 3);
  const openQuestion = async (remaining: number, id: string) => {
    for (let attempt = 0; ; attempt++) {
      await key('\x02');
      await wait('Pending cards ·');
      if (current().includes(`Pending cards · ${remaining}`) || attempt >= 19) break;
      await key('\x1b');
      await Bun.sleep(150);
    }
    await wait(`Pending cards · ${remaining}`);
    const selected = () =>
      current()
        .split('› question')
        .at(-1)
        ?.match(/information-[a-z0-9]+/)?.[0] === id;
    for (let i = 0; i < remaining && !selected(); i++) {
      await key('\x1b[B');
      await Bun.sleep(150);
      await owned.projection();
    }
    assert.equal(selected(), true, `wrong pending question: ${current()}`);
    await key('\r');
  };
  await openQuestion(3, cardIds![0]!);
  await wait('Choose original route');
  await wait('First original route (recommended)');
  await key('\r', true);
  await wait('No selection (Enter has no answer)', { ready: true });
  await check('blank');
  await key('\x1b[B');
  await wait('❯ 1. First original route (recommended)', { ready: true });
  await key('\x1b[B');
  await wait('❯ 2. Second original route', { ready: true });
  await key('\r');
  await check('route');

  await openQuestion(2, cardIds![1]!);
  await wait('Write original detail');
  await key('\t');
  await key(`\x1b[200~${detail}\x1b[201~`);
  await check('text');
  await key('\x01', true);
  await check('text-ctrl-a');
  await key('\r');
  await check('detail');

  await openQuestion(1, cardIds![2]!);
  await wait('Choose final delivery');
  await wait('Alt+A:');
  await key('\x1ba');
  await check('finish');
  await wait('OWNED_QUESTION_COMPLETE', { material: true });
  await wait('New Run >');
  assert.equal(owned.text().includes('attachment_missing'), false);
  ctrlQAt = Date.now();
  await key('\x11');
  exitCode = await waitExit();
  assert.equal(exitCode, 0);
  decoder.decode();
  if (utf8Failure) throw utf8Failure;
  normalCtrlQ = true;
  normalComplete = true;
} catch (error) {
  failure = error;
  note('failure', { message: String(error), frame: current() });
} finally {
  try {
    if (!owned.ended) {
      fallbackAt = Date.now();
      note('exit-fallback', exitObservations());
      if (process.platform === 'win32') {
        await terminateTuiTree(owned, { exitTimeoutMs: 3000 });
      } else {
        owned.host.kill('SIGTERM');
        try {
          exitCode = await waitExit();
        } catch {
          if (!owned.ended) owned.host.kill('SIGKILL');
          exitCode = await ptyDeadline(owned.host.exited, 3000, 'owned_question_forced_exit');
        }
      }
    }
    await owned.drain();
  } catch (error) {
    failure = failure ? new AggregateError([failure, error], 'Question cleanup failed') : error;
  } finally {
    latestCompleteFrame = current();
    owned.close();
  }
  try {
    for (const [name, value] of [
      ['pty-trace.json', { failure: failure ? String(failure) : null, latestCompleteFrame, trace }],
      [
        'pty-exit.json',
        {
          normalComplete,
          normalCtrlQ,
          pid: owned.host.pid,
          exitCode: exitCode ?? owned.host.exitCode,
          ...exitObservations(),
        },
      ],
    ] as const) {
      const fd = openSync(
        join(evidence, name),
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW),
        0o600,
      );
      try {
        writeFileSync(fd, JSON.stringify(value));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
    writeFileSync(join(evidence, 'terminal.bin'), Buffer.concat(output), {
      flag: 'wx',
      mode: 0o600,
    });
  } finally {
    process.removeListener('SIGINT', interrupted);
    process.removeListener('SIGTERM', interrupted);
    if (process.platform === 'win32') {
      process.removeListener('message', stop);
      if (process.connected) process.disconnect?.();
    }
  }
}
if (failure) {
  console.error(failure);
  process.exitCode = 1;
}

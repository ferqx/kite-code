import { Database } from 'bun:sqlite';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import {
  constants,
  cpSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { verifyNativeRuntimeBundle } from '@kite-ai/service/native-runtime-assets';
import { CODEX_BASE_URL, createCodexLocalSource } from '../../../../apps/service/src/codex-auth';
import { prepareCollaborationCodexHome } from './collaboration-codex-native-setup.fixture';
import { createCollaborationCodexNativeWorkspace } from './collaboration-codex-native-workspace.fixture';

type Target = {
  model_id: string;
  run_id: string;
  parent_run_id: string;
  child_session_id: string;
  carrier_id: string;
  task: string;
};
type RelayAttempt = {
  index: number;
  startedAt: number;
  requestHash: string;
  model: string;
  effort: string;
  tools: string[];
  rootRequest: boolean;
  directChild?: Omit<Target, 'task'>;
  upstreamStatus?: number;
  transportClosed?: boolean;
  parentCompletedAtClose?: boolean;
};

const candidateRoot = Bun.argv[2];
const delegate = Bun.argv[3] === '--delegate';
const afterParent = Bun.argv[3] === '--after-parent';
if (
  process.env.KITE_RUN_LIVE_CODEX_COLLABORATION !== '1' ||
  !candidateRoot ||
  !isAbsolute(candidateRoot)
)
  throw Error(
    'Use KITE_RUN_LIVE_CODEX_COLLABORATION=1 and an explicit absolute candidate metadata folder.',
  );

const review =
  '明早要开退款改版的上线评审。帮我看看金额和对账会不会出错、旧客户端还能不能用、上线后怎么回滚、客服应该怎么解释。给我一页能带去开会的结论，能标出依据就更好。';
const handoff =
  '我十分钟后要去参加站会，先给我一条能转给发布同事的当前进展，完整评审材料晚点给我就行。金额对账、旧版兼容、回滚和客服口径请交给子 Agent 分头查，你帮我汇总。';
const prompt = afterParent
  ? handoff
  : delegate
    ? [review, '可并行的几块请交给子 Agent 分头核对，你帮我汇总。'].join('\n')
    : review;

const repository = resolve(import.meta.dir, '../../../..');
const originalCandidate = JSON.parse(
  readFileSync(join(realpathSync(candidateRoot), 'candidate.json'), 'utf8'),
) as { moved: string; digest: string };
const verified = verifyNativeRuntimeBundle(originalCandidate.moved);
assert.equal(verified.digest, originalCandidate.digest);
const evidence = mkdtempSync(join(repository, 'dist/acceptance', 'codex-native-X1-transport-'));
console.log('ACCEPTANCE_EVIDENCE', evidence);
const home = join(evidence, 'home');
const materials = createCollaborationCodexNativeWorkspace(join(evidence, 'materials'));
const codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex');
const { database, storeId } = await prepareCollaborationCodexHome({
  home,
  workspace: materials.refundWorkspace,
  sessions: [{ id: 'root', title: '退款上线评审' }],
  codexHome,
});
const source = createCodexLocalSource({ codexHome });
const discovery = source.discover();
assert(discovery, 'existing Codex login was unavailable');
const binding = await source.binding(discovery.alias);
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const store = new Database(database, { readonly: true });
store.exec('PRAGMA busy_timeout=1000');
const authScope = randomUUID();
const attempts: RelayAttempt[] = [];
const transportEntry = join(evidence, 'transport.json');
const expires = AbortSignal.timeout(360_000);
let fault: Omit<Target, 'task'> | undefined;
let targetReachedProvider = false;
let targetUpstreamInFlight = false;
const log = () => {
  const temporary = `${transportEntry}.tmp`;
  writeFileSync(temporary, JSON.stringify({ fault, attempts }, null, 2), { mode: 0o600 });
  renameSync(temporary, transportEntry);
};

const candidates = store.query<Target, []>(`
  SELECT model.id model_id, run.id run_id, carrier.child_session_id, carrier.id carrier_id,
         origin.run_id parent_run_id,
         json_extract(carrier.intent_json,'$.content') task
  FROM execution model
  JOIN run ON run.id=model.run_id AND run.session_id=model.session_id AND run.is_active=1
  JOIN execution carrier ON carrier.child_session_id=model.session_id
    AND run.origin_command_id='child-start-'||carrier.id
    AND carrier.session_id='root' AND carrier.kind='job'
  JOIN execution origin ON origin.id=carrier.parent_execution_id
    AND origin.session_id='root' AND origin.kind='tool'
  WHERE model.kind='model' AND model.dispatched=1 AND model.state IN('dispatching','running')
    AND model.adapter_id='gpt-6-luna'
    AND (json_extract(model.model_snapshot_json,'$.adapter.provider.family')='codex'
      OR (json_extract(model.model_snapshot_json,'$.body.kind')='model_body'
        AND json_extract(model.model_snapshot_json,'$.display.modelName')='gpt-6-luna'
        AND json_extract(run.config_json,'$.modelId')='gpt-6-luna'))
`);
const carrierCount = store.query<{ count: number }, []>(`
  SELECT COUNT(*) count FROM execution
  WHERE session_id='root' AND kind='job' AND child_session_id IS NOT NULL
`);
const completedParent = store.query<{ status: string; is_active: number }, [string]>(
  "SELECT status,is_active FROM run WHERE session_id='root' AND id=?",
);

function parentCompleted(parentRunId: string) {
  const parent = completedParent.get(parentRunId);
  return parent?.status === 'completed' && parent.is_active === 0;
}

async function waitForParent(parentRunId: string, signal: AbortSignal) {
  const deadline = Date.now() + 50_000;
  while (Date.now() < deadline && !signal.aborted && !parentCompleted(parentRunId))
    await Bun.sleep(50);
}

function userMessageTexts(input: unknown) {
  if (!Array.isArray(input)) return new Set<string>();
  return new Set<string>(
    input.flatMap((message) => {
      if (message?.role !== 'user') return [];
      if (typeof message.content === 'string') return [message.content.trim()];
      if (!Array.isArray(message.content)) return [];
      return [
        message.content
          .map((part: { text?: string }) => part.text ?? '')
          .join('')
          .trim(),
      ];
    }),
  );
}

const relay = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  idleTimeout: 0,
  async fetch(request) {
    if (new URL(request.url).pathname !== `/${authScope}/responses` || request.method !== 'POST')
      return new Response(null, { status: 404 });
    if (attempts.length >= 80 || expires.aborted) return new Response(null, { status: 429 });
    assert.equal(request.headers.has('authorization'), false);
    assert.equal(request.headers.has('chatgpt-account-id'), false);
    const body = await request.text();
    const wire = JSON.parse(body) as {
      model: string;
      reasoning?: { effort: string };
      input: unknown;
      tools?: { name: string }[];
    };
    const user = userMessageTexts(wire.input);
    const match = candidates
      .all()
      .filter(({ task }) => typeof task === 'string' && user.has(task.trim()));
    const exact = match.length === 1 ? match[0] : undefined;
    const directChild = exact && {
      model_id: exact.model_id,
      run_id: exact.run_id,
      parent_run_id: exact.parent_run_id,
      child_session_id: exact.child_session_id,
      carrier_id: exact.carrier_id,
    };
    if (
      !fault &&
      directChild &&
      wire.model === 'gpt-6-luna' &&
      wire.reasoning?.effort === 'medium' &&
      carrierCount.get()!.count >= 2
    )
      fault = directChild;
    const hit =
      !!fault &&
      !!directChild &&
      fault.carrier_id === directChild.carrier_id &&
      fault.run_id === directChild.run_id;
    const record: RelayAttempt = {
      index: attempts.length + 1,
      startedAt: Date.now(),
      requestHash: sha(body),
      model: wire.model,
      effort: wire.reasoning?.effort ?? '',
      tools: wire.tools?.map(({ name }) => name) ?? [],
      rootRequest: user.has(prompt),
      ...(directChild ? { directChild } : {}),
    };
    attempts.push(record);
    log();
    const terminate = () => {
      // Close before any Model output or fabricated SSE event can reach the SDK.
      record.transportClosed = true;
      record.parentCompletedAtClose = !!directChild && parentCompleted(directChild.parent_run_id);
      log();
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.close();
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    };
    if (hit && targetReachedProvider) return terminate();
    if (hit) {
      assert(!targetUpstreamInFlight, 'target retries overlapped its first actual request');
      targetUpstreamInFlight = true;
    }
    const signal = AbortSignal.any([expires, request.signal, AbortSignal.timeout(60_000)]);
    try {
      assert(binding.fetch, 'Codex transport binding unavailable');
      const response = await binding.fetch(`${CODEX_BASE_URL}/responses`, {
        method: 'POST',
        body,
        signal,
        redirect: 'error',
      });
      record.upstreamStatus = response.status;
      log();
      if (hit && response.ok && response.body) {
        targetReachedProvider = true;
        await response.body.cancel();
        if (afterParent) {
          assert(directChild);
          await waitForParent(directChild.parent_run_id, signal);
        }
        return terminate();
      }
      return new Response(response.body, {
        status: response.status,
        headers: { 'content-type': response.headers.get('content-type') ?? 'text/event-stream' },
      });
    } finally {
      if (hit) targetUpstreamInFlight = false;
    }
  },
});

function cloneForTransport() {
  const moved = join(evidence, 'transport-candidate');
  cpSync(verified.root, moved, {
    recursive: true,
    errorOnExist: true,
    force: false,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
  });
  const terminal = join(moved, verified.manifest.terminalRoot);
  const entryName = verified.terminal.manifest.entries.service;
  const serviceEntry = join(terminal, entryName);
  const entry = readFileSync(serviceEntry, 'utf8');
  const hook = `
const nativeFetch = globalThis.fetch;
globalThis.fetch = Object.assign((input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url !== ${JSON.stringify(`${CODEX_BASE_URL}/responses`)}) return nativeFetch(input, init);
  if (init?.method !== 'POST' || typeof init.body !== 'string') throw Error('invalid isolated test Codex request');
  return nativeFetch(${JSON.stringify(`${relay.url.origin}/${authScope}/responses`)}, {
    method: 'POST', body: init.body, signal: init.signal, redirect: 'error',
    headers: { 'content-type': 'application/json' },
  });
}, { preconnect: nativeFetch.preconnect });
`;
  assert(entry.includes('if(import.meta.main)'), 'verified service bootstrap changed');
  const bytes = entry.replace('if(import.meta.main)', `${hook}\nif(import.meta.main)`);
  writeFileSync(serviceEntry, bytes);
  const terminalManifest = {
    ...verified.terminal.manifest,
    files: verified.terminal.manifest.files.map((file) =>
      file.path === entryName
        ? { ...file, size: Buffer.byteLength(bytes), sha256: sha(bytes) }
        : file,
    ),
  };
  const terminalBytes = `${JSON.stringify(terminalManifest, null, 2)}\n`;
  writeFileSync(join(terminal, 'terminal-manifest.json'), terminalBytes);
  const outerManifest = { ...verified.manifest, terminalManifestSha256: sha(terminalBytes) };
  writeFileSync(join(moved, 'native-manifest.json'), `${JSON.stringify(outerManifest, null, 2)}\n`);
  const isolated = verifyNativeRuntimeBundle(moved);
  return {
    moved: isolated.root,
    digest: isolated.digest,
    serviceEntry,
    electron: join(isolated.root, isolated.manifest.entries.electron),
  };
}

try {
  const candidate = cloneForTransport();
  const configFile = join(evidence, 'fault-window-config.json');
  writeFileSync(
    configFile,
    JSON.stringify({
      repository,
      candidate,
      originalDigest: verified.digest,
      home,
      evidence,
      database,
      storeId,
      codexHome,
      transportEntry,
      prompt,
      afterParent,
    }),
    { flag: 'wx', mode: 0o600 },
  );
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, 'collaboration-codex-native-fault-window.fixture.ts')],
    outdir: evidence,
    naming: 'fault-window.mjs',
    target: 'node',
    format: 'esm',
    packages: 'external',
  });
  if (!built.success) throw Error(built.logs.map(String).join('\n'));
  const node = Bun.which('node');
  assert(node);
  const driver = Bun.spawn([realpathSync(node), built.outputs[0]!.path, configFile], {
    cwd: evidence,
    stdin: 'ignore',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  process.exitCode = await driver.exited;
  assert.equal(verifyNativeRuntimeBundle(originalCandidate.moved).digest, originalCandidate.digest);
} finally {
  relay.stop(true);
  store.close();
}

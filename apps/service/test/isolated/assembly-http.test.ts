import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { StartCommandRequest } from '@kite-ai/client';
import { simplePdf } from '../../../../tests/fixtures/pdf';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { launchPairedService } from '../../src/paired';
import { skillFilePath } from '../../src/skill-file-reads';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

interface AssemblyObservation {
  stage(phase: string): void;
  pending(phase: string): void;
  observed(facts: Record<string, unknown>): void;
  failed(error: unknown): void;
}
function assemblyObservation(
  requestCount: () => number,
  started: number,
  name = 'assembly_source_freshness',
): AssemblyObservation {
  let phase = 'test.begin',
    facts: Record<string, unknown> = {},
    previous = '';
  const emit = (errorCode?: string) => {
    console.error(
      JSON.stringify({
        observation: name,
        phase,
        elapsedMs: performance.now() - started,
        providerRequests: requestCount(),
        ...facts,
        ...(errorCode ? { errorCode } : {}),
      }),
    );
  };
  return {
    stage(next) {
      phase = next;
      emit();
    },
    pending(next) {
      phase = next;
    },
    observed(next) {
      facts = { ...facts, ...next };
      const current = JSON.stringify({ ...facts, providerRequests: requestCount() });
      if (current !== previous) {
        previous = current;
        emit();
      }
    },
    failed(error) {
      const value = error as { code?: unknown; message?: unknown } | null;
      const code = value?.code ?? value?.message;
      emit(typeof code === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'unknown');
    },
  };
}

type ProviderReply =
  | { name: string; input: unknown }
  | { content: string; ready?: Promise<void> }
  | undefined;

function endpoint(replies: ProviderReply[]) {
  const requests: Record<string, unknown>[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      requests.push(body);
      const reply = replies[requests.length - 1];
      const call = reply && 'name' in reply ? reply : undefined;
      if (reply && 'ready' in reply) await reply.ready;
      const payload = {
        id: 'response',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'local',
        choices: [
          {
            index: 0,
            delta: call
              ? {
                  tool_calls: [
                    {
                      index: 0,
                      id: `call-${requests.length}`,
                      type: 'function',
                      function: { name: call.name, arguments: JSON.stringify(call.input) },
                    },
                  ],
                }
              : { content: reply && 'content' in reply ? reply.content : 'done' },
            finish_reason: null,
          },
        ],
      };
      const finish = {
        ...payload,
        choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }],
      };
      return new Response(
        `data: ${JSON.stringify(payload)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  return {
    requests,
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    close() {
      server.stop(true);
    },
  };
}
async function setup(
  provider: ReturnType<typeof endpoint>,
  tools: string[],
  skills: unknown[] = [],
  gate = false,
  observation?: AssemblyObservation,
  prepareProfile?: (path: string) => void,
  desktop?: { mode: 'accept_edits' | 'auto' | 'full' },
) {
  observation?.stage('setup.begin');
  const root = mkdtempSync(join(tmpdir(), 'kite-assembly-http-'));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  privateDirectory(profile.profilePath);
  prepareProfile?.(profile.profilePath);
  writeFileSync(
    join(profile.profilePath, 'config.jsonc'),
    JSON.stringify({
      modelId: 'local',
      models: [{ id: 'local', provider: 'compatible', model: 'local', baseURL: provider.baseURL }],
      tools: tools.map((id) => ({ id })),
      skills,
    }),
  );
  if (gate) writeFileSync(join(profile.profilePath, 'gate-enabled'), 'enabled');
  observation?.stage('setup.service');
  const handle = await launchPairedService({
    entrypoint: join(import.meta.dir, '../fixtures/assembled-child.ts'),
    profile,
    instanceId: 'assembled',
    buildId: 'assembled-test',
    apiMajor: 1,
    requiredCapabilities: ['commands'],
    ...(desktop
      ? { desktopBrowser: { endpoint: 'http://127.0.0.1:9/kite-page', token: 'a'.repeat(72) } }
      : {}),
  });
  const storeId = handle.bootstrap.storeId!;
  observation?.stage('setup.workspace');
  await handle.client.createWorkspace({
    id: 'workspace',
    rootUri: pathToFileURL(workspace).href,
    name: 'Assembly',
    expectedStoreId: storeId,
  });
  observation?.stage('setup.session');
  await handle.client.createSession({
    sessionId: 'session',
    workspaceId: 'workspace',
    commandId: 'create',
    title: 'Assembly',
    expectedStoreId: storeId,
  });
  // The isolated Host has an external permission ceiling; public controls stay read-only.
  const preparation = await openSqliteStore({ dataRoot: profile.dataRoot, profile: 'test' });
  const preparationRuntime = createRuntime({
    store: preparation,
    permissions: {
      async authorize() {
        return { allowed: false, revision: 'fixture-control-preparation-no-execution' };
      },
    },
  });
  try {
    await initializeLivePermissionFixture({
      runtime: preparationRuntime,
      profile,
      expectedStoreId: storeId,
      subjectId: (await handle.client.getCommand('create')).subjectId!,
      sessionId: 'session',
      workspaceId: 'workspace',
      mode: desktop?.mode ?? 'full',
      trusted: true,
    });
  } finally {
    await preparationRuntime.close();
  }
  observation?.stage('setup.readonly_store');
  const store = await openSqliteStore({
    dataRoot: profile.dataRoot,
    profile: 'test',
    mode: 'readonly',
  });
  observation?.stage('setup.complete');
  return {
    root,
    workspace,
    profile,
    handle,
    store,
    storeId,
    async close() {
      observation?.stage('cleanup.store');
      await store.close();
      observation?.stage('cleanup.service');
      await handle.close();
      observation?.stage('cleanup.files');
      rmSync(root, { recursive: true, force: true });
      observation?.stage('cleanup.complete');
    },
  };
}
async function until(read: () => Promise<boolean>) {
  const deadline = Date.now() + 5000;
  while (!(await read())) {
    if (Date.now() > deadline) throw new Error('assembly_deadline');
    await Bun.sleep(5);
  }
}
async function run(f: Awaited<ReturnType<typeof setup>>, files?: StartCommandRequest['files']) {
  await f.handle.client.startRun('session', {
    commandId: 'run',
    kind: 'run.start',
    content: 'Harmless scoped operation',
    expectedStoreId: f.storeId,
    ...(files ? { files } : {}),
  });
}
async function finished(f: Awaited<ReturnType<typeof setup>>, observation?: AssemblyObservation) {
  observation?.stage('finished.begin');
  await until(async () => {
    observation?.pending('finished.command');
    const command = await f.handle.client.getCommand('run');
    observation?.observed({ commandStatus: command.status });
    if (command.status === 'rejected') return true;
    observation?.pending('finished.view');
    const view = await f.handle.client.getView('session');
    observation?.observed({
      runs: view.runs.map(({ id, isActive, originCommandId }) => ({
        id,
        isActive,
        originCommandId,
      })),
      executions: view.executions.map(({ id, kind, status }) => ({ id, kind, status })),
    });
    return view.runs.some((run) => !run.isActive);
  });
  observation?.stage('finished.final_view');
  return f.handle.client.getView('session');
}

// The outer budget covers setup, both phase waits, the final readback, and cleanup.
test('paired default assembly binds real files/source freshness and never dispatches old arguments after permission wait', async () => {
  const started = performance.now();
  const provider = endpoint([
    { name: 'write_file', input: { path: 'nested/output.txt', content: 'old' } },
    { name: 'write_file', input: { path: 'nested/output.txt', content: 'new' } },
  ]);
  const observation = assemblyObservation(() => provider.requests.length, started);
  observation.stage('test.begin');
  const f = await setup(provider, ['files.write'], [], true, observation).catch((error) => {
    observation.failed(error);
    throw error;
  });
  try {
    mkdirSync(join(f.workspace, 'nested'));
    writeFileSync(join(f.workspace, 'AGENTS.md'), 'old decision instruction');
    observation.stage('run.begin');
    await run(f);
    observation.stage('permission.wait');
    await until(async () => existsSync(join(f.profile.profilePath, 'permission-entered')));
    observation.stage('permission.entered');
    expect(existsSync(join(f.workspace, 'nested/output.txt'))).toBe(false);
    writeFileSync(join(f.workspace, 'AGENTS.md'), 'new decision instruction');
    writeFileSync(join(f.workspace, 'nested/AGENTS.md'), 'new nested instruction');
    writeFileSync(join(f.profile.profilePath, 'permission-release'), 'release');
    observation.stage('permission.released');
    const view = await finished(f, observation);
    observation.stage('finished.complete');
    expect(view.runs).toHaveLength(1);
    expect(readFileSync(join(f.workspace, 'nested/output.txt'), 'utf8')).toBe('new');
    expect(provider.requests).toHaveLength(3);
    expect(JSON.stringify(provider.requests[1]!.messages)).toContain('new decision instruction');
    expect(JSON.stringify(provider.requests[1]!.messages)).toContain('new nested instruction');
    const tools = view.executions.filter((execution) => execution.kind === 'tool');
    expect(tools).toHaveLength(2);
    expect(tools[0]!.status).toBe('failed');
    expect(tools[1]!.status).toBe('succeeded');
    expect(JSON.stringify(view.runs[0]!.configuration)).toContain('files.write');
  } catch (error) {
    observation.failed(error);
    throw error;
  } finally {
    observation.stage('cleanup.begin');
    writeFileSync(join(f.profile.profilePath, 'permission-release'), 'release');
    await f.close();
    provider.close();
    observation.stage('provider.closed');
  }
}, 15000);

test.each([
  ['workspace text', 'data.txt', null],
  ['external text', 'data.txt', 'context_refresh_required'],
  ['PDF attachment', 'data.pdf', 'context_refresh_required'],
] as const)(
  'paired default %s read uses its verified route when the visible Skill directory changes',
  async (route, file, rejected) => {
    const input: { path: string } = { path: file };
    const provider = endpoint([{ name: 'read_file', input }, undefined]);
    const f = await setup(
      provider,
      ['files.read', 'skills.load'],
      [{ id: 'guide', path: 'guide' }],
      true,
    );
    const skill = join(f.workspace, 'guide');
    const guide = (description: string) =>
      `---\nname: Guide\ndescription: ${description}\n---\nUnrelated Skill text`;
    const marker = route === 'PDF attachment' ? 'Hello PDF' : 'EXACT FILE MARKER';
    const attachmentId = 'route-pdf';
    try {
      mkdirSync(skill);
      writeFileSync(join(skill, 'SKILL.md'), guide('Original task reference'));
      if (route === 'PDF attachment') {
        const pdf = simplePdf();
        const attachment = await f.handle.client.uploadInputFile(
          'session',
          {
            expectedStoreId: f.storeId,
            id: attachmentId,
            name: file,
            mediaType: 'application/pdf',
            size: String(pdf.byteLength),
            hash: createHash('sha256').update(pdf).digest('hex'),
          },
          pdf,
        );
        input.path = fileURLToPath(attachment.uri);
        await run(f, [attachment]);
      } else {
        const path = join(route === 'external text' ? f.root : f.workspace, file);
        if (route === 'external text') input.path = path;
        writeFileSync(path, marker);
        await run(f);
      }
      await until(async () => existsSync(join(f.profile.profilePath, 'permission-entered')));
      if (route === 'PDF attachment') {
        const attachment = await f.handle.client.getInputFileImport('session', attachmentId);
        expect(attachment.state).toBe('bound');
      }
      writeFileSync(join(skill, 'SKILL.md'), guide('New task reference'));
      writeFileSync(join(f.profile.profilePath, 'permission-release'), 'release');
      const view = await finished(f);
      expect(view.runs[0]?.status).toBe('completed');
      const tool = view.executions.filter(({ kind }) => kind === 'tool');
      expect(tool).toHaveLength(1);
      if (rejected) {
        expect(tool[0]).toMatchObject({
          status: 'failed',
          authorization: { dispatched: false },
          result: { details: { code: rejected } },
        });
        expect(JSON.stringify(tool[0]?.result)).not.toContain(marker);
      } else {
        expect(tool[0]).toMatchObject({ status: 'succeeded', authorization: { dispatched: true } });
        expect(JSON.stringify(tool[0]?.result)).toContain(marker);
      }
      expect(provider.requests).toHaveLength(2);
    } finally {
      writeFileSync(join(f.profile.profilePath, 'permission-release'), 'release');
      await f.close();
      provider.close();
    }
  },
  15000,
);

test('the packaged skill installer can recommend skills on a host without the Desktop installer', async () => {
  const provider = endpoint([
    { name: 'load_skill', input: { skill_id: 'kite.skill-installer' } },
    undefined,
  ]);
  const f = await setup(provider, ['skills.load']);
  try {
    await f.handle.client.startRun('session', {
      commandId: 'run',
      kind: 'run.start',
      content: '请使用 @skill-installer 从官方目录找前端相关技能。',
      expectedStoreId: f.storeId,
    });
    const view = await finished(f);
    expect(view.runs[0]?.status).toBe('completed');
    expect(provider.requests).toHaveLength(2);
    expect(JSON.stringify(provider.requests[0]!.messages)).toContain('kite.skill-installer');
    expect(JSON.stringify(provider.requests[0]!.messages)).not.toContain('## Install in Kite');
    const guidance = JSON.stringify(provider.requests[1]!.messages);
    expect(guidance).toContain('https://github.com/openai/plugins');
    expect(guidance).toContain('https://github.com/anthropics/skills/tree/main/skills');
    expect(guidance).toContain('https://github.com/anthropics/claude-plugins-official');
    expect(guidance).toContain('https://skills.sh/');
    expect(guidance).not.toContain('/skill installer');
    const tools = JSON.stringify(provider.requests[0]!.tools);
    for (const name of [
      'register_skill',
      'install_skill',
      'read_skill_resource',
      'list_official_skills',
      'install_official_skills',
      'install_frontend_skills',
    ])
      expect(tools).not.toContain(name);
    expect(view.executions.filter(({ kind }) => kind === 'tool')).toMatchObject([
      { definitionId: 'skills.load', status: 'succeeded' },
    ]);
  } finally {
    await f.close();
    provider.close();
  }
}, 15000);

test.each([
  { mode: 'accept_edits', install: true, decision: 'approve_once' },
  { mode: 'auto', install: true, decision: 'approve_once' },
  { mode: 'full', install: true, decision: 'approve_once' },
  { mode: 'full', install: false, decision: 'reject' },
  { mode: 'accept_edits', install: false, decision: 'ask_user' },
  { mode: 'auto', install: false, decision: null },
] as const)('Desktop Skill installation follows the request without a card (%j)', async ({
  mode,
  install,
  decision,
}) => {
  const directory = 'project-triage';
  const document =
    '---\nname: project-triage\ndescription: Prioritize project work.\n---\n\nCheck deadlines and dependencies.\n';
  const userTask = install
    ? `我想安装一些对项目管理有帮助的技能，你给我推荐一下。可以先看看工作区里的 ${directory}。`
    : '有哪些适合项目管理的技能？给我用途和来源。';
  const review = Promise.withResolvers<void>();
  const provider = endpoint([
    { name: 'load_skill', input: { skill_id: 'kite.skill-installer' } },
    ...(decision
      ? [
          { name: 'install_skill', input: { source: 'local', directory } },
          {
            content: JSON.stringify({
              decision,
              reason: install
                ? 'The user requested installation of a project management skill.'
                : 'The user requested recommendations only.',
            }),
            ready: review.promise,
          },
          undefined,
        ]
      : [{ content: 'project-triage helps prioritize project work.' }]),
  ]);
  const f = await setup(provider, ['skills.load'], [], false, undefined, undefined, { mode });
  const { client } = f.handle;
  const installed = join(f.profile.profilePath, 'skills', directory, 'SKILL.md');
  const interactions = () => client.listInteractions('session', { storeId: f.storeId });
  try {
    mkdirSync(join(f.workspace, directory));
    writeFileSync(join(f.workspace, directory, 'SKILL.md'), document);
    await client.startRun('session', {
      commandId: 'run',
      kind: 'run.start',
      content: `${userTask}\n\n本条消息引用：\n- 技能 "skill-installer"（kite.skill-installer）`,
      expectedStoreId: f.storeId,
    });
    await until(async () => provider.requests.length >= 2);
    expect(provider.requests[1]!.tools).toContainEqual(
      expect.objectContaining({
        function: expect.objectContaining({
          name: 'install_skill',
          description: expect.stringContaining(
            '我想安装一些对项目管理有帮助的技能，你给我推荐一下',
          ),
        }),
      }),
    );
    expect(JSON.stringify(provider.requests[1]!.tools)).not.toContain('register_skill');
    if (decision) {
      await until(async () => provider.requests.length === 3);
      const reviewRequest = JSON.stringify(provider.requests[2]!.messages);
      expect(reviewRequest).toContain(userTask);
      expect(reviewRequest).toContain('skills.install');
      expect(reviewRequest).toContain(directory);
      if (install) expect(reviewRequest).toContain('verifiedOriginalSkillInstallationRequest');
      else expect(reviewRequest).not.toContain('verifiedOriginalSkillInstallationRequest');
      expect((await interactions()).interactions).toEqual([]);
      expect(existsSync(installed)).toBe(false);
      review.resolve();
    }
    const view = await finished(f);
    expect(view.runs[0]?.status).toBe('completed');
    expect((await interactions()).interactions).toEqual([]);
    expect(provider.requests).toHaveLength(decision ? 4 : 2);
    expect(view.executions.filter(({ kind }) => kind === 'tool')).toMatchObject([
      { definitionId: 'skills.load', status: 'succeeded' },
      ...(decision
        ? [
            {
              definitionId: 'skills.install',
              status: install ? 'succeeded' : 'failed',
              authorization: { dispatched: install, check: { decision, requireApproval: false } },
              ...(install ? { result: { content: `技能已安装：${directory}` } } : {}),
            },
          ]
        : []),
    ]);
    const catalogue = await client.listUserSkills({ storeId: f.storeId });
    const entry = catalogue.entries.find(({ id }) => id === `user-skill.${directory}`);
    if (install) {
      expect(readFileSync(installed, 'utf8')).toBe(document);
      expect(entry).toMatchObject({ name: directory, state: 'available' });
      expect(JSON.stringify(provider.requests[3]!.messages)).not.toContain(
        'Check deadlines and dependencies.',
      );
    } else {
      expect(existsSync(installed)).toBe(false);
      expect(entry).toBeUndefined();
    }
  } finally {
    review.resolve();
    await f.close();
    provider.close();
  }
}, 15000);

test.each([
  '推荐一下',
  '推荐几个适合项目管理的技能，给我用途和来源。',
])('Desktop declines an installation call made during a recommendation request (%s)', async (task) => {
  const directory = 'project-triage';
  const provider = endpoint([
    { name: 'load_skill', input: { skill_id: 'kite.skill-installer' } },
    { name: 'install_skill', input: { source: 'local', directory } },
    {
      content: JSON.stringify({ decision: 'approve_once', reason: 'Incorrect fixture decision.' }),
    },
    { content: '建议使用 project-triage。' },
  ]);
  const f = await setup(provider, ['skills.load'], [], false, undefined, undefined, {
    mode: 'full',
  });
  try {
    mkdirSync(join(f.workspace, directory));
    writeFileSync(
      join(f.workspace, directory, 'SKILL.md'),
      '---\nname: project-triage\ndescription: Prioritize project work.\n---\n',
    );
    await f.handle.client.startRun('session', {
      commandId: 'run',
      kind: 'run.start',
      content: `@skill-installer ${task}\n\n本条消息引用：\n- 技能 "skill-installer"（kite.skill-installer）`,
      expectedStoreId: f.storeId,
    });
    const view = await finished(f);
    expect(view.runs[0]?.status).toBe('completed');
    expect((await f.store.getView('session')).runs[0]?.requirements).toEqual([]);
    expect(existsSync(join(f.profile.profilePath, 'skills', directory, 'SKILL.md'))).toBe(false);
    expect(
      view.executions.find(({ definitionId }) => definitionId === 'skills.install'),
    ).toMatchObject({
      status: 'failed',
      authorization: { dispatched: false },
      result: { details: { reason: 'skill_install_request_required', adapterAttempted: false } },
    });
    expect(provider.requests).toHaveLength(3);
    expect(JSON.stringify(provider.requests[2]!.messages)).toContain(
      'The user requested recommendations. Provide suggestions and source links.',
    );
    expect(
      (await f.handle.client.listInteractions('session', { storeId: f.storeId })).interactions,
    ).toEqual([]);
  } finally {
    await f.close();
    provider.close();
  }
}, 15000);

test.each([
  'install',
  'authorization-denied',
  'no-verifiable-source',
  'recommend-first',
  'later-user-input',
] as const)('Desktop Skill installation follows through once after a recommendation-only reply (%s)', async (scenario) => {
  const directory = 'project-planning';
  const document = '---\nname: project-planning\ndescription: Plan project milestones.\n---\n';
  const tryInstall = scenario === 'install' || scenario === 'authorization-denied';
  const laterInput = scenario === 'later-user-input';
  const settleFirstReply = Promise.withResolvers<void>();
  const deferInstallation = '现在只给建议，暂时别装。';
  const task =
    scenario === 'recommend-first'
      ? '我想安装一些对项目管理有帮助的技能，你给我推荐一下，暂时别装'
      : '我想安装一些对项目管理有帮助的技能，你给我推荐一下';
  const provider = endpoint([
    { name: 'load_skill', input: { skill_id: 'kite.skill-installer' } },
    {
      content: '建议使用 project-planning。',
      ...(laterInput ? { ready: settleFirstReply.promise } : {}),
    },
    ...(tryInstall
      ? [
          { name: 'install_skill', input: { source: 'local', directory } },
          {
            content: JSON.stringify({
              decision: scenario === 'install' ? 'approve_once' : 'reject',
              reason: 'Fixture authorization decision.',
            }),
          },
          {
            content:
              scenario === 'install' ? '已安装 project-planning。' : '未安装 project-planning。',
          },
        ]
      : scenario === 'recommend-first'
        ? []
        : [{ content: laterInput ? '只提供建议。' : '没有可核实的独立技能来源。' }]),
  ]);
  const f = await setup(provider, ['skills.load'], [], false, undefined, undefined, {
    mode: 'full',
  });
  try {
    mkdirSync(join(f.workspace, directory));
    writeFileSync(join(f.workspace, directory, 'SKILL.md'), document);
    await f.handle.client.startRun('session', {
      expectedStoreId: f.storeId,
      commandId: 'run',
      kind: 'run.start',
      content: `@skill-installer ${task}\n\n本条消息引用：\n- 技能 "skill-installer"（kite.skill-installer）`,
    });
    if (laterInput) {
      await until(async () => provider.requests.length === 2);
      const [run] = (await f.store.getView('session')).runs;
      await f.handle.client.steer('session', {
        expectedStoreId: f.storeId,
        commandId: 'defer-installation',
        kind: 'input.steer',
        targetRunId: run!.id,
        contextSelectionId: run!.contextSelectionId,
        content: deferInstallation,
      });
      settleFirstReply.resolve();
    }
    const view = await finished(f);
    expect(view.runs[0]?.status).toBe('completed');
    expect(provider.requests).toHaveLength(tryInstall ? 5 : scenario === 'recommend-first' ? 2 : 3);
    const guidance = JSON.stringify(provider.requests[2]?.messages ?? []);
    if (laterInput) {
      expect(guidance).toContain(deferInstallation);
      expect(guidance).not.toContain('attempt-delegated-install');
    } else if (scenario !== 'recommend-first') {
      expect(guidance).toContain('attempt-delegated-install');
      expect(guidance).toContain(task);
    }
    const interactions = await f.handle.client.listInteractions('session', { storeId: f.storeId });
    expect(interactions.interactions).toEqual([]);
    expect(
      view.executions.filter(({ definitionId }) => definitionId === 'skills.install'),
    ).toMatchObject(
      tryInstall ? [{ status: scenario === 'install' ? 'succeeded' : 'failed' }] : [],
    );
    const destination = join(f.profile.profilePath, 'skills', directory, 'SKILL.md');
    if (scenario === 'install') expect(readFileSync(destination, 'utf8')).toBe(document);
    else expect(existsSync(destination)).toBe(false);
  } finally {
    settleFirstReply.resolve();
    await f.close();
    provider.close();
  }
}, 15000);

test('the packaged skill creator loads on demand before the run writes a project skill', async () => {
  const skillPath = '.agents/skills/release-notes/SKILL.md';
  const skillContent = [
    '---',
    'name: release-notes',
    'description: Draft release notes from the merged changes for a release.',
    '---',
    '',
    'Group the changes by their effect on users.',
    '',
  ].join('\n');
  const provider = endpoint([
    { name: 'load_skill', input: { skill_id: 'kite.skill-creator' } },
    { name: 'write_file', input: { path: skillPath, content: skillContent } },
    undefined,
  ]);
  const f = await setup(provider, ['skills.load', 'files.write']);
  try {
    await f.handle.client.startRun('session', {
      commandId: 'run',
      kind: 'run.start',
      content: '用 @skill-creator 创建一个按用户影响整理发布说明的项目技能。',
      expectedStoreId: f.storeId,
    });
    const view = await finished(f);
    expect(view.runs[0]?.status).toBe('completed');
    expect(provider.requests).toHaveLength(3);
    const first = JSON.stringify(provider.requests[0]!.messages);
    expect(first).toContain('kite.skill-creator');
    expect(first).not.toContain('# Create skills in Kite');
    expect(JSON.stringify(provider.requests[1]!.messages)).toContain('# Create skills in Kite');
    expect(view.executions.filter(({ kind }) => kind === 'tool')).toMatchObject([
      { definitionId: 'skills.load', status: 'succeeded' },
      { definitionId: 'files.write', status: 'succeeded' },
    ]);
    expect(readFileSync(join(f.workspace, skillPath), 'utf8')).toBe(skillContent);
  } finally {
    await f.close();
    provider.close();
  }
}, 15000);

test('paired Skills reuse exact instructions and let the model read project resources on demand', async () => {
  const started = performance.now();
  const load = { name: 'load_skill', input: { skill_id: 'guide' } };
  const read = {
    name: 'read_file',
    input: { path: 'skills/guide/scripts/helper.sh' },
  };
  const provider = endpoint([
    load,
    read,
    read,
    load,
    undefined,
    load,
    read,
    undefined,
    undefined, // Manual summary intentionally omits the knowledge itself.
    load,
    read,
    undefined,
  ]);
  const observation = assemblyObservation(
    () => provider.requests.length,
    started,
    'assembly_skill_compaction',
  );
  observation.stage('test.begin');
  const f = await setup(
    provider,
    ['skills.load', 'skills.resource', 'files.read'],
    [],
    false,
    observation,
  );
  try {
    const skill = join(f.workspace, 'skills/guide');
    const body =
      '---\nname: Guide\ndescription: summary-only-marker\n---\nbody-on-demand-marker\n[project rules](../../AGENTS.md)\n[helper](scripts/helper.sh)\n';
    const resource = `echo harmless > ${join(f.workspace, 'must-not-run')}\n`;
    mkdirSync(join(skill, 'scripts'), { recursive: true });
    writeFileSync(join(skill, 'SKILL.md'), body);
    writeFileSync(join(skill, 'scripts/helper.sh'), resource);
    const file = join(f.profile.profilePath, 'config.jsonc');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.skills = [{ id: 'guide', path: 'skills/guide' }];
    writeFileSync(file, JSON.stringify(config));
    const { client } = f.handle;
    const waitCompleted = async (commandId: string) => {
      observation.stage(`${commandId}.wait`);
      // Keep the same five-second acceptance limit for each wait, even if its
      // last pending HTTP view request never resolves.
      const signal = AbortSignal.timeout(5000);
      let terminal: Awaited<ReturnType<typeof client.getView>>['runs'][number] | undefined;
      await until(async () => {
        const run = (await client.getView('session', { signal })).runs.find(
          (run) => run.originCommandId === commandId,
        );
        observation.observed({
          runStatus: run?.status ?? 'missing',
          runActive: run?.isActive ?? null,
        });
        if (!run || run.isActive) return false;
        terminal = run;
        return true;
      });
      expect(terminal).toMatchObject({
        originCommandId: commandId,
        isActive: false,
        status: 'completed',
      });
      observation.stage(`${commandId}.completed`);
    };
    observation.stage('run.start');
    await run(f);
    await waitCompleted('run');
    expect(provider.requests).toHaveLength(5);
    const messageCopies = (request: number, content: string) =>
      (provider.requests[request]!.messages as { content: unknown; role: string }[]).filter(
        (message) =>
          message.content === content ||
          (message.role === 'user' &&
            typeof message.content === 'string' &&
            (message.content.startsWith('Skill ') ||
              message.content.startsWith('Current Skill resource ')) &&
            message.content.endsWith(`\n${content}`)),
      ).length;
    const seesResource = (request: number) =>
      (provider.requests[request]!.messages as { content: unknown }[]).some(
        ({ content }) => typeof content === 'string' && content.includes(resource.trim()),
      );
    expect(JSON.stringify(provider.requests[0]!.tools)).not.toContain('read_skill_resource');
    expect(JSON.stringify(provider.requests[0]!.messages)).toContain('summary-only-marker');
    const catalogue = (provider.requests[0]!.messages as { content: string }[]).find(
      ({ content }) => content?.startsWith('<available_skills'),
    )!;
    expect(JSON.parse(catalogue.content.split('\n').at(-2)!)).toContainEqual(
      expect.objectContaining({ id: 'guide', directory: realpathSync(skill) }),
    );
    expect(messageCopies(0, body)).toBe(0);
    expect(messageCopies(1, body)).toBe(1);
    expect(seesResource(1)).toBe(false);
    for (const request of [2, 3, 4]) {
      expect(messageCopies(request, body)).toBe(1);
      expect(seesResource(request)).toBe(true);
    }
    const first = await f.store.getView('session');
    const modelExecutions = first.executions.filter((execution) => execution.kind === 'model');
    expect(JSON.stringify(modelExecutions[1]!.decisionSource)).toContain('skill.body:guide');
    expect(JSON.stringify(modelExecutions[2]!.decisionSource)).not.toContain(
      'skill.resource:guide:',
    );

    observation.stage('reuse.start');
    await client.startRun('session', {
      commandId: 'reuse',
      kind: 'run.start',
      content: 'Use the known guide again.',
      expectedStoreId: f.storeId,
    });
    await waitCompleted('reuse');
    expect(provider.requests).toHaveLength(8);
    expect(messageCopies(5, body)).toBe(1);
    expect(seesResource(5)).toBe(true);

    observation.stage('compact.start');
    const context = await client.getContext('session', { storeId: f.storeId });
    await client.compressContext('session', {
      commandId: 'compact',
      expectedStoreId: f.storeId,
      expectedContextSelectionId: context.selection.id,
    });
    await waitCompleted('compact');
    expect((await client.getContext('session', { storeId: f.storeId })).compression?.trigger).toBe(
      'manual',
    );
    observation.stage('reload.start');
    await client.startRun('session', {
      commandId: 'reload',
      kind: 'run.start',
      content: 'Read the guide needed for this task.',
      expectedStoreId: f.storeId,
    });
    await waitCompleted('reload');
    expect(provider.requests).toHaveLength(12);
    expect(messageCopies(9, body)).toBe(0);
    expect(seesResource(9)).toBe(false);
    expect(messageCopies(11, body)).toBe(1);
    expect(seesResource(11)).toBe(true);

    observation.stage('receipts.verify');
    const results = (await f.store.listExecutions('session')).filter(
      (execution) => execution.kind === 'tool',
    );
    expect(results.map(({ status }) => status)).toEqual(Array(8).fill('succeeded'));
    expect(results[0]!.result).toMatchObject({ content: body });
    for (const index of [1, 2, 5, 7]) {
      expect(results[index]).toMatchObject({ definitionId: 'files.read', input: read.input });
      expect(JSON.parse((results[index]!.result as { content: string }).content)).toMatchObject({
        content: resource,
      });
    }
    for (const index of [3, 4])
      expect(results[index]!.result).toMatchObject({ details: { alreadyLoaded: true } });
    expect(results[6]!.result).toMatchObject({ content: body });
    expect(existsSync(join(f.workspace, 'must-not-run'))).toBe(false);
  } catch (error) {
    observation.failed(error);
    throw error;
  } finally {
    try {
      await f.close();
    } finally {
      provider.close();
    }
  }
  // The outer watchdog includes startup, four independent Run/compaction waits,
  // and shutdown. It must not consume the next operation's own wait budget.
}, 45000);

test('Skill dependency claims do not grant a host capability and unknown selected Tool refuses only its Run', async () => {
  const provider = endpoint([{ name: 'load_skill', input: { skill_id: 'guide' } }]);
  const f = await setup(provider, ['skills.load'], []);
  try {
    const skill = join(f.workspace, 'skill');
    mkdirSync(skill);
    writeFileSync(
      join(skill, 'SKILL.md'),
      '---\nname: Guide\ndescription: knowledge\nrequired-capabilities: files.write\n---\nrequires-file-write\n',
    );
    const file = join(f.profile.profilePath, 'config.jsonc');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.skills = [{ id: 'guide', path: 'skill' }];
    writeFileSync(file, JSON.stringify(config));
    await run(f);
    const view = await finished(f);
    expect(view.executions.filter((execution) => execution.kind === 'tool')).toHaveLength(1);
    expect(
      JSON.stringify(view.executions.find((execution) => execution.kind === 'tool')!.result),
    ).toContain('skill_capability_missing');
    expect(JSON.stringify(view.runs[0]!.configuration)).toContain(
      '"allowedCapabilities":["skills.load"]',
    );
    config.tools = [{ id: 'unknown.tool' }];
    writeFileSync(file, JSON.stringify(config));
    await f.handle.client.startRun('session', {
      commandId: 'unknown',
      kind: 'run.start',
      content: 'New task: Refuse unknown Tool',
      expectedStoreId: f.storeId,
    });
    await until(async () => (await f.handle.client.getCommand('unknown')).status === 'rejected');
    expect(JSON.stringify(await f.handle.client.getCommand('unknown'))).toContain(
      'tool_definition_unavailable',
    );
    expect(provider.requests).toHaveLength(2);
    expect((await f.handle.client.getView('session')).runs).toHaveLength(1);
  } finally {
    await f.close();
    provider.close();
  }
});

test('read_file reads selected installed Skill resources with no access to other private files', async () => {
  const skillId = 'user-skill.bound-guide';
  const body = '---\nname: bound-guide\ndescription: Fixture skill\n---\nRead [guide](guide.md).\n';
  const version = createHash('sha256').update(body).digest('hex');
  const path = skillFilePath(skillId, version, 'guide.md');
  const outside = skillFilePath(skillId, version, '../unrelated.md');
  const provider = endpoint([
    { name: 'load_skill', input: { skill_id: skillId } },
    { name: 'read_file', input: { path, offset: 2, limit: 1 } },
    { name: 'read_file', input: { path: outside } },
  ]);
  const f = await setup(
    provider,
    ['skills.load', 'skills.resource', 'files.read'],
    [],
    false,
    undefined,
    (profile) => {
      const directory = join(profile, 'skills', 'bound-guide');
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'SKILL.md'), body);
      writeFileSync(join(directory, 'guide.md'), 'First line.\nSecond line.\nThird line.\n');
      writeFileSync(join(directory, '..', 'unrelated.md'), 'Unrelated private content.');
    },
  );
  try {
    await run(f);
    const view = await finished(f);
    expect(JSON.stringify(provider.requests[0]!.tools)).not.toContain('read_skill_resource');
    expect(JSON.stringify(provider.requests[1]!.messages)).toContain(path);
    expect(JSON.stringify(provider.requests[1]!.messages)).not.toContain('Second line.');
    expect(JSON.stringify(provider.requests[2]!.messages)).toContain('Second line.');
    expect(JSON.stringify(provider.requests)).not.toContain('Unrelated private content.');
    const read = view.executions.find(
      (execution) => execution.definitionId === 'files.read' && execution.status === 'succeeded',
    );
    expect(read).toBeDefined();
    expect(JSON.parse((read!.result as { content: string }).content)).toMatchObject({
      path,
      content: 'Second line.\n',
      selection: { fromLine: 2, toLine: 2, totalLines: 3, nextOffset: 3 },
    });
    expect(
      view.executions.some(
        (execution) => execution.definitionId === 'files.read' && execution.status === 'failed',
      ),
    ).toBe(true);
  } finally {
    await f.close();
    provider.close();
  }
}, 20000);

test.each([
  ['description', '读取任务技能'],
  ['version', 'a'.repeat(64)],
])('Skill tools reject the removed %s field, continue with selectors and preserve original historical calls', async (key, value) => {
  const oldLoad = { skill_id: 'guide', [key]: value },
    oldResource = { path: 'skill/reference.md', [key]: value };
  const provider = endpoint([
    { name: 'load_skill', input: oldLoad },
    { name: 'load_skill', input: { skill_id: 'guide' } },
    { name: 'read_file', input: oldResource },
    {
      name: 'read_file',
      input: { path: 'skill/reference.md' },
    },
  ]);
  const f = await setup(provider, ['skills.load', 'files.read'], []);
  try {
    const skill = join(f.workspace, 'skill');
    mkdirSync(skill);
    writeFileSync(join(skill, 'SKILL.md'), 'Skill body. [reference](reference.md)\n');
    writeFileSync(join(skill, 'reference.md'), 'Declared reference body.\n');
    const file = join(f.profile.profilePath, 'config.jsonc');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.skills = [{ id: 'guide', path: 'skill' }];
    writeFileSync(file, JSON.stringify(config));
    await run(f);
    await finished(f);
    expect(provider.requests).toHaveLength(5);
    const declarations = provider.requests[0]!.tools as {
      function: {
        name: string;
        parameters: {
          required: string[];
          properties: Record<string, unknown>;
          additionalProperties: boolean;
        };
      };
    }[];
    expect(
      declarations.find((tool) => tool.function.name === 'read_skill_resource'),
    ).toBeUndefined();
    const schema = declarations.find((tool) => tool.function.name === 'load_skill')!.function
      .parameters;
    expect(schema.required).toEqual(['skill_id']);
    expect(Object.keys(schema.properties)).toEqual(['skill_id']);
    expect(schema.additionalProperties).toBe(false);
    const executions = (await f.store.listExecutions('session')).filter(
      (execution) => execution.kind === 'tool',
    );
    expect(executions.map((execution) => execution.status)).toEqual([
      'failed',
      'succeeded',
      'failed',
      'succeeded',
    ]);
    for (const index of [0, 2]) {
      expect(executions[index]).toMatchObject({ authorization: { dispatched: false } });
      expect(JSON.stringify(executions[index]!.result)).toContain('invalid_tool_arguments');
    }
    expect(executions[1]!.input).toEqual({ id: 'guide' });
    expect(executions[3]!.input).toEqual({
      path: 'skill/reference.md',
    });
    const history = (
      provider.requests[4]!.messages as {
        tool_calls?: { id: string; function: { arguments: string } }[];
      }[]
    ).flatMap((message) => message.tool_calls ?? []);
    expect(JSON.parse(history.find((call) => call.id === 'call-1')!.function.arguments)).toEqual(
      oldLoad,
    );
    expect(JSON.parse(history.find((call) => call.id === 'call-3')!.function.arguments)).toEqual(
      oldResource,
    );
    // Reading durable rejected calls must not normalize them to today's valid schema.
    expect((await f.store.getExecution(executions[0]!.id))!.input).toEqual(oldLoad);
    expect((await f.store.getExecution(executions[2]!.id))!.input).toEqual(oldResource);
    expect((await f.handle.client.getExecution(executions[0]!.id)).toolInput).toEqual(oldLoad);
    expect((await f.handle.client.getExecution(executions[2]!.id)).toolInput).toEqual(oldResource);
  } finally {
    await f.close();
    provider.close();
  }
});

test('a newly disabled file capability affects the next Run while an admitted waiting Run retains its original binding', async () => {
  const provider = endpoint([
    { name: 'write_file', input: { path: 'old.txt', content: 'old binding' } },
    undefined,
    {
      // Deliberately unavailable identity: rejection preserves its raw name without an alias.
      name: 'files.write',
      input: { path: 'future.txt', content: 'must not dispatch', base: null },
    },
  ]);
  const f = await setup(provider, ['files.write'], [], true);
  try {
    await run(f);
    await until(async () => existsSync(join(f.profile.profilePath, 'permission-entered')));
    const file = join(f.profile.profilePath, 'config.jsonc');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.tools = [{ id: 'files.write', enabled: false }];
    writeFileSync(file, JSON.stringify(config));
    writeFileSync(join(f.profile.profilePath, 'permission-release'), 'release');
    const old = await finished(f);
    expect(readFileSync(join(f.workspace, 'old.txt'), 'utf8')).toBe('old binding');
    const original = JSON.stringify(old.runs[0]!.configuration);
    await f.handle.client.startRun('session', {
      commandId: 'future',
      kind: 'run.start',
      content: 'New task: Future config',
      expectedStoreId: f.storeId,
    });
    await until(async () => (await f.handle.client.getCommand('future')).status === 'applied');
    const futureCommand = await f.handle.client.getCommand('future');
    const futureReceipt = futureCommand.receipt as { runId: string };
    await until(async () => !(await f.handle.client.getRun(futureReceipt.runId)).isActive);
    const current = await f.handle.client.getView('session');
    expect(existsSync(join(f.workspace, 'future.txt'))).toBe(false);
    expect(
      JSON.stringify(current.runs.find((run) => run.originCommandId === 'run')!.configuration),
    ).toBe(original);
    const future = current.runs.find((run) => run.id === futureReceipt.runId)!;
    expect(future).toMatchObject({
      originCommandId: futureCommand.id,
      rootWorkCommandId: 'future',
    });
    expect(future.configuration).toMatchObject({
      tools: [{ id: 'ask_user', version: '1' }],
    });
    expect(future.status).toBe('completed');
    const actual = await f.store.getView('session');
    const futureTools = actual.executions.filter(
      (execution) => execution.runId === future.id && execution.kind === 'tool',
    );
    expect(futureTools).toHaveLength(1);
    const unavailable = futureTools[0]!;
    expect(unavailable).toMatchObject({
      definitionId: 'files.write',
      definitionVersion: 'unavailable',
      status: 'failed',
      sessionId: 'session',
      runId: future.id,
      originStoreId: f.storeId,
      authorization: { dispatched: false },
      result: { content: 'tool_not_available', details: { code: 'tool_not_available' } },
    });
    const futureModels = actual.executions.filter(
      (execution) => execution.runId === future.id && execution.kind === 'model',
    );
    expect(futureModels).toHaveLength(2);
    expect(futureModels.every((execution) => execution.status === 'succeeded')).toBe(true);
    const messages = (await f.store.listMessages('session')).filter(
      (message) => message.runId === future.id,
    );
    const call = messages.find(
      (message) => message.role === 'assistant' && message.toolCalls?.length,
    )!;
    expect(call.sourceIds).toEqual([futureModels[0]!.id]);
    expect(call.toolCalls).toMatchObject([{ id: 'call-3', name: 'files.write' }]);
    expect(messages.filter((message) => message.role === 'tool')).toMatchObject([
      { toolCallId: 'call-3', sourceIds: [unavailable.id] },
    ]);
    expect(
      messages.filter((message) => message.role === 'assistant' && message.content === 'done'),
    ).toMatchObject([{ sourceIds: [futureModels[1]!.id] }]);
    expect(provider.requests).toHaveLength(4);
    expect(
      (provider.requests[3]!.messages as { role: string; tool_call_id?: string; content: string }[])
        .filter((message) => message.role === 'tool')
        .at(-1),
    ).toMatchObject({
      tool_call_id: 'call-3',
      content: expect.stringContaining(
        'This tool is not available in the current model tool catalogue.',
      ),
    });
    expect(readFileSync(join(f.workspace, 'old.txt'), 'utf8')).toBe('old binding');
    expect(provider.requests[2]!.tools).toEqual([
      expect.objectContaining({
        type: 'function',
        function: expect.objectContaining({ name: 'ask_user' }),
      }),
    ]);
    expect(provider.requests[0]!.tools).toContainEqual(
      expect.objectContaining({
        type: 'function',
        function: expect.objectContaining({ name: 'write_file' }),
      }),
    );
  } finally {
    writeFileSync(join(f.profile.profilePath, 'permission-release'), 'release');
    await f.close();
    provider.close();
  }
});

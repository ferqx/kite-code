import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import { localModelConfiguration } from '../fixtures/user-configuration-fixture';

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

type ProviderReply = { name: string; input: unknown } | { content: string } | undefined;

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
  desktop?: { mode: 'accept_edits' | 'auto' | 'full'; windows?: boolean },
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
      ...localModelConfiguration(provider.baseURL, { tools }),
      skillSources: skills,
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
    ...(desktop?.windows
      ? { windowsDesktop: true as const }
      : desktop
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
    modelId: routeId('local', 'local'),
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
test('paired assembly freezes the root but waits for authorization to discover the write directory', async () => {
  const started = performance.now();
  const provider = endpoint([
    { name: 'write_file', input: { path: 'nested/output.txt', content: 'obsolete' } },
    { name: 'write_file', input: { path: 'nested/output.txt', content: 'written once' } },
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
    expect(readFileSync(join(f.workspace, 'nested/output.txt'), 'utf8')).toBe('written once');
    expect(provider.requests).toHaveLength(3);
    for (const [index, request] of provider.requests.entries()) {
      const messages = JSON.stringify(request.messages);
      expect(messages).toContain('old decision instruction');
      expect(messages).not.toContain('new decision instruction');
      expect(messages.includes('new nested instruction')).toBe(index > 0);
    }
    const tools = view.executions.filter((execution) => execution.kind === 'tool');
    expect(tools.map(({ status }) => status)).toEqual(['failed', 'succeeded']);
    expect(tools[0]?.authorization?.dispatched).toBe(false);
    expect(tools[0]?.result).toMatchObject({ details: { code: 'context_refresh_required' } });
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
  ['workspace text', 'data.txt'],
  ['external text', 'data.txt'],
  ['PDF attachment', 'data.pdf'],
] as const)(
  'paired default %s read uses its verified route when an undisclosed Skill changes',
  async (route, file) => {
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
      `---\nname: guide\ndescription: ${description}\n---\nUnrelated Skill text`;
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
      if (route === 'PDF attachment') {
        expect(tool[0]).toMatchObject({
          status: 'failed',
          authorization: { dispatched: true },
          result: { details: { code: 'unsupported_file_type' } },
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

test.each([
  'ordinary',
  'windows',
  'desktop',
])('skill installer uses existing tools on %s', async (host) => {
  const provider = endpoint([
    { name: 'load_skill', input: { skill_id: 'kite.skill-installer' } },
    undefined,
  ]);
  const f = await setup(
    provider,
    ['skills.load', 'files.write'],
    [],
    false,
    undefined,
    undefined,
    host === 'ordinary' ? undefined : { mode: 'full', windows: host === 'windows' },
  );
  try {
    await f.handle.client.startRun('session', {
      commandId: 'run',
      kind: 'run.start',
      modelId: routeId('local', 'local'),
      content:
        host === 'ordinary'
          ? '请推荐前端技能'
          : '请安装这个技能 https://github.com/heydamir/unslop',
      expectedStoreId: f.storeId,
    });
    const view = await finished(f);
    expect(view.runs[0]?.status).toBe('completed');
    expect(provider.requests).toHaveLength(2);
    const catalogue = JSON.stringify(provider.requests[0]!.messages);
    expect(catalogue).toContain('kite.skill-installer');
    expect(catalogue).toContain('GitHub, skills.sh, names, install commands');
    expect(catalogue).toContain('Use for source-based upgrades and conflicts');
    expect(catalogue).toContain('Author a new skill');
    expect(JSON.stringify(provider.requests[0]!.messages)).not.toContain('## Install in Kite');
    const guidance = JSON.stringify(provider.requests[1]!.messages);
    for (const [input, rule] of [
      ['GitHub repository', 'Check for a root SKILL.md'],
      ['GitHub shorthand', 'Expand `owner/repo`'],
      ['GitHub subdirectory', 'restrict selection to that subtree'],
      ['skills.sh collection', 'Verify membership against the upstream tree'],
      ['skills.sh detail', 'Select only the listed skill'],
      ['Install command', 'Never run the command'],
      ['Skill or collection name', 'Never infer a repository from a name alone'],
      ['Installation instructions', 'INSTALL.md'],
      ['Local files', 'standalone SKILL.md'],
      ['Other marketplaces', 'upstream manifest'],
    ] as const) {
      expect(guidance).toContain(`| ${input} |`);
      expect(guidance).toContain(rule);
    }
    expect(guidance).toContain('Preserve repeated --skill values');
    expect(guidance).not.toMatch(/superpowers|brainstorming|writing-plans|local-review\.zip/i);
    expect(guidance).toContain('A direct selection never expands to siblings');
    expect(guidance).toContain('Install each compatible member in its own direct child directory');
    expect(guidance).toContain('Never expand a subset to the whole collection');
    expect(guidance).toContain('Do not register a plugin, activate hooks');
    expect(guidance).toContain('Report an unselected dependency without adding it');
    expect(guidance).toContain('Keep the original scope and selected members');
    expect(guidance).toContain(
      'https://api.github.com/repos/openai/skills/contents/skills/.curated?ref=main',
    );
    expect(guidance).toContain('skills/.experimental');
    expect(guidance).toContain('already installed');
    expect(guidance).toContain('Listing is read-only');
    expect(guidance).toContain('Git sparse checkout');
    expect(guidance).toContain('https://github.com/openai/plugins');
    expect(guidance).toContain('https://github.com/anthropics/skills/tree/main/skills');
    expect(guidance).toContain('https://github.com/anthropics/claude-plugins-official');
    expect(guidance).toContain('https://skills.sh/');
    expect(guidance).toContain('Do not write, stage or run candidates');
    expect(guidance).toContain('For trending, require growth');
    expect(guidance).toContain('GitHub Stars belong to the repository');
    expect(guidance).toContain('Downloads, installs and unique users are distinct');
    expect(guidance).toContain('Never fill gaps with zero or estimates');
    expect(guidance).not.toContain('/skill installer');
    expect(guidance).not.toContain('install_skill');
    expect(guidance).toContain('Install personal skills in ~/.kite-code/skills/<name>/');
    expect(guidance).toContain('Never install into .system');
    expect(guidance).not.toContain('.agents/skills');
    expect(guidance).toContain('Only when the user asks to install in a project');
    expect(guidance).toContain('<project-root>/.kite-code/skills/<name>/');
    expect(guidance).toContain('Kite automatically discovers project skills');
    expect(guidance).toContain('Do not search parent directories or substitute the Git root');
    expect(guidance).not.toContain('KITE_JS_RUNTIME');
    expect(guidance).not.toContain('ELECTRON_RUN_AS_NODE');
    expect(guidance).not.toContain('electron.exe');
    expect(guidance).toContain('Python 3.9+');
    expect(guidance).toContain('reuse one tree listing and one download');
    expect(guidance).toContain('Never reconstruct a file from model output');
    expect(guidance).toContain('SKILL_DIR/scripts/install.py');
    expect(guidance).toContain('Send one JSON object on stdin');
    expect(guidance).toContain('before publishing and again after installation');
    expect(guidance).not.toContain('skillSources');
    expect(guidance).not.toContain('Bundled installer resource');
    expect(guidance).toContain('Never build, install or invoke a skill CLI');
    expect(guidance).toContain('The helper never overwrites an existing skill');
    expect(guidance).toContain('Do not issue separate home, destination or conflict probes');
    expect(guidance).toContain('Report absolute destinations only from the helper results');
    expect(guidance).toContain(
      'wait for the complete inventory and helper results before reporting totals',
    );
    expect(guidance).toContain('Never enumerate the system or Shell temporary root');
    expect(guidance).toContain('inspect the destination and backups before retrying');
    expect(guidance).not.toContain('KITE_SKILL_');
    expect(guidance).not.toContain('mv -nT');
    if (host === 'ordinary') {
      expect(readdirSync(f.workspace)).toEqual([]);
      expect(existsSync(join(f.profile.profilePath, 'skills'))).toBe(false);
    }
    const tools = JSON.stringify(provider.requests.map(({ tools }) => tools));
    expect(tools).toContain('write_file');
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

test('a fresh session discovers and loads a project skill without configuration', async () => {
  const directory = '.kite-code/skills/release-guide';
  const body =
    '---\nname: release-guide\ndescription: Release checklist\n---\nVerify the signed release marker.\n';
  const provider = endpoint([
    { name: 'write_file', input: { path: `${directory}/SKILL.md`, content: body } },
    undefined,
    { name: 'search_tools', input: { type: 'skill', query: 'release' } },
    { name: 'load_skill', input: { skill_id: 'release-guide' } },
    undefined,
  ]);
  const f = await setup(provider, [
    'files.write',
    'skills.load',
    'skills.search',
    'mcp.sources.list',
    'mcp.tools.search',
  ]);
  const { client } = f.handle;
  const expectedStoreId = f.storeId;
  try {
    await run(f);
    const view = await finished(f);
    expect(
      view.executions
        .filter(({ kind }) => kind === 'tool')
        .map(({ definitionId, status }) => [definitionId, status]),
    ).toEqual([['files.write', 'succeeded']]);
    expect(readFileSync(join(f.workspace, directory, 'SKILL.md'), 'utf8')).toBe(body);
    expect(existsSync(join(f.workspace, '.kite-code', 'kite-code.jsonc'))).toBe(false);
    expect(existsSync(join(f.profile.profilePath, 'skills', 'release-guide'))).toBe(false);
    await client.createSession({
      sessionId: 'fresh',
      workspaceId: 'workspace',
      commandId: 'create-fresh',
      title: 'Fresh session',
      expectedStoreId,
    });
    await client.startRun('fresh', {
      commandId: 'load-installed',
      kind: 'run.start',
      modelId: routeId('local', 'local'),
      content: '读取项目发布检查清单。',
      expectedStoreId,
    });
    await until(async () => (await client.getView('fresh')).runs.some((run) => !run.isActive));
    expect(provider.requests).toHaveLength(5);
    expect(JSON.stringify(provider.requests[2]!.messages)).not.toContain('release-guide');
    const catalogue = JSON.stringify(provider.requests[3]!.messages);
    expect(catalogue).toContain('release-guide');
    expect(catalogue).not.toContain('Verify the signed release marker.');
    expect(JSON.stringify(provider.requests[4]!.messages)).toContain(
      'Verify the signed release marker.',
    );
  } finally {
    await f.close();
    provider.close();
  }
}, 25000);

test('the packaged skill creator loads on demand before the run writes a project skill', async () => {
  const skillPath = '.kite-code/skills/release-notes/SKILL.md';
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
      modelId: routeId('local', 'local'),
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
    ['skills.load', 'skills.search', 'mcp.sources.list', 'mcp.tools.search', 'files.read'],
    [],
    false,
    observation,
  );
  try {
    const skill = join(f.workspace, 'skills/guide');
    const body =
      '---\nname: guide\ndescription: summary-only-marker\n---\nbody-on-demand-marker\n[project rules](../../AGENTS.md)\n[helper](scripts/helper.sh)\n';
    const resource = `echo harmless > ${join(f.workspace, 'must-not-run')}\n`;
    mkdirSync(join(skill, 'scripts'), { recursive: true });
    writeFileSync(join(skill, 'SKILL.md'), body);
    writeFileSync(join(skill, 'scripts/helper.sh'), resource);
    const file = join(f.profile.profilePath, 'config.jsonc');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.skillSources = [{ id: 'guide', path: 'skills/guide' }];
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
          (typeof message.content === 'string' && message.content.includes(content)) ||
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
    expect(JSON.stringify(provider.requests[0]!.messages)).not.toContain('summary-only-marker');
    expect(JSON.stringify(provider.requests[0]!.tools)).not.toContain('search_skills');
    expect(JSON.stringify(provider.requests[0]!.tools)).toContain('search_tools');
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
    const receipt = {
      content: [
        `Skill directory: ${JSON.stringify(realpathSync(skill))}`,
        'Resolve relative paths from this directory. Use absolute paths with read_file.',
        '',
        body,
      ].join('\n'),
      details: { skillId: 'guide' },
    };
    expect(results[0]!.result).toMatchObject(receipt);
    for (const index of [1, 2, 5, 7]) {
      expect(results[index]).toMatchObject({ definitionId: 'files.read', input: read.input });
      expect(JSON.parse((results[index]!.result as { content: string }).content)).toMatchObject({
        content: resource,
      });
    }
    for (const index of [3, 4])
      expect(results[index]!.result).toMatchObject({ details: { alreadyLoaded: true } });
    expect(results[6]!.result).toMatchObject(receipt);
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

test('Skill dependency claims do not grant a host capability and duplicate tool selection refuses only its Run', async () => {
  const provider = endpoint([{ name: 'load_skill', input: { skill_id: 'guide' } }]);
  const f = await setup(provider, ['skills.load'], []);
  try {
    const skill = join(f.workspace, 'skill');
    mkdirSync(skill);
    writeFileSync(
      join(skill, 'SKILL.md'),
      '---\nname: skill\ndescription: knowledge\nrequired-capabilities: files.write\n---\nrequires-file-write\n',
    );
    const file = join(f.profile.profilePath, 'config.jsonc');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.skillSources = [{ id: 'guide', path: 'skill' }];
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
    config.agent.tools = { mode: 'selected', include: ['unknown.tool', 'unknown.tool'] };
    writeFileSync(file, JSON.stringify(config));
    await f.handle.client.startRun('session', {
      commandId: 'unknown',
      kind: 'run.start',
      content: 'New task: Refuse invalid selection',
      expectedStoreId: f.storeId,
    });
    await until(async () => (await f.handle.client.getCommand('unknown')).status === 'rejected');
    expect(JSON.stringify(await f.handle.client.getCommand('unknown'))).toContain(
      'invalid_configuration',
    );
    expect(provider.requests).toHaveLength(2);
    expect((await f.handle.client.getView('session')).runs).toHaveLength(1);
  } finally {
    await f.close();
    provider.close();
  }
});

test('read_file reads installed Skill resources and independently authorized Profile files', async () => {
  const skillId = 'user-skill.bound-guide';
  const body = '---\nname: bound-guide\ndescription: Fixture skill\n---\nUse available guides.\n';
  const target = { path: '', offset: 2, limit: 1 };
  const outside = { path: '' };
  const provider = endpoint([
    { name: 'load_skill', input: { skill_id: skillId } },
    { name: 'read_file', input: target },
    { name: 'read_file', input: outside },
  ]);
  const f = await setup(
    provider,
    ['skills.load', 'files.read'],
    [],
    false,
    undefined,
    (profile) => {
      const directory = join(profile, 'skills', 'bound-guide');
      target.path = join(realpathSync(profile), 'skills', 'bound-guide', 'guide.md');
      outside.path = join(realpathSync(profile), 'skills', 'unrelated.md');
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'SKILL.md'), body);
      writeFileSync(join(directory, 'guide.md'), 'First line.\nSecond line.\nThird line.\n');
      writeFileSync(join(directory, '..', 'unrelated.md'), 'Unrelated private content.');
      const invalid = join(profile, 'skills', 'invalid_name');
      mkdirSync(invalid);
      writeFileSync(join(invalid, 'SKILL.md'), body.replace('bound-guide', 'invalid_name'));
    },
  );
  const path = target.path;
  try {
    await run(f);
    const view = await finished(f);
    expect(JSON.stringify(provider.requests[0]!.tools)).not.toContain('read_skill_resource');
    expect(JSON.stringify(provider.requests[0]!.messages)).not.toContain(skillId);
    expect(JSON.stringify(provider.requests[0]!.messages)).not.toContain('user-skill.invalid_name');
    expect(JSON.stringify(provider.requests[1]!.messages)).toContain(
      join(f.profile.profilePath, 'skills', 'bound-guide'),
    );
    expect(JSON.stringify(provider.requests[1]!.messages)).not.toContain('Second line.');
    expect(JSON.stringify(provider.requests[2]!.messages)).toContain('Second line.');
    expect(JSON.stringify(provider.requests[2]!.messages)).not.toContain(
      'Unrelated private content.',
    );
    expect(JSON.stringify(provider.requests[3]!.messages)).toContain('Unrelated private content.');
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
      view.executions.filter((e) => e.definitionId === 'files.read' && e.status === 'succeeded'),
    ).toHaveLength(2);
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
    writeFileSync(
      join(skill, 'SKILL.md'),
      '---\nname: skill\ndescription: test\n---\nSkill body. [reference](reference.md)\n',
    );
    writeFileSync(join(skill, 'reference.md'), 'Declared reference body.\n');
    const file = join(f.profile.profilePath, 'config.jsonc');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.skillSources = [{ id: 'guide', path: 'skill' }];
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
    config.agent.tools = { mode: 'all', exclude: ['files.write'] };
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
    expect(
      (future.configuration as { tools: { id: string }[] }).tools.map((t) => t.id),
    ).not.toContain('files.write');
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
    expect(provider.requests[2]!.tools).toEqual(provider.requests[0]!.tools);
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

test.each([
  'read_file',
  'write_file',
] as const)('paired %s activates only visited instructions before mutation', async (name) => {
  const path = 'src/deep/target.txt';
  const write = { name: 'write_file', input: { path, content: 'confirmed' } };
  const provider = endpoint(
    name === 'write_file'
      ? [{ name, input: { path, content: 'stale' } }, write, undefined]
      : [{ name, input: { path } }, undefined, { name, input: { path } }, undefined],
  );
  const f = await setup(provider, ['files.read', 'files.write']);
  try {
    mkdirSync(join(f.workspace, 'src/deep'), { recursive: true });
    mkdirSync(join(f.workspace, 'other'));
    writeFileSync(join(f.profile.profilePath, 'AGENTS.md'), 'GLOBAL_AGENT');
    writeFileSync(join(f.profile.profilePath, 'CLAUDE.md'), 'GLOBAL_CLAUDE');
    writeFileSync(join(f.workspace, 'AGENTS.md'), 'ROOT_AGENT');
    writeFileSync(join(f.workspace, 'CLAUDE.md'), 'ROOT_CLAUDE');
    writeFileSync(join(f.workspace, 'other/AGENTS.md'), 'OTHER_AGENT');
    writeFileSync(join(f.workspace, 'src/AGENTS.md'), 'SRC_AGENT');
    writeFileSync(join(f.workspace, 'src/deep/CLAUDE.md'), 'DEEP_CLAUDE');
    writeFileSync(join(f.workspace, 'src/deep/AGENTS.md'), 'DEEP_AGENT');
    if (name === 'read_file') writeFileSync(join(f.workspace, path), 'read-this');
    await run(f);
    const view = await finished(f);
    if (name === 'read_file') {
      const snapshot = () => {
        const db = new Database(f.profile.databasePath, { readonly: true });
        try {
          return (
            db
              .query(
                "SELECT sources_json FROM session_project_instructions WHERE session_id='session'",
              )
              .get() as { sources_json: string }
          ).sources_json;
        } finally {
          db.close();
        }
      };
      const before = snapshot();
      expect(before).toContain('DEEP_AGENT');
      expect(before).not.toContain(view.runs[0]!.id);
      writeFileSync(join(f.profile.profilePath, 'AGENTS.md'), 'changed global');
      writeFileSync(join(f.workspace, 'src/CLAUDE.md'), 'late addition');
      writeFileSync(join(f.workspace, 'src/deep/AGENTS.md'), 'changed directory');
      await f.handle.client.startRun('session', {
        commandId: 'again',
        kind: 'run.start',
        modelId: routeId('local', 'local'),
        content: 'Read the same file again',
        expectedStoreId: f.storeId,
      });
      await until(async () =>
        (await f.handle.client.getView('session')).runs.some(
          (run) => run.originCommandId === 'again' && !run.isActive,
        ),
      );
      expect(snapshot()).toBe(before);
    }
    const calls = provider.requests.map((request) =>
      (request.messages as { role: string; content: string }[])
        .filter(
          (m) => typeof m.content === 'string' && m.content.startsWith('<project-instructions'),
        )
        .map((m) => [m.role, m.content.split('\n')[2]]),
    );
    const base = ['GLOBAL_CLAUDE', 'GLOBAL_AGENT', 'ROOT_CLAUDE', 'ROOT_AGENT'].map((label) => [
      'user',
      label,
    ]);
    const extended = [
      ...base,
      ...['SRC_AGENT', 'DEEP_CLAUDE', 'DEEP_AGENT'].map((label) => ['user', label]),
    ];
    // Stored preferences never become conversation turns, even after Tool replies.
    const history = await f.handle.client.getContext('session', {
      storeId: f.storeId,
      messageLimit: 100,
      sourceLimit: 100,
      byteLimit: 1024 * 1024,
    });
    expect(history.messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(
      name === 'read_file'
        ? ['Harmless scoped operation', 'Read the same file again']
        : ['Harmless scoped operation'],
    );
    expect(calls).toEqual(
      name === 'write_file' ? [base, extended, extended] : [base, extended, base, extended],
    );
    expect(
      view.executions.filter((item) => item.kind === 'tool' && item.status === 'succeeded'),
    ).toHaveLength(1);
    expect(readFileSync(join(f.workspace, path), 'utf8')).toBe(
      name === 'write_file' ? 'confirmed' : 'read-this',
    );
  } finally {
    await f.close();
    provider.close();
  }
}, 20000);

test.each([
  { name: 'write_file', input: { path: 'src/target.txt' } },
  { name: 'read_file', input: { path: 'src/target.txt', offset: 'invalid' } },
])('invalid %o never activates the directory', async (call) => {
  const provider = endpoint([call, undefined]);
  const f = await setup(provider, ['files.write', 'files.read']);
  try {
    mkdirSync(join(f.workspace, 'src'));
    writeFileSync(join(f.workspace, 'src/AGENTS.md'), 'SUBDIRECTORY_MARKER');
    await run(f);
    const view = await finished(f);
    expect(provider.requests).toHaveLength(2);
    expect(JSON.stringify(provider.requests)).not.toContain('SUBDIRECTORY_MARKER');
    expect(view.executions.filter((e) => e.kind === 'tool')).toMatchObject([
      {
        status: 'failed',
        authorization: { dispatched: false },
        result: { details: { code: 'invalid_tool_arguments' } },
      },
    ]);
  } finally {
    await f.close();
    provider.close();
  }
}, 15000);

test('fork cuts inherit only the instruction snapshots known at that message, without active Run scopes', async () => {
  const provider = endpoint([
    undefined,
    { name: 'read_file', input: { path: 'src/a.txt' } },
    undefined,
  ]);
  const f = await setup(provider, ['files.read']);
  try {
    mkdirSync(join(f.workspace, 'src'));
    writeFileSync(join(f.workspace, 'src/AGENTS.md'), 'known later');
    writeFileSync(join(f.workspace, 'src/a.txt'), 'a');
    await run(f);
    await finished(f);
    const client = f.handle.client;
    const first = (await f.store.getView('session')).messages.at(-1)!;
    await client.startRun('session', {
      commandId: 'next',
      kind: 'run.start',
      modelId: routeId('local', 'local'),
      content: 'Read a.txt',
      expectedStoreId: f.storeId,
    });
    await until(async () =>
      (await client.getView('session')).runs.some(
        (run) => run.originCommandId === 'next' && !run.isActive,
      ),
    );
    const final = await f.store.getView('session');
    const rootKey = JSON.stringify([realpathSync(f.workspace), null]);
    const id = final.runs.find((r) => r.originCommandId === 'next')!.id;
    const active = (sessionId: string) =>
      f.store.sessionProjectInstructions({
        sessionId,
        workspaceId: 'workspace',
        expectedStoreId: f.storeId,
        snapshotKey: 'active',
        instructionRun: { rootKey, id, epoch: '0' },
      });
    expect(JSON.stringify(provider.requests.at(-1))).toContain('known later');
    expect(await active('session')).toEqual([]);
    for (const [name, message] of [
      ['before', first],
      ['after', final.messages.at(-1)!],
    ] as const) {
      await client.forkSession('session', {
        expectedStoreId: f.storeId,
        expectedContextSelectionId: final.session.contextSelectionId,
        commandId: 'fork-' + name,
        newSessionId: name,
        title: name,
        boundary: { seq: message.seq, messageId: message.id },
      });
      const snapshot = await f.store.sessionProjectInstructions({
        sessionId: name,
        workspaceId: 'workspace',
        expectedStoreId: f.storeId,
        snapshotKey: 'directory:' + JSON.stringify([rootKey, 'src']),
      });
      if (name === 'before') expect(snapshot).toBeNull();
      else expect(snapshot).toMatchObject([{ content: expect.stringContaining('known later') }]);
      expect(await active(name)).toEqual([]);
    }
  } finally {
    await f.close();
    provider.close();
  }
}, 20000);
